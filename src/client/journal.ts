// Shared client state ops (state.ts applies them), a writer's journal of them and its sync loop. No node or DOM here: the app sends
// them too.
import { isLayout, panesOf, type Layout } from './layout.ts'
import { place, placeOf, rekey, type Place, type Shelf, type UserGroup } from './sidebar.ts'
import type { Snapshot } from './state.ts'

export type Op =
  | { t: 'seen'; key: string; seq: number } // max
  | { t: 'draft'; key: string; text: string; base: number } // base: the rev the text was typed over; "" deletes
  | { t: 'place'; key: string; where: Place; at?: number } // at: its index there (Undo); absent: the end
  | { t: 'rekey'; from: string; to: string } // a workspace or a chat moved to another host
  | { t: 'group.create'; id: string; name: string; color: number; collapsed?: boolean; at?: number }
  | { t: 'group.edit'; id: string; name?: string; color?: number; collapsed?: boolean }
  | { t: 'group.delete'; id: string }
  | { t: 'lost.dismiss'; id: number }
  | { t: 'chat.order'; ws: string; keys: string[] } // the workspace's whole tab order; [] drops it
  | { t: 'chat.pin'; key: string; on: boolean }
  // The whole space, a new one too; before: the space it goes before (null, one that is gone: the end), else its place.
  | { t: 'space.put'; id: string; name: string; tree: Layout; before?: string | null }
  | { t: 'space.delete'; id: string }
// ops[i] has seq from + i.
export interface Batch {
  client: string
  from: number
  ops: Op[]
}
// The pending ops have seqs next - ops.length … next - 1. One journal is one writer: never shared, never restarted.
export interface Journal {
  id: string
  next: number
  ops: Op[]
}

export const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')

// serve's limits on one batch: its op count (validBatch) and, at 3 bytes per UTF-16 unit at most, well under its
// websocket's 32 MB payload (a first op over it still goes alone: a text is at most 1 MB, ~6 MB escaped).
const MAX_OPS = 10_000,
  MAX_BYTES = 16 << 20
export const MAX_TEXT = 1 << 20
// A draft text over serve's limit: sync() refuses its op, the writer keeps it shown.
export const tooLong = (text: string) => text.length > MAX_TEXT
// How many of ops, from the first, go in one request: at most MAX_OPS and MAX_BYTES (a first one over it alone).
function fits(ops: Op[]) {
  let n = 0
  for (let bytes = 0; n < ops.length && n < MAX_OPS; n++)
    if ((bytes += 3 * JSON.stringify(ops[n]).length) > MAX_BYTES && n) break
  return n
}

// The seen ops of all that the store has not (known, the seqs it has or was sent, takes them).
export const newSeen = (known: Map<string, number>, all: Record<string, number>) =>
  Object.entries(all)
    .filter(([k, n]) => n > (known.get(k) ?? 0))
    .map(([k, n]): Op => (known.set(k, n), { t: 'seen', key: k, seq: n }))
// A seen that moved on another device: known takes it, and shown (the tree's marks) when it is ahead. True: shown moved.
export function mergeSeen(known: Map<string, number>, shown: Map<string, number>, seen: Record<string, number> = {}) {
  let more = false
  for (const [k, n] of Object.entries(seen)) {
    if (n > (known.get(k) ?? 0)) known.set(k, n)
    if (n > (shown.get(k) ?? 0)) (shown.set(k, n), (more = true))
  }
  return more
}

// Ordered pending ops, one batch in flight, at most MAX_OPS and MAX_BYTES; ack(hi) drops what the store has (seq <= hi)
// and returns it. An op once sent is never changed (the store may have it under that seq), so a draft merges into its
// key's one not sent yet: unsent typing is one op per key.
export function journal(j: Journal = { id: newId(), next: 1, ops: [] }) {
  let flying = false,
    sent = j.next - 1 // a restored journal's ops may have been sent
  const first = () => j.next - j.ops.length
  return {
    j,
    push(op: Op) {
      if (op.t === 'draft') {
        const same = j.ops.find((o, i): o is typeof op => o.t === 'draft' && o.key === op.key && first() + i > sent)
        if (same) return void (same.text = op.text)
      }
      ;(j.ops.push(op), j.next++)
    },
    take(): Batch | undefined {
      if (flying || !j.ops.length) return
      const n = fits(j.ops)
      ;((flying = true), (sent = Math.max(sent, first() + n - 1)))
      return { client: j.id, from: first(), ops: j.ops.slice(0, n) }
    },
    ack(hi: number) {
      flying = false
      return j.ops.splice(0, Math.max(0, hi - first() + 1))
    },
    fail() {
      flying = false
    },
    pending: (key: string) => j.ops.some((op) => op.t === 'draft' && op.key === key),
  }
}

