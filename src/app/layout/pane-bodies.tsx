/** @jsxImportSource react */
// Each pane's body for the groups' hosts (split.tsx PaneHosts): the new chat, a tab's body, a chat or a moved-out child,
// a panel or dock tab, and the terminals.
import type { ReactNode } from 'react'

import { chatPane, dockKind, type Group } from '../../client/layout.ts'
import type { TermTab } from '../acts/tabs.ts'
import type { terminals } from '../agents/models.tsx'
import { LinkHost } from '../chat/markdown.tsx'
import { childOf, panelOf } from '../hooks/panes-area.ts'
import { ChatPane } from '../panes/chat-pane.tsx'
import { tabBodies, type ChangesAndTermsModel } from '../panes/chat.tsx'
import { diffPane, termPane, type dockPanes } from '../panes/registry.tsx'
import { ChildPane } from '../panes/sub.tsx'
import { Boundary } from '../ui/ui.tsx'
import type { MainAreaActions, MainAreaModel } from './main-area.tsx'
import { termKey } from './pane-menu.ts'

export function paneBodies(
  m: Pick<MainAreaModel, 'client' | 'phone' | 'bar' | 'banners' | 'chat' | 'tops' | 'chatPanes' | 'dock' | 'panel'>,
  a: Pick<MainAreaActions, 'tabs'>,
  {
    into,
    tab,
    tabs,
    shown,
    seen,
    chatOn,
    dp,
    may,
  }: {
    into: Group | undefined // the group that shows the new chat
    tab: ReadonlyMap<string, TermTab>
    tabs: ChangesAndTermsModel
    shown: ReadonlySet<string>
    seen: ReadonlySet<string>
    chatOn: boolean
    dp: ReturnType<typeof dockPanes> | undefined
    may: ReturnType<typeof terminals>
  },
): [string, ReactNode][] {
  const { client, phone, bar, dock } = m
  const isTop = (p: string) => m.tops.has(p)
  // The chats and All changes while shown (they unmount when not), in hosts too: a split or a move keeps their scroll,
  // unfolded files and drafts.
  return [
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
              d={m.chatPanes}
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
                d={m.chatPanes}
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
    ...(phone || !dp || !may ? [] : dock.terms)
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
}
