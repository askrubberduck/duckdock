// The sidebar's terminals as spaces: a row is a space, a tree of groups (layout.ts) over the hosts' own terminals, of any
// host. A terminal in no space is a row of its own, kept nowhere till it is split, joined or ordered. Pure: the rows, and
// what a change of them writes (journal.ts space.put, space.delete; the store is state.ts).
import type { HostTerm } from '../protocol.ts'
import type { Op } from './journal.ts'
import { close, moveAt, open, panesOf, place, prune, rename, type Layout, type Side } from './layout.ts'
import type { Said } from './look.ts'

// name: the human's; '' shows its first terminal's.
export type Space = { id: string; name: string; tree: Layout }
// loose: a terminal in no space, its id the pane's.
export type SpaceRow = Space & { loose?: true }

// A terminal's pane: by its id, which no other terminal gets (a hostd before 0.18.0 gives none: by its number).
export const shellPane = (host: string, x: Pick<HostTerm, 'id' | 'n'>) => `shell:${host}/${x.id ?? `n${x.n}`}`
export const isShell = (pane: string) => pane.startsWith('shell:')
export const shellHost = (pane: string) => pane.slice('shell:'.length, pane.lastIndexOf('/'))

// The hosts' own terminals as read; null: not read.
type Lists = Record<string, HostTerm[] | null>
// A hostd before 0.18.0 gives a terminal no id, so its pane has the number. Once its host is updated, the pane is that of
// the terminal with this number.
export function byId(pane: string, lists: Lists) {
  const host = shellHost(pane),
    n = /\/n(\d+)$/.exec(pane)?.[1]
  const x = n && lists[host]?.find((y) => y.id !== undefined && y.n === Number(n))
  return x ? shellPane(host, x) : pane
}
// The same for the panes of the spaces, once in the store. One that has its place by its id too keeps that place. A
// number that no terminal has goes: the next one to get it is another.
export function allById(spaces: Space[], lists: Lists): Op[] {
  const placed = new Set(spaces.flatMap((s) => panesOf(s.tree)))
  const updated = (host: string) => lists[host]?.some((x) => x.id !== undefined)
  return spaces.flatMap((s): Op[] => {
    const old = panesOf(s.tree).filter((p) => /\/n\d+$/.test(p) && updated(shellHost(p)))
    if (!old.length) return []
    const tree = old.reduce((l, p) => {
      const to = byId(p, lists)
      return placed.has(to) ? close(l, p) : rename(l, p, to)
    }, s.tree)
    return [panesOf(tree).length ? { t: 'space.put', id: s.id, name: s.name, tree } : { t: 'space.delete', id: s.id }]
  })
}

// What a row says of its terminals: the state that asks for the human first.
const URGENT = ['blocked', 'note', 'error', 'done', 'working']
export const urgent = (said: (Said | undefined)[]) => URGENT.flatMap((s) => said.find((x) => x?.state === s) ?? [])[0]

const single = (pane: string): Layout => ({ panes: [pane], active: pane })

// The rows in order: the spaces, then the loose terminals. listed: the terminals that run, in their order. unknown: a
// host whose list is not known (offline, not read yet): its terminals keep their places.
export function rowsOf(spaces: Space[], listed: string[], unknown: (host: string) => boolean): SpaceRow[] {
  const free = new Set(listed),
    placed = new Set<string>()
  const rows: SpaceRow[] = []
  for (const s of spaces) {
    // two windows' changes may leave a terminal in two spaces: the first has it
    const live = panesOf(s.tree).filter((p) => !placed.has(p) && (free.has(p) || unknown(shellHost(p))))
    if (!live.length) continue
    live.forEach((p) => placed.add(p))
    rows.push({ ...s, tree: prune(s.tree, new Set(live)) })
  }
  return [
    ...rows,
    ...listed.filter((p) => !placed.has(p)).map((p): SpaceRow => ({ id: p, name: '', tree: single(p), loose: true })),
  ]
}
// The spaces whose terminals all ended, off the store.
export const ended = (spaces: Space[], rows: SpaceRow[]): Op[] =>
  spaces.filter((s) => !rows.some((r) => r.id === s.id)).map((s) => ({ t: 'space.delete', id: s.id }))
export const rowOf = (rows: SpaceRow[], pane: string) => rows.find((r) => panesOf(r.tree).includes(pane))

const put = (r: SpaceRow, newId: () => string, tree = r.tree, before?: string | null): Op => ({
  t: 'space.put',
  id: r.loose ? newId() : r.id,
  name: r.name,
  tree,
  ...(before !== undefined && { before }),
})
// pane out of its row: nothing to write for a loose one, which the row it goes to takes.
const without = (r: SpaceRow | undefined, pane: string, newId: () => string): Op[] => {
  if (!r || r.loose) return []
  const tree = close(r.tree, pane)
  return [panesOf(tree).length ? put(r, newId, tree) : { t: 'space.delete', id: r.id }]
}

// pane out of its space, for none.
export const left = (rows: SpaceRow[], pane: string, newId: () => string): Op[] =>
  without(rowOf(rows, pane), pane, newId)

export const retree = (r: SpaceRow, tree: Layout, newId: () => string): Op[] =>
  tree === r.tree ? [] : [put(r, newId, tree)]
export const renamed = (r: SpaceRow, name: string, newId: () => string): Op[] => [put({ ...r, name }, newId)]

// Where in a row a pane goes: beside the group of to (side), among its tabs (after), or into the row's first group.
export type Spot = { to: string; side: Side } | { to: string; after: boolean } | null
// pane, a new terminal's or another row's, into row r.
export function joined(rows: SpaceRow[], pane: string, r: SpaceRow, spot: Spot, newId: () => string): Op[] {
  const from = rowOf(rows, pane)
  const tree = !spot
    ? open(r.tree, pane)
    : 'side' in spot
      ? place(r.tree, pane, spot.to, spot.side)
      : moveAt(open(r.tree, pane, spot.to), pane, spot.to, spot.after)
  if (from?.id === r.id) return spot ? retree(r, tree, newId) : []
  return [...without(from, pane, newId), put(r, newId, tree)]
}
// The row at index at of the rows without it. The loose ones before it become spaces: a space sorts before them.
export function ordered(rows: SpaceRow[], r: SpaceRow, at: number, newId: () => string): Op[] {
  const rest = rows.filter((x) => x.id !== r.id),
    next = rest[at]
  if (next && !next.loose) return [put(r, newId, r.tree, next.id)]
  return [...rest.slice(0, at).flatMap((x) => (x.loose ? [put(x, newId)] : [])), put(r, newId, r.tree, null)]
}
// pane in a space of its own, at index at of the rows.
export function apart(rows: SpaceRow[], pane: string, at: number, newId: () => string): Op[] {
  const from = rowOf(rows, pane)
  const alone = from && panesOf(from.tree).length === 1
  if (alone) return ordered(rows, from, rows.indexOf(from) < at ? at - 1 : at, newId)
  const r: SpaceRow = { id: pane, name: '', tree: single(pane), loose: true }
  return [...without(from, pane, newId), ...ordered(rows, r, at, newId)]
}
