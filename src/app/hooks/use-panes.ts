// App's area right of the sidebar as groups of tabs (client/layout.ts), one tree for each workspace (client/domains/layout.ts):
// what shows where, the focused group, what is folded, and the acts that open, split, move, fold and close its panes.
// Panes (layout.ts keys): each of the workspace's chats with a tab ("chat:<key>"), its panel tabs ("panel:<kind>") and
// dock tabs ("dock:<kind>", "term:<n>"), all placed by layout.ts fit, "t<id>" (a tab of acts/tabs.ts), a chat's child
// moved out (childPane). The focused chat is the selected one. Kept in localStorage by what each tab shows (stableOf): a
// file, a PR and All changes come back with their workspace; a command's terminal does not.
import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'

import { focusIn, sideIn, type WsLayout } from '../../client/domains/layout.ts'
import {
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
  isSide,
  move,
  open,
  panelPane,
  panesOf,
  resizeIn,
  showListed,
  sized,
  split,
  strands,
  type Group,
  type Layout,
  type Split,
} from '../../client/layout.ts'
import { report, scope, useDomainValue } from '../../client/scope.ts'
import { select, state } from '../../client/store.ts'
import type { TabActs, TermTab } from '../acts/tabs.ts'
import type { Docked } from '../layout/dock.tsx'
import type { PanelTab } from '../panes/registry.tsx'
import { areaOf, childOf, DEFAULT, fitted, nearOf, paneGone, panelOf, refocused, reveal } from './panes-area.ts'
import type { useLayout } from './use-layout.ts'
import { usePaneDrag } from './use-pane-drag.ts'
import { restorable, useStoredPanes } from './use-stored-panes.ts'
import type { WsRow } from './use-workspace.ts'

const shownOf = (l: WsLayout) => groupOf(l.tree, l.focus)?.active ?? ''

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
  // no workspace (the New workspace screen): no stored layout, and commit stores none. A child pane kept in a shared
  // one would hide the place picker (layout/main-area.tsx composeIn).
  const mine = (wsKey && by[k]) || DEFAULT
  // a dock or a panel tab counts as live here while it is in the tree: final() drops an ended or a missing one. A panel
  // tab of a kind the panel does not have (panelOf) is not: this is where it goes.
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
  // a phone's pane shows the panel or the dock: whether a workspace's dock was asked for last (dockOn)
  const [dockAt, setDockAt] = useState<Record<string, boolean>>({})
  const askDock = (on: boolean) => setDockAt((m) => ({ ...m, [k]: on }))
  const cur = useRef(early)
  cur.current = early
  const commit = (next: WsLayout) => {
    cur.current = next
    if (wsKey) void scope.emit('layouts.set', { ...scope.read('layouts').by, [k]: next }).catch(report)
  }
  // a tab not in the tree yet (being opened): shown on the next render, which has it (its setTabs went first); not
  // there then (another workspace's), dropped, so it never takes the view later
  const pend = useRef<string | null>(null)
  useLayoutEffect(() => {
    const p = pend.current
    pend.current = null
    if (p && ids.includes(p)) commit({ ...cur.current, tree: open(cur.current.tree, p, nearOf(cur.current)), focus: p })
  })
  // the chat the selection focused, kept for coming back (client/domains/layout.ts lastChatOf); a hidden column's mark dropped
  useEffect(() => {
    if ((early.chat && by[k]?.chat !== early.chat) || hid) commit(early)
  })
  useStoredPanes({ k, wsRow, by, tabs, restore: late.restore, cur, commit })
  // Focuses p in next: a workspace's own chat focused is the selected one (client/domains/layout.ts focusIn), the new chat's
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
  const { dragged, drag, canDrop, dropAt, over, overTab, dropTab, putTab, putBeside } = usePaneDrag(cur, focusOn)
  // App's "chat": a workspace's own chat, or none (the new chat); a phone's column pane focused shows the chat there
  const asView = (p: string) => (!p || tops.has(p) || (phone && isSide(p)) ? 'chat' : p)
  const pane = shownOf(early)
  return {
    view: asView(pane), // the focused group's shown pane, "chat" for a workspace's own chat
    pane, // the focused group's shown pane as it is ('': none)
    tops, // the panes of the workspace's own chats
    restored: !panesOf(mine.tree).some(restorable), // its stored tabs are open again: a new one is no second of theirs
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
    // ⌘J: the dock groups folded or opened; pane: its group's own (its chevron). A phone's: the panel in the dock's
    // place, or the dock.
    foldDock(on?: boolean, pane?: string) {
      if (phone) return askDock(!(on ?? !!dockAt[k]))
      const gs = (l: Layout) => (pane ? groups(l).filter((g) => g.panes.includes(pane)) : dockGroups(l))
      foldIn(gs, on)
    },
    dockOn: !!dockAt[k], // a phone's right pane: the dock, else the panel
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
    // The new chat's form in a workspace with no chat of its own open (a child alone in its worktree): no pane focused.
    unfocus: () => commit({ ...cur.current, focus: '' }),
    // Shows a pane in its group, open, the focus kept (a column pane asked for from outside it, a strip's label, a
    // phone's panel).
    show(p: string) {
      askDock(isDock(p))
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
    // the focused group's next or previous tab; row: its panes as its tab row shows them (panes-area.ts tabsOf)
    stepTab(d: -1 | 1, row: (panes: string[]) => string[]) {
      const c = cur.current,
        g = groupOf(c.tree, c.focus),
        tabs = g ? row(g.panes) : []
      if (!g || tabs.length < 2) return
      const p = tabs[(tabs.indexOf(g.active) + d + tabs.length) % tabs.length]!
      focusOn({ ...c, tree: open(c.tree, p) }, p)
    },
    split: (pane: string, dir: Split['dir']) =>
      focusOn({ ...cur.current, tree: split(cur.current.tree, pane, dir) }, pane),
    move: moveTo,
    dragged: phone ? null : dragged,
    drag: phone ? undefined : drag, // a tab's drag starts and ends (layout/split.tsx dragTab); a phone's tabs do not drag
    canDrop,
    dropAt,
    over: phone ? null : over, // the tab a dragged pane would drop beside, and on which side
    overTab,
    dropTab,
    putTab,
    putBeside,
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
