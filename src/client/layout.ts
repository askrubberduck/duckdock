// A workspace's area right of the sidebar as a tree of groups over pane keys (strings): a leaf is a group of tabs, one
// of them shown, folded (fold) to its tab row; a node splits its room in a row or a column, each kid's share in at
// (fractions that sum to 1). A folded group keeps its share. A dock group in a column of groups has a height of its own
// instead (px, dragged; none: the stylesheet's). A pane is in one group at most. Pure: the app keeps a tree per
// workspace (domains/layout.ts) and renders it (app/layout/split.tsx).
export type Group = { panes: string[]; active: string; fold?: true; px?: number }
export type Split = { dir: 'row' | 'col'; at: number[]; kids: Layout[] }
export type Layout = Group | Split

export const isGroup = (l: Layout): l is Group => 'panes' in l

// Pane keys, one grammar: "chat:<host/id>" any chat (a workspace's own, a subchat, a checker), "agent:<chat>#<call>" a
// chat's built-in subagent, "t<id>" a tab (app acts/tabs.ts), "term:<n>" a dock terminal, "panel:<kind>" a panel tab,
// "dock:<kind>" a dock tab (Run, Ports).
export const chatPane = (k: string) => `chat:${k}`
export const chatOf = (p: string) => (p.startsWith('chat:') ? p.slice(5) : undefined)
export const agentPane = (chat: string, call: string) => `agent:${chat}#${call}`
export function agentOf(p: string) {
  const i = p.indexOf('#')
  return p.startsWith('agent:') && i > 0 ? { parent: p.slice(6, i), call: p.slice(i + 1) } : undefined
}
export const isTabPane = (p: string) => /^t\d+$/.test(p)
const isTermPane = (p: string) => p.startsWith('term:')
export const panelPane = (kind: string) => `panel:${kind}`
export const panelKind = (p: string) => (p.startsWith('panel:') ? p.slice(6) : undefined)
export const DOCK_KINDS = ['run', 'ports'] as const // the dock's tabs but its terminals, in their order
export type DockKind = (typeof DOCK_KINDS)[number]
export const dockPane = (kind: DockKind) => `dock:${kind}`
export const dockKind = (p: string) => DOCK_KINDS.find((k) => p === `dock:${k}`)
const single = (pane: string): Group => ({ panes: [pane], active: pane })

// The groups in order: left to right, top to bottom.
export const groups = (l: Layout): Group[] => (isGroup(l) ? [l] : l.kids.flatMap(groups))
export const groupOf = (l: Layout, pane: string) => groups(l).find((g) => g.panes.includes(pane))
export const panesOf = (l: Layout) => groups(l).flatMap((g) => g.panes)

const mapGroups = (l: Layout, f: (g: Group) => Group): Layout =>
  isGroup(l) ? f(l) : { ...l, kids: l.kids.map((k) => mapGroups(k, f)) }

// g with only the panes that ok keeps; a gone active gives way to the next kept pane, else the one before it.
function keep(g: Group, ok: (p: string) => boolean): Group {
  const panes = g.panes.filter(ok)
  if (panes.length === g.panes.length) return g
  if (panes.includes(g.active)) return { ...g, panes }
  const i = g.panes.indexOf(g.active)
  const next = [...g.panes.slice(i + 1), ...g.panes.slice(0, Math.max(i, 0)).reverse()].find(ok)
  return { ...g, panes, active: next ?? panes[0] ?? '' }
}

const norm = (at: number[]) => {
  const sum = at.reduce((a, b) => a + b, 0)
  return sum > 0 ? at.map((x) => x / sum) : at.map(() => 1 / at.length)
}

// Empty groups dropped, a node of one kid replaced by it, a kid that splits the same way as its node merged into it
// (its shares scaled by its own). An empty tree is one empty group.
function tidy(l: Layout): Layout {
  if (isGroup(l)) return l
  const kids: Layout[] = [],
    at: number[] = []
  l.kids.forEach((k0, i) => {
    const k = tidy(k0),
      share = l.at[i]!
    if (isGroup(k) && !k.panes.length) return
    if (!isGroup(k) && k.dir === l.dir) return k.kids.forEach((kk, j) => (kids.push(kk), at.push(share * k.at[j]!)))
    kids.push(k)
    at.push(share)
  })
  if (!kids.length) return { panes: [], active: '' }
  if (kids.length === 1) return kids[0]!
  return { dir: l.dir, at: norm(at), kids }
}

// Only the panes in live; then tidy.
export const prune = (l: Layout, live: ReadonlySet<string>) => tidy(mapGroups(l, (g) => keep(g, (p) => live.has(p))))

