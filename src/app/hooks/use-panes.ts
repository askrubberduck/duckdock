// App's area right of the sidebar as groups of tabs (client/layout.ts), one tree for each workspace (layout-domain.ts):
// what shows where, the focused group, what is folded, and the acts that open, split, move, fold and close its panes.
// Panes (layout.ts keys): each of the workspace's chats with a tab ("chat:<key>"), its panel tabs ("panel:<kind>") and
// dock tabs ("dock:<kind>", "term:<n>"), all placed by layout.ts fit, "t<id>" (a tab of acts/tabs.ts), a chat's child
// moved out (childPane). The focused chat is the selected one. Kept in localStorage by what each tab shows (stableOf): a
// file, a PR, All changes and a view come back with their workspace; a command's terminal does not.
import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'

import { focusIn, inMain, sideIn, type WsLayout } from '../../client/layout-domain.ts'
import {
  agentOf,
  agentPane,
  chatOf,
  chatPane,
  close,
  columnOf,
  dockGroups,
  fit,
  fold,
  folded,
  groupOf,
  groups,
  isDock,
  isPanel,
  isSide,
  isTabPane,
  move,
  open,
  panelKind,
  panelPane,
  panesOf,
  place,
  prune,
  refocus,
  rename,
  resizeIn,
  showListed,
  sideGroups,
  sized,
  split,
  strands,
  unfold,
  type Group,
  type Layout,
  type Side,
  type Split,
} from '../../client/layout.ts'
import { report, scope, useDomainValue } from '../../client/scope.ts'
import { select, state, type Key } from '../../client/store.ts'
import { stableOf, type TabActs, type TermTab } from '../acts/tabs.ts'
import type { Docked } from '../dock.tsx'
import { PANEL_ORDER, type PanelTab } from '../panes/registry.tsx'
import { layoutPref } from '../prefs.ts'
import type { useLayout } from './use-layout.ts'
import type { WsRow } from './use-workspace.ts'

// no pane focused: the new chat, or a workspace with no chat
const DEFAULT: WsLayout = { tree: { panes: [], active: '' }, focus: '' }
// A panel tab's kind (panes/registry.tsx panelPanes, layout.ts panelPane).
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
const restorable = (p: string) => !isTabPane(p) && !isSide(p) && !childOf(p)

void scope.emit('layouts.set', layoutPref.load()).catch(report)

// The focus once was's tree became tree; none stays none.
const refocused = (was: WsLayout, tree: Layout, focus = was.focus) => (focus ? refocus(was.tree, tree, focus) : '')
// The focused pane, where a new tab opens beside it: none in the right column (the tab goes to the main area).
const nearOf = (l: WsLayout) => (inMain(l.tree, l.focus) ? l.focus : undefined)
// pane shown in tree, its group open, and the column with it when ⌘D folded the column (a move into a folded group, a
// strip's label).
const reveal = (l: WsLayout, tree: Layout, pane: string): WsLayout => ({
  ...l,
  tree: unfold(tree, pane),
  strip: l.strip && !groupOf(columnOf(tree).side ?? DEFAULT.tree, pane) ? true : undefined,
})
// l fitted (layout.ts fit), and the tabs it lacks in the focused group (not shown).
function fitted(l: WsLayout, live: ReadonlySet<string>, want: string[], tabs: string[]): WsLayout {
  let tree = fit(l.tree, live, want, l.chat)
  for (const p of tabs) if (!groupOf(tree, p)) tree = open(tree, p, nearOf(l), false)
  // a chat that is gone is no last chat (lastChatOf), nor the phone's
  return { ...l, tree, focus: refocused(l, tree), chat: l.chat && groupOf(tree, l.chat) ? l.chat : undefined }
}
const shownOf = (l: WsLayout) => groupOf(l.tree, l.focus)?.active ?? ''
// The tree as it shows (layout/main-area.tsx): its main area and its right column (layout.ts columnOf). A phone's main
// area is one group of all the panes but the column's, the focused one shown (a column pane focused: the chat); its
// column one group of the panel tabs, the one shown last there shown (its dock: dock.tsx Dock). ⌘D (strip) folds the
// column's chatless groups.
export function areaOf(l: WsLayout, phone: boolean): ReturnType<typeof columnOf> {
  if (!phone) return columnOf(l.strip ? fold(l.tree, sideGroups(l.tree), true) : l.tree)
  const all = panesOf(l.tree),
    on = groupOf(l.tree, l.focus)?.active,
    ps = all.filter(isPanel)
  return {
    main: { panes: all.filter((p) => !isSide(p)), active: on !== undefined && !isSide(on) ? on : (l.chat ?? '') },
    side: ps.length
      ? { panes: ps, active: groups(l.tree).findLast((g) => isPanel(g.active))?.active ?? ps[0]! }
      : undefined,
    cut: 0,
  }
}

