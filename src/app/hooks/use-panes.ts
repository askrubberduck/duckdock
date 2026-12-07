// App's main area as groups of tabs (client/layout.ts), one tree for each workspace (layout-domain.ts): what shows where,
// the focused group, and the acts that open, split, move and close its panes. Panes: "chat" (the open chat), "t<id>"
// (a tab of acts/tabs.ts), "term:<n>" (a dock terminal moved in), "panel:<kind>" (a panel tab moved in), a chat's child
// moved out (childPane). Kept in localStorage by what each tab shows
// (stableOf): a file, a PR, All changes and a view come back with their workspace; a command's terminal does not.
import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'

import type { WsLayout } from '../../client/layout-domain.ts'
import {
  close,
  groupOf,
  groups,
  isGroup,
  move,
  open,
  panesOf,
  place,
  prune,
  refocus,
  rename,
  resize,
  single,
  split,
  type Side,
  type Split,
} from '../../client/layout.ts'
import { report, scope, useDomainValue } from '../../client/scope.ts'
import { key, state, type Key } from '../../client/store.ts'
import { stableOf, type TabActs, type TermTab } from '../acts/tabs.ts'
import type { DockTerm } from '../dock.tsx'
import { PANEL_ORDER, type PanelTab } from '../panes/registry.tsx'
import { layoutPref } from '../prefs.ts'
import type { WsRow } from './use-workspace.ts'

const DEFAULT: WsLayout = { tree: single('chat'), focus: 'chat' }
const TAB = /^t\d+$/
export const isTermPane = (p: string) => p.startsWith('term:')
// A panel tab (panes/registry.tsx panelPanes) moved into the main area: its tab leaves the panel while it is there.
export const panelPane = (k: PanelTab) => `panel:${k}`
export const panelOf = (p: string) => (p.startsWith('panel:') ? PANEL_ORDER.find((k) => p === panelPane(k)) : undefined)
// A chat's child (panes/sub.tsx): a subchat or a checker (its chat), or its agent's built-in subagent (its call).
export type Child = { sub: Key } | { parent: Key; call: string }
export const childPane = (c: Child) => ('sub' in c ? `chat:${c.sub}` : `agent:${c.parent}#${c.call}`)
export function childOf(p: string): Child | undefined {
  if (p.startsWith('chat:')) return { sub: p.slice(5) }
  const i = p.indexOf('#')
  if (p.startsWith('agent:') && i > 0) return { parent: p.slice(6, i), call: p.slice(i + 1) }
}
// A moved-out child whose chat its connected host no longer lists, or archived (a subagent: its parent's), goes; so
// does a subagent whose task ended and whose call the loaded events no longer hold (nothing of it left to show).
function childGone(p: string) {
  const c = childOf(p),
    k = c && ('sub' in c ? c.sub : c.parent)
  if (!c || !k) return false
  const i = k.lastIndexOf('/'),
    h = state.hosts.find((x) => x.name === k.slice(0, i)),
    s = h?.sessions.find((x) => x.id === k.slice(i + 1)),
    es = state.events.get(k)
  if (!h?.connected) return false
  if (!s || s.archivedAt) return true
  return (
    'call' in c
    && !s.tasks?.some((x) => x.tool === c.call)
    && !!es
    && !es.some((e) => e.type === 'tool_call' && e.id === c.call)
  )
}
// a stored tab's key, to open again (acts/tabs.ts restoreTab)
const restorable = (p: string) => p !== 'chat' && !TAB.test(p) && !isTermPane(p) && !panelOf(p) && !childOf(p)

void scope.emit('layouts.set', layoutPref.load()).catch(report)

// l with only the live panes, and adopt's that it lacks in the focused group (not shown).
function fit(l: WsLayout, live: ReadonlySet<string>, adopt: string[]): WsLayout {
  let tree = prune(l.tree, live)
  for (const p of adopt) tree = open(tree, p, l.focus, false)
  return { tree, focus: refocus(l.tree, tree, l.focus) }
}
const shownOf = (l: WsLayout) => groupOf(l.tree, l.focus)?.active ?? 'chat'

