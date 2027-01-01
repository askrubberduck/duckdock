// What goes on the line: enqueue, intake, proposals and the gate's verdicts, a ticket's facts read again, and an
// item's class.
import {
  type AgentKind,
  type ChangeSize,
  type HelperId,
  SIZE_CLASS,
  because,
  HostError,
  isKind,
  whyText,
  FACTORY_CLASS,
  type FactoryClassBy,
  type FactoryItem,
  type FactoryWhy,
  type FactoryAct,
  type GateVerdict,
  type Params,
  type Result,
  linePick,
  noBuilder,
  type PlaceNote,
  rerank,
  type ProjectId,
  originKey,
  rankable,
  titleOf,
  placeOf,
  notStarted,
  isOffLine,
  atGate,
  baseOf,
  isOwn,
  nameOf,
  HUMAN_BY,
} from '../../protocol.ts'
import { blockerCleared, draftOf, ticketOpen, rankOf, type TicketView } from '../../trackers/tickets.ts'
import { still, type Effects } from './acts.ts'
import type { Ctx, Deps } from './factory.ts'
import type { TicketWait } from './policy/foreman.ts'
import { raisedTo } from './policy/line.ts'
import { openBlockers } from './policy/merge.ts'
import { classIn, cycleIn, kindIn, notReady, readOf, ticketCols, unready, unreadUntil, FP } from './policy/policy.ts'
import { keysOf, said, whyOf, type By, type ItemPatch, type ItemRow } from './store/store.ts'

type Read = TicketView & { desc: string; wait?: TicketWait | null } // as specTicket reads it
export type BotTask = {
  bot: HelperId
  name: string
  project: ProjectId
  title: string
  prompt: string
  criteria: string[]
  size: ChangeSize
}
// The human's verdict at the gate with its fields.
type GateCall = { project: ProjectId; key: string; verdict: GateVerdict } & Omit<
  Extract<FactoryAct, { do: 'go' }>,
  'do'
>

