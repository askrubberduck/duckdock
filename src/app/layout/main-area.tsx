/** @jsxImportSource react */
// The main area under its bar and the right column under the PR's head: the workspace's groups (client/layout.ts), each
// a tab row over its shown pane: a chat, All changes, a tab's body, a panel or dock tab or a chat's child moved in; the
// new chat in place of its group's chat. One group in the main area (and a phone, always) looks as the area did before
// groups: the tabs in the bar. A group with a dock tab has the dock's fold, + and run; folded, its tab row alone. Each
// body is mounted once (split.tsx PaneHosts) and shown in its group.
import type { ReactNode } from 'react'

import { artName } from '../../client/artifacts.ts'
import type { WsLayout } from '../../client/layout-domain.ts'
import {
  chatPane,
  DOCK_KINDS,
  dockKind,
  dockPane,
  groupOf,
  groups,
  isDock,
  isPanel,
  isDockGroup,
  isSide,
  panelPane,
  type Group,
  type Layout,
} from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { WorkspacePort } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import type { Docked, DockTerm } from '../dock.tsx'
import { areaOf, childOf, panelOf, type Panes } from '../hooks/use-panes.ts'
import { paneMenu } from '../items/panes.ts'
import { LinkHost } from '../markdown.tsx'
import { terminals } from '../models.tsx'
import { panelActs, panelHead, type PanelView } from '../panel.tsx'
import { mainBar, tabRow, type BarActions, type BarModel } from '../panes/bar.tsx'
import { ChatPane } from '../panes/chat-pane.tsx'
import {
  fileStrip,
  tabBodies,
  tabNote,
  type ChangesAndTermsActions,
  type ChangesAndTermsModel,
} from '../panes/chat.tsx'
import { diffPane, dockPanes, PANEL_ORDER, termPane } from '../panes/registry.tsx'
import { ChildPane, childTab, type ChildDeps } from '../panes/sub.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary, IconButton, Tab, Tabs } from '../ui/ui.tsx'
import { Drop, PaneHosts, Slot, SplitGuard, SplitView } from './split.tsx'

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
  kids: ChildDeps // what a chat's pane and a moved-out child's take (panes/chat-pane.tsx ChatPane, panes/sub.tsx)
  tabs: Omit<ChangesAndTermsModel, 'on' | 'strip'>
  dock: Docked
  ports: WorkspacePort[] // the workspace's listening ports (the dock's Ports tab)
  dockActs: ReactNode // a dock group's bar end (panes/side.tsx dockActs: run)
  strip: boolean // the right column folded to its tab labels (usePanes strip)
  dragged: string | null // a tab's pane on its way to a group (usePanes)
  panel: PanelView | undefined // the panel's reads and tabs (panel.tsx usePanel)
}
export type MainAreaActions = {
  bar: BarActions
  tabs: ChangesAndTermsActions
  panes: Pick<
    Panes,
    | 'focus'
    | 'show'
    | 'split'
    | 'move'
    | 'drop'
    | 'resize'
    | 'reset'
    | 'drag'
    | 'canDrop'
    | 'dropAt'
    | 'foldDock'
    | 'sizeDock'
    | 'toggleSide'
  >
}

const termKey = (x: DockTerm) => `term:${x.n}`
// a group's panes: the rest, then its panel tabs in the panel's order, Run and Ports, its terminals, whatever order they
// came in (fit appends)
const ORDER = [...PANEL_ORDER.map(panelPane), ...DOCK_KINDS.map(dockPane)]
const rank = (p: string) => (isDock(p) && !dockKind(p) ? ORDER.length : ORDER.indexOf(p))
const inOrder = (ps: string[]) => [...ps].sort((a, b) => rank(a) - rank(b))
// The group that shows the new chat in place of its chat: the focused one, else (no pane focused) the chats' home.
function composeIn(m: Pick<MainAreaModel, 'l' | 'tops' | 'bar'>, tree: Layout) {
  const gs = groups(tree),
    f = m.l.focus ? (groupOf(tree, m.l.focus) ?? gs[0]) : undefined, // a phone's panel tab focused: its one group
    chats = (g: Group) => g.panes.some((p) => m.tops.has(p))
  if (!f) return gs.find((g) => g.panes.includes(m.l.chat ?? '')) ?? gs.find(chats) ?? gs[0]
  return m.bar.composing && m.tops.has(f.active) ? f : undefined
}

// A pane's name as plain text (a tab menu's places, the folded column's labels).
const titleOf =
  ({ bar, dock }: Pick<MainAreaModel, 'bar' | 'dock'>) =>
  (p: string) => {
    const x = bar.wsTabs.find((y) => `t${y.id}` === p),
      d = dock.mine.find((y) => termKey(y) === p),
      k = panelOf(p),
      dk = dockKind(p)
    if (x) return x.file ? (artName(x.file) ?? x.file.path) : x.changes ? t('diff.allChanges') : t(...x.title)
    if (d) return dock.nameOf(d)
    if (k) return t(`panel.tab.${k}`)
    if (dk) return t(`dock.${dk}`)
    const c = childOf(p),
      ct = c && childTab(c)
    const r = bar.chats.find((y) => chatPane(y.key) === p)
    if (r) return r.session.title.trim() || r.session.id
    if (ct) return `${ct.mark} ${ct.title}`
    return t('cmd.newChat')
  }