// The default look (panes-split.html 1), the template: the panel's tabs over the dock's in a column right of all, the
// rest left of it; the column's width and the dock's height are the stylesheet's (domains/layout.ts width, Group px). A
// pane with no group to join: a column pane joins the last group that holds
// one of its family (panel, dock), any other pane the first group not of column panes only. None there, it gets the
// template's slot: a panel tab over the dock's group, a dock tab under the panel's, else a new group on its side of
// the tree (an empty tree: the tree).
export const isPanel = (p: string) => panelKind(p) !== undefined
export const isDock = (p: string) => dockKind(p) !== undefined || isTermPane(p)
export const isSide = (p: string) => isPanel(p) || isDock(p) // a pane of the right column's families
const kin = (pane: string) => (isPanel(pane) ? isPanel : isDock(pane) ? isDock : undefined)
function homeOf(l: Layout, pane: string) {
  const k = kin(pane)
  return k
    ? groups(l).findLast((g) => g.panes.some(k))
    : groups(l).find((g) => !g.panes.length || !g.panes.every(isSide))
}
function slot(l: Layout, pane: string): Layout {
  const k = kin(pane),
    other = k && (k === isPanel ? isDock : isPanel),
    by = other && groups(l).findLast((g) => g.panes.some(other))
  if (by) return place(l, pane, by.active, isPanel(pane) ? 'top' : 'bottom')
  return tidy({ dir: 'row', at: [0.5, 0.5], kids: isSide(pane) ? [l, single(pane)] : [single(pane), l] })
}

// pane shown (show) in its group; one not in the tree joins the group of near (else its home) at its end.
export function open(l: Layout, pane: string, near?: string, show = true): Layout {
  const at = groupOf(l, pane) ?? (near === undefined ? undefined : groupOf(l, near)) ?? homeOf(l, pane)
  if (!at) return slot(l, pane)
  return mapGroups(l, (g) =>
    g !== at
      ? g
      : {
          ...g,
          panes: g.panes.includes(pane) ? g.panes : [...g.panes, pane],
          active: show || !g.active ? pane : g.active,
        },
  )
}

// The chats' home group, as one of its panes: the group of the chat focused last (last), else the first group that holds
// one of chats; none: open's home.
export const chatHome = (l: Layout, chats: ReadonlySet<string>, last?: string) =>
  (last && groupOf(l, last) ? last : undefined) ?? panesOf(l).find((p) => chats.has(p))

// Membership applied to a stored tree: only the live panes stay (live: a pane of a disconnected host counts as live),
// and each pane of want (the workspace's tabbed chats, or its panel and dock tabs, in their order) that the tree does
// not place joins its home group (a chat: the chats'), at its end, not shown (shown in a new group).
export function fit(l: Layout, live: ReadonlySet<string>, want: string[], last?: string): Layout {
  const chats = new Set(want.filter((p) => !isSide(p)))
  let tree = prune(l, new Set([...live, ...want]))
  for (const p of want)
    if (!groupOf(tree, p)) tree = open(tree, p, isSide(p) ? undefined : chatHome(tree, chats, last), false)
  return tree
}

