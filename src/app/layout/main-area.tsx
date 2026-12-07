/** @jsxImportSource react */
// The main area under its bar and the right column over the dock: the workspace's groups (client/layout.ts), each a tab
// row over its shown pane: a chat, All changes, a tab's body, a panel tab, a dock terminal or a chat's child moved in;
// the new chat in place of its group's chat. One group in the main area (and a phone, always) looks as the area did
// before groups: the tabs in the bar. Each body is mounted once (split.tsx PaneHosts) and shown in its group.
import type { ReactNode } from 'react'

import { artName } from '../../client/artifacts.ts'
import type { WsLayout } from '../../client/layout-domain.ts'
import { chatPane, groupOf, groups, isPanel, isTermPane, type Group, type Layout } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import type { Docked, DockTerm } from '../dock.tsx'
import { areaOf, childOf, panelOf, type Panes } from '../hooks/use-panes.ts'
import { paneMenu } from '../items/panes.ts'
import { LinkHost } from '../markdown.tsx'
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
import { diffPane, PANEL_ORDER, termPane } from '../panes/registry.tsx'
import { ChildPane, childTab, type ChildDeps } from '../panes/sub.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary } from '../ui/ui.tsx'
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
  away: (x: DockTerm) => boolean // a terminal in a group of its workspace, not in the dock
  dragged: string | null // a tab's pane on its way to a group (usePanes)
  panel: PanelView | undefined // the panel's reads and tabs (panel.tsx usePanel)
}
export type MainAreaActions = {
  bar: BarActions
  tabs: ChangesAndTermsActions
  panes: Pick<Panes, 'focus' | 'show' | 'split' | 'move' | 'drop' | 'resize' | 'reset' | 'drag' | 'canDrop' | 'dropAt'>
}

const termKey = (x: DockTerm) => `term:${x.n}`
// a group's panes, its panel tabs after the rest and in the panel's order, whatever order they came in (fit appends)
const rank = (p: string) => PANEL_ORDER.indexOf(panelOf(p)!)
const inOrder = (ps: string[]) => [...ps].sort((a, b) => rank(a) - rank(b))
// The group that shows the new chat in place of its chat: the focused one, else (no pane focused) the chats' home.
function composeIn(m: Pick<MainAreaModel, 'l' | 'tops' | 'bar'>, tree: Layout) {
  const gs = groups(tree),
    f = m.l.focus ? (groupOf(tree, m.l.focus) ?? gs[0]) : undefined, // a phone's panel tab focused: its one group
    chats = (g: Group) => g.panes.some((p) => m.tops.has(p))
  if (!f) return gs.find((g) => g.panes.includes(m.l.chat ?? '')) ?? gs.find(chats) ?? gs[0]
  return m.bar.composing && m.tops.has(f.active) ? f : undefined
}

// A tab's menu (items/panes.ts), a dock terminal's too.
export function paneMenuOf(
  m: Pick<MainAreaModel, 'l' | 'phone' | 'bar' | 'dock' | 'tops'>,
  a: Pick<MainAreaActions, 'panes' | 'tabs'>,
): (pane: string) => MenuItems {
  const { bar, dock } = m
  const tab = (p: string) => bar.wsTabs.find((x) => `t${x.id}` === p),
    term = (p: string) => dock.mine.find((x) => termKey(x) === p)
  const title = (p: string) => {
    const x = tab(p),
      d = term(p)
    if (x) return x.file ? (artName(x.file) ?? x.file.path) : x.changes ? t('diff.allChanges') : t(...x.title)
    if (d) return dock.nameOf(d)
    const k = panelOf(p)
    if (k) return t(`panel.tab.${k}`)
    const c = childOf(p),
      ct = c && childTab(c)
    const r = bar.chats.find((x) => chatPane(x.key) === p)
    if (r) return r.session.title.trim() || r.session.id
    if (ct) return `${ct.mark} ${ct.title}`
    return t('cmd.newChat')
  }
  return (pane) =>
    paneMenu(
      {
        tree: m.l.tree,
        phone: m.phone,
        title,
        dock: isTermPane(pane),
        closable: !m.tops.has(pane) && !isPanel(pane), // a panel tab is there while its workspace has it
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

// main: the main area's bar and groups; side: the right column's groups under the PR's head (dock.tsx Side), none
// without a panel tab in it.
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
    chatOn = shown.has('compose') || (!!bar.cur && shown.has(chatPane(bar.cur.key)))
  const hostKey = (p: string) =>
    tab.has(p) || ((childOf(p) || isPanel(p)) && shown.has(p)) ? [p] : term.has(p) ? [`d${term.get(p)!.tid}`] : []
  const keysOf = (g: Group) => [...(g === into ? ['compose'] : []), ...g.panes.flatMap(hostKey)]
  const menu = paneMenuOf(m, a)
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
    ...dock.terms.filter(m.away).map((x): [string, ReactNode] => {
      const on = shown.has(termKey(x)) && dock.mine.includes(x)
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
  // a group's dock terminals, panel tabs and moved-out children, tabs after its own
  const termTabs = (g: Group) =>
    inOrder(g.panes).flatMap((p): NonNullable<BarModel['terms']> => {
      const x = term.get(p),
        k = panelOf(p),
        c = childOf(p),
        y = c && !isTop(p) && childTab(c)
      if (x) return [{ pane: p, title: dock.nameOf(x), close: () => dock.close(x) }]
      if (k && m.panel) return [{ pane: p, title: m.panel.p[k].title, panel: true }]
      return y ? [{ pane: p, title: y.title, mark: y.mark, close: () => a.panes.drop(p) }] : []
    })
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
        className={`pane-group${g.panes.includes(m.l.side ?? m.l.focus) ? ' focused' : ''}`}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
      >
        <div className="bar">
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
              group={group}
            />
          </SplitGuard>
        )}
      </>
    ),
    side: side && (
      <div className="panel">
        {m.panel && panelHead(m.panel)}
        <SplitGuard reset={a.panes.reset}>
          <SplitView
            l={side}
            resize={(p, at) => a.panes.resize(p, at, cut)}
            group={group}
          />
        </SplitGuard>
      </div>
    ),
  }
}