export function usePanes({
  wsKey,
  wsRow,
  tabs,
  wsTabs,
  phone,
  late,
}: {
  wsKey: string | null
  wsRow: WsRow | undefined
  tabs: TermTab[]
  wsTabs: TermTab[] // the tabs this workspace shows
  phone: boolean // one group on screen (layout/main-area.tsx): only the focused pane shows
  late: { restore: TabActs['restoreTab'] }
}) {
  const by = useDomainValue('layouts', (s) => s.by)
  const k = wsKey ?? ''
  const ids = wsTabs.map((x) => `t${x.id}`)
  // a terminal or a panel tab counts as live here while it is in the tree: final() drops an ended or a missing one
  const mine = by[k] ?? DEFAULT
  const kept = panesOf(mine.tree).filter((p) => isTermPane(p) || !!panelOf(p) || (!!childOf(p) && !childGone(p)))
  const early = fit(mine, new Set(['chat', ...ids, ...kept]), ['chat', ...ids])
  const cur = useRef(early)
  cur.current = early
  const commit = (next: WsLayout) => {
    cur.current = next
    void scope.emit('layouts.set', { ...scope.read('layouts').by, [k]: next }).catch(report)
  }
  // a tab not in the tree yet (being opened): shown on the next render, which has it (its setTabs went first); not
  // there then (another workspace's), dropped, so it never takes the view later
  const pend = useRef<string | null>(null)
  useLayoutEffect(() => {
    const p = pend.current
    pend.current = null
    if (p && ids.includes(p)) commit({ tree: open(cur.current.tree, p, cur.current.focus), focus: p })
  })
  // A workspace's stored tabs opened again, once, in their places.
  const stored = () => scope.read('layouts').by[k] // fresh: an effect before this one in the same flush may have set it
  useEffect(() => {
    const l = stored()
    const want = l && wsRow ? panesOf(l.tree).filter(restorable) : []
    if (!l || !wsRow || !want.length) return
    let tree = l.tree,
      focus = l.focus
    for (const p of want) {
      const id = late.restore(wsRow.host.name, wsRow.ws.id, p)
      if (id === null) tree = close(tree, p)
      else ((tree = rename(tree, p, `t${id}`)), focus === p && (focus = `t${id}`))
    }
    commit({ tree, focus: refocus(l.tree, tree, focus) })
  }, [k, wsRow && by[k]])
  // Saved by what each tab shows; a command's terminal and a closed tab dropped. A lone chat is no layout to keep, nor
  // a workspace that its connected host no longer lists.
  useEffect(() => {
    const gone = (w: string) => {
      const i = w.lastIndexOf('/'),
        h = state.hosts.find((x) => x.name === w.slice(0, i))
      return !!h?.connected && !h.workspaces.some((x) => x.id === w.slice(i + 1))
    }
    const byId = new Map(tabs.map((x) => [`t${x.id}`, x]))
    const name = (p: string) => (TAB.test(p) ? (byId.has(p) ? stableOf(byId.get(p)!) : null) : p)
    const out: Record<string, WsLayout> = {}
    for (const [w, l] of Object.entries(by)) {
      let tree = l.tree
      const keep = new Set<string>()
      for (const p of panesOf(tree)) {
        const s = childGone(p) ? null : name(p)
        if (s) ((tree = rename(tree, p, s)), keep.add(s))
      }
      tree = prune(tree, keep)
      if (w && !gone(w) && !(isGroup(tree) && tree.panes.length < 2))
        out[w] = { tree, focus: refocus(l.tree, tree, name(l.focus) ?? 'chat') }
    }
    layoutPref.save(out)
  }, [by, tabs])

  // An ended terminal (final) leaves the stored tree too: the next one of its number starts in the dock. So does a panel
  // tab that its workspace does not have (no git, no ticket).
  useEffect(() => {
    const s = stored(),
      gone = s ? panesOf(s.tree).filter((p) => (isTermPane(p) || panelOf(p)) && !groupOf(cur.current.tree, p)) : []
    if (!s || !gone.length) return
    const tree = gone.reduce(close, s.tree)
    commit({ tree, focus: refocus(s.tree, tree, s.focus) })
  })
  // into the group of to: a pane of the tree, or a dock terminal coming in
  const moveTo = (pane: string, to: string) => {
    const t = cur.current.tree
    commit({ tree: groupOf(t, pane) ? move(t, pane, to) : open(t, pane, to), focus: pane })
  }
  const [dragged, drag] = useState<string | null>(null) // a tab's pane on its way to a group (layout/split.tsx Drop)
  const terms = useRef<ReadonlySet<string> | null>(null) // the dock terminals final() last had
  // The tree after the dragged pane drops on the group of to (its edge: a new group there; its centre: into it); null:
  // the same tree, so no drop there.
  const dropped = (p: string, to: string, at: Side | 'centre') => {
    const t = cur.current.tree,
      n = at === 'centre' ? (groupOf(t, p) ? move(t, p, to) : open(t, p, to)) : place(t, p, to, at)
    return JSON.stringify(n) === JSON.stringify(t) ? null : n
  }
  // A drag whose tab went away (its terminal ended, its child removed) never sees its dragend: any drag's end or drop
  // ends it, and so does its pane gone. The drop's listener bubbles: in capture, its render would unmount the Drop under
  // the pointer before React gives that Drop the drop.
  useEffect(() => {
    if (!dragged) return
    if (!groupOf(cur.current.tree, dragged) && !panelOf(dragged) && terms.current && !terms.current.has(dragged))
      return drag(null)
    const end = () => drag(null)
    addEventListener('dragend', end, true)
    addEventListener('drop', end)
    return () => (removeEventListener('dragend', end, true), removeEventListener('drop', end))
  })
  // a phone's panel keeps its tabs (layout/main-area.tsx shownTree): a moved one focused shows the chat there
  const view = phone && panelOf(shownOf(early)) ? 'chat' : shownOf(early)
  return {
    view, // the focused group's shown pane
    shown: phone ? [view] : groups(early.tree).map((g) => g.active), // each group's
    canSplit: !phone && (groupOf(early.tree, early.focus)?.panes.length ?? 0) > 1,
    // Shows v in its group, focused; a pane not in the tree opens in the focused group.
    setView(a: SetStateAction<string>) {
      const c = cur.current,
        v = typeof a === 'function' ? a(shownOf(c)) : a
      if (v !== 'chat' && !groupOf(c.tree, v)) return void (pend.current = v)
      commit({ tree: open(c.tree, v, c.focus), focus: v })
    },
    // The panes this workspace's dock terminals still have (null: not listed yet, all kept), and whether it has each
    // panel tab (undefined: not known yet, kept); the tree to render.
    final(now: string[] | null, has: (k: PanelTab) => boolean | undefined) {
      const live = now && new Set(now)
      if (live) terms.current = live
      const ok = (p: string) => {
        const k = panelOf(p)
        return k ? has(k) !== false : !live || !isTermPane(p) || live.has(p)
      }
      const all = panesOf(cur.current.tree)
      if (all.every(ok)) return cur.current
      return (cur.current = fit(cur.current, new Set(all.filter(ok)), []))
    },
    has: (pane: string) => !!groupOf(cur.current.tree, pane),
    // a pane not in the tree in a new group right of near's (a moved-out child beside its chat); in it, focused
    detach(pane: string, near = 'chat') {
      const t = cur.current.tree
      commit({ tree: groupOf(t, pane) ? t : split(open(t, pane, near), pane, 'row'), focus: pane })
    },
    focus(pane: string) {
      const c = cur.current
      if (c.focus !== pane && groupOf(c.tree, pane)) commit({ tree: c.tree, focus: pane })
    },
    split: (pane: string, dir: Split['dir']) => commit({ tree: split(cur.current.tree, pane, dir), focus: pane }),
    move: moveTo,
    dragged: phone ? null : dragged,
    drag: phone ? undefined : drag, // a tab's drag starts and ends (layout/split.tsx dragTab); a phone's tabs do not drag
    canDrop: (to: string, at: Side | 'centre') => !!dragged && !!dropped(dragged, to, at),
    dropAt(to: string, at: Side | 'centre') {
      drag(null) // its tab may be gone by now (moved), so it never sees its dragend
      const tree = dragged && dropped(dragged, to, at)
      if (tree) commit({ tree, focus: dragged })
    },
    // out of the tree, its tab gone (a terminal: back to the dock)
    drop(pane: string) {
      const c = cur.current,
        tree = close(c.tree, pane)
      commit({ tree, focus: refocus(c.tree, tree, c.focus) })
    },
    // a dock terminal in a group of its workspace's tree
    away: (x: DockTerm) => {
      const l = by[key(x.host, x.id)]
      return !!l && panesOf(l.tree).includes(`term:${x.n}`)
    },
    // a panel tab of this workspace in a group (a phone's panel keeps all of its tabs)
    awayPanel: (x: PanelTab) => !phone && !!groupOf(cur.current.tree, panelPane(x)),
    // all the panes in one group (a tree that failed to render: layout/split.tsx SplitGuard)
    reset() {
      const c = cur.current
      commit({ tree: { panes: panesOf(c.tree), active: shownOf(c) }, focus: c.focus })
    },
    resize: (path: number[], at: number[]) => commit({ ...cur.current, tree: resize(cur.current.tree, path, at) }),
  }
}
export type Panes = ReturnType<typeof usePanes>