// How a writer's batches reach the store: the app's to serve (async, BUSY), a TUI's to its own state.db (sync).
interface Transport<R extends { hi: number }> {
  ready(): boolean // false: a later event flushes (the app's next snapshot, a TUI's exit)
  apply(b: Batch): R | { busy: true } | Promise<R | { busy: true }>
  pushed(): void // after an edit's ops: when to flush
  done?(b: Batch, r: R): void // after the ack
  failed(e: unknown): void // the batch is kept; when to try again
  busy?(): void // the same
  tooLong(): void // a draft op refused (tooLong): tell the human
  stopOnGap?: boolean // a reply that acks nothing ends the loop until the next flush
}
// One writer's sync loop, the app's (shared.ts), a TUI's (synced.ts) and a kept TUI journal's (state.ts, j): its
// journal, the seen seqs the store has or was sent (newSeen, mergeSeen), and one batch at a time to the store until
// none is left.
export function sync<R extends { hi: number }>(t: Transport<R>, j?: Journal) {
  const jr = journal(j),
    known = new Map<string, number>(),
    gone = new Set<number>() // lost ids dismissed here: hidden for good (ids are never reused)
  function flush(): void {
    if (!t.ready()) return
    const b = jr.take()
    if (!b) return
    const fail = (e: unknown) => void (jr.fail(), t.failed(e))
    const got = (r: R | { busy: true }) => {
      if ('busy' in r) return void (jr.fail(), t.busy?.())
      const acked = jr.ack(r.hi)
      t.done?.(b, r)
      if (acked.length || !t.stopOnGap) flush()
    }
    let r: ReturnType<typeof t.apply>
    try {
      r = t.apply(b)
    } catch (e) {
      return fail(e)
    }
    if (r instanceof Promise) return void r.then(got, fail)
    got(r)
  }
  return {
    jr,
    known,
    flush,
    // The texts a draft write replaced unseen (state.ts lost), less those dismissed here, sent or not.
    undismissed: <T extends { id: number }>(lost: T[]) => lost.filter((x) => !gone.has(x.id)),
    push(...ops: Op[]) {
      for (const op of ops)
        if (op.t === 'draft' && tooLong(op.text)) t.tooLong()
        else (op.t === 'lost.dismiss' && gone.add(op.id), jr.push(op))
      t.pushed()
    },
  }
}

// serve's boundary: an op the store can apply as is. Keys are "host/id" (or "new:host/id"); texts at most 1 MB.
const str = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const int = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const text = (v: unknown) => typeof v === 'string' && v.length <= MAX_TEXT
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v)
const bool = (v: unknown) => typeof v === 'boolean'
const name = (v: unknown) => typeof v === 'string' && v.length <= 200
const keys = (v: unknown) => Array.isArray(v) && v.every((k) => str(k))
const validGroup = (g: any): g is UserGroup =>
  !!g && str(g.id, 64) && name(g.name) && int(g.color) && keys(g.members) && opt(g.collapsed, bool)
export function validOp(o: any): o is Op {
  switch (o?.t) {
    case 'seen':
      return str(o.key) && int(o.seq)
    case 'draft':
      return str(o.key) && text(o.text) && int(o.base)
    case 'place':
      return str(o.key) && (o.where === null || str(o.where, 64)) && opt(o.at, int)
    case 'rekey':
      return str(o.from) && str(o.to)
    case 'group.create':
      return validGroup({ ...o, members: [] }) && opt(o.at, int)
    case 'group.edit':
      return str(o.id, 64) && opt(o.name, name) && opt(o.color, int) && opt(o.collapsed, bool)
    case 'group.delete':
      return str(o.id, 64)
    case 'lost.dismiss':
      return int(o.id)
    case 'chat.order':
      return str(o.ws) && keys(o.keys) && o.keys.length <= 500 // one workspace's tabs; delta resends the whole shelf
    case 'chat.pin':
      return str(o.key) && bool(o.on)
    case 'space.put':
      return (
        str(o.id, 64)
        && name(o.name)
        && isLayout(o.tree)
        && panesOf(o.tree).length <= 200
        && keys(panesOf(o.tree))
        && opt(o.before, (v) => v === null || str(v, 64))
      )
    case 'space.delete':
      return str(o.id, 64)
  }
  return false
}
// A batch's own limits, its ops each checked already (serve's toServe, validOp): its writer's id and its op count.
export const validBatch = (by: string, ops: readonly Op[]) => /^[0-9a-f]{32}$/.test(by) && ops.length <= MAX_OPS

