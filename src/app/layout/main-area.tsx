/** @jsxImportSource react */
// The main area under its bar: the workspace's groups (client/layout.ts), each a tab row over its shown pane: the chat,
// All changes, a tab's body, a dock terminal or a chat's child moved in. One group (and a phone, always) looks as the area did before
// groups: the tabs in the bar. Each body is mounted once (split.tsx PaneHosts) and shown in its group.
import type { ReactNode } from 'react'

import { artName } from '../../client/artifacts.ts'
import type { WsLayout } from '../../client/layout-domain.ts'
import { groupOf, groups, type Group, type Layout } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import type { Docked, DockTerm } from '../dock.tsx'
import { childOf, isTermPane, panelOf, type Panes } from '../hooks/use-panes.ts'
import { paneMenu } from '../items/panes.ts'
import { LinkHost } from '../markdown.tsx'
import type { PanelView } from '../panel.tsx'
import { mainBar, tabRow, type BarActions, type BarModel } from '../panes/bar.tsx'
import {
  chatBanners,
  chatBody,
  fileStrip,
  tabBodies,
  tabNote,
  type ChangesAndTermsActions,
  type ChangesAndTermsModel,
  type ChatBannersActions,
  type ChatBannersModel,
  type ChatBodyActions,
  type ChatBodyModel,
} from '../panes/chat.tsx'
import { diffPane, termPane } from '../panes/registry.tsx'
import { childTab } from '../panes/sub.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary } from '../ui/ui.tsx'
import { Drop, PaneHosts, Slot, SplitGuard, SplitView } from './split.tsx'

export type MainAreaModel = {
  client: WsClient
  l: WsLayout // the workspace's, its ended terminals dropped (usePanes final)
  phone: boolean // one group of all the panes
  bar: BarModel
  banners: ChatBannersModel
  body: ChatBodyModel
  tabs: Omit<ChangesAndTermsModel, 'on' | 'strip'>
  sub: ReactNode // the ⑂ list over the chat
  dock: Docked
  away: (x: DockTerm) => boolean // a terminal in a group of its workspace, not in the dock
  child: (pane: string) => ReactNode // a chat's child moved out (panes/sub.tsx ChildPane)
  dragged: string | null // a tab's pane on its way to a group (usePanes)
  panel: PanelView | undefined // the panel's tabs (panel.tsx usePanel), one moved in shows here
}
export type MainAreaActions = {
  bar: BarActions
  banners: ChatBannersActions
  body: ChatBodyActions
  tabs: ChangesAndTermsActions
  panes: Pick<Panes, 'focus' | 'split' | 'move' | 'drop' | 'resize' | 'reset' | 'drag' | 'canDrop' | 'dropAt'>
}

const termKey = (x: DockTerm) => `term:${x.n}`
// The tree as it shows: a phone's is one group of all the panes but the panel's (its panel has them), the focused one's
// shown.
function shownTree({ l, phone }: Pick<MainAreaModel, 'l' | 'phone'>): Layout {
  if (!phone) return l.tree
  const active = groupOf(l.tree, l.focus)?.active
  return {
    panes: groups(l.tree).flatMap((g) => g.panes.filter((p) => !panelOf(p))),
    active: active && !panelOf(active) ? active : 'chat',
  }
}

// A tab's menu (items/panes.ts), a dock terminal's too.
export function paneMenuOf(
  m: Pick<MainAreaModel, 'l' | 'phone' | 'bar' | 'dock'>,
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
    if (ct) return `${ct.mark} ${ct.title}`
    return bar.cur?.session.title.trim() || t('cmd.newChat')
  }
  return (pane) =>
    paneMenu(
      {
        tree: shownTree(m),
        phone: m.phone,
        title,
        home: isTermPane(pane) ? 'dock' : panelOf(pane) ? 'panel' : null,
        closable: pane !== 'chat',
      },
      {
        ...a.panes,
        close: (p) => {
          const x = tab(p)
          if (x) a.tabs.closeTab(x.id)
          else if (childOf(p) || panelOf(p)) a.panes.drop(p)
        },
      },
      pane,
    )
}