export function usePanes({
  wsKey,
  wsRow,
  tabs,
  wsTabs,
  tops: chats,
  layout,
  late,
}: {
  wsKey: string | null
  wsRow: WsRow | undefined
  tabs: TermTab[]
  wsTabs: TermTab[] // the tabs this workspace shows
  tops: string[] // the panes of the workspace's own chats (use-workspace.ts tops), in their order
  // phone: one group on screen (layout/main-area.tsx), only the focused pane shows; rightOpen: a drawer open, or the
  // narrow window's fold off
  layout: Pick<ReturnType<typeof useLayout>, 'phone' | 'tablet' | 'rightOpen' | 'drawers' | 'setUnfold'>
  late: { restore: TabActs['restoreTab']; leave: () => void } // leave: the new chat's form, for a chat focused
}) {
  const { phone } = layout,
    drawer = phone || layout.tablet // the column a drawer or a pane of its own: no fold
  const by = useDomainValue('layouts', (s) => s.by)
  const k = wsKey ?? ''
  const ids = wsTabs.map((x) => `t${x.id}`)
  const tops = new Set(chats)
  // a dock or a panel tab counts as live here while it is in the tree: final() drops an ended or a missing one. A panel
  // tab of a kind the panel does not have (panelOf) is not: this is where it goes.
  const mine = by[k] ?? DEFAULT
  const kept = panesOf(mine.tree).filter((p) => isDock(p) || !!panelOf(p) || (!!childOf(p) && !paneGone(p)))
  let early = fitted(mine, new Set([...ids, ...kept]), chats, ids)
  // the selected chat, picked elsewhere (the sidebar, a notification, a key), shows focused
  const sel = state.selected ? chatPane(state.selected) : ''
  if (tops.has(sel) && early.chat !== sel) early = focusIn({ ...early, tree: open(early.tree, sel) }, sel, true)
  // the right column folded down to a strip of its tab labels (layout/main-area.tsx): a desktop's, by the narrow
  // window's fold, or by ⌘D when it holds no chat; with one, ⌘D folds the others to their tab rows
  const area = areaOf(early, phone)
  const strip = !drawer && !!area.side && (!layout.rightOpen || (!!early.strip && folded(groups(area.side))))
  // the right column shows: its drawer open, or not a strip
  const rightOpen = drawer ? layout.rightOpen : layout.rightOpen && !strip
  const columnShown = rightOpen && !!wsRow
  // the right column hidden: its group's focus mark goes (kept so: the effect below), the main area's focus stays
  const hid = !!early.side && !columnShown
  if (hid) early = { ...early, side: undefined }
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
    if (p && ids.includes(p)) commit({ ...cur.current, tree: open(cur.current.tree, p, nearOf(cur.current)), focus: p })
  })
  // the chat the selection focused, kept for coming back (layout-domain.ts lastChatOf); a hidden column's mark dropped
  useEffect(() => {
    if (k && ((early.chat && by[k]?.chat !== early.chat) || hid)) commit(early)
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
  // Saved by what each tab shows; a command's terminal and a closed tab dropped. With no chat focused, the chats in one
  // group and the panel tabs in the column (fit makes it again) are no layout to keep, nor a workspace that its
  // connected host no longer lists.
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
      // fit's own tree from its panes: the default look
      const plain =
        panesOf(tree).every((p) => chatOf(p) || isSide(p))
        && JSON.stringify(tree) === JSON.stringify(fit(DEFAULT.tree, new Set(), panesOf(tree)))
      if (w && !gone(w) && (l.chat || !plain || l.width || l.strip))
        out[w] = { ...l, side: undefined, tree, focus: refocused(l, tree, name(l.focus) ?? '') }
    }
    layoutPref.save(out)
  }, [by, tabs])

  // The stored tree follows final's: an ended terminal leaves it, so does a panel or dock tab that its workspace does
  // not have (no git, no ticket, no ports), and one it lists comes in (fit). The next render's tree then has them from
  // the start, and so does what it shows (shown).
  useEffect(() => {
    const s = stored() ?? DEFAULT,
      f = cur.current.tree
    const gone = panesOf(s.tree).filter((p) => isSide(p) && !groupOf(f, p)),
      want = panesOf(f).filter((p) => isSide(p) && !groupOf(s.tree, p))
    if (!k || (!gone.length && !want.length)) return
    const left = gone.reduce(close, s.tree),
      tree = fit(left, new Set(panesOf(left)), want)
    commit({ ...s, tree, focus: refocused(s, tree) })
  })
  // Focuses p in next: a workspace's own chat focused is the selected one (layout-domain.ts focusIn), the new chat's
  // form left as a pick does (acts/workspace.ts pickChat). Another pane of the right column only marks its group (side):
  // the view, the chat's keys and the new chat's form stay with the main area.
  const focusOn = (next: WsLayout, p: string) => {
    const col = !phone && !tops.has(p) && columnOf(next.tree).side
    if (col && groupOf(col, p)) return commit(sideIn(next, p))
    commit(focusIn(next, p, tops.has(p)))
    const c = chatOf(p)
    if (!c || !tops.has(p)) return
    late.leave()
    if (state.selected !== c) select(c)
  }
  // into the group of to
  const moveTo = (pane: string, to: string) => {
    const t = cur.current.tree
    if (!strands(t, pane, to)) focusOn(reveal(cur.current, move(t, pane, to), pane), pane)
  }
  // gs folded (on) or open; on undefined: open if all of them are folded, else folded
  const foldIn = (gs: (l: Layout) => Group[], on?: boolean) => {
    const t = cur.current.tree
    commit({ ...cur.current, tree: fold(t, gs(t), on ?? !folded(gs(t))) })
  }
  const [dragged, drag] = useState<string | null>(null) // a tab's pane on its way to a group (layout/split.tsx Drop)
  // The tree after the dragged pane drops on the group of to (its edge: a new group there; its centre: into it); null:
  // the same tree or a stranded main area (layout.ts strands), so no drop there.
  const dropped = (p: string, to: string, at: Side | 'centre') => {
    const t = cur.current.tree
    if (strands(t, p, to)) return null
    const n = at === 'centre' ? move(t, p, to) : place(t, p, to, at)
    return JSON.stringify(n) === JSON.stringify(t) ? null : n
  }
  // A drag whose tab went away (its terminal ended, its child removed) never sees its dragend: any drag's end or drop
  // ends it, and so does its pane gone. The drop's listener bubbles: in capture, its render would unmount the Drop under
  // the pointer before React gives that Drop the drop.
  useEffect(() => {
    if (!dragged) return
    if (!groupOf(cur.current.tree, dragged)) return drag(null)
    const end = () => drag(null)
    addEventListener('dragend', end, true)
    addEventListener('drop', end)
    return () => (removeEventListener('dragend', end, true), removeEventListener('drop', end))
  })
  // App's "chat": a workspace's own chat, or none (the new chat); a phone's column pane focused shows the chat there
  const asView = (p: string) => (!p || tops.has(p) || (phone && isSide(p)) ? 'chat' : p)
  const pane = shownOf(early)
  return {
    view: asView(pane), // the focused group's shown pane, "chat" for a workspace's own chat
    pane, // the focused group's shown pane as it is ('': none)
    tops, // the panes of the workspace's own chats
    // each open group's shown pane, the right column's while it shows
    shown: [
      ...(phone ? [isSide(pane) ? (early.chat ?? '') : pane] : groups(area.main).map((g) => g.active)),
      ...(area.side && rightOpen ? groups(area.side).flatMap((g) => (g.fold ? [] : [g.active])) : []),
    ],
    rightOpen,
    columnShown, // the right column on screen: open, and a workspace's
    strip,
    // ⌘D and the bar's toggle: a drawer opened or closed; else the column folded, or opened with the narrow window's
    // fold off too. A group's own fold stays.
    toggleSide() {
      if (drawer) return layout.drawers.toggleRight()
      const open = !layout.rightOpen || !!cur.current.strip
      commit({ ...cur.current, strip: open ? undefined : true })
      if (open) layout.setUnfold(true)
    },
    // ⌘J: the dock groups folded or opened; pane: its group's own (its chevron, a phone's dock)
    foldDock: (on?: boolean, pane?: string) =>
      foldIn((l) => (pane ? groups(l).filter((g) => g.panes.includes(pane)) : dockGroups(l)), on),
    dockFolded: folded(dockGroups(early.tree)),
    inMain: (p: string) => !!groupOf(areaOf(cur.current, phone).main, p), // not in the right column, nor out of the tree
    canSplit: !phone && (groupOf(early.tree, early.focus)?.panes.length ?? 0) > 1,
    // Shows v in its group, focused; a pane not in the tree opens in the focused group (a column pane: in its home).
    // "chat": the selected chat's pane, else the chat's focused last, the selection kept (a chat just picked comes in
    // on the next render); none of them: no pane (the new chat).
    setView(a: SetStateAction<string>) {
      const c = cur.current,
        v = typeof a === 'function' ? a(asView(shownOf(c))) : a
      if (v === 'chat') {
        const p = [state.selected && chatPane(state.selected), c.chat].find((x) => !!x && !!groupOf(c.tree, x))
        return commit(p ? focusIn({ ...c, tree: open(c.tree, p) }, p, true) : { ...c, focus: '' })
      }
      if (!groupOf(c.tree, v) && !isSide(v)) return void (pend.current = v)
      focusOn(reveal(c, open(c.tree, v, isSide(v) ? undefined : nearOf(c)), v), v)
    },
    // Shows a pane in its group, open, the focus kept (a column pane asked for from outside it, a strip's label, a
    // phone's panel).
    show(p: string) {
      const t = open(cur.current.tree, p)
      commit(reveal(cur.current, t, p))
      if (!drawer && groupOf(columnOf(t).side ?? DEFAULT.tree, p)) layout.setUnfold(true) // the narrow window's fold
    },
    // The dock panes this workspace still has (live; null: not listed yet, all kept) and its tabs, and its panel tabs
    // (has: whether it has each, undefined: not known yet, kept; tabs: the listed ones); fit places the tabs. The tree to
    // render.
    final(
      dock: Pick<Docked, 'live' | 'tabs'>,
      panel?: { has: (k: PanelTab) => boolean | undefined; tabs: PanelTab[] },
    ) {
      const live = dock.live && new Set(dock.live)
      const ok = (p: string) => {
        const k = panelOf(p)
        return k ? panel?.has(k) !== false : !live || !isDock(p) || live.has(p)
      }
      const c = cur.current,
        all = panesOf(c.tree),
        want = [...(panel ? panel.tabs.map(panelPane) : []), ...dock.tabs],
        listed = (p: string) => !isDock(p) || dock.tabs.includes(p) // a dock tab kept but hidden is not shown
      if (
        all.every(ok)
        && want.every((p) => all.includes(p))
        && groups(c.tree).every((g) => listed(g.active) || !g.panes.some(listed))
      )
        return c
      const tree = showListed(fit(c.tree, new Set(all.filter(ok)), want), listed)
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
      if ((c.focus !== pane || c.side) && c.side !== pane && groupOf(c.tree, pane)) focusOn(c, pane)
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
      if (tree) focusOn(reveal(cur.current, tree, dragged), dragged)
    },
    // out of the tree, its tab gone (a moved-out child)
    drop(pane: string) {
      const c = cur.current,
        tree = close(c.tree, pane)
      commit({ ...c, tree, focus: refocused(c, tree) })
    },
    // all the panes in one group (a tree that failed to render: layout/split.tsx SplitGuard)
    reset() {
      const c = cur.current,
        panes = panesOf(c.tree)
      commit({ ...c, tree: { panes, active: shownOf(c) || (panes[0] ?? '') } })
    },
    // the node at path of the part of the root's kids from..to (layout.ts columnOf: the main area's or the column's)
    resize: (path: number[], at: number[], from = 0, to = Infinity) =>
      commit({ ...cur.current, tree: resizeIn(cur.current.tree, from, to, path, at) }),
    // the right column's width in px, dragged (none: the stylesheet's); a dock group's height (layout.ts sized)
    sizeSide: (width?: number) => commit({ ...cur.current, width }),
    sizeDock: (pane: string, px?: number) => commit({ ...cur.current, tree: sized(cur.current.tree, pane, px) }),
  }
}
export type Panes = ReturnType<typeof usePanes>
