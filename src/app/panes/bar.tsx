/** @jsxImportSource react */
// The main area's bar: the crumb with the workspace's menu, the chat tab row and the panel toggles; in the chats layout
// (chatsView) no chat tabs: the crumb names the project and the chat, its workspace's branch and git summary beside it.
import type { Dispatch, DragEvent, ReactNode, SetStateAction } from 'react'

import { checkOf, checkTitle } from '../../client/children.ts'
import { renameChat, renameValue } from '../../client/ducks.ts'
import { chatPane } from '../../client/layout.ts'
import { AGENT_NAME, tabRole } from '../../client/look.ts'
import { ago, askOf, chatMark, isUnread, lastActive, rows, wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, PullRequest, Session } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { TermTab, TabActs } from '../acts/tabs.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row, WsClient } from '../app-types.ts'
import type { useChanges } from '../changes.tsx'
import { ChatHistory } from '../chat-history.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { SidebarMenus } from '../items/sidebar.tsx'
import { kbd } from '../keys.ts'
import { dragTab } from '../layout/split.tsx'
import type { MenuOn } from '../main.tsx'
import { LinkHost, TicketText } from '../markdown.tsx'
import { PrBadge } from '../pr-parts.tsx'
import { TrustIcon } from '../settings-project.tsx'
import { MarkGlyph, Rename } from '../side.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'
import { IconButton, Stat, Tab, Tabs } from '../ui/ui.tsx'
export type BarModel = {
  view: string
  renaming: string | null
  phone: boolean
  nav: ReactNode // the sidebar's toggle (main.tsx), the full-screen pages' too
  rightOpen: boolean
  wsKey: string | null
  wsRow: WsRow | undefined
  bare?: { h: { name: string }; p: Project } // a project without a workspace: its New workspace screen
  project: Project | undefined
  chats: Row[]
  dragChat: { k: string; to?: string; after?: boolean } | null
  cur: Row | undefined
  composing: boolean
  changes: ReturnType<typeof useChanges>
  wsTabs: TermTab[]
  activeTab: TermTab | undefined
  lastFile?: number // the file tab shown last in this workspace: the Files tab's pick
  chatsView: boolean // the project's chats layout (sidebar.ts groupLayout)
  thePr: PullRequest | undefined
  chatHere?: boolean // a group's row (layout/main-area.tsx): its chats and new chat only in the chat's group
  // the group's dock terminals, its panel and dock tabs (panel: no icon), a chat's children moved out (mark: ⑂ or ◇)
  terms?: { pane: string; title: ReactNode; mark?: string; panel?: boolean; run?: boolean; close?: () => void }[]
  add?: ReactNode // after its tabs, out of their scroll: a dock group's new terminal (layout/main-area.tsx)
  order?: string[] // the group's panes: its tabs but the chats, All changes and Files, in this order
  over?: { to: string; after: boolean } | null // the tab a dragged pane would drop beside (usePanes over)
}
export type BarActions = {
  setView: Dispatch<SetStateAction<string>>
  setRenaming: Dispatch<SetStateAction<string | null>>
  toggleSide: () => void
  pinnedChat: (k: string) => boolean
  checked: (s: Session) => Session | undefined
  setDragChat: Dispatch<SetStateAction<{ k: string; to?: string; after?: boolean } | null>>
  dropChat: () => void
  call: WsClient['call']
  pickChat: WorkspaceActs['pickChat']
  closeTab: TabActs['closeTab']
  remove: ChatActs['remove']
  projectSettings: (host: string, p: Project) => void
  newChat: () => void
  menuOn: MenuOn
  wsMenu: SidebarMenus['wsMenu']
  chatMenu: (r: Row) => MenuItems
  paneMenu?: (pane: string) => MenuItems // split and move (items/panes.ts), after a tab's own items
  dragPane?: (pane: string | null) => void // a tab dragged onto a group (layout/split.tsx dragTab)
  movePane?: (pane: string, to: string) => void // into the group of to (usePanes move)
  overTab?: (to: string, after: boolean) => void // a dragged pane over a tab (usePanes overTab)
  dropTab?: (to: string, after: boolean) => void // a dragged pane dropped beside a tab (usePanes dropTab)
}

