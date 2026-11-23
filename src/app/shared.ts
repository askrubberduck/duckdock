// The app's seen marks, drafts and shelf (groups, pins, chat tab order and pins) in serve's state.db (client/state.ts), shared with the
// TUIs. Shown: serve's snapshot with this page's ops not yet answered over it. They wait in a journal of the page's own
// (journal.ts, as a TUI's: fresh id, seqs the store's high-water drops when resent after a lost reply), in memory, one
// batch in flight while connected. A reload drops them but the open draft's: its copy (keepCopy) comes back over the
// same db's snapshot if nothing wrote that draft since (a phone's page reloaded while the Mac slept).
import { applyDelta, applyShelf, journal, MAX_TEXT, validOp, type Batch, type Op } from '../client/journal.ts'
import type { Shelf } from '../client/sidebar.ts'
import type { Snapshot } from '../client/state.ts'
import { bump, notify, state, type SeenStore, notifyError } from '../client/store.ts'
import type { ClientUpdate } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { isKind } from '../protocol.ts'

export interface Serve {
  on(fn: (u: ClientUpdate) => void): unknown
  connected(): boolean
  stateApply(b: Batch): Promise<{ hi: number; revs: Record<string, number> } | { busy: true }>
}
const DRAFTS = 'duckdock.draft'

let db: string | undefined // the state.db's id; per page, as serve with another db reloads it
const jr = journal() // its id: the writer of this page's drafts (state.ts's conflict rule)
let snap: Snapshot | undefined
// Drafts shown from this page's edits until the store has them: the text and the rev it is typed over (the rev of the
// text shown before, then of this page's last write of it), never a snapshot's rev whose text was not shown.
const mine = new Map<string, { text: string; rev: number }>()
let shown = {
  drafts: new Map<string, string>(),
  shelf: { groups: [], pins: [], chatOrder: {}, chatPins: [] } as Shelf,
  lost: [] as Snapshot['lost'],
}
// Each shown drafts map's snapshot revs: an edit's base is the rev of the text the composer rendered, not of a newer
// snapshot it has not shown yet (renders lag show() by a frame).
const revsOf = new WeakMap<Map<string, string>, Map<string, number>>()
// The rev a draft's text was typed over: the shown map's while the rendered text is still the shown one (a re-render
// waits only for the open draft's text, drafts.ts), else the rendered map's.
const revOf = (rendered: Map<string, string>, k: string) =>
  revsOf.get(rendered.get(k) === shown.drafts.get(k) ? shown.drafts : rendered)?.get(k)
const known = new Map<string, number>() // seen seqs the store has or was sent

export const on = () => !!snap // the store's, from its first snapshot on
export const drafts = () => shown.drafts
export const shelf = (): Shelf => shown.shelf
export const lostOf = (k: string | undefined) => shown.lost.filter((x) => x.key === k)

// A draft merges into its key's op not sent yet (journal.ts). Before the first snapshot ops wait for it. One serve
// would refuse (a group name over its limit) is told and never queued: a refused batch is only ever a store that
// cannot write, and waits.
function push(...ops: Op[]) {
  if (!ops.length) return
  for (const op of ops) validOp(op) ? jr.push(op) : notify(t('shared.invalid'), 'error')
  show()
  void flush()
}
// seen: a seen moved too, one bump of both
function show(seen = false) {
  const at = snap ?? { drafts: {}, shelf: { groups: [], pins: [], chatOrder: {}, chatPins: [] }, lost: [] }
  const d = new Map(
    Object.entries(at.drafts)
      .filter(([, x]) => x.text)
      .map(([k, x]) => [k, x.text]),
  )
  for (const [k, m] of mine) m.text ? d.set(k, m.text) : d.delete(k)
  const ops = jr.j.ops
  const revs = new Map(Object.entries(at.drafts).map(([k, x]) => [k, x.rev]))
  for (const [k, m] of mine) revs.set(k, m.rev) // an overlay shown: its own rev, not the hidden snapshot's
  const next = {
    drafts: d,
    shelf: ops.reduce(applyShelf, at.shelf),
    lost: at.lost.filter((x) => !ops.some((op) => op.t === 'lost.dismiss' && op.id === x.id)),
  }
  // An ack or echo of what is shown already changes nothing on screen: the shown objects stay, no frame. The revs move
  // all the same, onto the drafts map the composer renders. A drafts change bumps drafts, not app: App reads the open
  // draft alone (drafts.ts).
  const sameDrafts =
      next.drafts.size === shown.drafts.size && [...next.drafts].every(([k, v]) => shown.drafts.get(k) === v),
    sameRest =
      JSON.stringify(next.shelf) === JSON.stringify(shown.shelf)
      && next.lost.length === shown.lost.length
      && next.lost.every((x, i) => x.id === shown.lost[i]!.id)
  revsOf.set(sameDrafts ? shown.drafts : d, revs)
  shown = {
    drafts: sameDrafts ? shown.drafts : d,
    shelf: sameRest ? shown.shelf : next.shelf,
    lost: sameRest ? shown.lost : next.lost,
  }
  const ss = [
    ...(seen ? ['tree' as const] : []),
    ...(sameDrafts ? [] : ['drafts' as const]),
    ...(sameRest ? [] : ['app' as const]),
  ]
  if (ss.length) bump(...ss)
}
let client: Serve
async function flush() {
  if (!snap || !client.connected()) return // the next connection's snapshot sends it
  const b = jr.take()
  if (!b) return // none, or one in flight
  let r: Awaited<ReturnType<Serve['stateApply']>>
  try {
    r = await client.stateApply(b)
  } catch (e) {
    jr.fail()
    if (isKind(e, 'disconnected')) return void flush() // its snapshot found this batch in flight: sent again, same seqs
    return void notifyError(e) // kept, shown; sent again on the next connection
  }
  if ('busy' in r) return void (jr.fail(), setTimeout(flush, 250))
  jr.ack(r.hi)
  for (const k of new Set(b.ops.flatMap((o) => (o.t === 'draft' ? [o.key] : [])))) {
    const m = mine.get(k),
      rev = r.revs[k],
      text = b.ops.findLast((o): o is Extract<Op, { t: 'draft' }> => o.t === 'draft' && o.key === k)?.text
    if (!m) continue
    if (rev !== undefined) m.rev = rev // none: another writer's text since, which the snapshot shows
    if (m.text !== text || jr.pending(k)) continue // typed on since
    mine.delete(k)
    if (rev !== undefined && rev > (snap.drafts[k]?.rev ?? 0))
      snap = applyDelta(snap, { drafts: { [k]: { text: m.text, rev } } })
  }
  show()
  void flush()
}