export function mainArea(m: MainAreaModel, a: MainAreaActions) {
  const { client, phone, bar, dock } = m
  const tree = shownTree(m),
    gs = groups(tree)
  const tab = new Map(bar.wsTabs.map((x) => [`t${x.id}`, x])),
    term = new Map(dock.mine.map((x) => [termKey(x), x]))
  const shown = new Set(gs.map((g) => g.active)),
    chatOn = shown.has('chat')
  const hostKey = (p: string) =>
    tab.has(p) || (p === 'chat' && chatOn) || ((childOf(p) || panelOf(p)) && shown.has(p))
      ? [p]
      : term.has(p)
        ? [`d${term.get(p)!.tid}`]
        : []
  const menu = paneMenuOf(m, a)
  // each shown file's row of its group's files, in their open order (the preview tab last, acts/tabs.ts openFile)
  const strips = new Map<number, ReactNode>()
  for (const g of gs) {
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
  // The chat and All changes while shown (they unmount when not, as before groups), in hosts too: a split or a move
  // keeps their scroll, unfolded files and drafts.
  const bodies: [string, ReactNode][] = [
    ...(chatOn
      ? [
          [
            'chat',
            <>
              {m.sub}
              {chatBody({ ...m.body, view: 'chat' }, a.body)}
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
    // a moved-out child while shown, as the chat: on screen, it reads its events (store.ts seeBeside)
    ...[...shown].filter((p) => childOf(p)).map((p): [string, ReactNode] => [p, m.child(p)]),
    // a panel tab moved in while shown, as in the panel (registry.tsx panelPanes)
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
  const placed = new Set(gs.flatMap((g) => g.panes.flatMap(hostKey)))
  const barActs = { ...a.bar, paneMenu: menu, dragPane: a.panes.drag }
  // a group's dock terminals, panel tabs and moved-out children, tabs after its own
  const termTabs = (g: Group) =>
    g.panes.flatMap((p): NonNullable<BarModel['terms']> => {
      const x = term.get(p),
        k = panelOf(p),
        c = childOf(p),
        y = c && childTab(c)
      if (x) return [{ pane: p, title: dock.nameOf(x), close: () => dock.close(x) }]
      if (k && m.panel) return [{ pane: p, title: m.panel.p[k].title, panel: true, close: () => a.panes.drop(p) }]
      return y ? [{ pane: p, title: y.title, mark: y.mark, close: () => a.panes.drop(p) }] : []
    })
  const body = (g: Group) => {
    const x = tab.get(g.active)
    return (
      <div className="pane-body">
        <Slot
          keys={g.panes.flatMap(hostKey)}
          className="terms"
          style={{ display: hostKey(g.active).length ? 'flex' : 'none' }}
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
  const one = gs.length === 1
  return (
    <>
      <PaneHosts
        bodies={bodies}
        parked={bodies.map(([k]) => k).filter((k) => !placed.has(k))}
      />
      {mainBar({ ...bar, terms: termTabs(gs[0]!) }, barActs, one ? undefined : null)}
      {chatBanners({ ...m.banners, view: chatOn ? 'chat' : bar.view }, a.banners)}
      {one ? (
        body(gs[0]!)
      ) : (
        <SplitGuard reset={a.panes.reset}>
          <SplitView
            l={tree}
            resize={a.panes.resize}
            group={(g) => (
              <div
                className="pane-group"
                onPointerDownCapture={() => a.panes.focus(g.active)}
                onFocusCapture={() => a.panes.focus(g.active)}
              >
                <div className="bar">
                  {tabRow(
                    {
                      ...bar,
                      view: g.active,
                      wsTabs: g.panes.flatMap((p) => tab.get(p) ?? []),
                      activeTab: tab.get(g.active),
                      chatHere: g.panes.includes('chat'),
                      terms: termTabs(g),
                    },
                    barActs,
                  )}
                </div>
                {body(g)}
              </div>
            )}
          />
        </SplitGuard>
      )}
    </>
  )
}
