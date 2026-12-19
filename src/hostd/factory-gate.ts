import type { SQLQueryBindings } from 'bun:sqlite'

import {
  type AgentKind,
  because,
  HostError,
  whyText,
  FACTORY_DEFAULTS as DEFAULTS,
  FACTORY_JUDGMENTS,
  FACTORY_PROTECTED,
  FACTORY_CLASSES,
  FACTORY_CLASS,
  classLimits,
  FACTORY_PROTECTED_CLASS,
  type FactoryClassBy,
  type FactoryLineView,
  type FactoryReady,
  type FactoryReadyRow,
  READY_BLOCKS,
  type FactoryItem,
  type FactoryWhy,
  type FactoryAct,
  type GateVerdict,
  type Params,
  type Result,
  reviewerPool,
  linePick,
  noBuilder,
  type PlaceNote,
  queueOf,
  rerank,
  type ProjectId,
  originKey,
  rankable,
  titleOf,
  placeOf,
  notStarted,
  isEnd,
  isOffLine,
  atGate,
  baseOf,
  isOwn,
  nameOf,
} from '../protocol.ts'
import { blockerCleared, draftOf, onLineOf, ticketOpen, rankOf, readyRowOf, type TicketView } from '../tickets.ts'
import { still, type Effects } from './factory-acts.ts'
import { lineView, pathView, ticketReads, waysView } from './factory-path.ts'
import {
  wentSo,
  autopassOf,
  raiseOf,
  limitsOf,
  ruledOf,
  rulesOn,
  byOf,
  classIn,
  cycleIn,
  descOf,
  kindIn,
  gist,
  notReady,
  openBlockers,
  readOf,
  unready,
  unreadUntil,
  FP,
} from './factory-policy.ts'
import { keysOf, said, subtasksOf, whyOf, type By, type ItemPatch, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

export const COMMENT_MAX = 30_000 // a tracker comment's characters (tickets.ts runOp)

// A gate's verdict with its fields: the human's act, or a product's and decide's.
export type GateCall = { project: ProjectId; key: string; verdict: GateVerdict } & Omit<
  Extract<FactoryAct, { do: 'go' }>,
  'do'
>

// What goes on the line: enqueue, intake, proposals and the gate's verdicts, a ticket's facts read again, and an
// item's class.
export function createGate(cx: Deps, mods: () => Ctx) {
  const {
    config,
    db,
    fileTicket,
    get,
    halted,
    kindsOf,
    listOf,
    log,
    advance,
    transition,
    must,
    hold,
    paused,
    raw,
    sessions,
    patch,
    settings,
    store,
    ticketOf,
  } = cx
  // The one write of an item's class: the human's is never changed by the line.
  const setClass = (r: ItemRow, cls: string, by: FactoryClassBy) => {
    if (by !== 'human' && must(r.project, r.key).class_by === 'human') return
    patch(r, { class: cls, class_by: by, ...(by === 'human' && { reviewers: null }) }) // the human's: its own count again
    if (by !== 'default') log(r, placeOf(r), placeOf(r), `class ${cls} (${by})`) // the default's: no news
  }
  // An item's class, set once: decide's answer (one of the built-in classes), else the default.
  const fixClass = (r: ItemRow, answer?: string) => {
    if (must(r.project, r.key).class != null) return
    if (answer && Object.hasOwn(FACTORY_CLASSES, answer)) return setClass(r, answer, 'decide')
    setClass(r, FACTORY_CLASS, 'default')
  }
  // A started item raised (raiseOf): by the rules as its commits and its steps now have it, before its review opens on
  // them, or to what a protected path asks for.
  const raise = (r: ItemRow, to?: Parameters<typeof raiseOf>[2], by: FactoryClassBy = 'rule') => {
    const c = config(r.project),
      up = c ? raiseOf(must(r.project, r.key), c, to) : {}
    if (up.reviewers) setReviewers(r, up.reviewers, by)
    if (up.class) setClass(r, up.class, by)
  }
  const setReviewers = (r: ItemRow, n: number, by: FactoryClassBy) => {
    patch(r, { reviewers: n })
    log(r, placeOf(r), placeOf(r), `reviewers ${n} (${by})`)
  }
  // A branch touching a protected path: at least FACTORY_PROTECTED_CLASS and its reviewers, the human's class kept.
  const raiseClass = (r: ItemRow) => {
    if (must(r.project, r.key).class_by === 'human') return
    const { reviewers } = classLimits(FACTORY_PROTECTED_CLASS)
    raise(r, { class: FACTORY_PROTECTED_CLASS, reviewers }, 'protected')
  }
  // A class that a rule set the last time goes before the rules are read again: they may have changed. decide's class that
  // it replaced does not come back: with no rule for the item any more, it gets the default one.
  const unrule = (r: ItemRow) => r.class_by === 'rule' && patch(r, { class: null, class_by: null })
  // As its run starts: the rules of now, which the run then keeps. They may be other ones than it went on the line with,
  // or none had a say then (an error in the settings). The human's class stays, with its own count of reviewers. Not read
  // here: rank = "first". The item is at its start, and its place until then may be the human's.
  // One that the week cap let go gets no more dollars than the cap counted.
  const startRules = (r: ItemRow) => {
    const dollars = () => limitsOf(must(r.project, r.key), config(r.project)!).maxUsd,
      capped = store.goesSince(r.project, 0).some((x) => x.key === r.key && x.run === r.run),
      usd = capped ? dollars() : Infinity
    const { class: cls, class_by: by, reviewers } = r,
      { set } = rulesOn(by === 'rule' ? { ...r, class: null, class_by: null } : r, config(r.project), true),
      n = by === 'human' ? reviewers : (set.reviewers ?? null)
    patch(r, { max_usd: set.maxUsd ?? null, max_turns: set.maxTurns ?? null, reviewers: n })
    if (n && n !== reviewers) log(r, placeOf(r), placeOf(r), `reviewers ${n} (rule)`)
    if (by !== 'rule' || set.class !== cls) {
      unrule(r)
      if (set.class) setClass(r, set.class, 'rule')
      fixClass(r)
    }
    if (dollars() > usd) patch(r, { max_usd: usd })
  }
  // What the rules set on an item that goes on the line (rulesOn), each time anew: none, its class's limits again.
  const ruled = (r: ItemRow) => {
    unrule(r)
    const now = must(r.project, r.key),
      { set } = rulesOn(now, config(r.project), true),
      { max_usd, max_turns } = ruledOf(now, set)
    patch(r, { max_usd, max_turns, reviewers: null })
    if (set.reviewers) setReviewers(r, set.reviewers, 'rule')
    if (set.class) setClass(r, set.class, 'rule')
    if (!set.rank) return
    const q = queueOf(store.queuedRanks(r.project), (x) => x.created_at),
      first = q.find((x) => x.key !== r.key)
    for (const x of (first && rerank(q, r.key, first.key)) || []) store.setRank(r.project, x.key, x.rank)
  }
  // The gate's go, the human's or a rule's: queued, its ticket owed first if it is still FP-<n>.
  const go = (r: ItemRow, reason: FactoryWhy, f: ItemPatch = {}, w?: By) =>
    transition(r, 'queued', reason, { ...f, file: FP.test(r.key) ? 1 : 0 }, w)
    && (r.writes || ruled(r), fixClass(r), setTimeout(mods().tick), true)
  // The last rule with go that matches lets a proposal go, within the week's cap,
  // unless the autopass is paused; else reason says why it waits, for the product first if the project has one.
  const autopass = (r: ItemRow) => {
    unrule(r)
    if (r.writes) return // a write batch is the human's: [[factory.writes]] rules took what they cover already
    const p = autopassOf(r, config(r.project), paused(r.project), () => mods().weekSpent(r.project))
    if ('rule' in p) return go(r, because('goByRule', { rule: p.rule }), {}, { by: `rule ${p.rule}` })
    patch(r, said(p.why))
    mods().escalate(r, 'gate', 0, r.prompt)
  }
  // A proposal let go: its ticket in the repo's mapped tracker (relates to its source's, a ticket's key), and the item
  // goes on under its key, its log rows along (one transaction: the week cap's rows follow it); none, a failure (a log
  // note): as FP-<n>. file = 2 while the create is out: found so here (serial: never this hostd's own call), a restart
  // cut it short, and it is not made again blind: it goes on as FP-<n>, the human told to look for a duplicate.
  const file = (r: ItemRow) =>
    mods().serial(r, async () => {
      const c = config(r.project)
      if (!c || halted(r.project)) return
      if (must(r.project, r.key).file === 2) {
        if (r.writes) return (transition(r, 'dropped', because('writesCut', {}), { file: 0 }), setTimeout(mods().tick))
        const cut = because('interrupted', {})
        log(r, placeOf(r), placeOf(r), said(cut).reason)
        return (patch(r, { file: 0, ...said(cut) }), setTimeout(mods().tick))
      }
      if (r.writes) return mods().applyBatch(r)
      if (c.tracker !== false) patch(r, { file: 2 })
      // The ticket is its spec from now on (fresh): its kind's line and its text as proposed, its blockers its links.
      const [title = '', ...rest] = r.prompt.split('\n\n'),
        from = r.spawned_from && !FP.test(r.spawned_from) ? [r.spawned_from] : [],
        text = rest.join('\n\n')
      const body = [`Kind: ${r.kind}`, text].filter(Boolean).join('\n\n') // no criteria: no empty heading (E3 says what is missing)
      const after = keysOf(r.blocked_by).filter((k) => !FP.test(k)) // an FP-<n> has no ticket to link
      const out =
        c.tracker === false
          ? null
          : await fileTicket(r.project, [
              {
                ref: 'p',
                title,
                body,
                ...(from.length && { relates: from }),
                ...(after.length && { blockedBy: after }),
              },
            ]).catch((e) => ({ created: [], error: String((e as Error)?.message ?? e) }))
      const now = get(r.project, r.key)
      if (cx.down || !now || now.run !== r.run || placeOf(now) !== 'queued') return
      if (out?.error) log(now, placeOf(now), placeOf(now), `tracker: ${out.error}`)
      const key = out?.created[0]?.key?.toUpperCase()
      if (key && !get(r.project, key)) {
        raw.transaction(() => {
          store.rename(r, key)
          log({ ...now, key }, 'queued', 'queued', `ticket for ${r.key}`)
        })()
      } else patch(now, { file: 0 })
      setTimeout(mods().tick)
    })
  // A line chat's new task at the gate, FP-<n> (from: its item; by: the log's source note); within the caller's
  // transaction. Then the owner's rules (autopass), once the caller's writes are done.
  const putFp = (
    from: ItemRow,
    prompt: string,
    kind: string,
    done: string,
    by: string,
    f: Record<string, SQLQueryBindings> = {},
  ) => {
    const key = fpKey(from.project)
    store.putProposal(from.project, key, prompt, from.key, kind, done, Date.now(), f)
    log({ project: from.project, key, run: 1 }, null, 'proposed', by)
    return key
  }
  // A plan's subtasks (factory.plan) as tasks: each its prompt; refused (why) when two are the same, or one is a task on
  // the line already.
  type Subtasks = NonNullable<ReturnType<typeof subtasksOf>>
  const promptsOf = (tasks: Subtasks) =>
    tasks.map((t) => `${t.title.trim()}${t.body?.trim() ? `\n\n${t.body.trim()}` : ''}`)
  const subtasksWhy = (r: ItemRow, tasks: Subtasks) => {
    const prompts = promptsOf(tasks).map(norm),
      same = prompts.map((x) => sameAs(r.project, x, r.key)).find(Boolean)
    if (r.split) return `${r.key} came from a split: it is not split again`
    if (new Set(prompts).size < prompts.length) return 'two subtasks are the same'
    if (prompts.includes(norm(r.prompt))) return 'a subtask repeats the item itself'
    return same ? `a subtask is the same task as ${same.key} (${placeOf(same)})` : null
  }
  // A planning item's plan split it: each subtask a new task at the gate, as a builder's proposal, blocked by the one
  // before (the first by none), in one write; the item dropped, as an epic's split. Refused (subtasksWhy, a task put on
  // since the plan came in): none is put, and why is returned.
  const splitPlan = (r: ItemRow, tasks: Subtasks) => {
    const why = subtasksWhy(r, tasks)
    if (why) return why
    const prompts = promptsOf(tasks)
    const keys = raw.transaction(() => {
      const ks: string[] = []
      for (const x of prompts) {
        const before = ks.at(-1),
          b = before ? JSON.stringify([before]) : null
        ks.push(
          putFp(r, x, r.kind, r.done, `plan of ${r.key} run ${r.run}`, {
            split: 1,
            ...(b && { blocked_by: b, gate_by: b, blocked: 1 }),
          }),
        )
      }
      advance(r, 'split', because('planSplit', { keys: ks.join(', ') }))
      return ks
    })()
    mods().status(r.project, r.key) // its status comment names the subtasks (its why)
    for (const k of keys)
      try {
        autopass(must(r.project, k))
      } catch (e) {
        const s = must(r.project, k) // still proposed: the human's gate has it
        log(s, placeOf(s), placeOf(s), `autopass: ${(e as Error)?.message ?? e}`)
      }
    return null
  }
  // FP-<n>: the project's next, never one given before; within the caller's transaction.
  const fpKey = (project: ProjectId) => {
    let n = (store.seq(project) ?? 0) + 1
    while (get(project, `FP-${n}`)) n++ // a key put on by hand
    store.setSeq(project, n)
    return `FP-${n}`
  }
  // A run's first start (start): its ticket read again, its text, kind and criteria the run's from now on, with the
  // ticket's updatedAt, spec and desc; never run on an older or empty text. Unreadable (a tracker failure, relay with no
  // client, the key gone): it stays queued with why, no attempt spent, skipped by tick for a wait (1 minute, doubling
  // to 15), holding no place. Not ready (read but unfit): to the human, with what to fix in the ticket (a retry cannot).
  // Its kind or done changed since it was put on the line: back to the gate, which decided on the old one (class,
  // autopass), its class the line's set again on the next go. A blocker not cleared now (a new link, one reopened): it
  // waits for it (blocks). true: it starts.
  async function fresh(r: ItemRow) {
    let t: ReturnType<typeof readOf> | null = null,
      v: TicketView | null = null,
      unread: string | null = null,
      unfit: string | null = null
    try {
      v = await ticketOf(r.project, r.key)
      if (!v) unread = "not in the repo's mapped tracker here"
      else
        try {
          t = readOf(kindsOf(r.project), v)
        } catch (e) {
          unfit = (e as Error).message
        }
    } catch (e) {
      unread = settings.redact(String((e as Error)?.message ?? e)).slice(0, 200)
    }
    const now = get(r.project, r.key)
    if (cx.down || !now || now.run !== r.run || placeOf(now) !== 'queued' || halted(r.project)) return false
    if (unread !== null) {
      const why = said(because('unreadable', { text: unread }))
      if (why.reason !== now.reason) log(now, 'queued', 'queued', why.reason)
      return (
        patch(now, { ...why, wait_until: unreadUntil(now.waits, Date.now()), waits: (now.waits ?? 0) + 1 }), false
      )
    }
    if (!t || !v) return (hold(now, because('unfit', { text: unfit ?? '' })), false)
    if (v && (t.kind !== now.kind || t.done !== now.done)) {
      const human = now.class_by === 'human'
      transition(
        now,
        'proposed',
        because('kindChanged', { from: now.kind, to: t.kind }),
        human ? {} : { class: null, class_by: null },
      )
      mods().status(now.project, now.key)
      if (!regate(now, v)) autopass(now)
      return false
    }
    if (now.desc && t.desc !== now.desc)
      log(now, 'queued', 'queued', 'ticket edited since it was put on the line: the run reads it as it is now')
    // A link's ticket off the line, or dropped from it: cleared (done or canceled) as read now (one reopened blocks). Any other: cleared only
    // as blocks last cleared it (a line blocker's landed SHA, a gate blocker's own ticket) and, on the line, still
    // merged or accepted; else it is left to blocks.
    const by = [...new Set([...t.blockers, ...keysOf(now.gate_by)])],
      cleared: string[] = now.blocked ? [] : keysOf(now.blocked_by)
    try {
      cycleOf(r.project, r.key, by)
    } catch (e) {
      return (hold(now, because('cycle', { text: (e as Error).message })), false)
    } // made later, through the tickets' links
    const open = openBlockers(by, new Map(by.map((k) => [k, get(r.project, k)])), t.links, cleared)
    if (open.length) {
      log(now, 'queued', 'queued', `blockers at start: ${open.join(', ')}`)
      return (
        patch(now, {
          blocked: 1,
          blocked_by: JSON.stringify(by),
          ...said(because('blockers', { keys: open.join(', ') })),
          wait_until: null,
          waits: 0,
        }),
        false
      )
    }
    patch(now, {
      prompt: t.prompt,
      kind: t.kind,
      done: t.done,
      acceptance: t.acceptance,
      url: t.url,
      ticket_tracker: v.ticket.tracker,
      ticket_at: t.at,
      labels: t.labels,
      priority: t.priority,
      spec: t.spec,
      desc: t.desc,
      parent: t.parent,
      parent_title: t.parent_title,
      wait_until: null,
      waits: 0,
    })
    Object.assign(r, now)
    return true
  }
  // A human's enqueue of one ticket: proposed, a new run of its key (the earlier one's row in factory_runs), its facts
  // checked as any source's; ready, at once the human's go (J1–J5 asked as advice), else it waits with why till its
  // ticket changes (recheck). A key at the gate already (another source's): the human's go on it, its facts checked again.
  function put(
    project: ProjectId,
    key: string,
    v: TicketView,
    p: Params<'factory.enqueue'>,
    pick: AgentKind | null,
  ): FactoryItem {
    const old = get(project, key),
      mine: ItemPatch = {
        pick_agent: pick,
        pick_model: p.model?.trim() ?? null,
        lowered: p.acceptor ? 1 : 0,
      }
    const gated = !!old && !FP.test(key) && atGate(placeOf(old)) // an FP-<n> has no ticket: the gate's
    if (!gated) {
      if (old && !isOffLine(placeOf(old))) throw new Error(`${key} is already on the line (${placeOf(old)})`)
      if (old?.report)
        throw new Error(
          `${key} waits for you to see its acceptance by ${String(old.accepted_by).replace(/^role:/, '')}`,
        ) // its report is on the item alone
      if (old?.step && isOwn(old.step) && baseOf(old.step) === 'window')
        throw new Error(
          `${key} is still at its step ${nameOf(old.step)} after the merge: let it end, or run it again or skip it`,
        )
      const run = (old?.run ?? 0) + 1 // the earlier runs' log rows stay, under their run
      if (old) store.keepRun(old)
      toGate(project, key, v, run, 'human', null, null, {
        ...mine,
        ...(old?.class && { class: old.class, class_by: old.class_by }), // one class an item, across its runs
      })
    }
    const r = must(project, key)
    if (gated) patch(r, mine)
    const why = regate(r, v)
    if (why || gated)
      store.journalHuman(r, 'gate', titleOf(r.prompt), 'go', why && 'waits for its ticket', null, '', Date.now()) // the product's matter on it, if any, void
    if (why) {
      if (placeOf(r) === 'deferred') (transition(r, 'proposed', whyOf(r.why)), mods().status(project, key)) // its wait: recheck's
      return mods().view(must(project, key))
    }
    return toLine(r, because('by', { by: 'the human' }), { by: 'the human' })
  }
  // A tracker key's put under this host's hub's claim (hub-member.ts): f gets the fence its put calls with no await
  // between, which refuses it once the hub moved (another epoch) or, claimed with no hub, once one joined (its room
  // may lack the key). f done and the key on no line here (a read failed, an epic, a refusal), the claim is dropped,
  // unless another put of it is under way. The origin: the approved one (settings.approvedOrigin), a tracker scope
  // as the line's own calls'. ponytail: a drop lost (the hub cut off) holds the key till the next epoch; check held
  // claims against the rooms if that bites.
  const claiming = new Map<string, number>()
  async function claimed<T>(
    project: ProjectId,
    key: string,
    rid: string | undefined,
    f: (fence: () => void) => Promise<T> | T,
  ): Promise<T> {
    const proj = db.project(project),
      o = proj?.git && !FP.test(key) ? settings.approvedOrigin(proj) : null,
      origin = o && originKey(o)
    if (!origin) return f(() => {})
    const n = `${project}\n${key}`
    claiming.set(n, (claiming.get(n) ?? 0) + 1) // before the ask: a drop never frees a claim a put still awaits
    let e: number | null | undefined
    try {
      e = await cx.member.claim(origin, key, rid)
      const at = e
      return await f(() => {
        if (at === null ? cx.member.hubbed() : cx.member.epoch() !== at)
          throw new HostError('hub', `this host's hub moved to epoch ${cx.member.epoch()} meanwhile: ${key} is refused`)
      })
    } finally {
      const left = claiming.get(n)! - 1,
        r = get(project, key)
      if (left) claiming.set(n, left)
      else claiming.delete(n)
      if (!left && typeof e === 'number' && !(r && !isOffLine(placeOf(r))))
        void cx.member.drop(origin, key, e).catch(() => {})
    }
  }
  const readTicket = async (project: ProjectId, k: string) =>
    (await ticketOf(project, k))
    ?? Promise.reject(
      new Error(
        `${k} is no ticket of this repo's mapped tracker here (is the repo mapped, and in relay a duckdock client connected?)`,
      ),
    )
  // An epic, the human's enqueue or go: each open child, one by one, as if enqueued alone.
  async function split(
    project: ProjectId,
    v: TicketView,
    p: Params<'factory.enqueue'>,
    pick: AgentKind | null,
  ): Promise<Result<'factory.enqueue'>> {
    const key = v.ticket.key.toUpperCase(),
      open = (v.children ?? []).filter(ticketOpen),
      items: FactoryItem[] = [],
      skipped: { key: string; reason: string }[] = []
    if (!open.length) throw new Error(`${key} is an epic with no open tickets`)
    for (const x of open) {
      const k = x.key.toUpperCase()
      try {
        await claimed(project, k, undefined, async (fence) => {
          const c = await readTicket(project, k)
          if (c.children?.length) throw new Error(`${k} is an epic itself: enqueue it on its own`)
          fence()
          items.push(put(project, k, c, p, pick))
        })
      } catch (e) {
        skipped.push({ key: k, reason: (e as Error)?.message ?? String(e) })
      }
    }
    return { items, skipped }
  }
  // The human's go on a proposed ticket: queued (one with open blockers waits for them, checked again before it starts).
  // J1–J5 asked as advice.
  const toLine = (r: ItemRow, reason: FactoryWhy, w?: By) => {
    go(r, reason, {}, w)
    const by = keysOf(r.blocked_by)
    patch(r, said(r.blocked ? because('blockers', { keys: by.join(', ') }) : null))
    mods().advise(r)
    return mods().view(must(r.project, r.key))
  }
  // A ticket at the gate read again (protocol.ts FactoryFact): what it keeps of it as read; a fact failed: its reason
  // "not ready: <fact>: <what to fix>", logged and on its ticket's status once a change, else null.
  function regate(r: ItemRow, v: TicketView): string | null {
    let why: string | null = null,
      w: FactoryWhy | null = null
    try {
      const t = readOf(kindsOf(r.project), v)
      try {
        cycleOf(r.project, r.key, t.blockers)
      } catch (e) {
        throw Object.assign(e as Error, { fact: 'blockers' })
      }
      patch(r, {
        prompt: t.prompt,
        kind: t.kind,
        done: t.done,
        acceptance: t.acceptance,
        url: t.url,
        desc: t.desc,
        labels: t.labels,
        priority: t.priority,
        parent: t.parent,
        parent_title: t.parent_title,
        blocked_by: t.blockers.length ? JSON.stringify(t.blockers) : null,
        blocked: t.blockers.length ? 1 : 0,
      })
    } catch (e) {
      w = because('notReady', { fact: (e as { fact?: string }).fact ?? 'ticket', text: (e as Error).message })
      why = whyText(w)
    }
    patch(r, { seen_at: v.ticket.updatedAt })
    if (w && why !== r.reason) (log(r, placeOf(r), placeOf(r), why), patch(r, said(w)), mods().status(r.project, r.key))
    return why
  }
  // A ticket's new item at the gate, as its draft: regate reads the rest. Its rank: the row's it replaces (the human's
  // order outlives a run), else its ticket's (rankOf).
  const toGate = (
    project: ProjectId,
    key: string,
    v: TicketView,
    run: number,
    source: string,
    spawned: string | null,
    why: string | null,
    f: ItemPatch = {},
  ) => {
    const now = Date.now(),
      old = get(project, key)
    if (old?.view_dir) void mods().dropDir(project, old.view_dir) // the row replaced: its gate worktree with it
    raw.transaction(() => {
      store.putGate(project, key, draftOf(v), v.ticket.url, run, source, spawned, now, {
        rank: old?.rank ?? rankOf(v.ticket),
        ...f,
      })
      log({ project, key, run }, null, 'proposed', why)
    })()
    return must(project, key)
  }
  // A ticket in the intake status, never on the line: proposed (source tracker:<status>), its facts checked as any
  // source's; ready, the gate's (autopass), else it waits with why till its ticket changes.
  function intake(project: ProjectId, v: TicketView, status: string) {
    const r = toGate(project, v.ticket.key.toUpperCase(), v, 1, `tracker:${status}`, null, `tracker status ${status}`)
    if (!regate(r, v)) autopass(r)
  }
  // [factory.intake]: the mapped listing's tickets in its status, each new key read and taken in. A listing that
  // failed (or a tracker not mapped, not reachable): nothing. ponytail: the listing's scope and its 100 newest bound
  // what intake sees; a status query of its own if a repo's intake outgrows that.
  // The listing's keys in the intake status the line never had, as intakePoll takes them (factory.intake: the hub's,
  // which places them).
  async function intakeKeys(project: ProjectId, status: string) {
    const l = await listOf(project)
    if (!l || l.error || l.unset) return []
    return l.tickets
      .filter((x) => x.state.toLowerCase() === status.toLowerCase() && !get(project, x.key.toUpperCase()))
      .map((x) => x.key.toUpperCase())
  }
  async function intakePoll(project: ProjectId, status: string) {
    const l = await listOf(project)
    if (!l || l.error || l.unset) return
    for (const x of l.tickets) {
      if (cx.down) return
      const key = x.key.toUpperCase()
      if (x.state.toLowerCase() !== status.toLowerCase() || get(project, key)) continue // a key the line has had: the human's
      const v = await ticketOf(project, key).catch(() => null)
      // hubbed again: a hub joined while the ticket was read places it
      if (v && !get(project, key) && !cx.down && !cx.member.hubbed() && config(project)?.intake?.status === status)
        intake(project, v, status)
    }
  }
  // The line kept as the tracker has it (prPoll): an item not started (proposed, deferred, queued) read again each
  // poll, its ticket done or canceled there: dropped, done outside (its dependents' blocks() read it from the
  // tracker, cleared); open, a stale unreadable reason and its wait gone. A listing cannot say it: it holds open
  // tickets only. One in an unreadable wait: left to it; one queued again after it started (its worktree, chat, maybe
  // a PR): the human's (a parked item's acts), never dropped behind them.
  async function sync(r: ItemRow) {
    if (FP.test(r.key) || r.wait_until! > Date.now() || store.startedRun(r)) return
    const v = await ticketOf(r.project, r.key).catch(() => null),
      now = get(r.project, r.key)
    if (cx.down || !v || !now || now.run !== r.run || !notStarted(placeOf(now))) return
    if (blockerCleared(v.ticket))
      transition(now, 'dropped', because('outside', { how: v.ticket.category === 'done' ? 'done' : 'canceled' }))
    else if (whyOf(now.why)?.code === 'unreadable') patch(now, { ...said(null), wait_until: null, waits: 0 })
  }
  // A proposed ticket not ready (a fact, or the gate's clarify) whose ticket changed since the gate read it: its facts
  // again; ready now, to the line if the human's last verdict on it was go (an enqueue), else back to the gate. A
  // clarify returns only for an edit of its title or description (the line's own status comment moves updatedAt too).
  async function recheck(r: ItemRow) {
    const v = await ticketOf(r.project, r.key).catch(() => null),
      now = get(r.project, r.key)
    if (cx.down || !v || !now || now.run !== r.run || !unready(now, whyOf(now.why))) return
    if (v.ticket.updatedAt === now.seen_at) return
    if (!notReady(whyOf(now.why)) && descOf(v) === now.desc) return void patch(now, { seen_at: v.ticket.updatedAt })
    if (regate(now, v)) return
    const human = store.humanGate(now)
    if (human?.verdict === 'go') return void toLine(now, because('readyHuman', {}), { by: 'the human' }) // the human's go, waiting for the ticket
    log(now, placeOf(now), placeOf(now), 'ready: back to the gate')
    autopass(now)
  }

  // Lines only tell an FP-<n> apart by its text: one task proposed twice would run twice. A ticket's duplicate is by key.
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ')
  // A new item's blockers (protocol.ts factory.enqueue): ticket keys, each on the line or a ticket of the mapped tracker
  // (a tracker failure refuses: it cannot be told apart). The cycle is cycleOf's, after the awaits.
  async function blockersOf(project: ProjectId, key: string, v: string[] | undefined): Promise<string[]> {
    if (v === undefined) return []
    const ks = [...new Set(v.map((x) => x.toUpperCase()))]
    if (ks.includes(key)) throw new Error(`${key} cannot wait for itself`)
    for (const k of ks) {
      const b = get(project, k)
      if (b?.writes)
        throw new Error(`blocker ${k} is a batch of tracker writes: it never lands, so nothing can wait for it`)
      if (b) continue
      const t = await ticketOf(project, k).catch((e) =>
        Promise.reject(new Error(`blocker ${k}: ${(e as Error)?.message ?? e}`)),
      )
      if (!t) throw new Error(`blocker ${k} is neither on the line nor in the tracker`)
    }
    return ks
  }
  const cycleOf = (project: ProjectId, key: string, ks: string[]) =>
    cycleIn(key, ks, (k) => {
      const r = get(project, k)
      return r?.blocked ? keysOf(r.blocked_by) : []
    })
  const sameAs = (project: ProjectId, prompt: string, but = '') =>
    store.onLine(project).find((r) => r.key !== but && norm(r.prompt) === norm(prompt))

  // At the gate: go (the human's never capped), clarify (a note, it stays), defer, kill, research (a research item
  // first, queued: the human's go; this one deferred after it). kind: the human's, set with the verdict. revising: a
  // product's revision (reviseOf): a go of a dropped item, a kill of a queued one. conf: the decide model's p.
  async function gateBy(p: GateCall, by: string, revising = false, conf: number | null = null): Promise<FactoryItem> {
    if ((p.kind !== undefined || p.blockedBy !== undefined) && !FP.test(p.key.toUpperCase()))
      throw new Error(
        `${p.key}'s kind and blockers are its ticket's (its Kind line and blocked-by links): edit the ticket`,
      )
    if (p.blockedBy !== undefined && p.verdict !== 'go') throw new Error(`blockedBy goes with go, not ${p.verdict}`)
    const at = must(p.project, p.key.toUpperCase()),
      blockers = await blockersOf(at.project, at.key, p.blockedBy),
      r = still(cx, at)
    if (r.writes && (p.kind !== undefined || p.blockedBy !== undefined || p.verdict === 'research'))
      throw new Error(
        `${r.key} is a batch of tracker writes, applied on go and never run: no kind, blockers or research`,
      )
    if (p.rows !== undefined && (!r.writes || p.verdict !== 'go'))
      throw new Error('rows go with go on a batch of tracker writes')
    const note = p.note?.trim() || null,
      w = byOf(by, conf),
      agent = by !== 'the human',
      words = note && (agent ? gist(note) : note)
    // a defer's or kill's why: an agent's by, its gist; the human's own note as it is
    const byWhy = (code: 'deferred' | 'killed', withNote: 'deferredNote' | 'killedNote') =>
      agent
        ? words
          ? because(withNote, { by, note: words })
          : because(code, { by })
        : note
          ? because('other', { text: note })
          : because(code, { by: 'the human' })
    if (!atGate(placeOf(r)) && !(revising && placeOf(r) === (p.verdict === 'go' ? 'dropped' : 'queued')))
      throw new Error(`${r.key} is at ${placeOf(r)}; only a proposed or deferred item is at the gate`)
    if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
    if (p.class !== undefined) classIn(p.class)
    const kind = p.kind === undefined ? null : kindIn(kindsOf(r.project), p.kind)
    if (kind && (p.verdict === 'research' || p.verdict === 'kill'))
      throw new Error(`kind goes with go, clarify or defer, not ${p.verdict}`)
    if (p.verdict === 'go' && !revising && notReady(whyOf(r.why))) {
      // a fact failed: the ticket read again first
      const v = await ticketOf(r.project, r.key)
      if (!v) throw new Error(`${r.key} is no ticket of this repo's mapped tracker here`)
      if (v.children?.length && by === 'the human' && placeOf(must(r.project, r.key)) === placeOf(r)) {
        // an epic at the gate: its open tickets go on, it leaves
        const { items, skipped } = await split(r.project, v, { project: r.project, key: r.key }, null)
        if (!items.length) throw new Error(skipped.map((x) => `${x.key}: ${x.reason}`).join('; '))
        const now = must(r.project, r.key)
        if (atGate(placeOf(now)))
          transition(
            now,
            'dropped',
            skipped.length
              ? because('splitSkipped', {
                  keys: items.map((i) => i.key).join(', '),
                  skipped: skipped.map((x) => `${x.key} (${x.reason})`).join(', '),
                })
              : because('split', { keys: items.map((i) => i.key).join(', ') }),
            {},
            w,
          )
        return mods().view(must(r.project, r.key))
      }
      const why = placeOf(must(r.project, r.key)) === placeOf(r) ? regate(r, v) : `${r.key} moved meanwhile`
      if (why) throw new Error(why)
    }
    // moved during the reads above (another verdict, a stop): this verdict is refused, not dropped in silence
    if (p.verdict === 'go' && r.writes) await mods().goRows(r, p.rows)
    else still(cx, r)
    if (p.verdict === 'go') {
      cycleOf(r.project, r.key, blockers)
      const ruled = /^(product|decide):/.test(by) // go by product or decide: the week cap's, as a rule's
      go(
        r,
        words ? because(ruled ? 'goByNote' : 'byNote', { by, note: words }) : because(ruled ? 'goBy' : 'by', { by }),
        {
          ...kind, // the rules read it
          ...(blockers.length && {
            blocked_by: JSON.stringify(blockers),
            gate_by: JSON.stringify(blockers),
            blocked: 1,
          }),
        },
        w,
      )
    } else if (p.verdict === 'research') {
      // Its own criteria (criteriaOf reads the first list); the task, quoted, is context: its criteria are not this one's.
      const prompt =
        `Research: ${titleOf(r.prompt)}\n\nLook into the task quoted below before it is done: what doing it takes, not doing it.${note && !agent ? `\n\n${note}` : ''}\n\n`
        + '## Acceptance criteria\n- the questions the task leaves open are named and each answered, or marked as unknown with what would answer it\n'
        + '- the options for doing it are compared, each with its cost and its risk\n- one option is recommended, with why\n\n'
        + `## The task\n\n${r.prompt
          .split('\n')
          .map((l: string) => `> ${l}`)
          .join('\n')}`
      const same = sameAs(r.project, prompt)
      if (same) throw new Error(`the same task is ${same.key} (${placeOf(same)})`)
      raw.transaction(() => {
        const key = fpKey(r.project),
          now = Date.now()
        store.putResearch(r.project, key, prompt, r.key, now)
        ruled(must(r.project, key))
        log({ project: r.project, key, run: 1 }, null, 'queued', `research for ${r.key}${agent ? ` by ${by}` : ''}`, w)
        const after = because('after', { key })
        if (placeOf(r) === 'proposed') transition(r, 'deferred', after, {}, w)
        else (log(r, placeOf(r), placeOf(r), said(after).reason, w), patch(r, said(after)))
      })()
      setTimeout(mods().tick)
    } else if (p.verdict === 'defer') transition(r, 'deferred', byWhy('deferred', 'deferredNote'), {}, w)
    else if (p.verdict === 'kill') transition(r, 'dropped', byWhy('killed', 'killedNote'), {}, w)
    else {
      // clarify
      if (placeOf(r) !== 'proposed') throw new Error(`${r.key} is deferred; go it first`)
      if (!note) throw new Error('clarify needs a note: what to clarify')
      const what = agent ? because('clarifyBy', { by, note: gist(note) }) : because('clarify', { note })
      log(r, placeOf(r), placeOf(r), said(what).reason, w)
      patch(r, said(what))
      mods().status(r.project, r.key)
    }
    if (kind) patch(r, kind) // queued or at the gate still: before any start (tick runs after this call)
    if (p.class !== undefined) setClass(r, p.class, 'human')
    return mods().view(must(r.project, r.key))
  }
  // The human's verdict at the gate (gateBy), journaled.
  async function human(r: ItemRow, { do: verdict, ...a }: Extract<FactoryAct, { do: GateVerdict }>) {
    const i = await gateBy({ ...a, project: r.project, key: r.key, verdict }, 'the human')
    const now = must(i.project, i.key)
    store.journalHuman(now, 'gate', titleOf(i.prompt), verdict, a.note?.trim() || null, null, '', Date.now())
  }
  return {
    api: {
      async enqueue(p: Params<'factory.enqueue'>): Promise<Result<'factory.enqueue'>> {
        const proj = db.project(p.project)
        if (!proj) throw new Error(`no project ${p.project}`)
        if (!proj.git) throw new Error(`project ${proj.name} is not a git repo`)
        if (!config(proj.id))
          throw new Error(`project ${proj.name} has no factory settings ([factory] in its settings)`)
        const builderAgent = () => {
          const c = config(proj.id),
            b = linePick(c, null, { bounds: settings.spawnOf(proj.id), on: settings.agentOn })
          if (!b) throw new HostError('refused', whyText(noBuilder(c, null)))
          return b.agent
        }
        const pick = p.agent ?? (p.model !== undefined ? builderAgent() : null) // the human's builder: over the kind's and the router's
        const key = p.key.toUpperCase(),
          before = p.before === null ? null : p.before?.toUpperCase()
        const queue = () => queueOf(store.queuedRanks(proj.id), (x) => x.created_at)
        // before: a queued key of this project, checked first (nothing enqueued on a wrong one)
        if (before && !queue().some((x) => x.key === before)) throw new Error(`${before} is not queued in this project`)
        const out = await claimed(proj.id, key, p.hub !== undefined ? p.rid : undefined, async (fence) => {
          const v = await readTicket(proj.id, key)
          return v.children?.length
            ? split(proj.id, v, p, pick)
            : (fence(), { items: [put(proj.id, key, v, p, pick)], skipped: [] })
        })
        if (before === undefined) return out
        // each one that went to the queue, in order, before it, or last (one transaction a move, as the act rank's);
        // before checked again here, no await between (read and split awaited): gone from the queue, last, said so.
        // One at the gate or on its blockers has no place in the queue: said so too.
        const notes: PlaceNote[] = []
        for (const i of out.items) {
          const r = must(proj.id, i.key)
          if (!rankable(r)) {
            notes.push({ key: r.key, why: r.blocked ? 'blocked' : 'gate' })
            continue
          }
          if (r.key === before) continue
          const q = queue(),
            here = before === null || q.some((x) => x.key === before)
          if (!here && before) notes.push({ key: r.key, why: 'gone', before })
          const ranks = rerank(q, r.key, here ? before : null)
          if (ranks) raw.transaction(() => ranks.forEach((x) => store.setRank(proj.id, x.key, x.rank)))()
        }
        return {
          ...out,
          items: out.items.map((i) => mods().view(must(proj.id, i.key))),
          ...(notes.length && { notes }),
        }
      },
      async line(p: Params<'factory.line'>): Promise<FactoryLineView> {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        const v = lineView(settings.get({ project: p.project })),
          errors = v.errors.map((e) => settings.errorText(p.project, e)),
          c = config(p.project),
          view = { ...v, errors },
          went = (r: ItemRow) => wentSo(r, c ?? DEFAULTS, (round, seat) => cx.verdictOf(r, round, seat))
        if (!p.key) {
          const on = store.listItems(p.project).filter((r) => !r.race && !isEnd(placeOf(r))) // as factory.list has them
          return {
            ...view,
            ways: waysView(
              on.map((r) => ({ r, line: cx.stepsIn(r), went: went(r) })),
              c ?? DEFAULTS,
            ),
          }
        }
        if (!v.steps.length || !c) return view // no line: no way on it
        const key = p.key.toUpperCase(),
          old = get(p.project, key),
          on = old && !isEnd(placeOf(old)) ? old : null,
          // one that ended comes as any other ticket, with its class (put: one class an item)
          r = on ?? {
            ...ticketReads(await readTicket(p.project, key), kindsOf(p.project), c),
            ...(old?.class && { class: old.class, class_by: old.class_by }),
          },
          cap = { paused: paused(p.project), weekSpent: () => mods().weekSpent(p.project) }
        // a run under way has the line it started with
        return {
          ...view,
          item: pathView(
            key,
            r,
            !!on,
            c,
            cap,
            cx.stepsIn({ project: p.project, line: on?.line ?? null }),
            on ? went(on) : undefined,
          ),
        }
      },
      // The readiness card (protocol.ts factory.ready): each row's facts as readOf and put check them, from the ticket now.
      // E1 and E8 are facts too: an unread ticket is a row with them alone; no [factory]: the line shows the defaults.
      async ready(p: Params<'factory.ready'>): Promise<FactoryReady> {
        const proj = db.project(p.project)
        if (!proj) throw new Error(`no project ${p.project}`)
        const conf = proj.git ? config(proj.id) : null,
          c = conf ?? ({ ...DEFAULTS } as NonNullable<typeof conf>)
        const no = !proj.git
          ? `project ${proj.name} is not a git repo`
          : !conf
            ? `project ${proj.name} has no factory settings ([factory] in its settings)`
            : ''
        const read = (k: string) =>
          readTicket(proj.id, k).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
        const unread = (k: string, e: Error): FactoryReadyRow => ({
          key: k,
          title: '',
          url: '',
          kind: null,
          brief: '',
          blocks: [],
          ready: false,
          facts: [
            { id: 'tracker', ok: false, detail: e.message },
            { id: 'factory', ok: !no, detail: no },
          ],
        })
        const key = p.key.toUpperCase(),
          v = await read(key),
          ks = kindsOf(proj.id, c),
          kinds = Object.keys(ks)
        const rowOf = (t: TicketView | Error, k: string): FactoryReadyRow => {
          if (t instanceof Error) return unread(k, t)
          const old = get(proj.id, k),
            r = readyRowOf(t, kinds, onLineOf(old), no) // at the gate: the human's go is to the line
          const kind = r.kind && kinds.includes(r.kind) ? r.kind : 'code',
            b = mods().blocksOf({
              project: proj.id,
              key: k,
              kind,
              done: ks[kind]!.done,
              prompt: r.brief,
              parent: t.parent?.toUpperCase() ?? null,
              parent_title: (t.parent && t.parentTitle) || null,
            })
          return {
            ...r,
            blocks: READY_BLOCKS.map((id) => ({ id, text: b[id].trim().replace(/^-{3}\s*|\s*-{3}$/g, '') })).filter(
              (x) => x.text,
            ),
          }
        }
        const kids = v instanceof Error ? [] : (v.children ?? []),
          open = kids.filter(ticketOpen)
        const rows = kids.length
          ? await Promise.all(open.map(async (x) => rowOf(await read(x.key.toUpperCase()), x.key.toUpperCase())))
          : [rowOf(v, key)]
        const kind = rows.find((r) => r.kind && kinds.includes(r.kind))?.kind ?? 'code',
          b = mods().builderOf({ project: proj.id, kind, class: get(proj.id, key)?.class ?? null }, c) ?? {
            agent: 'claude' as const,
            why: undefined,
          }
        const queued = store.queuedCount(proj.id)
        // The decide model's latest answer on the key's run at the gate, each question's (null: none asked yet); shadow
        // while its question is not admitted (no decide model: every one).
        const dc = mods().decideOf(proj.id),
          run = get(proj.id, key)?.run
        const judgments = FACTORY_JUDGMENTS.map((id) => {
          const d = run == null ? null : store.gateAnswer(proj.id, key, run, id)
          return {
            id,
            answer: d?.verdict ?? null,
            reason: d ? `p ${(d.p as number).toFixed(2)}` : null,
            shadow: !dc || !mods().admitted(proj.id, id, dc),
          }
        })
        return {
          key,
          title: v instanceof Error ? '' : v.ticket.title,
          epic: kids.length > 0,
          rows,
          judgments,
          line: {
            agent: b.agent,
            model: b.model ?? null,
            route: !!b.why,
            reviewers: reviewerPool(c, b.agent),
            maxTurns: c.maxTurns,
            maxUsd: c.maxUsd,
            wip: c.wip,
            queued,
            gate: c.product && c.product.gate !== false ? c.product.role : null,
            halted: halted(proj.id),
            protected: c.protected ?? FACTORY_PROTECTED,
          },
        }
      },
      // A builder's task for the gate: only its item's own chat in a live place (isLive), at most [factory] proposals a run (counted
      // from the log). The text is untrusted: stored to be read, never acted on before a go. Then the owner's rules (autopass).
      propose(p: Params<'factory.propose'>): Result<'factory.propose'> {
        const from = mods().byChat(sessions.caller(p.token))
        if (!from) throw new Error('factory_propose: this chat builds no item now')
        const by = `from ${from.key} run ${from.run}`
        const max = config(from.project)?.proposals ?? 3 // [factory] proposals unset
        if (store.proposals(from.project, by) >= max) {
          throw new Error(
            max
              ? `factory_propose: this run has proposed ${max} tasks already ([factory] proposals = ${max})`
              : 'factory_propose: [factory] proposals = 0 in this project: no proposals',
          )
        }
        const kind = kindIn(kindsOf(from.project), p.kind ?? 'code', 'factory_propose: kind')
        const prompt = `${p.title.trim()}\n\n${p.prompt.trim()}`,
          same = sameAs(from.project, prompt)
        if (same) throw new Error(`factory_propose: the same task is ${same.key} (${placeOf(same)})`)
        // one write: the run's count of proposals (the log row) never misses an item
        const key = raw.transaction(() => putFp(from, prompt, kind.kind, kind.done, by))()
        autopass(must(from.project, key))
        return { key }
      },
      // A dispatcher chat's ticket for the gate (protocol.ts factory.submit): proposed as a builder's proposal is, under
      // the ticket's own key, read as enqueue reads it; then the owner's rules (autopass). Never queued here by the agent's word.
      // ponytail: a key the line has had is refused, not run again (enqueue's factory_runs move); the human enqueues it.
      async submit(p: Params<'factory.submit'>): Promise<Result<'factory.submit'>> {
        const s = db.get(sessions.chatCaller(p.token))!
        const project = s.workspace.projectId,
          proj = db.project(project)!
        if (!proj.git) throw new Error(`factory_enqueue: project ${proj.name} is not a git repo`)
        if (!config(project))
          throw new Error(`factory_enqueue: project ${proj.name} has no factory settings ([factory] in its settings)`)
        const key = p.key.toUpperCase()
        await claimed(project, key, undefined, async (fence) => {
          const v = await ticketOf(project, key)
          if (!v) throw new Error(`factory_enqueue: ${key} is no ticket of this repo's tracker`)
          if (v.children?.length) throw new Error(`factory_enqueue: ${key} is an epic: the human enqueues it`)
          const old = get(project, key)
          if (old)
            throw new Error(
              `factory_enqueue: ${key} has been on the line (${placeOf(old)}); the human enqueues it again`,
            )
          fence()
          const r = toGate(project, key, v, 1, 'chat', `chat ${s.title}`, `from chat ${s.title}`)
          if (!regate(r, v)) autopass(r)
        })
        const now = must(project, key)
        return {
          key,
          at: placeOf(now),
          reason: now.reason ?? null,
          ...(notReady(whyOf(now.why)) && { notReady: true as const }),
        }
      },
      async intake(p: Params<'factory.intake'>): Promise<Result<'factory.intake'>> {
        const st = config(p.project)?.intake?.status
        return { keys: st ? await intakeKeys(p.project, st) : [] }
      },
      // The hub's move takes a key off this line before it starts: dropped, why moved (again: as it is). Its start or a
      // judgment running now (serial): busy, the hub asks again; started: refused for good.
      release(p: Params<'factory.release'>): FactoryItem {
        const r = must(p.project, p.key.toUpperCase())
        if (placeOf(r) === 'dropped' && whyOf(r.why)?.code === 'moved') return mods().view(r)
        if (!notStarted(placeOf(r)) || store.startedRun(r))
          throw new HostError(
            'started',
            `${r.key} is at ${placeOf(r)}${store.startedRun(r) ? ', started' : ''}: only one not started moves`,
          )
        if (mods().serving(r)) throw new HostError('busy', `${r.key} is starting: asked again`)
        transition(r, 'dropped', because('moved', { to: p.to }))
        mods().status(r.project, r.key)
        return mods().view(must(r.project, r.key))
      },
      // This host was removed from duckdock, its hub freed its keys: each not started leaves this line too.
      letGo(to: string) {
        for (const p of db.projects())
          if (p.git && settings.approvedOrigin(p))
            for (const r of store.itemsIn(p.id))
              if (notStarted(placeOf(r)) && !FP.test(r.key) && !store.startedRun(r) && !mods().serving(r)) {
                transition(r, 'dropped', because('moved', { to }))
                mods().status(r.project, r.key)
              }
      },
    },
    acts: {
      class: (r, a) => setClass(r, classIn(a.class), 'human'),
      go: human,
      kill: human,
      defer: human,
      clarify: human,
      research: human,
    } satisfies Partial<Effects>,
    fresh,
    file,
    raise,
    raiseClass,
    startRules,
    fixClass,
    gateBy,
    sameAs,
    cycleOf,
    intakePoll,
    recheck,
    sync,
    fpKey,
    splitPlan,
    subtasksWhy,
  }
}