// The right column (the app's: under the PR's head, ⌘D folds it): the root row from the first kid of its last run of
// kids with a chatless group that holds a column pane to its end (a group dropped on its right joins it, so a drop on
// its right edge splits it; a chat's group with a terminal is the main area's), its first kid left to the main area; or the whole tree when its groups hold column panes only. A root that is no
// row has none (a column group dropped under a chat: the main area's). main: the rest (an empty group: none); cut: the
// root's kids before the column.
export function columnOf(l: Layout): { main: Layout; side?: Layout; cut: number } {
  if (groups(l).every((g) => g.panes.length && g.panes.every(isSide)))
    return { main: { panes: [], active: '' }, side: l, cut: 0 }
  if (isGroup(l) || l.dir !== 'row') return { main: l, cut: isGroup(l) ? 1 : l.kids.length }
  const has = (k: Layout) => groups(k).some((g) => chatless(g) && g.panes.some(isSide))
  let i = l.kids.findLastIndex(has)
  if (i < 1) return { main: l, cut: l.kids.length }
  while (i > 1 && has(l.kids[i - 1]!)) i--
  return { main: part(l, 0, i), side: part(l, i, l.kids.length), cut: i }
}
// Whether pane into the group of to would leave the column all the tree: the main area's last pane going there. The
// tree could no longer tell its column from its main area, so that move is refused.
export function strands(l: Layout, pane: string, to: string) {
  const { main, side } = columnOf(l),
    rest = panesOf(main)
  return !!side && !!groupOf(side, to) && rest.length === 1 && rest[0] === pane
}
// The root's kids from..to as a tree of their own.
function part(l: Split, from: number, to: number): Layout {
  const kids = l.kids.slice(from, to)
  return kids.length === 1 ? kids[0]! : { dir: l.dir, at: norm(l.at.slice(from, to)), kids }
}
// The tree with the node at path of the part of its root's kids from..to (columnOf's main or column) given new shares.
export function resizeIn(l: Layout, from: number, upTo: number, path: number[], at: number[]): Layout {
  if (isGroup(l)) return l
  const to = Math.min(upTo, l.kids.length)
  if (!from && to === l.kids.length) return resize(l, path, at)
  if (to - from === 1) return resize(l, [from, ...path], at)
  if (path.length) return resize(l, [from + path[0]!, ...path.slice(1)], at)
  const sum = l.at.slice(from, to).reduce((a, b) => a + b, 0),
    n = norm(at)
  return { ...l, at: l.at.map((x, i) => (i >= from && i < to ? n[i - from]! * sum : x)) }
}
// The groups that fold, a chat's never: the column's (⌘D, domains/layout.ts strip), a dock group (⌘J, its chevron).
function chatless(g: Group) {
  return !g.panes.some((p) => chatOf(p) !== undefined)
}
export function sideGroups(l: Layout) {
  const side = columnOf(l).side
  return side ? groups(side).filter(chatless) : []
}
export const isDockGroup = (g: Group) => chatless(g) && g.panes.some(isDock)
export const dockGroups = (l: Layout) => groups(l).filter(isDockGroup)
// All of gs folded, and one at least.
export const folded = (gs: Group[]) => gs.length > 0 && gs.every((g) => g.fold)
// gs folded (on) or open, their shares and heights kept.
export const fold = (l: Layout, gs: Group[], on: boolean) =>
  mapGroups(l, (g) => (!gs.includes(g) ? g : on ? { ...g, fold: true } : (({ fold: _, ...open }) => open)(g)))
// pane's group open.
export function unfold(l: Layout, pane: string) {
  const own = groupOf(l, pane)
  return own?.fold ? fold(l, [own], false) : l
}
// Each group that shows a pane not listed (a Ports tab with no port) shows its first listed pane instead.
export const showListed = (l: Layout, listed: (p: string) => boolean) =>
  mapGroups(l, (g) => (listed(g.active) ? g : { ...g, active: g.panes.find(listed) ?? g.active }))
// The group of pane given a height of its own (px), or the stylesheet's (none).
export const sized = (l: Layout, pane: string, px?: number) =>
  mapGroups(l, (g) =>
    !g.panes.includes(pane) ? g : px === undefined ? (({ px: _, ...rest }) => rest)(g) : { ...g, px },
  )

export const close = (l: Layout, pane: string) => tidy(mapGroups(l, (g) => keep(g, (p) => p !== pane)))

// pane into the group of to, shown there; its old group closes once empty.
export function move(l: Layout, pane: string, to: string) {
  const from = groupOf(l, pane)
  if (!from || from.panes.includes(to)) return l
  return tidy(
    open(
      mapGroups(l, (g) => keep(g, (p) => p !== pane)),
      pane,
      to,
    ),
  )
}

// pane before or after to in the group of to, shown there (a tab dropped on a tab row); its old group closes once empty.
export function moveAt(l: Layout, pane: string, to: string, after: boolean) {
  if (pane === to) return l
  return mapGroups(move(l, pane, to), (g) => {
    if (!g.panes.includes(to)) return g
    const panes = g.panes.filter((p) => p !== pane)
    panes.splice(panes.indexOf(to) + (after ? 1 : 0), 0, pane)
    return { ...g, panes, active: pane }
  })
}

// pane in a new group at side of the group of to, half of its room (a tab dropped on its edge); its old group closes once
// empty. A pane not in the tree comes in (a dock terminal). A group of one pane stays: beside itself is where it is.
export type Side = 'left' | 'right' | 'top' | 'bottom'
export function place(l: Layout, pane: string, to: string, side: Side): Layout {
  const at = groupOf(l, to)
  if (!at || (at.panes.length === 1 && at.panes[0] === pane)) return l
  const dir = side === 'left' || side === 'right' ? 'row' : 'col',
    first = side === 'left' || side === 'top',
    kids = (g: Group) => (first ? [single(pane), g] : [g, single(pane)])
  const go = (n: Layout): Layout => {
    if (n === at) return { dir, at: [0.5, 0.5], kids: kids(keep(n, (p) => p !== pane)) }
    return isGroup(n) ? keep(n, (p) => p !== pane) : { ...n, kids: n.kids.map(go) }
  }
  return tidy(go(l))
}

