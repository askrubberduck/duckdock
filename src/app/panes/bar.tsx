/** @jsxImportSource react */
// The main area's bar: the crumb with the workspace's menu, the chat tab row and the panel toggles; in the chats layout
// (chatsView) one chat tab a group, the way back from its other tabs: the crumb names the project and the chat, its
// workspace's branch and git summary beside it.
import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'

import { artName } from '../../client/artifacts.ts'
import { checkOf, checkTitle } from '../../client/chat/children.ts'
import { renameChat, renameValue } from '../../client/ducks.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { chatOf, chatPane } from '../../client/layout.ts'
import { agentName, type Said as Word, tabRole } from '../../client/look.ts'
import { askOf, chatMark, isUnread, lastActive, rows, tilde, wsLabel } from '../../client/store.ts'
import { ago } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { Project, ProjectId, PullRequest, Session } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { TermTab, TabActs } from '../acts/tabs.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row, WsClient } from '../app-types.ts'
import { ChatHistory } from '../chat/history.tsx'
import { LinkHost, TicketText } from '../chat/markdown.tsx'
import type { useChanges } from '../files/changes.tsx'
import type { TabFile } from '../files/file-view.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { SidebarMenus } from '../items/sidebar.tsx'
import { kbd } from '../keys.ts'
import { dragTab, dropMark, type rowDrop } from '../layout/split.tsx'
import { DraftMark, hostSt, MarkGlyph } from '../marks.tsx'
import type { MenuOn } from '../overlay.ts'
import { PhoneChatSheet } from '../phone/chats.tsx'
import { PrBadge } from '../pr/parts.tsx'
import { TrustIcon } from '../settings/project.tsx'
import { Rename } from '../sidebar/row.tsx'
import { copy } from '../tauri.ts'
import { TermLabel } from '../term/calls.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, Popover, type MenuItems } from '../ui/menu.tsx'
import { IconButton, ProjectIcon, Stat, Tab, Tabs } from '../ui/ui.tsx'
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
  cur: Row | undefined
  composing: boolean
  changes: ReturnType<typeof useChanges>
  wsTabs: TermTab[]
  activeTab: TermTab | undefined
  chatsView: boolean // the project's chats layout (sidebar.ts groupLayout)
  thePr: PullRequest | undefined
  form?: boolean // the new chat's form is here, shown (composing) or under another tab
  chatHere?: boolean // a group's row (layout/main-area.tsx): its chats and new chat only in the chat's group
  // the group's dock terminals, its panel and dock tabs (panel: no icon), a chat's children moved out (mark: ⑂ or ◇)
  terms?: {
    pane: string
    title: ReactNode
    mark?: string
    said?: Word // its program's (term/calls.tsx)
    driver?: Session // the chat whose agent types in it (term/driver.tsx)
    panel?: boolean
    run?: boolean
    close?: () => void
    rename?: (v: string) => void
  }[]
  add?: ReactNode // after its tabs, out of their scroll: a dock group's new terminal (layout/main-area.tsx)
  order?: string[] // the group's panes in their tab order (pinned chats first)
  over?: { to: string; after: boolean } | null // the tab a dragged pane would drop beside (usePanes over)
  drops?: ReturnType<typeof rowDrop> // the lone group's row takes a dragged pane; a group's .bar does for the others
}
export type BarActions = {
  setView: Dispatch<SetStateAction<string>>
  setRenaming: Dispatch<SetStateAction<string | null>>
  toggleSide: () => void
  pinnedChat: (k: string) => boolean
  checked: (s: Session) => Session | undefined
  call: WsClient['call']
  pickChat: WorkspaceActs['pickChat']
  closeTab: TabActs['closeTab']
  pinTab: TabActs['pinTab']
  remove: ChatActs['remove']
  projectSettings: (host: string, id: ProjectId) => void
  newChat: () => void
  menuOn: MenuOn
  wsMenu: SidebarMenus['wsMenu']
  chatMenu: (r: Row) => MenuItems
  paneMenu?: (pane: string) => MenuItems // split and move (items/panes.ts), after a tab's own items
  dragPane?: (pane: string | null) => void // a tab dragged onto a group (layout/split.tsx dragTab)
  phoneTab?: (x: Exclude<PhoneTab, 'chat'>) => void // a phone's head: Diff, the right pane's Details (the panel) or Run (the dock), the screen
  back?: () => void // a phone's head: back to the chat from the right pane
}