// row: the tab row in the bar; null: the groups have their own (layout/main-area.tsx).
export const mainBar = (m: BarModel, a: BarActions, row: ReactNode = tabRow(m, a)) => {
  const { phone, nav, rightOpen, wsKey, wsRow, bare, project, cur, composing, activeTab, chatsView, thePr } = m
  const { toggleSide, call, pickChat, projectSettings, menuOn, wsMenu } = a
  return (
    <>
      <div
        className={row ? 'bar' : 'bar lone'}
        data-tauri-drag-region
      >
        {nav}
        {!wsRow && bare && (
          <span className="crumb">
            <b>{t('newWs.crumb')}</b>{' '}
            <span className="mono dim trunc">
              {bare.h.name} › {bare.p.name}
            </span>
          </span>
        )}
        {wsRow
          && !(activeTab && !activeTab.k && !activeTab.ws) && ( // a host's tab (login, install) is no workspace's
            // the crumb names the workspace; its ⋯ (and a right-click on it) is the workspace's menu, the sidebar row's
            <>
              <span
                className="crumb"
                title={`${wsRow.host.name} · ${wsRow.ws.dir}`}
                {...menuOn(() => wsMenu(wsRow.host, wsRow.ws))}
              >
                {project && (
                  <TrustIcon
                    p={project}
                    open={() => projectSettings(wsRow.host.name, project)}
                  />
                )}
                <span className="tt trunc">
                  {chatsView
                    ? `${project?.name ?? '?'} › ${composing || !cur ? t('cmd.newChat') : cur.session.title.trim() || cur.session.id}`
                    : wsLabel(wsRow.ws) === project?.name
                      ? project.name
                      : `${project?.name ?? '?'} / ${wsLabel(wsRow.ws)}`}
                </span>
                {wsRow.ws.review
                  && (() => {
                    const v = wsRow.ws.review,
                      s = rows().find((r) => r.host.name === wsRow.host.name && r.session.id === v.session)
                    return (
                      <button
                        className={`review-chip ${v.pass === null ? 'dim' : v.pass ? 'ok' : 'err'}`}
                        title={t('review.tip')}
                        onClick={() => s && pickChat(s.host.name, s.session)}
                      >
                        {t('review.chip', { mark: v.pass === null ? '…' : v.pass ? '✓' : '✕', n: v.round })}
                      </button>
                    )
                  })()}
              </span>
              <MenuButton
                className="x ws-menu"
                label={t('bar.wsActions')}
                items={() => wsMenu(wsRow.host, wsRow.ws)}
              >
                <Icon name="more" />
              </MenuButton>
              {chatsView && project?.git && (
                <span className="bar-git">
                  {wsRow.ws.branch && (
                    <span
                      className="branch trunc"
                      title={wsRow.ws.branch}
                    >
                      {wsRow.ws.branch}
                    </span>
                  )}
                  {thePr && <PrBadge pr={thePr} />}
                  {wsRow.ws.diff && (wsRow.ws.diff.added || wsRow.ws.diff.removed) ? (
                    <Stat
                      add={wsRow.ws.diff.added}
                      del={wsRow.ws.diff.removed}
                    />
                  ) : null}
                </span>
              )}
            </>
          )}
        {row}
        <div className="acts">
          {/* the chats layout's: under its project's chats in the sidebar */}
          {wsRow && !chatsView && (
            <ChatHistory
              key={wsKey}
              call={call}
              host={wsRow.host.name}
              ws={wsRow.ws.id}
              done={(s) => pickChat(wsRow.host.name, s)}
            />
          )}
          {/* the right column (panel over dock) as one, ⌘D; ⌘J folds the dock. A phone's: its own pane */}
          <IconButton
            icon="panelRight"
            className={rightOpen && !phone ? 'on' : ''}
            aria-pressed={phone ? undefined : rightOpen}
            disabled={!wsRow}
            label={t('bar.side')}
            onClick={toggleSide}
          />
        </div>
      </div>
    </>
  )
}