// The shelf as the store leaves it after op (state.ts's rules), for what a client shows before the store has it.
export function applyShelf(s: Shelf, op: Op): Shelf {
  switch (op.t) {
    case 'place': {
      const to = op.where && op.where !== 'pin' && !s.groups.some((g) => g.id === op.where) ? null : op.where
      return placeOf(s, op.key) === to ? s : place(s, op.key, to, op.at)
    }
    case 'rekey':
      if (op.from === op.to) return s
      if (s.chatPins.includes(op.from))
        return { ...s, chatPins: s.chatPins.filter((k) => k !== op.to).map((k) => (k === op.from ? op.to : k)) }
      if (placeOf(s, op.from) === null) return s
      return placeOf(s, op.to) !== null ? place(s, op.from, null) : rekey(s, op.from, op.to)
    case 'group.create': {
      const was = s.groups.find((g) => g.id === op.id)
      if (was && op.at === undefined) return s
      const rest = s.groups.filter((g) => g.id !== op.id)
      return {
        ...s,
        groups: rest.toSpliced(op.at ?? rest.length, 0, {
          id: op.id,
          name: op.name,
          color: op.color,
          members: was?.members ?? [],
          ...(op.collapsed && { collapsed: true }),
        }),
      }
    }
    case 'group.edit': {
      const { t: _, id, ...p } = op
      return { ...s, groups: s.groups.map((g) => (g.id === id ? { ...g, ...p } : g)) }
    }
    case 'group.delete':
      return { ...s, groups: s.groups.filter((g) => g.id !== op.id) }
    case 'chat.order': {
      const { [op.ws]: _, ...rest } = s.chatOrder
      return { ...s, chatOrder: op.keys.length ? { ...rest, [op.ws]: op.keys } : rest }
    }
    case 'chat.pin':
      return s.chatPins.includes(op.key) === op.on
        ? s
        : { ...s, chatPins: op.on ? [...s.chatPins, op.key] : s.chatPins.filter((k) => k !== op.key) }
    case 'space.put': {
      const { t: _, before, ...x } = op,
        was = s.spaces.findIndex((y) => y.id === op.id),
        rest = s.spaces.filter((y) => y.id !== op.id),
        to = rest.findIndex((y) => y.id === before)
      const at = before === undefined && was >= 0 ? was : to >= 0 ? to : rest.length
      return { ...s, spaces: rest.toSpliced(at, 0, x) }
    }
    case 'space.delete':
      return { ...s, spaces: s.spaces.filter((x) => x.id !== op.id) }
  }
  return s
}

// serve → app: state: 1 first on every connection (the advert), then the snapshot once, then deltas against what was
// sent on that socket. drafts: null for one gone.
interface Delta {
  seen?: Record<string, number>
  drafts?: Record<string, { text: string; rev: number } | null>
  lost?: Snapshot['lost']
  shelf?: Shelf
}
export interface StateMsg {
  type: 'state'
  state: 1
  dbId: string
  snapshot?: Snapshot
  delta?: Delta
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export function delta(a: Snapshot, b: Snapshot): Delta | undefined {
  const d: Delta = {},
    seen = Object.entries(b.seen).filter(([k, n]) => a.seen[k] !== n),
    drafts: Delta['drafts'] = {}
  for (const [k, x] of Object.entries(b.drafts)) if (a.drafts[k]?.rev !== x.rev) drafts[k] = x
  for (const k of Object.keys(a.drafts)) if (!(k in b.drafts)) drafts[k] = null
  if (seen.length) d.seen = Object.fromEntries(seen)
  if (Object.keys(drafts).length) d.drafts = drafts
  if (!same(a.lost, b.lost)) d.lost = b.lost
  if (!same(a.shelf, b.shelf)) d.shelf = b.shelf
  return Object.keys(d).length ? d : undefined
}
export function applyDelta(s: Snapshot, d: Delta): Snapshot {
  const drafts = { ...s.drafts }
  for (const [k, x] of Object.entries(d.drafts ?? {})) x ? (drafts[k] = x) : delete drafts[k]
  return { ...s, seen: { ...s.seen, ...d.seen }, drafts, lost: d.lost ?? s.lost, shelf: d.shelf ?? s.shelf }
}