type PhoneTab = 'chat' | 'changes' | 'panel' | 'run' | 'screen'
// Diff's +/− lines: the changes view's files once read (the panel's numbers), else the workspace's vs its base
const lines = (changes: BarModel['changes'], wsRow?: WsRow) => {
  const added = changes.sum('added'),
    removed = changes.sum('removed')
  return added || removed ? { added, removed } : wsRow?.ws.diff
}

// A phone's head (phone.html .phead): the menu, the host's dot, the workspace and its host, its PR, its menu; then one
// tab row: Chat (its sheet), Diff with the +/− lines, Details, Run, an open screen. The main area and the right pane share it.
export const phoneHead = (m: BarModel, a: BarActions, on: PhoneTab) => {
  const { nav, wsRow, chats, cur, composing, chatsView, thePr } = m
  const { wsMenu, pickChat, newChat, phoneTab, back, closeTab } = a
  if (!wsRow) return null
  const screen = m.wsTabs.find((x) => x.screen)
  const d = lines(m.changes, wsRow)
  return (
    <>
      <div
        className="phead"
        data-tauri-drag-region
      >
        {nav}
        <span className="phead-title">
          <span
            className={`dot ${hostSt(wsRow.host).dot}`}
            role="img"
            aria-label={hostSt(wsRow.host).word}
            title={hostSt(wsRow.host).word}
          />
          <span className="trunc">{wsLabel(wsRow.ws)}</span>
          <span className="meta trunc">{wsRow.host.name}</span>
        </span>
        {thePr && <PrBadge pr={thePr} />}
        <MenuButton
          className="icon-btn ws-menu"
          label={t('bar.wsActions')}
          items={() => wsMenu(wsRow.host, wsRow.ws)}
        >
          <Icon name="more" />
        </MenuButton>
      </div>
      <Tabs className="px-3">
        {chatsView ? (
          <Tab
            on={on === 'chat'}
            onClick={back}
          >
            {t('tab.chat')}
          </Tab>
        ) : (
          <PhoneChatSheet
            wsLabelText={wsLabel(wsRow.ws)}
            chats={chats}
            cur={cur}
            composing={composing}
            pickChat={pickChat}
            newChat={newChat}
            on={on === 'chat'}
            back={back}
          />
        )}
        <Tab
          on={on === 'changes'}
          onClick={() => phoneTab?.('changes')}
        >
          {t('tab.diff')}
          {d && (d.added || d.removed) ? (
            <>
              <span className="meta ok">+{d.added}</span>
              <span className="meta err">−{d.removed}</span>
            </>
          ) : null}
        </Tab>
        <Tab
          on={on === 'panel'}
          onClick={() => phoneTab?.('panel')}
        >
          {t('tab.details')}
        </Tab>
        <Tab
          on={on === 'run'}
          onClick={() => phoneTab?.('run')}
        >
          {wsRow.ws.running ? (
            <span
              className="dot ok"
              role="img"
              aria-label={t('mark.working')}
              title={t('mark.working')}
            />
          ) : null}
          {t('dock.run')}
        </Tab>
        {screen && (
          <Tab
            on={on === 'screen'}
            onClick={() => phoneTab?.('screen')}
            close={() => closeTab(screen.id)}
          >
            {t('tab.screen')}
          </Tab>
        )}
      </Tabs>
    </>
  )
}

