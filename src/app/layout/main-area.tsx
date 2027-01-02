/** @jsxImportSource react */
// The main area under its bar and the right column under the PR's head: the workspace's groups (client/layout.ts), each
// a tab row over its shown pane: a chat, All changes, a tab's body, a panel or dock tab or a chat's child moved in; the
// new chat in place of its group's chat. One group in the main area (and a phone, always) has its tabs in the bar. A
// group with a dock tab has the dock's fold, + and run; folded, its tab row alone. Each body is mounted once (split.tsx
// PaneHosts) and shown in its group.
import type { ReactNode } from 'react'

import type { WsLayout } from '../../client/domains/layout.ts'
import {
  chatHome,
  chatOf,
  chatPane,
  dockKind,
  groupOf,
  groups,
  isPanel,
  isDockGroup,
  type Group,
  type Layout,
} from '../../client/layout.ts'
import { termRuns } from '../../client/look.ts'
import type { Spot } from '../../client/spaces.ts'
import { t } from '../../i18n/index.ts'
import type { WorkspacePort } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { areaOf, childOf, panelOf } from '../hooks/panes-area.ts'
import type { Panes } from '../hooks/use-panes.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import { panelActs, panelHead, type PanelView } from '../panel/panel.tsx'
import { mainBar, tabRow, type BarActions, type BarModel } from '../panes/bar.tsx'
import { tabNote, type ChangesAndTermsActions, type ChangesAndTermsModel } from '../panes/chat.tsx'
import { dockPanes } from '../panes/registry.tsx'
import { childTab, type ChatPaneDeps } from '../panes/sub.tsx'
import { terminals } from '../shared-prefs.ts'
import { saidOn } from '../term/calls.tsx'
import { driverOf } from '../term/driver.tsx'
import { IconButton } from '../ui/ui.tsx'
import type { Docked } from './dock.tsx'
import { paneBodies } from './pane-bodies.tsx'
import { orderTab, paneMenuOf, termKey, titleOf } from './pane-menu.ts'
import { sideStrip } from './side-strip.tsx'
import { Drop, PaneHosts, rowDrop, Slot, SplitGuard, SplitView } from './split.tsx'

export type MainAreaModel = {
  client: WsClient
  l: WsLayout // the workspace's, its ended terminals dropped (usePanes final)
  phone: boolean // one group of all the panes
  bar: BarModel
  // App's chat's (panes/chat-pane.tsx chatView): the window's over the groups; the chat's own over the new chat, or over
  // the groups when no chat is on screen
  banners: { window: ReactNode; chat: (view: string) => ReactNode }
  chat: ReactNode // its body: the new chat's form, or a workspace with no chat
  tops: ReadonlySet<string> // the panes of the workspace's own chats (usePanes)
  chatPanes: ChatPaneDeps // what a chat's pane and a moved-out child's take (panes/chat-pane.tsx ChatPane, panes/sub.tsx)
  tabs: Omit<ChangesAndTermsModel, 'on'>
  dock: Docked
  ports: WorkspacePort[] // the workspace's listening ports (the dock's Ports tab)
  strip: boolean // the right column folded to its tab labels (usePanes strip)
  dragged: string | null // a tab's pane on its way to a group (usePanes)
  // a sidebar terminal on its way here (useSpaces drag), one that this workspace can take
  guest: (Pick<Spaces['drag'], 'over' | 'overTab'> & { put: (at: Spot) => void }) | undefined
  panel: PanelView | undefined // the panel's reads and tabs (panel/panel.tsx usePanel)
}
export type MainAreaActions = {
  toTerms: (pane: string) => void // a dock terminal to the sidebar's Terminals
  orderChat: (k: string, to: string, after: boolean) => void // the shelf's chat order (useWorkspace)
  bar: BarActions
  tabs: ChangesAndTermsActions
  panes: Panes
}

// The group that shows the new chat in place of its chat: the focused one, else (no pane focused) the chats' home.
function composeIn(m: Pick<MainAreaModel, 'l' | 'tops' | 'bar'>, tree: Layout) {
  const gs = groups(tree),
    f = m.l.focus ? (groupOf(tree, m.l.focus) ?? gs[0]) : undefined // a phone's panel tab focused: its one group
  if (!f) return groupOf(tree, chatHome(tree, m.tops, m.l.chat) ?? '') ?? gs[0]
  return m.bar.composing && m.tops.has(f.active) ? f : undefined
}

