// A workspace's tree (client/domains/layout.ts WsLayout) read and fitted outside React: a chat's child panes, what is gone, and
// the area as it shows (usePanes).
import { inMain, type WsLayout } from '../../client/domains/layout.ts'
import {
  agentOf,
  agentPane,
  chatOf,
  chatPane,
  columnOf,
  fit,
  fold,
  groupOf,
  groups,
  isDock,
  isPanel,
  isSide,
  open,
  panelKind,
  panesOf,
  refocus,
  sideGroups,
  unfold,
  type Layout,
} from '../../client/layout.ts'
import { state, type Key } from '../../client/store.ts'
import { PANEL_ORDER } from '../panes/registry.tsx'

// no pane focused: the new chat, or a workspace with no chat
export const DEFAULT: WsLayout = { tree: { panes: [], active: '' }, focus: '' }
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
export function paneGone(p: string) {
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

// A group's panes as its tab row shows them (panes/bar.tsx tabRow): pinned chats first, no hidden dock tab.
export function tabsOf(panes: string[], dockTabs: string[], pinnedChat: (k: Key) => boolean) {
  const shown = panes.filter((p) => !isDock(p) || dockTabs.includes(p))
  const pinned = (p: string) => {
    const k = chatOf(p)
    return k !== undefined && pinnedChat(k)
  }
  return [...shown.filter(pinned), ...shown.filter((p) => !pinned(p))]
}

// The focus once was's tree became tree; none stays none.
export const refocused = (was: WsLayout, tree: Layout, focus = was.focus) =>
  focus ? refocus(was.tree, tree, focus) : ''
// The focused pane, where a new tab opens beside it: none in the right column (the tab goes to the main area).
export const nearOf = (l: WsLayout) => (inMain(l.tree, l.focus) ? l.focus : undefined)
// pane shown in tree, its group open, and the column with it when ⌘D folded the column (a move into a folded group, a
// strip's label).
export const reveal = (l: WsLayout, tree: Layout, pane: string): WsLayout => ({
  ...l,
  tree: unfold(tree, pane),
  strip: l.strip && !groupOf(columnOf(tree).side ?? DEFAULT.tree, pane) ? true : undefined,
})
// l fitted (layout.ts fit), and the tabs it lacks in the focused group (not shown).
export function fitted(l: WsLayout, live: ReadonlySet<string>, want: string[], tabs: string[]): WsLayout {
  let tree = fit(l.tree, live, want, l.chat)
  for (const p of tabs) if (!groupOf(tree, p)) tree = open(tree, p, nearOf(l), false)
  // a chat that is gone is no last chat (lastChatOf), nor the phone's
  return { ...l, tree, focus: refocused(l, tree), chat: l.chat && groupOf(tree, l.chat) ? l.chat : undefined }
}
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