// main.html: the topbar (the crumb, the actions), then the tab row; row null: the groups have their own
// (layout/main-area.tsx).
export const mainBar = (m: BarModel, a: BarActions, row: ReactNode = tabRow(m, a, 'px-4')) => {
  const { phone, nav, rightOpen, wsKey, wsRow, bare, project, cur, composing, activeTab, chatsView, thePr } = m
  const { toggleSide, call, pickChat, projectSettings, menuOn, wsMenu } = a
  if (phone && wsRow && !(activeTab && !activeTab.k && !activeTab.ws))
    return phoneHead(
      m,
      a,
      activeTab?.changes ? 'changes' : activeTab?.file ? 'panel' : activeTab?.screen ? 'screen' : 'chat',
    )
  return (
    <>
      <div
        className="topbar"
        data-tauri-drag-region
      >
        {nav}
        {!wsRow && bare && (
          <span className="crumb-wrap gap-2">
            <b>{t('newWs.crumb')}</b>
            <span className="mono muted trunc">
              {bare.h.name} › {bare.p.name}
            </span>
          </span>
        )}
        {wsRow
          && !(activeTab && !activeTab.k && !activeTab.ws) && ( // a host's tab (login, install) is no workspace's
            // the crumb names the workspace; its ⋯ (and a right-click on it) is the workspace's menu, the sidebar row's
            <>
              <WsSummaryCrumb
                wsRow={wsRow}
                project={project}
                chatsView={chatsView}
                composing={composing}
                cur={cur}
                projectSettings={projectSettings}
                pickChat={pickChat}
                menuOn={menuOn}
                wsMenu={wsMenu}
              />
              {chatsView && project?.git && (
                <span className="hstack gap-2">
                  {wsRow.ws.branch && (
                    <span
                      className="meta trunc"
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
        <div className="icon-row flex-none">
          {wsRow && (
            <MenuButton
              className="icon-btn ws-menu"
              label={t('bar.wsActions')}
              items={() => wsMenu(wsRow.host, wsRow.ws)}
            >
              <Icon name="more" />
            </MenuButton>
          )}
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
            className={`panel-toggle${rightOpen && !phone ? ' on' : ''}`}
            aria-pressed={phone ? undefined : rightOpen}
            disabled={!wsRow}
            label={t('bar.side')}
            onClick={toggleSide}
          />
        </div>
      </div>
      {row}
    </>
  )
}

// Each open file its own tab, as a terminal's: its name, its folder when two names match; the preview tab in italic, a
// double click pins it (acts/tabs.ts openFile). The bar's row, and a phone's file view (panes/registry.tsx mainPane).
// more: a tab's menu, drag and drop (tabRow).
export const fileTabs = (
  files: TermTab[],
  activeTab: TermTab | undefined,
  {
    setView,
    closeTab,
    pinTab,
  }: { setView: (v: string) => void; closeTab: TabActs['closeTab']; pinTab: TabActs['pinTab'] },
  more: (pane: string) => { className: string } = () => ({ className: '' }),
) => {
  const name = (f: TabFile) => artName(f) ?? f.path
  const dup = new Set(files.map((x) => name(x.file!)).filter((n, i, ns) => ns.indexOf(n) !== i))
  return files.map((x): [string, ReactNode] => {
    const f = x.file!,
      n = name(f),
      dir = dup.has(n) ? (f.path.split('/').slice(-2, -1)[0] ?? '.') : undefined,
      o = more(`t${x.id}`)
    return [
      `t${x.id}`,
      <Tab
        key={x.id}
        on={x === activeTab}
        onClick={() => setView(`t${x.id}`)}
        onDoubleClick={() => x.preview && pinTab(x.id)}
        close={() => closeTab(x.id)}
        {...o}
        className={`file${x.preview ? ' preview' : ''}${o.className ? ` ${o.className}` : ''}`}
        title={f.path}
      >
        <Icon
          name="file"
          size={14}
        />
        <span className="trunc">{n}</span>
        {dir && <span className="muted"> {dir}</span>}
      </Tab>,
    ]
  })
}

// The chat tabs and the workspace's tabs (All changes, each file, a PR, a view, a command's terminal): the bar's
// row, or a group's (only its own tabs). The new chat's + is in the row, after the tabs (main.html).
export const tabRow = (
  {
    view,
    renaming,
    wsRow,
    chats,
    cur,
    composing,
    changes,
    wsTabs,
    activeTab,
    chatsView,
    chatHere = true,
    form = composing,
    terms = [],
    add,
    order,
    over,
    drops,
  }: BarModel,
  {
    setView,
    setRenaming,
    pinnedChat,
    checked,
    call,
    pickChat,
    closeTab,
    pinTab,
    remove,
    newChat,
    menuOn,
    chatMenu,
    paneMenu,
    dragPane,
  }: BarActions,
  className?: string,
) => {
  const files = wsTabs.filter((x) => x.file),
    all = wsTabs.find((x) => x.changes)
  // run: its program runs (the tab's green sweep)
  const more = (pane: string, run = false) => {
    return {
      ...(paneMenu && menuOn(() => paneMenu(pane))),
      ...dragTab(pane, dragPane),
      className: [dropMark(pane, over), run && 'run'].filter(Boolean).join(' '),
    }
  }
  const chatItems = (c: Row) => {
    const split = paneMenu?.(chatPane(c.key)) ?? []
    return split.length ? [...chatMenu(c), null, ...split] : chatMenu(c)
  }
  let last = -1 // the sort key of the tab before (the order below)
  const d = lines(changes, wsRow)
  // the chats layout: the group's shown chat, else the selected one; the sidebar lists the others
  const own = order ? chats.filter((c) => order.includes(chatPane(c.key))) : chats,
    one = own.find((c) => view === chatPane(c.key)) ?? own.find((c) => c === cur) ?? own[0]
  return (
    <Tabs
      className={className}
      {...drops}
    >
      {[
        ...(!chatHere ? [] : !chatsView ? chats : one ? [one] : []).map((c): [string, ReactNode] => {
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
          if (renaming === `c${c.key}` && !chatsView)
            // the chats layout's: in the sidebar's row
            return [
              chatPane(c.key),
              <Rename
                key={c.key}
                value={renameValue(c.session)}
                label={t('rename.chat')}
                done={() => setRenaming(null)}
                save={(v) => renameChat(call, c.host.name, c.session, v)}
              />,
            ]
          // view: the bar's ("chat" for the selected one's) or its group's shown pane
          const on = !composing && (view === chatPane(c.key) || (view === 'chat' && c === cur)),
            pin = pinnedChat(c.key),
            closes = c.host.connected && !pin && !chatsView, // the chats layout's one tab only leads back
            { className, ...drag } = more(chatPane(c.key))
          return [
            chatPane(c.key),
            // a mark's glyph only when there is one (an idle tab keeps no slot); working and bg are the underline's sweep
            // instead. close: remove() asks first; Delete on the tab does the same. A pinned tab has neither, only its
            // menu's (a right click): its pin takes the close's slot.
            <Tab
              key={c.key}
              on={on}
              close={closes ? () => remove(c) : undefined}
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
              onDoubleClick={() => c.host.connected && !chatsView && setRenaming(`c${c.key}`)}
              className={`chat-tab st-${c.session.status}${c.host.connected ? '' : ' away'}${of ? ' check' : ''}${m ? ` mk-${m}` : ''}${isUnread(c.key) ? ' unread' : ''}${tt ? ` tt-${tt}` : ''}${className ? ` ${className}` : ''}`}
              title={`${of ? t(c.session.reviewOf ? 'check.reviews' : 'check.inspects', { title: chatNamed(c.host, of)?.title ?? of }) : title}\n${agentName(c.session.agent)} · ${t(`status.${c.session.status}`)} ·${ago(Date.now() - lastActive(c.host.name, c.session))}${chatsView ? '' : `\n${t('rename.tip')}`}`}
              {...drag}
              onClick={() => pickChat(c.host.name, c.session)}
              {...menuOn(() => chatItems(c))}
              onKeyDown={(e) =>
                closes && (e.key === 'Delete' || e.key === 'Backspace') && (e.preventDefault(), remove(c))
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
              <DraftMark k={c.key} />
            </Tab>,
          ]
        }),
        // the chats layout's new chat form, until it is left for a chat, or while its workspace has no chat
        ...(chatsView && chatHere && wsRow && (form || !one)
          ? [
              [
                'compose',
                <Tab
                  key="compose"
                  on={composing}
                  className="chat-tab"
                  onClick={() => setView('chat')}
                >
                  {t('cmd.newChat')}
                </Tab>,
              ] as [string, ReactNode],
            ]
          : []),
        // All changes (main.html): Diff and the workspace's +/− lines
        ...(all
          ? [
              [
                `t${all.id}`,
                <Tab
                  key="all"
                  on={all === activeTab}
                  onClick={() => setView(`t${all.id}`)}
                  close={() => closeTab(all.id)}
                  {...more(`t${all.id}`)}
                  title={changes.count === null ? t('diff.allChanges') : `${t('diff.allChanges')} · ${changes.count}`}
                >
                  <Icon
                    name="diff"
                    size={14}
                  />
                  <span>{t('tab.diff')}</span>
                  {d && (d.added || d.removed) ? <span className="meta">{`+${d.added} −${d.removed}`}</span> : null}
                </Tab>,
              ] as [string, ReactNode],
            ]
          : []),
        ...fileTabs(files, activeTab, { setView, closeTab, pinTab }, more),
        ...wsTabs
          .filter((x) => !x.file && !x.changes)
          .map((x): [string, ReactNode] => [
            `t${x.id}`,
            <Tab
              key={x.id}
              on={x === activeTab}
              onClick={() => setView(`t${x.id}`)}
              close={() => closeTab(x.id)}
              {...more(`t${x.id}`, !!x.argv && x.code === undefined)}
            >
              {x.pr && (
                <Icon
                  name="pullRequest"
                  size={14}
                />
              )}
              {x.screen && (
                <Icon
                  name="globe"
                  size={14}
                />
              )}
              {t(...x.title)}
            </Tab>,
          ]),
        ...terms.map((x): [string, ReactNode] => [
          x.pane,
          renaming === x.pane && x.rename ? (
            <Rename
              key={x.pane}
              value={typeof x.title === 'string' ? x.title : ''}
              label={t('term.rename')}
              done={() => setRenaming(null)}
              save={async (v) => x.rename!(v)}
            />
          ) : (
            <Tab
              key={x.pane}
              on={view === x.pane}
              onClick={() => setView(x.pane)}
              onDoubleClick={() => x.rename && setRenaming(x.pane)}
              close={x.close}
              closeLabel={t(x.mark || x.panel ? 'tab.close' : 'term.end')}
              {...more(x.pane, x.run)}
            >
              {x.mark && <span className={`child-mark${x.mark === '◇' ? ' t-6' : ''}`}>{x.mark}</span>}
              {x.mark || x.panel ? (
                x.title
              ) : (
                <TermLabel
                  name={x.title}
                  said={x.said}
                  driver={x.driver}
                />
              )}
            </Tab>
          ),
        ]),
      ]
        // one order, the group's, which a drag sets; pinned chats and the chats layout's one first. A tab out of that
        // order (one moved to the column, while a closed drawer leaves it here) keeps its place after the tab before it
        // (a stable sort).
        .map(([p, el]) => {
          const i = order?.indexOf(p) ?? -1,
            k = chatOf(p)
          if (i >= 0) last = k !== undefined && (pinnedChat(k) || chatsView) ? i - 1e6 : i
          return { el, n: last }
        })
        .sort((a, b) => a.n - b.n)
        .map((x) => x.el)}
      {add}
      {/* the chats layout's new chat: its project's + in the sidebar and ⌘N */}
      {!chatsView && chatHere && (
        <IconButton
          icon="plus"
          className={composing ? 'on' : ''}
          disabled={!wsRow}
          label={`${t('cmd.newChat')} (${kbd('n')})`}
          onClick={newChat}
        />
      )}
    </Tabs>
  )
}

function WsSummaryCrumb({
  wsRow,
  project,
  chatsView,
  composing,
  cur,
  projectSettings,
  pickChat,
  menuOn,
  wsMenu,
}: {
  wsRow: WsRow
  project: Project | undefined
  chatsView: boolean
  composing: boolean
  cur: Row | undefined
  projectSettings: BarActions['projectSettings']
  pickChat: BarActions['pickChat']
  menuOn: BarActions['menuOn']
  wsMenu: BarActions['wsMenu']
}) {
  const [open, setOpen] = useState(false)
  // the project muted, the workspace (or the chat) bold; the branch is in its popover
  const pname = project?.name ?? '?',
    title = chatsView
      ? composing || !cur
        ? t('cmd.newChat')
        : cur.session.title.trim() || cur.session.id
      : wsLabel(wsRow.ws),
    own = !chatsView && title === project?.name // the folder workspace: the project alone
  const ws = wsRow.ws
  return (
    <span className="crumb-wrap">
      {/* a press on the crumb opens the summary (ui.css .hit); its trust icon and review chip are their own buttons */}
      <span
        className="btn ghost sm crumb hit"
        title={`${wsRow.host.name} · ${wsRow.ws.dir}`}
        {...menuOn(() => wsMenu(wsRow.host, wsRow.ws))}
      >
        {project && <ProjectIcon name={project.name} />}
        {project && (
          <TrustIcon
            p={project}
            open={() => projectSettings(wsRow.host.name, project.id)}
          />
        )}
        <button
          type="button"
          className="crumb-open hit-main"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="tt trunc">
            {own ? (
              <b>{pname}</b>
            ) : (
              <>
                <span className="muted">{chatsView ? `${pname} ›` : `${pname} /`}</span> <b>{title}</b>
              </>
            )}
          </span>
        </button>
        {wsRow.ws.review
          && (() => {
            const v = wsRow.ws.review,
              s = rows().find((r) => r.host.name === wsRow.host.name && r.session.id === v.session)
            return (
              <button
                className={`chip mono${v.pass === null ? '' : v.pass ? ' ok' : ' err'}`}
                title={t('review.tip')}
                onClick={(e) => (e.stopPropagation(), s && pickChat(s.host.name, s.session))}
              >
                {t('review.chip', { mark: v.pass === null ? '…' : v.pass ? '✓' : '✕', n: v.round })}
              </button>
            )
          })()}
      </span>
      {open && (
        <Popover
          anchor={(el) => el.parentElement!.getBoundingClientRect()}
          className="ws-pop"
          close={() => setOpen(false)}
          role="dialog"
          aria-label={wsLabel(ws)}
        >
          <div className="spread items-start">
            <b className="ws-pop-title">{wsLabel(ws)}</b>
          </div>
          <div className="ctx-sec first">
            {project && (
              <div className="ctx-row">
                <span className="muted">{t('work.project')}</span>
                <button
                  type="button"
                  className="link hstack"
                  onClick={() => (setOpen(false), projectSettings(wsRow.host.name, project.id))}
                >
                  <ProjectIcon name={project.name} />
                  <span className="trunc">{project.name}</span>
                </button>
              </div>
            )}
            <div className="ctx-row">
              <span className="muted">{t('host.f.host')}</span>
              <span className="mono">{wsRow.host.name}</span>
            </div>
            {ws.createdAt !== undefined && (
              <div className="ctx-row">
                <span className="muted">{t('ticket.created')}</span>
                <span className="meta">{ago(Date.now() - ws.createdAt)}</span>
              </div>
            )}
          </div>
          {ws.branch && (
            <div className="ctx-sec">
              <div className="ctx-row">
                <span className="muted">{t('modal.src.branch')}</span>
                <button
                  type="button"
                  className="link mono trunc"
                  title={t('menu.copyBranch')}
                  onClick={() => void copy(ws.branch!)}
                >
                  {ws.branch}
                </button>
              </div>
            </div>
          )}
          <div className="open-split">
            <button
              type="button"
              className="open-main"
              title={t('menu.copyPath')}
              onClick={() => void copy(ws.dir)}
            >
              <Icon
                name="folder"
                size={14}
              />
              <span className="trunc">{tilde(wsRow.host.name, ws.dir)}</span>
            </button>
          </div>
        </Popover>
      )}
    </span>
  )
}