// A tab's menu (items/panes.ts).
export function paneMenuOf(
  m: Pick<MainAreaModel, 'l' | 'phone' | 'bar' | 'dock' | 'tops'>,
  a: Pick<MainAreaActions, 'panes' | 'tabs'>,
): (pane: string) => MenuItems {
  const tab = (p: string) => m.bar.wsTabs.find((x) => `t${x.id}` === p)
  return (pane) =>
    paneMenu(
      {
        tree: m.l.tree,
        phone: m.phone,
        title: titleOf(m),
        // a column pane is there while its workspace has it; a terminal's tab ends it (its ×)
        closable: !m.tops.has(pane) && !isSide(pane),
      },
      {
        ...a.panes,
        close: (p) => {
          const x = tab(p)
          if (x) a.tabs.closeTab(x.id)
          else if (childOf(p) && !m.tops.has(p)) a.panes.drop(p)
        },
      },
      pane,
    )
}

// main: the main area's bar and groups; side: the right column's groups under the PR's head (dock.tsx Side), or its
// strip, none without a column pane in it.
export function mainArea(m: MainAreaModel, a: MainAreaActions): { main: ReactNode; side: ReactNode } {
  const { client, phone, bar, dock } = m
  const { main: tree, side, cut } = areaOf(m.l, phone),
    gs = groups(tree),
    ss = side ? groups(side) : []
  const tab = new Map(bar.wsTabs.map((x) => [`t${x.id}`, x])),
    term = new Map(dock.mine.map((x) => [termKey(x), x]))
  const into = composeIn(m, tree),
    isTop = (p: string) => m.tops.has(p)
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
  const dp =
    bar.wsRow
    && dockPanes({
      client,
      d: dock,
      host: bar.wsRow.host.name,
      ws: bar.wsRow.ws,
      ports: m.ports,
      tick: m.tabs.tick,
      may: terminals(),
    })
  const keysOf = (g: Group) => [...(g === into ? ['compose'] : []), ...g.panes.flatMap(hostKey)]
  const menu = paneMenuOf(m, a),
    title = titleOf(m)
  // each shown file's row of its group's files, in their open order (the preview tab last, acts/tabs.ts openFile)
  const strips = new Map<number, ReactNode>()
  for (const g of [...gs, ...ss]) {
    const x = tab.get(g.active)
    if (x?.file)
      strips.set(
        x.id,
        fileStrip(
          bar.wsTabs.filter((y) => y.file && g.panes.includes(`t${y.id}`)),
          x,
          a.tabs,
          (p) => a.bar.menuOn(() => menu(p)),
        ),
      )
  }
  const tabs: ChangesAndTermsModel = { ...m.tabs, on: (x) => shown.has(`t${x.id}`), strip: (x) => strips.get(x.id) }
  // The chats and All changes while shown (they unmount when not, as before groups), in hosts too: a split or a move
  // keeps their scroll, unfolded files and drafts.
  const bodies: [string, ReactNode][] = [
    ...(into
      ? [
          [
            'compose',
            <>
              {m.banners.chat('chat')}
              {m.chat}
            </>,
          ] satisfies [string, ReactNode],
        ]
      : []),
    ...tabBodies(tabs, a.tabs).map(([k, el]): [string, ReactNode] => {
      const x = tab.get(k)
      return x?.changes && shown.has(k) && bar.wsRow
        ? [
            k,
            <>
              <Boundary key={bar.wsKey}>{diffPane(tabs, a.tabs)}</Boundary>
              {!phone && !chatOn && tabs.composerEl /* a phone's screen is the diff's; one composer on screen */}
            </>,
          ]
        : [k, el]
    }),
    // a chat or a moved-out child while shown: on screen, it reads its events (store.ts seeBeside)
    ...[...shown].flatMap((p): [string, ReactNode][] => {
      const c = childOf(p),
        r = isTop(p) && bar.chats.find((x) => chatPane(x.key) === p)
      if (r)
        return [
          [
            p,
            <ChatPane
              key={p}
              top
              row={r}
              id={p}
              d={m.kids}
            />,
          ],
        ]
      return c
        ? [
            [
              p,
              <ChildPane
                key={p}
                c={c}
                place={p}
                d={m.kids}
              />,
            ],
          ]
        : []
    }),
    // a panel tab while shown (registry.tsx panelPanes)
    ...[...shown].flatMap((p): [string, ReactNode][] => {
      const k = panelOf(p),
        v = m.panel
      return k && v
        ? [
            [
              p,
              <div
                key={p}
                className="panel"
              >
                <Boundary key={bar.wsKey}>
                  <LinkHost.Provider value={v.host}>{v.p[k].render()}</LinkHost.Provider>
                </Boundary>
              </div>,
            ],
          ]
        : []
    }),
    // Run and Ports while shown (registry.tsx dockPanes)
    ...[...shown].flatMap((p): [string, ReactNode][] => {
      const k = dockKind(p)
      return k && dp ? [[p, <Boundary key={bar.wsKey}>{dp[k].render()}</Boundary>]] : []
    }),
    // every workspace's terminals, mounted from their first show (a phone's: its Dock); another's parked, hidden
    ...(phone || !dp?.term.open ? [] : dock.terms)
      .filter((x) => x.opened || (dock.mine.includes(x) && shown.has(termKey(x))))
      .map((x): [string, ReactNode] => {
        const on = seen.has(termKey(x)) && dock.mine.includes(x)
        return [
          `d${x.tid}`,
          <Boundary
            key={x.tid}
            close={() => dock.close(x)}
          >
            {termPane(x, on, { client, d: dock }).render()}
          </Boundary>,
        ]
      }),
  ]
  const placed = new Set([...gs, ...ss].flatMap(keysOf))
  const barActs: BarActions = {
    ...a.bar,
    paneMenu: menu,
    dragPane: a.panes.drag,
    // a chat tab dropped on another group's: its pane goes there; in its own, only their order changes
    movePane: (p, to) => groupOf(m.l.tree, p) !== groupOf(m.l.tree, to) && a.panes.move(p, to),
  }
  // a group's dock terminals, panel and dock tabs and moved-out children, tabs after its own
  const termTabs = (g: Group) =>
    inOrder(g.panes).flatMap((p): NonNullable<BarModel['terms']> => {
      const x = term.get(p),
        k = panelOf(p),
        dk = dockKind(p),
        c = childOf(p),
        y = c && !isTop(p) && childTab(c)
      if (x) return dp?.term.open ? [{ pane: p, title: dock.nameOf(x), close: () => dock.close(x) }] : []
      if (k && m.panel) return [{ pane: p, title: m.panel.p[k].title, panel: true }]
      if (dk && dp?.[dk].listed) return [{ pane: p, title: dp[dk].title, panel: true }]
      return y ? [{ pane: p, title: y.title, mark: y.mark, close: () => a.panes.drop(p) }] : []
    })
  // a dock group's fold (⌘J) before its tab row; its new terminal and its run after. A chat's group with a terminal is
  // no dock group.
  const docked = (g: Group) => !phone && isDockGroup(g)
  const fold = (g: Group) =>
    docked(g) && (
      <IconButton
        icon="chevronDown"
        className="fold"
        label={t(g.fold ? 'dock.unfold' : 'dock.fold')}
        onClick={() => (g.fold ? a.panes.show(g.active) : a.panes.foldDock(true, g.active))}
      />
    )
  const add = (g: Group) =>
    docked(g)
    && dp?.term.open && (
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
          enter={() => a.panes.focus(g.active)}
        />
        {tabNote(x)}
        {m.dragged && (
          <Drop
            ok={(z) => a.panes.canDrop(g.active, z)}
            drop={(z) => a.panes.dropAt(g.active, z)}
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
        className={`pane-group${g.panes.includes(m.l.side ?? m.l.focus) ? ' focused' : ''}${docked(g) ? ' dock' : ''}${g.fold ? ' min' : ''}`}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
      >
        <div className="bar">
          {fold(g)}
          {tabRow(
            {
              ...bar,
              view: g.active,
              chats: bar.chats.filter((c) => g.panes.includes(chatPane(c.key))),
              composing: g === into,
              wsTabs: g.panes.flatMap((p) => tab.get(p) ?? []),
              activeTab: tab.get(g.active),
              chatHere: g === into || g.panes.some(isTop),
              terms: termTabs(g),
              add: add(g),
            },
            keep ? { ...barActs, setView: (p) => typeof p === 'string' && a.panes.show(p) } : barActs,
          )}
          {m.panel && g.panes.some(isPanel) && panelActs(m.panel)}
          {docked(g) && m.dockActs && <div className="acts">{m.dockActs}</div>}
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
        {mainBar({ ...bar, composing: !!into, terms: termTabs(gs[0]!) }, barActs, one ? undefined : null)}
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
        // folded (panes-split.html 6d): the toggle, then each group's tab labels on their side; a label opens it
        <>
          <IconButton
            icon="chevronDown"
            className="fold"
            label={t('bar.side')}
            onClick={a.panes.toggleSide}
          />
          {ss.map((g, i) => (
            <Tabs key={i}>
              {inOrder(g.panes).map((p) => (
                <Tab
                  key={p}
                  on={false}
                  onClick={() => a.panes.show(p)}
                >
                  {title(p)}
                </Tab>
              ))}
            </Tabs>
          ))}
        </>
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