// pane in a new group after its own: right of it (row) or below it (col).
export const split = (l: Layout, pane: string, dir: Split['dir']) =>
  place(l, pane, pane, dir === 'row' ? 'right' : 'bottom')

// The group on a side of pane's own: the nearest one there that shares an edge's length with it, the longest shared first.
export function beside(l: Layout, pane: string, side: Side): Group | undefined {
  const all = boxes(l),
    me = all.find((x) => x.g.panes.includes(pane))
  if (!me) return
  const flat = side === 'left' || side === 'right',
    back = side === 'left' || side === 'top'
  const span = (b: Box, along: boolean) => (along ? [b.x, b.x + b.w] : [b.y, b.y + b.h]) as [number, number]
  const [from, to] = span(me.b, flat),
    [lo, hi] = span(me.b, !flat)
  return all
    .flatMap(({ g, b }) => {
      const [p, q] = span(b, flat),
        [r, s] = span(b, !flat)
      const gap = back ? from - q : p - to,
        shared = Math.min(hi, s) - Math.max(lo, r)
      return g !== me.g && gap > -1e-6 && shared > 1e-6 ? [{ g, gap, shared }] : []
    })
    .sort((a, b) => a.gap - b.gap || b.shared - a.shared)[0]?.g
}
// The groups of a and b in each other's places.
export function swap(l: Layout, a: string, b: string): Layout {
  const x = groupOf(l, a),
    y = groupOf(l, b)
  return x && y && x !== y ? mapGroups(l, (g) => (g === x ? y : g === y ? x : g)) : l
}

// The node at path (kid indexes from the root) given new shares.
function resize(l: Layout, path: number[], at: number[]): Layout {
  if (isGroup(l)) return l
  if (!path.length) return { ...l, at: norm(at) }
  const [i, ...rest] = path
  return { ...l, kids: l.kids.map((k, j) => (j === i ? resize(k, rest, at) : k)) }
}

// from renamed to (a restored tab's new key).
export const rename = (l: Layout, from: string, to: string) =>
  mapGroups(l, (g) =>
    g.panes.includes(from)
      ? { ...g, panes: g.panes.map((p) => (p === from ? to : p)), active: g.active === from ? to : g.active }
      : g,
  )

// The focused pane after was became l: kept if still there, else its old group's pane still there, else the first group.
export function refocus(was: Layout, l: Layout, focus: string) {
  if (groupOf(l, focus)) return focus
  const mates = groupOf(was, focus)?.panes ?? []
  const g = groups(l).find((x) => x.panes.some((p) => mates.includes(p))) ?? groups(l)[0]!
  return g.active
}

// Each group's box in the tree's room, as fractions of it.
export type Box = { x: number; y: number; w: number; h: number }
export function boxes(l: Layout, b: Box = { x: 0, y: 0, w: 1, h: 1 }): { g: Group; b: Box }[] {
  if (isGroup(l)) return [{ g: l, b }]
  let from = 0
  return l.kids.flatMap((k, i) => {
    const s = l.at[i]!,
      kb = l.dir === 'row' ? { ...b, x: b.x + from * b.w, w: s * b.w } : { ...b, y: b.y + from * b.h, h: s * b.h }
    from += s
    return boxes(k, kb)
  })
}

// A tree read back from storage (the app's own): a group's shown pane is one of its panes (none: an empty group), a
// pane in one group only, a node's shares finite and positive, one for each kid.
const shape = (v: unknown): v is Layout => {
  if (typeof v !== 'object' || v === null) return false
  if ('panes' in v)
    return (
      Array.isArray(v.panes)
      && v.panes.every((p) => typeof p === 'string')
      && 'active' in v
      && typeof v.active === 'string'
      && (v.panes.includes(v.active) || (!v.panes.length && v.active === ''))
      && (!('fold' in v) || v.fold === true)
      && (!('px' in v) || (typeof v.px === 'number' && Number.isFinite(v.px) && v.px > 0))
    )
  return (
    'dir' in v
    && (v.dir === 'row' || v.dir === 'col')
    && 'at' in v
    && Array.isArray(v.at)
    && v.at.length >= 1
    && v.at.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)
    && 'kids' in v
    && Array.isArray(v.kids)
    && v.kids.length === v.at.length
    && v.kids.every(shape)
  )
}
export const isLayout = (v: unknown): v is Layout => shape(v) && new Set(panesOf(v)).size === panesOf(v).length