// A text over serve's limit is shown, not sent, and told. rendered: the map the edited composer showed.
export function setDrafts(fn: (m: Map<string, string>) => Map<string, string>, rendered = shown.drafts) {
  const was = shown.drafts,
    now = fn(was),
    ops: Op[] = []
  for (const k of new Set([...was.keys(), ...now.keys()])) {
    const text = now.get(k) ?? ''
    if ((was.get(k) ?? '') === text) continue
    mine.set(k, { text, rev: mine.get(k)?.rev ?? revOf(rendered, k) ?? 0 })
    if (text.length > MAX_TEXT) notify(t('shared.tooLong'), 'error')
    else ops.push({ t: 'draft', key: k, text, base: mine.get(k)!.rev })
  }
  ops.length ? push(...ops) : show()
}
export const shelfOp = (...ops: Op[]) => push(...ops)
export const dismissLost = (id: number) => push({ t: 'lost.dismiss', id })
// For main.rs's error page and the next page load (restoreCopy): the open draft's text, the rev it is typed over, the db.
export function keepCopy(m: Map<string, string>, open: string | undefined) {
  try {
    localStorage.setItem(
      DRAFTS,
      JSON.stringify({ k: open, text: (open && m.get(open)) || '', rev: (open && revOf(m, open)) || 0, db }),
    )
  } catch {}
}
function restoreCopy() {
  let c: { k?: string; text?: string; rev?: number; db?: string } | null = null
  try {
    c = JSON.parse(localStorage.getItem(DRAFTS) ?? 'null')
  } catch {}
  const k = c?.k,
    text = c?.text
  if (!k || !text || c!.db !== db) return
  const at = snap!.drafts[k]
  if (at?.text === text || (at?.rev ?? 0) !== (c!.rev ?? 0)) return // it got through, or another writer's text since
  setDrafts((m) => new Map(m).set(k, text))
}

// Whether a seen moved on another device: its show() bumps the tree too (the unread marks).
function mergeSeen(seen: Record<string, number> = {}) {
  let more = false
  for (const [k, n] of Object.entries(seen)) {
    if (n > (known.get(k) ?? 0)) known.set(k, n)
    if (n > (state.seen.get(k) ?? 0)) (state.seen.set(k, n), (more = true))
  }
  return more
}
const seen: SeenStore = {
  load: () => (Object.keys(snap!.seen).length ? { ...snap!.seen } : undefined),
  save: (all) =>
    push(
      ...Object.entries(all)
        .filter(([k, n]) => n > (known.get(k) ?? 0))
        .map(([k, n]): Op => (known.set(k, n), { t: 'seen', key: k, seq: n })),
    ),
}

// Resolves with the seen store for connect() once serve's first snapshot is in.
export function startShared(c: Serve, reload = () => location.reload()): Promise<SeenStore> {
  client = c
  const ready = Promise.withResolvers<SeenStore>()
  c.on((u) => {
    if (u.type !== 'state') return
    if (db === undefined) db = u.dbId
    else if (db !== u.dbId) return reload()
    if (u.snapshot) {
      const first = !snap
      snap = u.snapshot
      const moved = mergeSeen(snap.seen)
      if (first) ready.resolve(seen)
      show(moved)
      if (first) restoreCopy()
      void flush()
    } else if (u.delta && snap) {
      snap = applyDelta(snap, u.delta)
      show(mergeSeen(u.delta.seen))
    }
  })
  return ready.promise
}