// The chat tabs and the workspace's tabs (All changes, its files as one, a PR, a view, a command's terminal): the bar's
// row, or a group's (only its own tabs).
export const tabRow = (
  {
    view,
    renaming,
    wsRow,
    chats,
    dragChat,
    cur,
    composing,
    changes,
    wsTabs,
    activeTab,
    lastFile,
    chatsView,
    chatHere = true,
    terms = [],
    add,
    order,
    over,
  }: BarModel,
  {
    setView,
    setRenaming,
    pinnedChat,
    checked,
    setDragChat,
    dropChat,
    call,
    pickChat,
    closeTab,
    remove,
    newChat,
    menuOn,
    chatMenu,
    paneMenu,
    dragPane,
    movePane,
    overTab,
    dropTab,
  }: BarActions,
) => {
  const files = wsTabs.filter((x) => x.file),
    all = wsTabs.find((x) => x.changes)
  // a dragged pane goes before or after a tab: the half of the tab under the pointer
  const after = (e: DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientX > r.left + r.width / 2
  }
  const dropOn = (pane: string) =>
    overTab
    && dropTab && {
      onDragOver: (e: DragEvent) => (e.preventDefault(), overTab(pane, after(e))),
      onDrop: (e: DragEvent) => (e.preventDefault(), dropTab(pane, after(e)), dragChat && setDragChat(null)),
    }
  const mark = (pane: string) => (over?.to === pane ? (over.after ? 'drop-r' : 'drop-l') : undefined)
  // run: its program runs (the tab's green sweep)
  const more = (pane: string, run = false) => ({
    ...(paneMenu && menuOn(() => paneMenu(pane))),
    ...dragTab(pane, dragPane),
    ...dropOn(pane),
    className: [mark(pane), run && 'run'].filter(Boolean).join(' '),
  })
  const chatItems = (c: Row) => {
    const split = paneMenu?.(chatPane(c.key)) ?? []
    return split.length ? [...chatMenu(c), null, ...split] : chatMenu(c)
  }
  const file = files.find((x) => x === activeTab) ?? files.find((x) => x.id === lastFile) ?? files.at(-1)
  return (
    <div className="tabrow">
      <Tabs>
        {/* first, before the chats; an icon and the file count, named by its tooltip */}
        {all && (
          <Tab
            on={all === activeTab}
            onClick={() => setView(`t${all.id}`)}
            close={() => closeTab(all.id)}
            {...more(`t${all.id}`)}
            aria-label={t('diff.allChanges')}
            title={t('diff.allChanges')}
          >
            <Icon
              name="diff"
              size={14}
            />
            {changes.count !== null && <span className="count">{changes.count}</span>}
          </Tab>
        )}
        {/* the workspace's files as one tab (file-tabs.html A): the last one shown; × closes them all; the files'
              own tabs are the row under the bar (panes/chat.tsx fileStrip) */}
        {file && (
          <Tab
            on={!!activeTab?.file}
            onClick={() => setView(`t${file.id}`)}
            {...more(`t${file.id}`)}
            close={() => closeTab(...files.map((x) => x.id))}
            aria-label={`${t('panel.tab.files')} ${files.length}`}
            closeLabel={t('tab.closeFiles')}
            title={t('panel.tab.files')}
          >
            <Icon
              name="file"
              size={14}
            />
            <span className="count">{files.length}</span>
          </Tab>
        )}
        {(chatsView || !chatHere ? [] : chats).map((c) => {
          const m = chatMark(c.host.name, c.session)
          const tt = tabRole({
            away: !c.host.connected,
            released: c.session.status === 'released',
            error: m === 'error',
            unread: isUnread(c.key),
          })
          const title = c.session.title.replace(/\s+/g, ' ').trim() || c.session.id // one line, also for titles made before hostd kept only the first
          const of = checkOf(c.session),
            ofS = checked(c.session) // a checker: named less its chat's title, the tab before
          if (renaming === `c${c.key}`)
            return (
              <Rename
                key={c.key}
                value={renameValue(c.session)}
                label={t('rename.chat')}
                done={() => setRenaming(null)}
                save={(v) => renameChat(call, c.host.name, c.session, v)}
              />
            )
          // view: the bar's ("chat" for the selected one's) or its group's shown pane
          const on = !composing && (view === chatPane(c.key) || (view === 'chat' && c === cur)),
            pin = pinnedChat(c.key),
            drag = dragTab(chatPane(c.key), dragPane)
          return (
            // a mark's glyph only when there is one (an idle tab keeps no slot); working and bg are the underline's sweep
            // instead. close: remove() asks first; Delete on the tab does the same. A pinned tab has neither, only its
            // menu's (a right click): its pin takes the close's slot.
            <Tab
              key={c.key}
              on={on}
              close={c.host.connected && !pin ? () => remove(c) : undefined}
              closeLabel={t('cmd.removeChat')}
              extra={
                pin && (
                  <span className="pin">
                    <Icon
                      name="pin"
                      size={12}
                    />
                  </span>
                )
              }
              onDoubleClick={() => c.host.connected && setRenaming(`c${c.key}`)}
              className={`chat-tab st-${c.session.status}${c.host.connected ? '' : ' away'}${of ? ' check' : ''}${m ? ` mk-${m}` : ''}${isUnread(c.key) ? ' unread' : ''}${tt ? ` tt-${tt}` : ''}${dragChat?.to === c.key && dragChat.k !== c.key ? (dragChat.after ? ' drop-r' : ' drop-l') : mark(chatPane(c.key)) ? ` ${mark(chatPane(c.key))}` : ''}`}
              title={`${of ? t(c.session.reviewOf ? 'check.reviews' : 'check.inspects', { title: ofS?.title ?? of }) : title}\n${AGENT_NAME[c.session.agent]} · ${t(`status.${c.session.status}`)} ·${ago(Date.now() - lastActive(c.host.name, c.session))}\n${t('rename.tip')}`}
              draggable
              // a drag along the row orders the chats (their one order: the shelf's), onto a group moves its pane there
              onDragStart={(e) => (
                drag?.onDragStart(e),
                (e.dataTransfer.effectAllowed = 'move'),
                e.dataTransfer.setData('text/x-dd-chat', c.key),
                setDragChat({ k: c.key })
              )}
              onDragOver={(e) => {
                if (!dragChat) return dropOn(chatPane(c.key))?.onDragOver(e)
                e.preventDefault()
                const a = after(e)
                if (dragChat.to !== c.key || dragChat.after !== a) setDragChat({ ...dragChat, to: c.key, after: a })
              }}
              onDrop={
                (e) =>
                  !dragChat
                    ? dropOn(chatPane(c.key))?.onDrop(e)
                    : (e.preventDefault(),
                      dropChat(),
                      dragChat && movePane?.(chatPane(dragChat.k), chatPane(c.key)),
                      setDragChat(null)) // a tab moved to another group is a new element: its dragend never comes
              }
              onDragEnd={() => (drag?.onDragEnd(), setDragChat(null))}
              onClick={() => pickChat(c.host.name, c.session)}
              {...menuOn(() => chatItems(c))}
              onKeyDown={(e) =>
                c.host.connected
                && !pin
                && (e.key === 'Delete' || e.key === 'Backspace')
                && (e.preventDefault(), remove(c))
              }
            >
              {of && (
                <Icon
                  name="eye"
                  size={12}
                />
              )}
              {m && m !== 'working' && m !== 'bg' && (
                <MarkGlyph
                  m={m}
                  ask={askOf(c.session)}
                />
              )}
              <span className="tt trunc">
                <LinkHost.Provider value={wsRow?.host.name}>
                  <TicketText s={of ? checkTitle(c.session, ofS) : title} />
                </LinkHost.Provider>
              </span>
            </Tab>
          )
        })}
        {[
          ...wsTabs
            .filter((x) => !x.file && !x.changes)
            .map((x): [string, ReactNode] => [
              `t${x.id}`,
              <Tab
                key={x.id}
                on={x === activeTab}
                onClick={() => setView(`t${x.id}`)}
                close={() => closeTab(x.id)}
                {...more(`t${x.id}`, !!x.argv && !x.note)}
              >
                {x.pr && (
                  <Icon
                    name="pullRequest"
                    size={14}
                  />
                )}
                {t(...x.title)}
              </Tab>,
            ]),
          ...terms.map((x): [string, ReactNode] => [
            x.pane,
            <Tab
              key={x.pane}
              on={view === x.pane}
              onClick={() => setView(x.pane)}
              close={x.close}
              closeLabel={t(x.mark || x.panel ? 'tab.close' : 'term.end')}
              {...more(x.pane, x.run)}
            >
              {x.panel ? null : x.mark ? (
                <span className={`child-mark${x.mark === '◇' ? ' t-6' : ''}`}>{x.mark}</span>
              ) : (
                <Icon
                  name="terminal"
                  size={14}
                />
              )}
              {x.title}
            </Tab>,
          ]),
        ]
          // the group's order, which a drag sets (stable: none keeps the tabs' own)
          .sort(([a], [b]) => (order ? order.indexOf(a) - order.indexOf(b) : 0))
          .map(([, el]) => el)}
      </Tabs>
      {add}
      {/* the chats layout's new chat: its project's + in the sidebar and ⌘N */}
      {!chatsView && chatHere && (
        <button
          className={`new-chat${composing ? ' on' : ''}`}
          disabled={!wsRow}
          aria-label={t('cmd.newChat')}
          title={`${t('cmd.newChat')} (${kbd('n')})`}
          onClick={newChat}
        >
          <Icon name="plus" />
        </button>
      )}
    </div>
  )
}