export function createGate(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    current,
    config,
    db,
    fileTicket,
    get,
    halted,
    kindsOf,
    listOf,
    log,
    logHere,
    transition,
    must,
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
    patch(r, { class: cls, class_by: by })
    if (by !== 'default') logHere(r, `class ${cls} (${by})`) // the default's: no news
  }
  // An item with no class gets the default one.
  const fixClass = (r: ItemRow) => {
    if (must(r.project, r.key).class == null) setClass(r, FACTORY_CLASS, 'default')
  }
  // A branch touching a protected path: at least FACTORY_PROTECTED_CLASS, the human's class kept.
  const raiseClass = (r: ItemRow) => {
    const up = raisedTo(must(r.project, r.key))
    if (up) setClass(r, up, 'protected')
  }
  // A run put off after it began: a new builder goes on with its branch, and reads the ticket as it is now.
  const afresh = (r: ItemRow) => {
    const was = bindings.of(r, 'builder')?.session
    if (!was || !store.startedRun(r)) return
    bindings.unbind(r)
    queueMicrotask(() => void sessions.archive({ session: was }).catch(() => {}))
  }
  // The gate's go: queued, its ticket owed first if it is still FP-<n>.
  const go = (r: ItemRow, reason: FactoryWhy, f: ItemPatch = {}, w?: By) =>
    raw.transaction(
      () =>
        transition(r, 'queued', reason, { ...f, file: FP.test(r.key) && !store.startedRun(r) ? 1 : 0 }, w)
        && (fixClass(r), afresh(r), setTimeout(mods().tick), true),
    )()
  // A ticket that does not start, and why: off to deferred, or to the human with a question (proposed).
  const putOff = (r: ItemRow, why: FactoryWhy, to: 'deferred' | 'proposed' = 'deferred') => {
    if (placeOf(r) !== to) transition(r, to, why)
    else if (whyText(why) === r.reason) return
    else (logHere(r, why), patch(r, said(why)))
    mods().status(r.project, r.key)
  }
  // The human let this run go: no reading of its ticket puts it off again.
  const letGo = (r: ItemRow) => store.humanGate(r)?.verdict === 'go'
  // A ticket read: to work at once. A fact failed, or the foreman put it off: deferred with why. A question of the
  // product: the human's. Nothing else of it asks them.
  const admit = (r: ItemRow, v: Read, reason: FactoryWhy, w?: By) => {
    if (regate(r, v)) return
    if (!v.wait || letGo(r)) return void toLine(r, reason, w)
    putOff(
      r,
      because(v.wait.to === 'ask' ? 'asks' : 'aside', { text: v.wait.text }),
      v.wait.to === 'ask' ? 'proposed' : 'deferred',
    )
    if (v.wait.to === 'ask') mods().asks(r, v.wait)
  }
  // A proposal let go: its ticket in the repo's mapped tracker (relates to its source's, a ticket's key), and the item
  // goes on under its key, its log rows along (one transaction); none, a failure (a log
  // note): as FP-<n>. file = 2 while the create is out: found so here (serial: never this hostd's own call), a restart
  // cut it short, and it is not made again blind: it goes on as FP-<n>, the human told to look for a duplicate. Under
  // its ticket's key file still holds it from its start, till the hub's claim on that key (fileClaim).
  const file = (r: ItemRow) =>
    mods().serial(r, async () => {
      const c = config(r.project)
      if (!c || halted(r.project)) return
      if (!FP.test(r.key)) return fileClaim(r)
      if (must(r.project, r.key).file === 2) {
        if (r.writes) return (transition(r, 'dropped', because('writesCut', {}), { file: 0 }), setTimeout(mods().tick))
        const cut = because('interrupted', {})
        logHere(r, cut)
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
      if (out?.error) logHere(now, `tracker: ${out.error}`)
      const key = out?.created[0]?.key?.toUpperCase()
      if (key && !get(r.project, key)) {
        raw.transaction(() => {
          store.rename(r, key)
          log({ ...now, key }, 'queued', 'queued', `ticket for ${r.key}`)
        })()
      } else patch(now, { file: 0 })
      setTimeout(mods().tick)
    })
  // A filed ticket's claim, then its start. The hub away, or not deciding yet: it waits with why, asked again each tick.
  // Refused (another host has it): serial parks it.
  const fileClaim = async (r: ItemRow) => {
    try {
      await claimed(r.project, r.key, undefined, (fence) => {
        fence()
        const now = current(r)
        if (now) patch(now, { file: 0, ...(whyOf(now.why)?.code === 'other' && said(null)) })
      })
    } catch (e) {
      const now = current(r)
      if (!isKind(e, 'hub')) throw e
      const why = because('other', { text: (e as Error).message })
      // a blocked one's reason stays its blockers'
      if (now && !now.blocked && whyText(why) !== now.reason) (logHere(now, why), patch(now, said(why)))
      return
    }
    setTimeout(mods().tick)
  }
  // A line chat's new task, FP-<n> (from: its item; by: the log's source note), an idea that asks nothing (deferred) or
  // one that waits for the human's go (proposed); within the caller's transaction.
  const putFp = (
    from: Pick<ItemRow, 'project' | 'key'>,
    prompt: string,
    kind: string,
    done: string,
    by: string,
    at: 'deferred' | 'proposed' = 'deferred',
  ) => {
    const key = fpKey(from.project)
    store.putProposal(from.project, key, prompt, from.key, kind, done, at, Date.now())
    log({ project: from.project, key, run: 1 }, null, at, by)
    return key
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
  // to 15), holding no place. Edited since it was put on the line: read as any ticket (admit). A blocker not cleared now
  // (a new link, one reopened): it waits for it (blocks). true: it starts.
  async function fresh(r: ItemRow) {
    let t: ReturnType<typeof readOf> | null = null,
      v: Awaited<ReturnType<Ctx['specTicket']>> = null,
      unread: string | null = null
    try {
      v = await mods().specTicket(r.project, r.key, true)
      if (!v) unread = "not in the repo's mapped tracker here"
      else
        try {
          t = readOf(kindsOf(r.project), v)
        } catch {} // admit says why
    } catch (e) {
      unread = settings.redact(String((e as Error)?.message ?? e)).slice(0, 200)
    }
    const now = current(r)
    if (!now || halted(r.project)) return false
    if (unread !== null) {
      const why = because('unreadable', { text: unread })
      if (whyText(why) !== now.reason) log(now, 'queued', 'queued', why)
      return (
        patch(now, { ...said(why), wait_until: unreadUntil(now.waits, Date.now()), waits: (now.waits ?? 0) + 1 }), false
      )
    }
    if (!t || !v || (v.wait && !letGo(now))) return (admit(now, v!, because('ready', {})), false)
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
      return (putOff(now, because('notReady', { fact: 'blockers', text: (e as Error).message })), false)
    } // made later, through the tickets' links
    const open = openBlockers(by, new Map(by.map((k) => [k, get(r.project, k)])), t.links, cleared)
    if (open.length) {
      log(now, 'queued', 'queued', `blockers at start: ${open.join(', ')}`)
      return (
        patch(now, {
          blocked: 1,
          blocked_by: JSON.stringify(by),
          ...said(because('blockers', { keys: open.join(', '), off: '' })),
          wait_until: null,
          waits: 0,
        }),
        false
      )
    }
    patch(now, {
      ...ticketCols(t),
      ticket_tracker: v.ticket.tracker,
      ticket_at: t.at,
      spec: t.spec,
      wait_until: null,
      waits: 0,
    })
    Object.assign(r, now)
    return true
  }
  // A key on the line already is no enqueue's: refused before the foreman writes for its text, and again at put.
  const free = (project: ProjectId, key: string) => {
    const old = get(project, key)
    if (old && !isOffLine(placeOf(old)) && (FP.test(key) || !atGate(placeOf(old))))
      throw new Error(`${key} is already on the line (${placeOf(old)})`)
  }
  // An enqueue of one ticket, the human's or their hub's: a new run of its key (the earlier one's row in factory_runs),
  // read as any source's. One put off already: the human's go on it, whatever put it off but a fact that stands. The
  // hub places the intake too, so its word is no go of the human's.
  function put(
    project: ProjectId,
    key: string,
    v: Read,
    p: Params<'factory.enqueue'>,
    pick: AgentKind | null,
  ): FactoryItem {
    const old = get(project, key),
      mine: ItemPatch = {
        pick_agent: pick,
        pick_model: p.model?.trim() ?? null,
      }
    const gated = !!old && !FP.test(key) && atGate(placeOf(old)) // an FP-<n> has no ticket: the gate's
    if (!gated) {
      free(project, key)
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
    const r = must(project, key),
      w = { by: HUMAN_BY }
    if (gated) patch(r, mine)
    if (p.hub !== undefined) admit(r, v, because('ready', {}))
    else if (!gated) admit(r, v, because('by', w), w)
    else if (!regate(r, v)) toLine(r, because('by', w), w)
    if (p.hub === undefined && !atGate(placeOf(r)))
      store.journalHuman(r, 'gate', titleOf(r.prompt), 'go', null, null, '', Date.now())
    return mods().view(must(project, key))
  }
  // A tracker key's put under this host's hub's claim (hub/member.ts): f gets the fence its put calls with no await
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
  const readTicket = async (project: ProjectId, k: string, fill: boolean | 'force' = false) =>
    (await mods().specTicket(project, k, fill))
    ?? Promise.reject(
      new Error(
        `${k} is no ticket of this repo's mapped tracker here (is the repo mapped, and in relay a duckdock client connected?)`,
      ),
    )
  // One put off already: the human lets it go, its kind too.
  const readFree = async (project: ProjectId, k: string) => {
    free(project, k)
    const old = get(project, k)
    return readTicket(project, k, old && atGate(placeOf(old)) ? 'force' : true)
  }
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
    // read four at once: the foreman may write for each, and the human waits
    const reads: ReturnType<typeof readFree>[] = []
    for (const [n, x] of open.entries()) {
      if (n === reads.length)
        for (const y of open.slice(n, n + 4)) {
          const read = readFree(project, y.key.toUpperCase())
          read.catch(() => {}) // told below
          reads.push(read)
        }
      const k = x.key.toUpperCase()
      try {
        await claimed(project, k, undefined, async (fence) => {
          const c = await reads[n]!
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
  // A go on a ticket: queued (one with open blockers waits for them, checked again before it starts).
  const toLine = (r: ItemRow, reason: FactoryWhy, w?: By) => {
    go(r, reason, {}, w)
    const by = keysOf(r.blocked_by)
    patch(r, said(r.blocked ? because('blockers', { keys: by.join(', '), off: '' }) : null))
    return mods().view(must(r.project, r.key))
  }
  // A ticket before its start read again (protocol.ts FactoryFact): what it keeps of it as read; a fact failed: put off
  // with "not ready: <fact>: <what to fix>", which is its answer, else null.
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
        ...ticketCols(t),
        blocked_by: t.blockers.length ? JSON.stringify(t.blockers) : null,
        blocked: t.blockers.length ? 1 : 0,
      })
      if (store.startedRun(r)) patch(r, { spec: t.spec, ticket_at: t.at }) // its start reads it no more (fresh)
    } catch (e) {
      w = because('notReady', { fact: (e as { fact?: string }).fact ?? 'ticket', text: (e as Error).message })
      why = whyText(w)
    }
    patch(r, { seen_at: v.ticket.updatedAt })
    if (w) putOff(r, w)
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
    raw.transaction(() => {
      store.putGate(project, key, draftOf(v), v.ticket.url, run, source, spawned, now, {
        rank: old?.rank ?? rankOf(v.ticket),
        ...f,
      })
      log({ project, key, run }, null, 'proposed', why)
    })()
    return must(project, key)
  }
  // A ticket in the intake status, never on the line: read as any source's (source tracker:<status>).
  const intake = (project: ProjectId, v: Read, status: string) =>
    admit(
      toGate(project, v.ticket.key.toUpperCase(), v, 1, `tracker:${status}`, null, `tracker status ${status}`),
      v,
      because('ready', {}),
    )
  // [factory.intake]: the mapped listing's tickets in its status that the line never had (a key it has had: the
  // human's), which the hub places (factory.intake), or intakePoll with none. Each has an assignee: in a public
  // repository anyone opens an issue, and the next step is an agent at work on its text. A listing that failed (or a
  // tracker not mapped, not reachable): nothing. ponytail: the listing's scope and its 100 newest bound what intake
  // sees; a status query of its own if a repo's intake outgrows that.
  async function intakeKeys(project: ProjectId, status: string) {
    const l = await listOf(project)
    if (!l || l.error || l.unset) return []
    return l.tickets
      .filter((x) => x.assignee && x.state.toLowerCase() === status.toLowerCase())
      .map((x) => x.key.toUpperCase())
      .filter((k) => !get(project, k))
  }
  async function intakePoll(project: ProjectId, status: string) {
    for (const key of await intakeKeys(project, status)) {
      if (cx.down) return
      if (get(project, key)) continue
      const v = await mods()
        .specTicket(project, key, true)
        .catch(() => null)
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
  async function sync(r: ItemRow, read: typeof ticketOf) {
    if (FP.test(r.key) || r.wait_until! > Date.now() || (store.startedRun(r) && !atGate(placeOf(r)))) return
    const v = await read(r.project, r.key).catch(() => null),
      now = current(r)
    if (!v || !now) return
    if (blockerCleared(v.ticket))
      transition(now, 'dropped', because('outside', { how: v.ticket.category === 'done' ? 'done' : 'canceled' }))
    else if (whyOf(now.why)?.code === 'unreadable') patch(now, { ...said(null), wait_until: null, waits: 0 })
  }
  // A ticket that does not start (unready) and changed since it was read: read as new. One put off for its text only for
  // an edit of its title or description (the line's own status comment moves updatedAt too).
  async function recheck(r: ItemRow) {
    // the raw ticket first: one that has not changed costs no foreman
    const raw = await ticketOf(r.project, r.key).catch(() => null)
    if (!raw || raw.ticket.updatedAt === r.seen_at) return
    const v = await mods()
        .specTicket(r.project, r.key, true)
        .catch(() => null),
      now = current(r)
    if (!v || !now || !unready(now, whyOf(now.why))) return
    if (v.ticket.updatedAt === now.seen_at) return
    if (!notReady(whyOf(now.why)) && v.desc === now.desc) return void patch(now, { seen_at: v.ticket.updatedAt })
    admit(now, v, because('ready', {}))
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

  // A task that the human read whole and said yes to (by: a repeated cause's, the foreman's; from: a task that it rests
  // on): its key, queued; within the caller's transaction.
  const putMade = (project: ProjectId, from: string, prompt: string, by: string) => {
    const same = sameAs(project, prompt)
    if (same) throw new Error(`the same task is ${same.key} (${placeOf(same)})`)
    const key = putFp({ project, key: from }, prompt, 'code', 'commits', by),
      w = { by: HUMAN_BY }
    go(must(project, key), because('by', w), {}, w)
    store.journalHuman(must(project, key), 'gate', titleOf(prompt), 'go', null, null, '', Date.now())
    return key
  }
  // A bot's task (helper.agent_build), which it may put on the line by the human's word: a small or a usual one is
  // queued, a big one waits at the gate for the human. Its spec is whole: the line writes no criteria for it.
  function putBot(p: BotTask) {
    const prompt = [
      ...[p.title.trim(), p.prompt.trim()],
      `## Acceptance criteria\n${p.criteria.map((x) => `- ${x.trim().replace(/\s+/g, ' ')}`).join('\n')}`,
    ].join('\n\n')
    const same = sameAs(p.project, prompt)
    if (same) throw new HostError('refused', `the same task is ${same.key} (${placeOf(same)})`)
    return raw.transaction(() => {
      const key = putFp({ project: p.project, key: '' }, prompt, 'code', 'commits', `from ${p.name}`, 'proposed'),
        r = must(p.project, key),
        w = { by: p.name }
      patch(r, { bot: p.bot, source: 'bot', spawned_from: null, class: SIZE_CLASS[p.size], class_by: 'default' })
      if (p.size !== 'big') go(r, because('by', w), {}, w)
      return { key, at: placeOf(must(p.project, key)) }
    })()
  }
  // At the gate: go (the human's never capped), clarify (a note, it stays), defer, kill, research (a research item
  // first, queued: the human's go; this one deferred after it). kind: set with the verdict.
  async function gate(p: GateCall): Promise<FactoryItem> {
    if ((p.kind !== undefined || p.blockedBy !== undefined) && !FP.test(p.key.toUpperCase()))
      throw new Error(`${p.key}'s kind and blockers are its ticket's (its text and blocked-by links): edit the ticket`)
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
      w = { by: HUMAN_BY }
    const byWhy = (code: 'deferred' | 'killed') => (note ? because('other', { text: note }) : because(code, w))
    if (!atGate(placeOf(r)))
      throw new Error(`${r.key} is at ${placeOf(r)}; only a proposed or deferred item is at the gate`)
    if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
    if (p.class !== undefined) classIn(p.class)
    const kind = p.kind === undefined ? null : kindIn(kindsOf(r.project), p.kind)
    if (kind && (p.verdict === 'research' || p.verdict === 'kill'))
      throw new Error(`kind goes with go, clarify or defer, not ${p.verdict}`)
    if (p.verdict === 'go' && (notReady(whyOf(r.why)) || (store.startedRun(r) && !FP.test(r.key)))) {
      // a fact failed, or its run began: the ticket read again first, and a kind that the project lacks is no bar to the human's word
      const v = await mods().specTicket(r.project, r.key, 'force')
      if (!v) throw new Error(`${r.key} is no ticket of this repo's mapped tracker here`)
      if (v.children?.length && current(r)) {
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
      const why = current(r) ? regate(r, v) : `${r.key} moved meanwhile`
      if (why) throw new Error(why)
    }
    // moved during the reads above (another verdict, a stop): this verdict is refused, not dropped in silence
    if (p.verdict === 'go' && r.writes) await mods().goRows(r, p.rows)
    else still(cx, r)
    // as one: a go without its class or its place would start as another task
    raw.transaction(() => {
      if (p.verdict === 'go') {
        cycleOf(r.project, r.key, blockers)
        go(
          r,
          note ? because('byNote', { ...w, note }) : because('by', w),
          {
            ...kind,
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
          `Research: ${titleOf(r.prompt)}\n\nLook into the task quoted below before it is done: what doing it takes, not doing it.${note ? `\n\n${note}` : ''}\n\n`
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
          fixClass(must(r.project, key))
          log({ project: r.project, key, run: 1 }, null, 'queued', `research for ${r.key}`, w)
          const after = because('after', { key })
          if (placeOf(r) === 'proposed') transition(r, 'deferred', after, {}, w)
          else (logHere(r, after, w), patch(r, said(after)))
        })()
        setTimeout(mods().tick)
      } else if (p.verdict === 'defer') transition(r, 'deferred', byWhy('deferred'), {}, w)
      else if (p.verdict === 'kill') transition(r, 'dropped', byWhy('killed'), {}, w)
      else {
        // clarify
        if (placeOf(r) !== 'proposed') throw new Error(`${r.key} is deferred; go it first`)
        if (!note) throw new Error('clarify needs a note: what to clarify')
        const what = because('clarify', { note })
        logHere(r, what, w)
        patch(r, said(what))
        mods().status(r.project, r.key)
      }
      if (kind) patch(r, kind) // queued or at the gate still: before any start (tick runs after this call)
      if (p.class !== undefined) setClass(r, p.class, 'human')
    })()
    return mods().view(must(r.project, r.key))
  }
  // The human's verdict at the gate, journaled.
  async function human(r: ItemRow, { do: verdict, ...a }: Extract<FactoryAct, { do: GateVerdict }>) {
    const i = await gate({ ...a, project: r.project, key: r.key, verdict })
    const now = must(i.project, i.key)
    store.journalHuman(now, 'gate', titleOf(i.prompt), verdict, a.note?.trim() || null, null, '', Date.now())
  }
  return {
    api: {
      putBot,
      // what this bot has on a line that has not landed or ended; a project without its line works on nothing
      ofBot: (bot: HelperId) =>
        store
          .ofBot(bot)
          .filter((r) => config(r.project))
          .map((r) => ({ key: r.key, at: placeOf(r) })),
      async enqueue(p: Params<'factory.enqueue'>): Promise<Result<'factory.enqueue'>> {
        const proj = db.mustProject(p.project)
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
        const queue = () => store.queueOf(proj.id)
        // before: a queued key of this project, checked first (nothing enqueued on a wrong one)
        if (before && !queue().some((x) => x.key === before)) throw new Error(`${before} is not queued in this project`)
        const out = await claimed(proj.id, key, p.hub !== undefined ? p.rid : undefined, async (fence) => {
          const v = await readFree(proj.id, key)
          // the hub places the intake too: an epic waits for the human's own go
          return v.children?.length && p.hub === undefined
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
      // A builder's task for the gate: only its item's own chat in a live place (isLive), at most [factory] proposals a run (counted
      // from the log). The text is untrusted: stored to be read, never acted on before a go.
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
        return { key }
      },
      // A dispatcher chat's ticket (protocol.ts factory.submit), which the human allowed in the chat: read as the
      // intake's, and to work at once.
      // ponytail: a key the line has had is refused, not run again (enqueue's factory_runs move); the human enqueues it.
      async submit(p: Params<'factory.submit'>): Promise<Result<'factory.submit'>> {
        const s = db.get(sessions.chatCaller(p.token))!
        const project = s.workspace.projectId,
          proj = db.project(project)!
        if (!proj.git) throw new Error(`factory_enqueue: project ${proj.name} is not a git repo`)
        if (!config(project))
          throw new Error(`factory_enqueue: project ${proj.name} has no factory settings ([factory] in its settings)`)
        const key = p.key.toUpperCase()
        const never = () => {
          const old = get(project, key)
          if (old)
            throw new Error(
              `factory_enqueue: ${key} has been on the line (${placeOf(old)}); the human enqueues it again`,
            )
        }
        await claimed(project, key, undefined, async (fence) => {
          never() // before the foreman writes for its text
          const v = await mods().specTicket(project, key, true)
          if (!v) throw new Error(`factory_enqueue: ${key} is no ticket of this repo's tracker`)
          if (v.children?.length) throw new Error(`factory_enqueue: ${key} is an epic: the human enqueues it`)
          never()
          fence()
          const r = toGate(project, key, v, 1, 'chat', `chat ${s.title}`, `from chat ${s.title}`)
          admit(r, v, because('ready', {}))
        })
        const now = must(project, key)
        return {
          key,
          at: placeOf(now),
          reason: now.reason ?? null,
          ...(atGate(placeOf(now)) && { notReady: true as const }),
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
    readTicket,
    fresh,
    file,
    raiseClass,
    cycleOf,
    intakePoll,
    recheck,
    putOff,
    sync,
    fpKey,
    putMade,
  }
}
