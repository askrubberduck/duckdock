// A line chat's tracker writes: the [[factory.writes]] rules, the write batch at the gate and its apply, and the line's
// own writes kept apart from another's (mine).
import {
  because,
  FACTORY_WRITE_OPS,
  type FactoryWrite,
  type FactoryWriteOp,
  type FactoryWritePart,
  type ProjectId,
  type TicketDraft,
  type TrackerArgs,
  type TrackerOp,
  type SessionId,
  placeOf,
  isLive,
} from '../../protocol.ts'
import { KEY, OP_ARGS } from '../../schema/params/params.ts'
import { parse } from '../../schema/settings.ts'
import { drafts, editOf, linkOf } from '../../trackers/acts.ts'
import { acceptanceOf, kindOfBody, type TicketView } from '../../trackers/tickets.ts'
import { still } from './acts.ts'
import type { Ctx, Deps } from './factory.ts'
import { writesOf, type ItemRow } from './store/store.ts'

const MAX_WRITES = 30 // a write batch's rows
// A line chat's write as tracker.call passed it, checked by runOp's own schema and checks (trackers/acts.ts), its args the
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

export function createWrites(cx: Deps, mods: () => Ctx) {
  const { chat, config, get, log, logHere, transition, raw, send, patch, store, ticketOf, writeOf } = cx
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
        if (hit.length) patch(x, { writes: JSON.stringify(ws) })
      }
    })
    return out
  }
  // A write in the repo's mapped tracker (an edit held to its ticket as proposed): the tracker's answer, and what it did
  // ("edited DD-74"). A create that only lacks links the tracker refused (unlinked) is done, they are named in it; one that
  // stopped is an error, with the keys it made first. None here: an error.
  const applyWrite = async (
    project: ProjectId,
    w: FactoryWrite,
  ): Promise<{ out: unknown; done?: string; error?: string }> => {
    const out = (await writeOf(
      project,
      w.op,
      w.op === 'edit' && w.was ? { ...w.args, was: { title: w.was.title, body: w.was.body } } : w.args,
    )) as { created?: { key: string }[]; error?: string; unlinked?: true } | null
    if (out == null) return { out, error: 'no tracker of this repo here' }
    if (w.op === 'create') {
      const made = out.created ?? [],
        asked = w.args.items!.length,
        done = made.length ? `created ${made.map((x) => x.key).join(', ')}` : undefined
      if (done && made.length === asked && (!out.error || out.unlinked))
        return { out, done: out.error ? `${done} (${out.error})` : done }
      // no mapping: none made, no error
      return { out, ...(done && { done }), error: out.error ?? `created ${made.length} of ${asked}` }
    }
    const k = w.args.key
    const done = {
      edit: `edited ${k}`,
      comment: `commented ${k}`,
      link: `linked ${k}`,
      move: `moved ${k} to ${w.args.state}`,
    }[w.op]
    return { out, done, ...(out.error && { error: out.error }) }
  }
  // A write batch let go (file): its checked rows in order, the item then applied (or dropped at a tracker error).
  async function applyBatch(r: ItemRow) {
    patch(r, { file: 2 })
    const ran: string[] = [],
      rowsOf = () => writesOf(get(r.project, r.key)?.writes ?? r.writes)!
    const setRow = (n: number, f: Partial<FactoryWrite>) => {
      const ws = rowsOf()
      Object.assign(ws[n]!, f)
      patch(r, { writes: JSON.stringify(ws) })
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
        setRow(n, { changed: true })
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
      if (out.done) (ran.push(out.done), setRow(n, { done: out.done }))
      if (out.error) {
        error = out.error
        break
      }
    }
    const now = get(r.project, r.key)
    if (cx.down || !now || now.run !== r.run || placeOf(now) !== 'queued') return
    const did = ran.join(', ') || 'nothing'
    transition(
      now,
      error ? 'dropped' : 'applied',
      error
        ? because('writesFailed', { error: `${stale ? '' : 'tracker: '}${error}`, ran: did })
        : because('writesRan', { ran: did }),
      { file: 0 },
    )
    const from = now.spawned_from && get(now.project, now.spawned_from),
      s = from && isLive(placeOf(from)) ? chat(from) : null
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
  // The go on a write batch (factory/gate.ts gate): its checked rows, each ticket as proposed; a changed one refuses the go.
  async function goRows(r: ItemRow, picked: number[] | undefined) {
    const ws = writesOf(r.writes)!,
      rows = picked ?? ws.flatMap((w, n) => (w.changed ? [] : [n]))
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
    const now = still(cx, r)
    const named = (ns: number[]) => ns.map((n) => `row ${n + 1} (${ws[n]!.args.key})`).join(', ')
    const refusal = [
      changed.length
        && `${named(changed)}: changed in the tracker since the proposal; look at it again, then check it to apply it to the ticket as it is now`,
      fresh.length && `${named(fresh)}: its ticket changed; its diff is fresh, look at it again`,
      idle.length && `${named(idle)}: changes nothing in its ticket now`,
    ].filter(Boolean)
    if (JSON.stringify(ws) !== r.writes) patch(now, { writes: JSON.stringify(ws) })
    if (refusal.length) throw new Error(refusal.join('; '))
    patch(now, { rows: JSON.stringify([...rows].sort((a, b) => a - b)) })
  }
  return {
    api: {
      // A line chat's tracker write (trackers/trackers.ts call): only its item's chat in a live place (isLive). The first
      // [[factory.writes]] rule that covers it (never a move) applies it now, journaled (subject write); none: a row of the
      // chat's write batch waiting at the gate, a new FP-<n> when none does. Its ticket is read first (was: its edit's diff,
      // the go's changed-since check). Its text is untrusted: shown at the gate, never acted on before a go.
      async write(session: SessionId, op: TrackerOp, args: TrackerArgs): Promise<unknown> {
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
        if (!now || now.run !== from.run || !isLive(placeOf(now)))
          throw new Error(`ticket_${op}: this chat builds no item now`)
        if (i >= 0) {
          const r = await applyWrite(from.project, w),
            t = Date.now()
          if (r.done) {
            store.putWrite(now, r.done, `[[factory.writes]] rule ${i + 1}`, `rule ${i + 1}`, t)
            logHere(now, `${r.done} by write rule ${i + 1}`, { by: `rule ${i + 1}` })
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
          if (open) return (patch(open, { writes: JSON.stringify(ws), prompt: writesText(ws) }), open.key as string)
          const k = mods().fpKey(now.project),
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
    },
    mine,
    applyBatch,
    goRows,
  }
}