// main: the main area's bar and groups; side: the right column's groups under the PR's head (panes/right-column.tsx
// sidePane), or its strip, none without a column pane in it.
export function mainArea(m: MainAreaModel, a: MainAreaActions): { main: ReactNode; side: ReactNode } {
  const { client, phone, bar, dock } = m
  const { main: tree, side, cut } = areaOf(m.l, phone),
    gs = groups(tree),
    ss = side ? groups(side) : []
  const tab = new Map(bar.wsTabs.map((x) => [`t${x.id}`, x])),
    term = new Map(dock.mine.map((x) => [termKey(x), x]))
  const into = composeIn(m, tree),
    isTop = (p: string) => m.tops.has(p)
  // the new chat's form is where setView('chat') shows it again: under another tab, its selected chat's group
  const form = into ?? (bar.composing && bar.cur ? groupOf(tree, chatPane(bar.cur.key)) : undefined)
  // a hidden column's too: its bodies stay mounted
  const shown = new Set([...gs.flatMap((g) => (g === into ? ['compose'] : [g.active])), ...ss.map((g) => g.active)]),
    chatOn = shown.has('compose') || (!!bar.cur && shown.has(chatPane(bar.cur.key))),
    seen = new Set([...gs, ...(m.strip ? [] : ss)].flatMap((g) => (g.fold ? [] : [g.active]))) // on screen
  const hostKey = (p: string) =>
    tab.has(p) || ((childOf(p) || isPanel(p) || dockKind(p)) && shown.has(p))
      ? [p]
      : term.has(p)
        ? [`d${term.get(p)!.tid}`]
        : []
  const may = terminals()
  const dp =
    bar.wsRow
    && dockPanes({
      client,
      d: dock,
      host: bar.wsRow.host.name,
      ws: bar.wsRow.ws,
      ports: m.ports,
      tick: m.tabs.tick,
      may,
    })
  const keysOf = (g: Group) => [...(g === into ? ['compose'] : []), ...g.panes.flatMap(hostKey)]
  const menu = paneMenuOf(m, { ...a, call: client.call }),
    title = titleOf(m)
  const tabs: ChangesAndTermsModel = { ...m.tabs, on: (x) => shown.has(`t${x.id}`) }
  const bodies = paneBodies(m, a, { into, tab, tabs, shown, seen, chatOn, dp, may })
  const placed = new Set([...gs, ...ss].flatMap(keysOf))
  const barActs: BarActions = {
    ...a.bar,
    paneMenu: menu,
    dragPane: a.panes.drag,
  }
  const { guest } = m,
    { over, overTab } = guest ?? a.panes
  const drops = rowDrop(!!m.dragged || !!guest, overTab, (to, after) => {
    if (guest) return guest.put({ to, after })
    if (m.dragged) orderTab(a, m.dragged, to, after) // a chat beside a chat: the shelf's chat order too
    a.panes.dropTab(to, after)
  })
  // a group's dock terminals, panel and dock tabs and moved-out children, tabs after its own
  const termTabs = (g: Group) =>
    g.panes.flatMap((p): NonNullable<BarModel['terms']> => {
      const x = term.get(p),
        k = panelOf(p),
        dk = dockKind(p),
        c = childOf(p),
        y = c && !isTop(p) && childTab(c)
      if (x) {
        const row = dock.rowOf(x)
        return dock.tabs.includes(p)
          ? [
              {
                pane: p,
                title: dock.nameOf(x),
                said: saidOn(x.host, row),
                driver: driverOf(x.host, row),
                run: row && termRuns(row),
                close: () => dock.close(x),
                rename: (v: string) => dock.rename(x, v),
              },
            ]
          : []
      }
      if (k && m.panel) return [{ pane: p, title: m.panel.p[k].title, panel: true }]
      if (dk && dp && dock.tabs.includes(p)) return [{ pane: p, title: dp[dk].title, panel: true }]
      return y ? [{ pane: p, title: y.title, mark: y.mark, close: () => a.panes.drop(p) }] : []
    })
  // a dock group's fold (⌘J), and a column group's under its top one, before its tab row; a dock group's new terminal
  // after. A chat's group with a terminal is no dock group, and never folds.
  const docked = (g: Group) => !phone && isDockGroup(g)
  const fold = (g: Group) =>
    (docked(g) || (!phone && ss.indexOf(g) > 0 && !g.panes.some((p) => chatOf(p) !== undefined))) && (
      <IconButton
        icon="chevronDown"
        className="fold"
        label={t(g.fold ? 'pane.unfold' : 'pane.fold')}
        onClick={() => (g.fold ? a.panes.show(g.active) : a.panes.foldDock(true, g.active))}
      />
    )
  const add = (g: Group) =>
    docked(g)
    && dp
    && may && (
      <IconButton
        icon="plus"
        label={t('dock.newTerm')}
        onClick={() => void dock.add()}
      />
    )
  const body = (g: Group) => {
    const x = tab.get(g.active)
    return (
      <div className="pane-body">
        <Slot
          keys={keysOf(g)}
          className="terms"
          style={{ display: g === into || hostKey(g.active).length ? 'flex' : 'none' }}
          enter={() => (g === into && !m.l.focus) || a.panes.focus(g.active)} // the new chat there keeps no pane focused
        />
        {tabNote(x)}
        {(m.dragged || guest) && (
          <Drop
            ok={(z) => (guest ? !!g.active : a.panes.canDrop(g.active, z))}
            drop={(z) =>
              guest
                ? guest.put(z === 'centre' ? { to: g.active, after: true } : { to: g.active, side: z })
                : a.panes.dropAt(g.active, z)
            }
          />
        )}
      </div>
    )
  }
  // a group with its tab row; a phone's column shows a tab there, the focus kept on the main area
  const group = (g: Group) => {
    const keep = phone && ss.includes(g)
    const focus = keep ? undefined : () => a.panes.focus(g.active)
    return (
      <div
        className={`pane-group${docked(g) ? ' dock' : ''}${g.fold ? ' min' : ''}`}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
      >
        {/* split-panes.html: the group with the focus has its tab row on the page's ground, another on the chrome */}
        <div
          className={g.panes.includes(m.l.side ?? m.l.focus) ? 'bar' : 'bar chrome'}
          {...drops}
        >
          {fold(g)}
          {tabRow(
            {
              ...bar,
              view: g.active,
              chats: bar.chats.filter((c) => g.panes.includes(chatPane(c.key))),
              composing: g === into,
              form: g === form,
              wsTabs: g.panes.flatMap((p) => tab.get(p) ?? []),
              activeTab: tab.get(g.active),
              chatHere: g === into || g.panes.some(isTop),
              terms: termTabs(g),
              add: add(g),
              order: g.panes,
              over,
            },
            keep ? { ...barActs, setView: (p) => typeof p === 'string' && a.panes.show(p) } : barActs,
          )}
          {m.panel && g.panes.some(isPanel) && panelActs(m.panel)}
        </div>
        {body(g)}
      </div>
    )
  }
  const one = gs.length === 1
  return {
    main: (
      <>
        <PaneHosts
          bodies={bodies}
          parked={bodies.map(([k]) => k).filter((k) => !placed.has(k))}
        />
        {mainBar(
          {
            ...bar,
            composing: !!into,
            form: !!form,
            // a tab moved to the column is in its row only, while the column shows (open, or its strip's labels); a
            // closed drawer (a tablet's) leaves it here
            wsTabs: bar.rightOpen || m.strip ? gs[0]!.panes.flatMap((p) => tab.get(p) ?? []) : bar.wsTabs,
            terms: termTabs(gs[0]!),
            order: gs[0]!.panes,
            over,
            lone: true,
            drops,
          },
          barActs,
          // the New workspace screen has no chat yet: no tab row with only a disabled +
          one && !(bar.bare && !bar.wsRow && !bar.wsTabs.length) ? undefined : null,
        )}
        {m.banners.window}
        {/* a chat on screen has its own (panes/chat-pane.tsx ChatPane) */}
        {!into && !gs.some((g) => isTop(g.active)) && m.banners.chat(bar.view)}
        {one ? (
          body(gs[0]!)
        ) : (
          <SplitGuard reset={a.panes.reset}>
            <SplitView
              l={tree}
              resize={(p, at) => a.panes.resize(p, at, 0, cut)}
              size={a.panes.sizeDock}
              group={group}
            />
          </SplitGuard>
        )}
      </>
    ),
    side:
      side
      && (m.strip ? (
        sideStrip(ss, a.panes, title)
      ) : (
        <div className="panel">
          {m.panel && panelHead(m.panel)}
          <SplitGuard reset={a.panes.reset}>
            <SplitView
              l={side}
              resize={(p, at) => a.panes.resize(p, at, cut)}
              size={a.panes.sizeDock}
              group={group}
            />
          </SplitGuard>
        </div>
      )),
  }
}
