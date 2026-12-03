import type { SQLQueryBindings } from 'bun:sqlite'

import { KEY, OP_ARGS } from '../params-schema.ts'
import {
  because,
  HostError,
  whyText,
  FACTORY_DEFAULTS as DEFAULTS,
  GATE,
  LIVE,
  OFF_LINE,
  FACTORY_JUDGMENTS,
  FACTORY_PROTECTED,
  factoryClasses,
  FACTORY_CLASS,
  FACTORY_PROTECTED_CLASS,
  type FactoryClassBy,
  type FactoryReady,
  type FactoryReadyRow,
  READY_BLOCKS,
  type FactoryItem,
  type FactoryWhy,
  type Params,
  type Result,
  type TicketDraft,
  FACTORY_WRITE_OPS,
  type FactoryWrite,
  type FactoryWriteOp,
  type FactoryWritePart,
  type TrackerArgs,
  type TrackerOp,
  reviewerNames,
  lineBuilder,
  type PlaceNote,
  queueOf,
  rerank,
  SYNCED,
  type ProjectId,
  originKey,
  rankable,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import {
  acceptanceOf,
  blockerCleared,
  draftOf,
  drafts,
  editOf,
  kindOfBody,
  linkOf,
  onLineOf,
  ticketOpen,
  rankOf,
  readyRowOf,
  type TicketView,
} from '../tickets.ts'
import { titleOf } from './db.ts'
import {
  autopassOf,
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
} from './factory-policy.ts'
import { keysOf, said, whyOf, writesOf, type By, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

export const FP = /^FP-\d+$/ // a proposal's own key, till its ticket names it
export const COMMENT_MAX = 30_000 // a tracker comment's characters (tickets.ts runOp)
const MAX_WRITES = 30 // a write batch's rows
// A line chat's write as tracker.call passed it, checked by runOp's own schema and checks (tickets.ts), its args the
// op's own; a refusal is runOp's, after ticket_<op>:.
function checkWrite(op: FactoryWriteOp, a: TrackerArgs): FactoryWrite {
  if (op === 'create') return { op, args: { items: drafts(a.items) }, why: '' }
  try {
    if (op === 'comment') {
      const x = parse(OP_ARGS.comment, a, '')
      return { op, args: { key: x.key.toUpperCase(), text: x.text }, why: '' }
    }
    if (op === 'move') {
      const x = parse(OP_ARGS.move, a, '')
      return { op, args: { key: x.key.toUpperCase(), state: x.state }, why: '' }
    }
    if (op === 'link') {
      const x = parse(OP_ARGS.link, a, '')
      return { op, args: { key: x.key.toUpperCase(), ...linkOf(x) }, why: '' }
    }
    const x = parse(OP_ARGS.edit, a, '')
    return { op, args: { key: x.key.toUpperCase(), ...editOf(x) }, why: '' }
  } catch (e) {
    throw new Error(`ticket_${op}: ${(e as Error).message}`)
  }
}
// A description without its Kind line and its acceptance criteria (the heading, its list), whitespace folded: what an
// edit's body part is. ponytail: a list's end as acceptanceOf finds it, less its bold-label case.
function restOf(body: string) {
  const ls = body.split('\n').filter((l) => !/^Kind:[ \t]*\S+[ \t]*$/.test(l))
  const at = ls.findIndex((l) => /^\s*(#+\s*)?(\*\*|__)?acceptance criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i.test(l))
  let end = at + 1,
    list = false
  for (; at >= 0 && end < ls.length; end++) {
    const l = ls[end]!
    if (/^\s*#/.test(l)) break
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) list = true
    else if (list && l.trim() && !/^\s/.test(l)) break
  }
  return (at < 0 ? ls : [...ls.slice(0, at), ...ls.slice(end)]).join('\n').replace(/\s+/g, ' ').trim()
}
// What an edit changes of its ticket as read (was): its title, its description's Kind line, criteria, the rest.
function partsOf(was: { title: string; body: string }, a: TrackerArgs): FactoryWritePart[] {
  const ps: FactoryWritePart[] = [],
    b = a.body
  if (a.title !== undefined && a.title !== was.title) ps.push('title')
  if (b === undefined || b === was.body) return ps
  if (kindOfBody(b) !== kindOfBody(was.body)) ps.push('kind')
  if (JSON.stringify(acceptanceOf(b)) !== JSON.stringify(acceptanceOf(was.body))) ps.push('criteria')
  if (restOf(b) !== restOf(was.body)) ps.push('body')
  return ps
}
// A write in a few words ("edit DD-74", "create Writer (+2)"), and a batch as the gate's text (its prompt): untrusted.
const writeHead = (w: FactoryWrite) =>
  w.op === 'create'
    ? `create ${w.args.items![0]!.title.replace(/\s+/g, ' ')}${w.args.items!.length > 1 ? ` (+${w.args.items!.length - 1})` : ''}`
    : w.op === 'move'
      ? `move ${w.args.key} to ${w.args.state}`
      : `${w.op} ${w.args.key}`
const draftsText = (items: TicketDraft[]) =>
  items
    .map((x) => {
      const meta = [
        x.epic && 'epic',
        x.parent && `parent ${x.parent}`,
        x.blockedBy?.length && `blocked by ${x.blockedBy.join(', ')}`,
        x.relates?.length && `relates to ${x.relates.join(', ')}`,
      ]
        .filter(Boolean)
        .join('; ')
      return `- ${x.ref}: ${x.title}${meta ? ` (${meta})` : ''}${
        x.body.trim()
          ? `\n${x.body
              .trim()
              .split('\n')
              .map((l) => `  ${l}`)
              .join('\n')}`
          : ''
      }`
    })
    .join('\n')
const writesText = (ws: FactoryWrite[]) =>
  `Tracker: ${writeHead(ws[0]!)}${ws.length > 1 ? ` (+${ws.length - 1})` : ''}`.slice(0, 200)
  + '\n\n'
  + ws
    .map((w, i) => {
      const a = w.args,
        more =
          w.op === 'create'
            ? draftsText(a.items!)
            : w.op === 'comment'
              ? a.text!
              : w.op === 'link'
                ? [
                    a.blockedBy?.length && `blocked by ${a.blockedBy.join(', ')}`,
                    a.relates?.length && `relates to ${a.relates.join(', ')}`,
                    a.unlink?.length && `unlink ${a.unlink.join(', ')}`,
                  ]
                    .filter(Boolean)
                    .join('; ')
                : w.op === 'edit'
                  ? [a.title !== undefined && `title: ${a.title}`, a.body !== undefined && a.body]
                      .filter(Boolean)
                      .join('\n')
                  : ''
      return `${i + 1}. ${writeHead(w)}${
        more
          ? `\n${more
              .split('\n')
              .map((l) => `   ${l}`)
              .join('\n')}`
          : ''
      }`
    })
    .join('\n')
// A ticket as a write batch row holds it (FactoryWrite.was): its version (updatedAt) and its text.
const wasOf = (v: TicketView) => ({ at: v.ticket.updatedAt, title: v.ticket.title, body: v.body })

// What goes on the line: enqueue, intake, proposals and the gate's verdicts, a ticket's facts read again, an item's
// class, and a line chat's tracker writes.
export function createGate(cx: Deps, mods: () => Ctx) {
  const {
    chat,
    config,
    db,
    fileTicket,
    get,
    halted,
    kindsOf,
    listOf,
    log,
    move,
    must,
    park,
    paused,
    raw,
    send,
    sessions,
    set,
    settings,
    store,
    ticketOf,
    writeOf,
  } = cx
  // The one write of an item's class: the human's is never changed by the line.
  const setClass = (r: ItemRow, cls: string, by: FactoryClassBy) => {
    if (by !== 'human' && must(r.project, r.key).class_by === 'human') return
    set(r, { class: cls, class_by: by })
    if (by !== 'default') log(r, r.state, r.state, `class ${cls} (${by})`) // the default's: no news
  }
  // An item's class, set once: decide's answer (one of the project's classes), else its kind's, else the default.
  const fixClass = (r: ItemRow, answer?: string) => {
    if (must(r.project, r.key).class != null) return
    const c = config(r.project),
      kind = kindsOf(r.project, c)[r.kind]?.class
    if (answer && Object.hasOwn(factoryClasses(c), answer)) return setClass(r, answer, 'decide')
    if (kind) return setClass(r, kind, 'kind')
    setClass(r, c?.class ?? FACTORY_CLASS, 'default')
  }
  // A branch touching a protected path: its class raised to protectedClass, never lowered, the human's kept.
  const raiseClass = (r: ItemRow) => {
    const c = config(r.project),
      to = c?.protectedClass ?? FACTORY_PROTECTED_CLASS,
      order = Object.keys(factoryClasses(c)),
      now = must(r.project, r.key)
    if (now.class_by === 'human' || now.class === to) return
    if (now.class == null || order.indexOf(to) > order.indexOf(now.class)) setClass(r, to, 'protected')
  }
  // The gate's go, the human's or a rule's: queued, its ticket owed first if it is still FP-<n>.
  const go = (r: ItemRow, reason: FactoryWhy, f: Record<string, SQLQueryBindings> = {}, w?: By) => (
    move(r, 'queued', reason, { ...f, file: FP.test(r.key) ? 1 : 0 }, w),
    fixClass(r),
    setTimeout(mods().tick)
  )
  // The owner's rule: the first whose from matches lets a proposal go, its limits the item's, within the week's cap,
  // unless the autopass is paused; else reason says why it waits, for the product first if the project has one.
  const autopass = (r: ItemRow) => {
    if (r.writes) return // a write batch is the human's: [[factory.writes]] rules took what they cover already
    const p = autopassOf(config(r.project), r.source, paused(r.project), () => mods().weekSpent(r.project))
    if ('rule' in p)
      return go(
        r,
        because('goByRule', { rule: p.rule }),
        { max_usd: p.auto.maxUsd ?? null, max_turns: p.auto.maxTurns ?? null }, // under its class's
        { by: `rule ${p.rule}` },
      )
    set(r, said(p.why))
    mods().escalate(r, 'gate', 0, r.prompt)
  }
  // The line's own write to tickets keys: a write batch's rows on one of them waiting still (proposed, deferred, queued),
  // their version as read just before it, move on to the version just after it, so its own write is no change since.
  // ponytail: another's write landing in that window is taken for the line's; it is two reads long.
  const pendingOn = (project: ProjectId, keys: string[]) =>
    store
      .pendingWrites(project)
      .some((x) => writesOf(x.writes)!.some((w) => !w.done && w.was && keys.includes(w.args.key!)))
  async function mine<T>(project: ProjectId, keys: string[], f: () => Promise<T>): Promise<T> {
    keys = [...new Set(keys.map((k) => k.toUpperCase()))]
    if (!keys.length || !pendingOn(project, keys)) return f()
    const read = () => Promise.all(keys.map((k) => ticketOf(project, k).catch(() => null)))
    const before = await read(),
      out = await f(),
      after = await read()
    keys.forEach((k, n) => {
      const v0 = before[n],
        v1 = after[n]
      if (!v0 || !v1) return
      for (const x of store.pendingWrites(project)) {
        const ws = writesOf(x.writes)!,
          hit = ws.filter((w) => !w.done && w.args.key === k && w.was?.at === v0.ticket.updatedAt)
        for (const w of hit) w.was = wasOf(v1)
        if (hit.length) set(x, { writes: JSON.stringify(ws) })
      }
    })
    return out
  }
  // A write in the repo's mapped tracker (an edit held to its ticket as proposed): the tracker's answer, and what it did
  // ("edited DD-74"); a create's error with the keys it made first. None here: an error.
  const applyWrite = async (
    project: ProjectId,
    w: FactoryWrite,
  ): Promise<{ out: unknown; done?: string; error?: string }> => {
    const out = (await writeOf(
      project,
      w.op,
      w.op === 'edit' && w.was ? { ...w.args, was: { title: w.was.title, body: w.was.body } } : w.args,
    )) as { created?: { key: string }[]; error?: string } | null
    if (out == null) return { out, error: 'no tracker of this repo here' }
    const k = w.args.key,
      made = out.created?.map((x) => x.key).join(', ')
    const done =
      w.op === 'create'
        ? made
          ? `created ${made}`
          : undefined
        : {
            edit: `edited ${k}`,
            comment: `commented ${k}`,
            link: `linked ${k}`,
            move: `moved ${k} to ${w.args.state}`,
          }[w.op]
    const short =
      w.op === 'create' && (out.created?.length ?? 0) < w.args.items!.length
        ? `created ${out.created?.length ?? 0} of ${w.args.items!.length}`
        : null // no mapping: none made, no error
    return { out, ...(done && { done }), ...((out.error || short) && { error: out.error ?? short! }) }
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
        if (r.writes) return (move(r, 'dropped', because('writesCut', {}), { file: 0 }), setTimeout(mods().tick))
        const cut = because('interrupted', {})
        log(r, r.state, r.state, said(cut).reason)
        return (set(r, { file: 0, ...said(cut) }), setTimeout(mods().tick))
      }
      if (r.writes) {
        // a write batch: its checked rows in order, the item then applied (or dropped at a tracker error)
        set(r, { file: 2 })
        const ran: string[] = [],
          rowsOf = () => writesOf(get(r.project, r.key)?.writes ?? r.writes)!
        const patch = (n: number, f: Partial<FactoryWrite>) => {
          const ws = rowsOf()
          Object.assign(ws[n]!, f)
          set(r, { writes: JSON.stringify(ws) })
        }
        let error: string | null = null,
          stale = false
        // Each keyed row against its ticket's version as stored now (the proposal's, moved on by the line's own writes,
        // this go's among them: advance), read before it runs: any other change since, the batch stops there.
        for (const n of JSON.parse(r.rows ?? '[]') as number[]) {
          const w = rowsOf()[n]!,
            k = w.args.key,
            base = w.was
          const v = base ? await ticketOf(r.project, k!).catch(() => null) : null
          if (base && v?.ticket.updatedAt !== base.at) {
            patch(n, { changed: true })
            ;((error = `row ${n + 1} (${k}) changed in the tracker since the proposal`), (stale = true))
            break
          }
          const a = w.args,
            touched = [
              ...(k ? [k] : []),
              ...(a.blockedBy ?? []),
              ...(a.relates ?? []),
              ...(a.unlink ?? []),
              ...(a.items ?? []).flatMap((x) => [
                ...(x.relates ?? []),
                ...(x.blockedBy ?? []),
                ...(x.parent ? [x.parent] : []),
              ]),
            ].filter((x) => KEY.test(x))
          const out: { done?: string; error?: string } = await mine(r.project, touched, () =>
            applyWrite(r.project, w),
          ).catch((e) => ({ error: String((e as Error)?.message ?? e) }))
          if (out.done) (ran.push(out.done), patch(n, { done: out.done }))
          if (out.error) {
            error = out.error
            break
          }
        }
        const now = get(r.project, r.key)
        if (cx.down || !now || now.run !== r.run || now.state !== 'queued') return
        const did = ran.join(', ') || 'nothing'
        move(
          now,
          error ? 'dropped' : 'applied',
          error
            ? because('writesFailed', { error: `${stale ? '' : 'tracker: '}${error}`, ran: did })
            : because('writesRan', { ran: did }),
          { file: 0 },
        )
        const from = now.spawned_from && get(now.project, now.spawned_from),
          s = from && LIVE.includes(from.state) ? chat(from) : null
        if (s && from)
          void send(
            from,
            s.id,
            error
              ? `duckdock factory: ${now.key}, your tracker writes, stopped at a tracker error (${error}); ran: ${did}.`
              : `duckdock factory: ${now.key}, your tracker writes, applied: ${did}.`,
            'notice',
          )
        return void setTimeout(mods().tick)
      }
      if (c.tracker !== false) set(r, { file: 2 })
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
      if (cx.down || !now || now.run !== r.run || now.state !== 'queued') return
      if (out?.error) log(now, now.state, now.state, `tracker: ${out.error}`)
      const key = out?.created[0]?.key?.toUpperCase()
      if (key && !get(r.project, key)) {
        raw.transaction(() => {
          store.rename(r, key)
          log({ ...now, key }, 'queued', 'queued', `ticket for ${r.key}`)
        })()
      } else set(now, { file: 0 })
      setTimeout(mods().tick)
    })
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
    if (cx.down || !now || now.run !== r.run || now.state !== 'queued' || halted(r.project)) return false
    if (unread !== null) {
      const why = said(because('unreadable', { text: unread }))
      if (why.reason !== now.reason) log(now, 'queued', 'queued', why.reason)
      return (set(now, { ...why, wait_until: unreadUntil(now.waits, Date.now()), waits: (now.waits ?? 0) + 1 }), false)
    }
    if (!t) return (park(now, because('unfit', { text: unfit ?? '' })), false)
    if (v && (t.kind !== now.kind || t.done !== now.done)) {
      const human = now.class_by === 'human'
      move(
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
      return (park(now, because('cycle', { text: (e as Error).message })), false)
    } // made later, through the tickets' links
    const open = openBlockers(by, new Map(by.map((k) => [k, get(r.project, k)])), t.links, cleared)
    if (open.length) {
      log(now, 'queued', 'queued', `blockers at start: ${open.join(', ')}`)
      return (
        set(now, {
          blocked: 1,
          blocked_by: JSON.stringify(by),
          ...said(because('blockers', { keys: open.join(', ') })),
          wait_until: null,
          waits: 0,
        }),
        false
      )
    }
    set(now, {
      prompt: t.prompt,
      kind: t.kind,
      done: t.done,
      acceptance: t.acceptance,
      url: t.url,
      ticket_at: t.at,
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
    pick: string | null,
  ): FactoryItem {
    const old = get(project, key),
      mine = {
        pick_agent: pick,
        pick_model: p.model?.trim() ?? null,
        lowered: p.acceptor ? 1 : 0,
      }
    const gated = !!old && !FP.test(key) && GATE.includes(old.state) // an FP-<n> has no ticket: the gate's
    if (!gated) {
      if (old && !OFF_LINE.includes(old.state)) throw new Error(`${key} is already on the line (${old.state})`)
      if (old?.report)
        throw new Error(
          `${key} waits for you to see its acceptance by ${String(old.accepted_by).replace(/^role:/, '')}`,
        ) // its report is on the item alone
      const run = (old?.run ?? 0) + 1 // the earlier runs' log rows stay, under their run
      if (old) store.keepRun(old)
      atGate(project, key, v, run, 'human', null, null, {
        ...mine,
        ...(old?.class && { class: old.class, class_by: old.class_by }), // one class an item, across its runs
      })
    }
    const r = must(project, key)
    if (gated) set(r, mine)
    const why = regate(r, v)
    if (why || gated)
      store.journalHuman(r, 'gate', titleOf(r.prompt), 'go', why && 'waits for its ticket', null, '', Date.now()) // the product's matter on it, if any, void
    if (why) {
      if (r.state === 'deferred') (move(r, 'proposed', whyOf(r.why)), mods().status(project, key)) // its wait: recheck's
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
      if (!left && typeof e === 'number' && !(r && !OFF_LINE.includes(r.state)))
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
    pick: string | null,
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
    set(r, said(r.blocked ? because('blockers', { keys: by.join(', ') }) : null))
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
      set(r, {
        prompt: t.prompt,
        kind: t.kind,
        done: t.done,
        acceptance: t.acceptance,
        url: t.url,
        desc: t.desc,
        parent: t.parent,
        parent_title: t.parent_title,
        blocked_by: t.blockers.length ? JSON.stringify(t.blockers) : null,
        blocked: t.blockers.length ? 1 : 0,
      })
    } catch (e) {
      w = because('notReady', { fact: (e as { fact?: string }).fact ?? 'ticket', text: (e as Error).message })
      why = whyText(w)
    }
    set(r, { seen_at: v.ticket.updatedAt })
    if (w && why !== r.reason) (log(r, r.state, r.state, why), set(r, said(w)), mods().status(r.project, r.key))
    return why
  }
  // A ticket's new item at the gate, as its draft: regate reads the rest. Its rank: the row's it replaces (the human's
  // order outlives a run), else its ticket's (rankOf).
  const atGate = (
    project: ProjectId,
    key: string,
    v: TicketView,
    run: number,
    source: string,
    spawned: string | null,
    why: string | null,
    f: Record<string, SQLQueryBindings> = {},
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
    const r = atGate(project, v.ticket.key.toUpperCase(), v, 1, `tracker:${status}`, null, `tracker status ${status}`)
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
  // a PR): the human's (factory.resolve), never dropped behind them.
  async function sync(r: ItemRow) {
    if (FP.test(r.key) || r.wait_until! > Date.now() || store.startedRun(r)) return
    const v = await ticketOf(r.project, r.key).catch(() => null),
      now = get(r.project, r.key)
    if (cx.down || !v || !now || now.run !== r.run || !SYNCED.includes(now.state)) return
    if (blockerCleared(v.ticket))
      move(now, 'dropped', because('outside', { how: v.ticket.category === 'done' ? 'done' : 'canceled' }))
    else if (whyOf(now.why)?.code === 'unreadable') set(now, { ...said(null), wait_until: null, waits: 0 })
  }
  // A proposed ticket not ready (a fact, or the gate's clarify) whose ticket changed since the gate read it: its facts
  // again; ready now, to the line if the human's last verdict on it was go (an enqueue), else back to the gate. A
  // clarify returns only for an edit of its title or description (the line's own status comment moves updatedAt too).
  async function recheck(r: ItemRow) {
    const v = await ticketOf(r.project, r.key).catch(() => null),
      now = get(r.project, r.key)
    if (cx.down || !v || !now || now.run !== r.run || !unready(now, whyOf(now.why))) return
    if (v.ticket.updatedAt === now.seen_at) return
    if (!notReady(whyOf(now.why)) && descOf(v) === now.desc) return void set(now, { seen_at: v.ticket.updatedAt })
    if (regate(now, v)) return
    const human = store.humanGate(now)
    if (human?.verdict === 'go') return void toLine(now, because('readyHuman', {}), { by: 'the human' }) // the human's go, waiting for the ticket
    log(now, now.state, now.state, 'ready: back to the gate')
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
  async function gateBy(
    p: Params<'factory.gate'>,
    by: string,
    revising = false,
    conf: number | null = null,
  ): Promise<FactoryItem> {
    if ((p.kind !== undefined || p.blockedBy !== undefined) && !FP.test(p.key.toUpperCase()))
      throw new Error(
        `${p.key}'s kind and blockers are its ticket's (its Kind line and blocked-by links): edit the ticket`,
      )
    if (p.blockedBy !== undefined && p.verdict !== 'go') throw new Error(`blockedBy goes with go, not ${p.verdict}`)
    const blockers = await blockersOf(p.project, p.key.toUpperCase(), p.blockedBy)
    const r = must(p.project, p.key.toUpperCase())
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
    if (!GATE.includes(r.state) && !(revising && r.state === (p.verdict === 'go' ? 'dropped' : 'queued')))
      throw new Error(`${r.key} is ${r.state}; only a proposed or deferred item is at the gate`)
    if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
    if (p.class !== undefined) classIn(config(r.project), p.class)
    const kind = p.kind === undefined ? null : kindIn(kindsOf(r.project), p.kind)
    if (kind && (p.verdict === 'research' || p.verdict === 'kill'))
      throw new Error(`kind goes with go, clarify or defer, not ${p.verdict}`)
    if (p.verdict === 'go' && !revising && notReady(whyOf(r.why))) {
      // a fact failed: the ticket read again first
      const v = await ticketOf(r.project, r.key)
      if (!v) throw new Error(`${r.key} is no ticket of this repo's mapped tracker here`)
      if (v.children?.length && by === 'the human' && must(r.project, r.key).state === r.state) {
        // an epic at the gate: its open tickets go on, it leaves
        const { items, skipped } = await split(r.project, v, { project: r.project, key: r.key }, null)
        if (!items.length) throw new Error(skipped.map((x) => `${x.key}: ${x.reason}`).join('; '))
        const now = must(r.project, r.key)
        if (GATE.includes(now.state))
          move(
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
      const why = must(r.project, r.key).state === r.state ? regate(r, v) : `${r.key} moved meanwhile`
      if (why) throw new Error(why)
    }
    if (p.verdict === 'go' && r.writes) {
      // its checked rows, each ticket as proposed: a changed one refuses the go
      const ws = writesOf(r.writes)!,
        rows = p.rows ?? ws.flatMap((w, n) => (w.changed ? [] : [n]))
      if (!rows.length || rows.some((n) => n < 0 || n >= ws.length) || new Set(rows).size !== rows.length)
        throw new Error(`rows must be distinct rows of ${r.key}, 0 to ${ws.length - 1}`)
      // A row checked while shown changed is the human's re-confirm: it goes on the ticket as it is now. An edit's diff
      // is made again and shown first; one changing nothing now stays changed.
      const changed: number[] = [],
        fresh: number[] = [],
        idle: number[] = []
      for (const n of rows) {
        const w = ws[n]!,
          v = w.was ? await ticketOf(r.project, w.args.key!).catch(() => null) : null
        if (!w.was || (v && wasOf(v).at === w.was.at)) {
          if (v) delete w.changed // an earlier read failed: the ticket stands as proposed
          continue
        }
        if (!w.changed || !v) {
          ;((w.changed = true), changed.push(n))
          continue
        }
        const was = wasOf(v),
          parts = w.op === 'edit' ? partsOf(was, w.args) : []
        if (w.op === 'edit' && !parts.length) {
          idle.push(n) // stays changed against its old version: refused each go
          continue
        }
        ;((w.was = was), delete w.changed)
        if (w.op === 'edit') ((w.parts = parts), fresh.push(n))
      }
      const now = must(r.project, r.key)
      if (now.state !== r.state || now.writes !== r.writes)
        throw new Error(`${r.key} changed meanwhile: look at it again`)
      const named = (ns: number[]) => ns.map((n) => `row ${n + 1} (${ws[n]!.args.key})`).join(', ')
      const refusal = [
        changed.length
          && `${named(changed)}: changed in the tracker since the proposal; look at it again, then check it to apply it to the ticket as it is now`,
        fresh.length && `${named(fresh)}: its ticket changed; its diff is fresh, look at it again`,
        idle.length && `${named(idle)}: changes nothing in its ticket now`,
      ].filter(Boolean)
      if (JSON.stringify(ws) !== r.writes) set(now, { writes: JSON.stringify(ws) })
      if (refusal.length) throw new Error(refusal.join('; '))
      set(now, { rows: JSON.stringify([...rows].sort((a, b) => a - b)) })
    }
    if (p.verdict === 'go') {
      cycleOf(r.project, r.key, blockers)
      const ruled = /^(product|decide):/.test(by) // go by product or decide: the week cap's, as a rule's
      go(
        r,
        words ? because(ruled ? 'goByNote' : 'byNote', { by, note: words }) : because(ruled ? 'goBy' : 'by', { by }),
        blockers.length ? { blocked_by: JSON.stringify(blockers), gate_by: JSON.stringify(blockers), blocked: 1 } : {},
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
      if (same) throw new Error(`the same task is ${same.key} (${same.state})`)
      raw.transaction(() => {
        const key = fpKey(r.project),
          now = Date.now()
        store.putResearch(r.project, key, prompt, r.key, now)
        log({ project: r.project, key, run: 1 }, null, 'queued', `research for ${r.key}${agent ? ` by ${by}` : ''}`, w)
        const after = because('after', { key })
        if (r.state === 'proposed') move(r, 'deferred', after, {}, w)
        else (log(r, r.state, r.state, said(after).reason, w), set(r, said(after)))
      })()
      setTimeout(mods().tick)
    } else if (p.verdict === 'defer') move(r, 'deferred', byWhy('deferred', 'deferredNote'), {}, w)
    else if (p.verdict === 'kill') move(r, 'dropped', byWhy('killed', 'killedNote'), {}, w)
    else {
      // clarify
      if (r.state !== 'proposed') throw new Error(`${r.key} is deferred; go it first`)
      if (!note) throw new Error('clarify needs a note: what to clarify')
      const what = agent ? because('clarifyBy', { by, note: gist(note) }) : because('clarify', { note })
      log(r, r.state, r.state, said(what).reason, w)
      set(r, said(what))
      mods().status(r.project, r.key)
    }
    if (kind) set(r, kind) // queued or at the gate still: before any start (tick runs after this call)
    if (p.class !== undefined) setClass(r, p.class, 'human')
    return mods().view(must(r.project, r.key))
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
          const b = lineBuilder(config(proj.id), settings.agentOn)
          if (!b) throw new HostError('refused', "every model of the line's builder list is off")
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
        // each one that went to the queue, in order, before it, or last (one transaction a move, as factory.rank's);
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
          b = mods().builderOf({ project: proj.id, kind }, c) ?? { agent: 'claude' as const, why: undefined },
          k = ks[kind]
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
            route: !!b.why || (!k?.builder && !!c.route?.auto),
            reviewers: reviewerNames(c, b.agent),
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
      // A line chat's tracker write (trackers.ts call): only its item's chat in a live state (LIVE). The first
      // [[factory.writes]] rule that covers it (never a move) applies it now, journaled (subject write); none: a row of the
      // chat's write batch waiting at the gate, a new FP-<n> when none does. Its ticket is read first (was: its edit's diff,
      // the go's changed-since check). Its text is untrusted: shown at the gate, never acted on before a go.
      async write(session: string, op: TrackerOp, args: TrackerArgs): Promise<unknown> {
        const from = mods().byChat(session)
        if (!from) throw new Error(`ticket_${op}: this chat builds no item now`)
        if (!(FACTORY_WRITE_OPS as readonly string[]).includes(op))
          throw new Error(`ticket_${op} is off in a factory chat`)
        const c = config(from.project)
        if (!c || c.tracker === false)
          throw new Error(`ticket_${op}: this project's line writes no tickets (tracker = false)`)
        const w = checkWrite(op as FactoryWriteOp, args),
          key = w.args.key
        const v = key ? await ticketOf(from.project, key) : null
        if (key && !v) throw new Error(`ticket_${op}: ${key} is no ticket of this repo's mapped tracker here`)
        if (v) w.was = wasOf(v)
        if (op === 'edit' && !(w.parts = partsOf(w.was!, w.args)).length)
          throw new Error(`ticket_edit: it changes nothing in ${key}`)
        const mine = new Set([from.key]) // a create's own: each under the item's ticket or an earlier own one
        const own = v
          ? key === from.key || v.parent?.toUpperCase() === from.key
          : w.args.items!.every(
              (x) => !!x.parent && mine.has(x.parent.toUpperCase()) && !!mine.add(x.ref.toUpperCase()),
            )
        const rules = c.writes ?? []
        const i =
          op === 'move'
            ? -1
            : rules.findIndex(
                (x) =>
                  (x.ops as string[]).includes(op)
                  && (op !== 'edit' || !x.parts || w.parts!.every((y) => x.parts!.includes(y)))
                  && (x.on === 'any' || own),
              )
        const now = get(from.project, from.key)
        if (!now || now.run !== from.run || !LIVE.includes(now.state))
          throw new Error(`ticket_${op}: this chat builds no item now`)
        if (i >= 0) {
          const r = await applyWrite(from.project, w),
            t = Date.now()
          if (r.done) {
            store.putWrite(now, r.done, `[[factory.writes]] rule ${i + 1}`, `rule ${i + 1}`, t)
            log(now, now.state, now.state, `${r.done} by write rule ${i + 1}`, { by: `rule ${i + 1}` })
          }
          if (r.error && w.op !== 'create') throw new Error(r.error) // a create's answer names its error and what it made
          return r.out
        }
        w.why =
          op === 'move'
            ? 'a move is never auto'
            : !rules.length
              ? 'no [[factory.writes]] rule'
              : `no rule covers ${op}${w.parts ? ` of ${w.parts.join(', ')}` : ''} on ${key ?? 'new tickets'}${own ? '' : ` (not ${now.key}'s own)`}`
        const fp = raw.transaction(() => {
          const open = store.openBatch(now.project, now.key)
          const ws = [...(open ? writesOf(open.writes)! : []), w]
          if (ws.length > MAX_WRITES)
            throw new Error(`ticket_${op}: ${open!.key} holds ${MAX_WRITES} writes already; wait for the gate`)
          if (open) return (set(open, { writes: JSON.stringify(ws), prompt: writesText(ws) }), open.key as string)
          const k = fpKey(now.project),
            t = Date.now()
          store.putBatch(now.project, k, writesText(ws), now.key, ws, t)
          log(
            { project: now.project, key: k, run: 1 },
            null,
            'proposed',
            `from ${now.key} run ${now.run}: tracker writes`,
          ) // not one of the run's proposals
          return k
        })()
        return { proposed: fp, why: w.why }
      },
      // A builder's task for the gate: only its item's own chat in a live state (LIVE), at most [factory] proposals a run (counted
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
        if (same) throw new Error(`factory_propose: the same task is ${same.key} (${same.state})`)
        const key = raw.transaction(() => {
          // one write: the run's count of proposals (the log row) never misses an item
          const key = fpKey(from.project),
            now = Date.now()
          store.putProposal(from.project, key, prompt, from.key, kind.kind, kind.done, now)
          log({ project: from.project, key, run: 1 }, null, 'proposed', by)
          return key
        })()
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
            throw new Error(`factory_enqueue: ${key} has been on the line (${old.state}); the human enqueues it again`)
          fence()
          const r = atGate(project, key, v, 1, 'chat', `chat ${s.title}`, `from chat ${s.title}`)
          if (!regate(r, v)) autopass(r)
        })
        const now = must(project, key)
        return {
          key,
          state: now.state,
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
        if (r.state === 'dropped' && whyOf(r.why)?.code === 'moved') return mods().view(r)
        if (!SYNCED.includes(r.state) || store.startedRun(r))
          throw new HostError(
            'started',
            `${r.key} is ${r.state}${store.startedRun(r) ? ', started' : ''}: only one not started moves`,
          )
        if (mods().serving(r)) throw new HostError('busy', `${r.key} is starting: asked again`)
        move(r, 'dropped', because('moved', { to: p.to }))
        mods().status(r.project, r.key)
        return mods().view(must(r.project, r.key))
      },
      // This host was removed from duckdock, its hub freed its keys: each not started leaves this line too.
      letGo(to: string) {
        for (const p of db.projects())
          if (p.git && settings.approvedOrigin(p))
            for (const r of store.itemsIn(p.id))
              if (SYNCED.includes(r.state) && !FP.test(r.key) && !store.startedRun(r) && !mods().serving(r)) {
                move(r, 'dropped', because('moved', { to }))
                mods().status(r.project, r.key)
              }
      },
      // The human's class of an item not done yet.
      setClass(p: Params<'factory.class'>): FactoryItem {
        const r = must(p.project, p.key.toUpperCase())
        if (OFF_LINE.includes(r.state)) throw new Error(`${r.key} is ${r.state}: its class is settled`)
        setClass(r, classIn(config(r.project), p.class), 'human')
        return mods().view(must(r.project, r.key))
      },
      // The human's verdict at the gate (gateBy), journaled.
      async gate(p: Params<'factory.gate'>): Promise<FactoryItem> {
        const i = await gateBy(p, 'the human')
        store.journalHuman(
          must(i.project, i.key),
          'gate',
          titleOf(i.prompt),
          p.verdict,
          p.note?.trim() || null,
          null,
          '',
          Date.now(),
        )
        return i
      },
    },
    fresh,
    file,
    raiseClass,
    fixClass,
    gateBy,
    sameAs,
    cycleOf,
    intakePoll,
    recheck,
    sync,
    mine,
  }
}
