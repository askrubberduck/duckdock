// App's main area as groups of tabs (client/layout.ts), one tree for each workspace (layout-domain.ts): what shows where,
// the focused group, and the acts that open, split, move and close its panes. Panes (layout.ts keys): each of the
// workspace's chats with a tab ("chat:<key>", placed by layout.ts fit), "t<id>" (a tab of acts/tabs.ts), "term:<n>" (a
// dock terminal moved in), "panel:<kind>" (a panel tab moved in), a chat's child moved out (childPane). The focused chat
// is the selected one. Kept in localStorage by what each tab shows (stableOf): a file, a PR, All changes and a view come
// back with their workspace; a command's terminal does not.
import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'

import { focusIn, type WsLayout } from '../../client/layout-domain.ts'
import {
  agentOf,
  agentPane,
  chatOf,
  chatPane,
  close,
  fit,
  groupOf,
  groups,
  isGroup,
  isTabPane,
  isTermPane,
  move,
  open,
  panelKind,
  panelPane,
  panesOf,
  place,
  prune,
  refocus,
  rename,
  resize,
  split,
  type Layout,
  type Side,
  type Split,
} from '../../client/layout.ts'
import { report, scope, useDomainValue } from '../../client/scope.ts'
import { key, select, state, type Key } from '../../client/store.ts'
import { stableOf, type TabActs, type TermTab } from '../acts/tabs.ts'
import type { DockTerm } from '../dock.tsx'
import { PANEL_ORDER, type PanelTab } from '../panes/registry.tsx'
import { layoutPref } from '../prefs.ts'
import type { WsRow } from './use-workspace.ts'

