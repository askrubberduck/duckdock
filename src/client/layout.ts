// A workspace's main area as a tree of groups over pane keys (strings): a leaf is a group of tabs, one of them shown; a
// node splits its room in a row or a column, each kid's share in at (fractions that sum to 1). A pane is in one group
// at most. Pure: the app keeps a tree per workspace (layout-domain.ts) and renders it (app/layout/split.tsx).
export type Group = { panes: string[]; active: string }
export type Split = { dir: 'row' | 'col'; at: number[]; kids: Layout[] }
export type Layout = Group | Split

export const isGroup = (l: Layout): l is Group => 'panes' in l

// Pane keys, one grammar: "chat:<host/id>" any chat (a workspace's own, a subchat, a checker), "agent:<chat>#<call>" a
// chat's built-in subagent, "t<id>" a tab (app acts/tabs.ts), "term:<n>" a dock terminal, "panel:<kind>" a panel tab.
export const chatPane = (k: string) => `chat:${k}`
export const chatOf = (p: string) => (p.startsWith('chat:') ? p.slice(5) : undefined)
export const agentPane = (chat: string, call: string) => `agent:${chat}#${call}`
export function agentOf(p: string) {
  const i = p.indexOf('#')
  return p.startsWith('agent:') && i > 0 ? { parent: p.slice(6, i), call: p.slice(i + 1) } : undefined
}
export const isTabPane = (p: string) => /^t\d+$/.test(p)
export const isTermPane = (p: string) => p.startsWith('term:')
export const panelPane = (kind: string) => `panel:${kind}`
export const panelKind = (p: string) => (p.startsWith('panel:') ? p.slice(6) : undefined)
export const single = (pane: string): Group => ({ panes: [pane], active: pane })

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
  if (panes.includes(g.active)) return { panes, active: g.active }
  const i = g.panes.indexOf(g.active)
  const next = [...g.panes.slice(i + 1), ...g.panes.slice(0, Math.max(i, 0)).reverse()].find(ok)
  return { panes, active: next ?? panes[0] ?? '' }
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
      share = l.at[i] ?? 0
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

// pane shown (show) in its group; one not in the tree joins the group of near (else the first group) at its end.
export function open(l: Layout, pane: string, near?: string, show = true): Layout {
  const at = groupOf(l, pane) ?? (near === undefined ? undefined : groupOf(l, near)) ?? groups(l)[0]!
  return mapGroups(l, (g) =>
    g !== at
      ? g
      : {
          panes: g.panes.includes(pane) ? g.panes : [...g.panes, pane],
          active: show || !g.active ? pane : g.active,
        },
  )
}

// The chats' home group, as one of its panes: the group of the chat focused last (last), else the first group that holds
// one of chats; none: the first group.
const homeOf = (l: Layout, chats: ReadonlySet<string>, last?: string) =>
  (last && groupOf(l, last) ? last : undefined) ?? panesOf(l).find((p) => chats.has(p))

// Membership applied to a stored tree: only the live panes stay (live: a pane of a disconnected host counts as live),
// and each chat of chats (the workspace's tabbed chats, in their order) that the tree does not place joins the chats'
// home group, at its end, not shown (shown in an empty tree).
export function fit(l: Layout, live: ReadonlySet<string>, chats: string[], last?: string): Layout {
  const all = new Set(chats)
  let tree = prune(l, new Set([...live, ...chats]))
  for (const p of chats) if (!groupOf(tree, p)) tree = open(tree, p, homeOf(tree, all, last), false)
  return tree
}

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

// pane in a new group at side of the group of to, half of its room (a tab dropped on its edge); its old group closes once
// empty. A pane not in the tree comes in (a dock terminal). A group of one pane stays: beside itself is where it is.
export type Side = 'left' | 'right' | 'top' | 'bottom'
export function place(l: Layout, pane: string, to: string, side: Side): Layout {
  const at = groupOf(l, to)
  if (!at || (at.panes.length === 1 && at.panes[0] === pane)) return l
  const dir = side === 'left' || side === 'right' ? 'row' : 'col',
    kids = (g: Group) => (side === 'left' || side === 'top' ? [single(pane), g] : [g, single(pane)])
  const go = (n: Layout): Layout => {
    if (n === at) return { dir, at: [0.5, 0.5], kids: kids(keep(n, (p) => p !== pane)) }
    return isGroup(n) ? keep(n, (p) => p !== pane) : { ...n, kids: n.kids.map(go) }
  }
  return tidy(go(l))
}

// pane in a new group after its own: right of it (row) or below it (col).
export const split = (l: Layout, pane: string, dir: Split['dir']) =>
  place(l, pane, pane, dir === 'row' ? 'right' : 'bottom')

// The node at path (kid indexes from the root) given new shares.
export function resize(l: Layout, path: number[], at: number[]): Layout {
  if (isGroup(l)) return l
  if (!path.length) return at.length === l.kids.length ? { ...l, at: norm(at) } : l
  const [i, ...rest] = path
  return { ...l, kids: l.kids.map((k, j) => (j === i ? resize(k, rest, at) : k)) }
}

// from renamed to (a restored tab's new key).
export const rename = (l: Layout, from: string, to: string) =>
  mapGroups(l, (g) =>
    g.panes.includes(from)
      ? { panes: g.panes.map((p) => (p === from ? to : p)), active: g.active === from ? to : g.active }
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
    const s = l.at[i] ?? 0,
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