// no pane focused: the new chat, or a workspace with no chat
const DEFAULT: WsLayout = { tree: { panes: [], active: '' }, focus: '' }
// A panel tab (panes/registry.tsx panelPanes) moved into the main area (layout.ts panelPane): its tab leaves the panel
// while it is there.
export const panelOf = (p: string) => PANEL_ORDER.find((k) => k === panelKind(p))
// A chat's child (panes/sub.tsx): a subchat or a checker (its chat), or its agent's built-in subagent (its call).
export type Child = { sub: Key } | { parent: Key; call: string }
export const childPane = (c: Child) => ('sub' in c ? chatPane(c.sub) : agentPane(c.parent, c.call))
export function childOf(p: string): Child | undefined {
  const k = chatOf(p)
  return k ? { sub: k } : agentOf(p)
}
// A chat's pane whose chat its connected host no longer lists, or archived (a subagent: its parent's), goes; so does a
// subagent whose task ended and whose call the loaded events no longer hold (nothing of it left to show).
function paneGone(p: string) {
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
const restorable = (p: string) => !isTabPane(p) && !isTermPane(p) && !panelOf(p) && !childOf(p)

void scope.emit('layouts.set', layoutPref.load()).catch(report)

// The focus once was's tree became tree; none stays none.
const refocused = (was: WsLayout, tree: Layout, focus = was.focus) => (focus ? refocus(was.tree, tree, focus) : '')
// l fitted (layout.ts fit), and the tabs it lacks in the focused group (not shown).
function fitted(l: WsLayout, live: ReadonlySet<string>, chats: string[], tabs: string[]): WsLayout {
  let tree = fit(l.tree, live, chats, l.chat)
  for (const p of tabs) if (!groupOf(tree, p)) tree = open(tree, p, l.focus, false)
  // a chat that is gone is no last chat (lastChatOf), nor the phone's
  return { ...l, tree, focus: refocused(l, tree), chat: l.chat && groupOf(tree, l.chat) ? l.chat : undefined }
}
const shownOf = (l: WsLayout) => groupOf(l.tree, l.focus)?.active ?? ''

export function usePanes({
  wsKey,
  wsRow,
  tabs,
  wsTabs,
  tops: chats,
  phone,
  late,
}: {
  wsKey: string | null
  wsRow: WsRow | undefined
  tabs: TermTab[]
  wsTabs: TermTab[] // the tabs this workspace shows
  tops: string[] // the panes of the workspace's own chats (use-workspace.ts tops), in their order
  phone: boolean // one group on screen (layout/main-area.tsx): only the focused pane shows
  late: { restore: TabActs['restoreTab']; leave: () => void } // leave: the new chat's form, for a chat focused
}) {
  const by = useDomainValue('layouts', (s) => s.by)
  const k = wsKey ?? ''
  const ids = wsTabs.map((x) => `t${x.id}`)
  const tops = new Set(chats)
  // a terminal or a panel tab counts as live here while it is in the tree: final() drops an ended or a missing one
  const mine = by[k] ?? DEFAULT
  const kept = panesOf(mine.tree).filter((p) => isTermPane(p) || !!panelOf(p) || (!!childOf(p) && !paneGone(p)))
  let early = fitted(mine, new Set([...ids, ...kept]), chats, ids)
  // the selected chat, picked elsewhere (the sidebar, a notification, a key), shows focused
  const sel = state.selected ? chatPane(state.selected) : ''
  if (tops.has(sel) && early.chat !== sel) early = focusIn({ ...early, tree: open(early.tree, sel) }, sel, true)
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
    if (p && ids.includes(p)) commit({ ...cur.current, tree: open(cur.current.tree, p, cur.current.focus), focus: p })
  })
  // the chat the selection focused, kept for coming back (layout-domain.ts lastChatOf)
  useEffect(() => {
    if (k && early.chat && by[k]?.chat !== early.chat) commit(early)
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
    commit({ ...l, tree, focus: refocused(l, tree, focus) })
  }, [k, wsRow && by[k]])
  // Saved by what each tab shows; a command's terminal and a closed tab dropped. One group of chats with none focused is
  // no layout to keep (fit makes it again), nor a workspace that its connected host no longer lists.
  useEffect(() => {
    const gone = (w: string) => {
      const i = w.lastIndexOf('/'),
        h = state.hosts.find((x) => x.name === w.slice(0, i))
      return !!h?.connected && !h.workspaces.some((x) => x.id === w.slice(i + 1))
    }
    const byId = new Map(tabs.map((x) => [`t${x.id}`, x]))
    const name = (p: string) => (isTabPane(p) ? (byId.has(p) ? stableOf(byId.get(p)!) : null) : p)
    const out: Record<string, WsLayout> = {}
    for (const [w, l] of Object.entries(by)) {
      let tree = l.tree
      const keep = new Set<string>()
      for (const p of panesOf(tree)) {
        const s = paneGone(p) ? null : name(p)
        if (s) ((tree = rename(tree, p, s)), keep.add(s))
      }
      tree = prune(tree, keep)
      if (w && !gone(w) && (l.chat || !(isGroup(tree) && tree.panes.every((p) => chatOf(p)))))
        out[w] = { ...l, tree, focus: refocused(l, tree, name(l.focus) ?? '') }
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
    commit({ ...s, tree, focus: refocused(s, tree) })
  })
  // Focuses p in next: a workspace's own chat focused is the selected one (layout-domain.ts focusIn), the new chat's
  // form left as a pick does (acts/workspace.ts pickChat).
  const focusOn = (next: WsLayout, p: string) => {
    commit(focusIn(next, p, tops.has(p)))
    const c = chatOf(p)
    if (!c || !tops.has(p)) return
    late.leave()
    if (state.selected !== c) select(c)
  }
  // into the group of to: a pane of the tree, or a dock terminal coming in
  const moveTo = (pane: string, to: string) => {
    const t = cur.current.tree
    focusOn({ ...cur.current, tree: groupOf(t, pane) ? move(t, pane, to) : open(t, pane, to) }, pane)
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
  // App's "chat": a workspace's own chat, or none (the new chat); a phone's panel keeps its tabs (layout/main-area.tsx
  // shownTree): a moved one focused shows the chat there
  const asView = (p: string) => (!p || tops.has(p) || (phone && !!panelOf(p)) ? 'chat' : p)
  const pane = shownOf(early)
  return {
    view: asView(pane), // the focused group's shown pane, "chat" for a workspace's own chat
    pane, // the focused group's shown pane as it is ('': none)
    tops, // the panes of the workspace's own chats
    shown: phone ? [panelOf(pane) ? (early.chat ?? '') : pane] : groups(early.tree).map((g) => g.active), // each group's
    canSplit: !phone && (groupOf(early.tree, early.focus)?.panes.length ?? 0) > 1,
    // Shows v in its group, focused; a pane not in the tree opens in the focused group. "chat": the selected chat's
    // pane, else the chat's focused last, the selection kept (a chat just picked comes in on the next render); none of
    // them: no pane (the new chat).
    setView(a: SetStateAction<string>) {
      const c = cur.current,
        v = typeof a === 'function' ? a(asView(shownOf(c))) : a
      if (v === 'chat') {
        const p = [state.selected && chatPane(state.selected), c.chat].find((x) => !!x && !!groupOf(c.tree, x))
        return commit(p ? focusIn({ ...c, tree: open(c.tree, p) }, p, true) : { ...c, focus: '' })
      }
      if (!groupOf(c.tree, v)) return void (pend.current = v)
      focusOn({ ...c, tree: open(c.tree, v, c.focus) }, v)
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
      const c = cur.current,
        all = panesOf(c.tree)
      if (all.every(ok)) return c
      const tree = prune(c.tree, new Set(all.filter(ok)))
      return (cur.current = { ...c, tree, focus: refocused(c, tree) })
    },
    has: (pane: string) => !!groupOf(cur.current.tree, pane),
    // a pane not in the tree in a new group right of near's (a moved-out child beside its chat); in it, focused
    detach(pane: string, near = cur.current.chat) {
      const t = cur.current.tree
      commit({ ...cur.current, tree: groupOf(t, pane) ? t : split(open(t, pane, near), pane, 'row'), focus: pane })
    },
    focus(pane: string) {
      const c = cur.current
      if (c.focus !== pane && groupOf(c.tree, pane)) focusOn(c, pane)
    },
    split: (pane: string, dir: Split['dir']) =>
      focusOn({ ...cur.current, tree: split(cur.current.tree, pane, dir) }, pane),
    move: moveTo,
    dragged: phone ? null : dragged,
    drag: phone ? undefined : drag, // a tab's drag starts and ends (layout/split.tsx dragTab); a phone's tabs do not drag
    canDrop: (to: string, at: Side | 'centre') => !!dragged && !!dropped(dragged, to, at),
    dropAt(to: string, at: Side | 'centre') {
      drag(null) // its tab may be gone by now (moved), so it never sees its dragend
      const tree = dragged && dropped(dragged, to, at)
      if (tree) focusOn({ ...cur.current, tree }, dragged)
    },
    // out of the tree, its tab gone (a terminal: back to the dock)
    drop(pane: string) {
      const c = cur.current,
        tree = close(c.tree, pane)
      commit({ ...c, tree, focus: refocused(c, tree) })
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
      const c = cur.current,
        panes = panesOf(c.tree)
      commit({ ...c, tree: { panes, active: shownOf(c) || (panes[0] ?? '') } })
    },
    resize: (path: number[], at: number[]) => commit({ ...cur.current, tree: resize(cur.current.tree, path, at) }),
  }
}
export type Panes = ReturnType<typeof usePanes>
