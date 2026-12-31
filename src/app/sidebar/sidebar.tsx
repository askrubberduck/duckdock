/** @jsxImportSource react */
// The app's sidebar: the host switcher, Needs you, pins, groups and the current host's projects > workspaces.
import { useState } from 'react'

import type { AutoRow } from '../../client/automations/automations.ts'
import { openTodos, todoCount } from '../../client/chat/steps.ts'
import { renameChat, renameValue } from '../../client/ducks.ts'
import { summary } from '../../client/format.ts'
import { agentName } from '../../client/look.ts'
import {
  type ArchivedRow,
  membersOn,
  type Group,
  type liveKey,
  type chatsNeedYou,
  type Place,
  type putAwayRows,
  placeOf,
  type UserGroup,
  type waitingOf,
} from '../../client/sidebar.ts'
import {
  askOf,
  factoryKind,
  key,
  lastActive,
  marksOf,
  pendingApproval,
  pendingQuestion,
  setupText,
  ticketOf,
  wsActive,
  wsLabel,
  tilde,
} from '../../client/store.ts'
import { mergedSum, taskTrees } from '../../client/task-folder.ts'
import { ago } from '../../client/time.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  type Project,
  type ProjectId,
  type PullRequest,
  type Session,
  type Workspace,
  type WorkspaceId,
} from '../../protocol.ts'
import type { AwayActs } from '../acts/away.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { WsClient } from '../app-types.ts'
import { ChatHistory } from '../chat/history.tsx'
import type { FactoryView } from '../factory/factory.tsx'
import type { Spaces } from '../hooks/use-spaces.ts'
import { SideTerms } from '../hosts/host-terms.tsx'
import type { ChatRow } from '../items/sidebar.tsx'
import { kbd } from '../keys.ts'
import { DraftMark, MarkGlyph } from '../marks.tsx'
import { TaskBadge } from '../panel/task.tsx'
import { TicketBadge } from '../panel/ticket.tsx'
import { usePhone } from '../phone/phone.tsx'
import { PrBadge } from '../pr/parts.tsx'
import { prefs, setPrefs } from '../prefs.ts'
import { ProcsButton } from '../procs.tsx'
import { TrustIcon } from '../settings/project.tsx'
import { RailLimits } from '../settings/provider-limits.tsx'
import { lab } from '../shared-prefs.ts'
import { shelf } from '../shared.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { type MenuItems } from '../ui/menu.tsx'
import { IconButton, pastMiddle, Resizer, Stat } from '../ui/ui.tsx'
import { SideArchive } from './archive.tsx'
import { SideDone, SideSnoozed } from './away.tsx'
import { FactoryMark } from './factory.tsx'
import { HostSwitch } from './hosts.tsx'
import { AutoEnd, type BotGroup, BotRows, Marks, pageRow, pressKeys, Rename, UnreadBadge } from './row.tsx'

type Placed = { h: HostState; p: Project; w: Workspace }
// What the sidebar does, all of it App's: its picks, menus and edits.
export interface SideActions {
  call: WsClient['call']
  hostItems: () => MenuItems
  hostCard: (host: string, at: DOMRect) => void // a host's card (panes/host-card.tsx), at its switcher
  help: () => void // the keyboard shortcuts
  hostBrowser: (h: HostState) => (() => unknown) | undefined // the host's Open a browser (items/host.tsx hostActs)
  settings: () => void
  palette: (q: string) => void
  addProject: () => void
  addable: (g: Group) => { h: HostState; p: Project }[]
  newWs: (g: Group) => void
  newChat: (g: Group) => void // the chats layout's + (acts/workspace.ts)
  pickChat: (host: string, s: Session) => void
  pickWs: (host: string, wsId: string) => void
  projectSettings: (host: string, id: ProjectId) => void
  setRenaming: (k: string | null) => void
  waitingLine: (x: Others[number]) => React.ReactNode
  menuOn: (items: () => MenuItems) => {
    onMouseDown: (e: React.MouseEvent) => void
    onContextMenu: (e: React.MouseEvent) => void
  }
  dots: (items: () => MenuItems) => React.ReactNode
  wsMenu: (h: HostState, w: Workspace) => MenuItems
  groupMenu: (g: Group) => MenuItems
  userGroupMenu: (g: UserGroup) => MenuItems
  editGroup: (id: string, p: Partial<Pick<UserGroup, 'name' | 'color' | 'collapsed'>>) => void
  newGroup: (k?: string) => void
  putWs: (k: string, to: Place, at?: number) => void
  orderProject: WorkspaceActs['orderProject']
  orderWs: WorkspaceActs['orderWs']
  wsAt: (k: string) => Placed[]
  projWss: (g: Group) => Placed[]
  projOpen: (g: Group) => boolean // unfolded: as the human set it, else not quiet
  chatsOf: (g: Group) => boolean // the chats layout: its rows are its chats (projChats), not its workspaces
  projChats: (g: Group) => ChatRow[]
  chatRowMenu: (r: ChatRow) => MenuItems
  pinnedChat: (k: string) => boolean
  pinChat: (k: string) => void
  archiveChat: (h: HostState, s: Session) => void
  restoreChat: (h: HostState, s: Session) => void
  away: AwayActs // the chats put away: the snooze menu, Done, Bring back
  archivedChatMenu: (r: ArchivedRow & { s: Session }) => MenuItems
  archiveWs: (h: HostState, w: Workspace) => void
  restoreWs: (h: HostState, w: Workspace) => void
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  showRun: () => void
  peekSoon: (k: string, el: HTMLElement) => void
  unpeek: () => void
  terms: Spaces // the host's own terminals and the hosts' commands (hosts/host-terms.tsx)
  work: { n: number; on: boolean; open: () => void } // the Work board: its Needs you count, whether it is open
  report: { on: boolean; open: () => void } // the Spend page
  accounts: { on: boolean; open: () => void } // the Accounts page: plans and limits
  foreman: BotGroup['foreman']
  bots: BotGroup['bots']
  automations: { rows: readonly AutoRow[] | null; on: boolean; open: () => void }
  // on: the open board's host/project key; all: the feed of all projects (board/all.tsx) is open
  board: { on: string | null; all: boolean; open: (host: string, project: ProjectId, all?: true) => void }
  // the Factory page: a view or its first project's settings to open
  factory: { on: boolean; open: (fv?: FactoryView | 'settings') => void }
}
type Others = { h: HostState; w: ReturnType<typeof waitingOf> }[]

export function Sidebar({
  behind,
  curH,
  curHost,
  otherN,
  needs,
  shelved,
  others,
  connecting,
  pinned,
  ugs,
  isLive,
  side,
  wsKey,
  chatKey,
  draft,
  projSel,
  flash,
  renaming,
  card,
  a,
}: {
  behind: boolean
  curH?: HostState
  curHost: string
  otherN: number
  needs: ReturnType<typeof chatsNeedYou>
  shelved: ReturnType<typeof putAwayRows>
  others: Others
  connecting: boolean
  pinned: Placed[]
  ugs: UserGroup[]
  isLive: ReturnType<typeof liveKey>
  side: Group[]
  wsKey: string | null
  chatKey?: string | null // the open chat: its row's in the chats layout
  draft?: string | null // the workspace a new chat is being written in: its row in the chats layout, till its first send
  projSel: string | null
  flash: string | null
  renaming: string | null
  card: { k: string } | null
  a: SideActions
}) {
  const phone = usePhone()
  const {
    call,
    hostItems,
    hostCard,
    hostBrowser,
    settings,
    help,
    palette,
    addProject,
    addable,
    newWs,
    pickChat,
    pickWs,
    projectSettings,
    setRenaming,
    waitingLine,
    menuOn,
    dots,
    wsMenu,
    groupMenu,
    userGroupMenu,
    editGroup,
    newGroup,
    putWs,
    orderProject,
    orderWs,
    wsAt,
    projWss,
    projOpen,
    chatsOf,
    projChats,
    chatRowMenu,
    pinnedChat,
    pinChat,
    archiveChat,
    away,
    newChat,
    archiveWs,
    prFor,
    showRun,
    peekSoon,
    unpeek,
    terms,
    work,
    report,
    accounts,
    automations,
    bots,
    factory,
    foreman,
    board,
  } = a
  const browse = curH && hostBrowser(curH) // none: local, or a paired device (as the host menu)
  // the feed of all projects: its row while the board's lab is on, its posts for you counted over every project
  const first = side.flatMap((g) => g.on).find((x) => x.h.connected)
  const feed = lab('board')
    && first && {
      n: side.reduce((n, g) => n + Math.max(0, ...g.on.map((x) => x.p.boardYou ?? 0)), 0),
      open: () => board.open(first.h.name, first.p.id, true),
    }
  // a project row names its hosts only when its projects are on more than one host, connected or not
  const multiHost = new Set(side.flatMap((g) => g.on.map((x) => x.h.name))).size > 1
  // one host's chats by workspace, built once a render: every row reads its own
  const byWs = new Map<HostState, Map<WorkspaceId, Session[]>>()
  const chatsIn = (h: HostState, w: Workspace) => {
    if (!byWs.has(h))
      byWs.set(
        h,
        Map.groupBy(h.sessions, (s) => s.workspace.id),
      )
    return byWs.get(h)!.get(w.id) ?? []
  }
  const [over, setOver] = useState<string | null>(null) // a workspace is dragged; the drop target under it ("" none)
  // HTML5 drag and drop: a workspace row or pin onto pinned, a group, + new group or a project (back to its own).
  const DND = 'application/x-duckdock-ws'
  const dragWs = (k: string) => ({
    draggable: true,
    // setOver after dragstart: rendering the drop zones in it moves the row under the pointer, and Chrome and WebKit
    // then end the drag at once (dragend right after dragstart)
    onDragStart: (e: React.DragEvent) => (
      e.dataTransfer.setData(DND, k),
      (e.dataTransfer.effectAllowed = 'move'),
      setTimeout(() => setOver(''))
    ),
    onDragEnd: () => (setOver(null), setLine(null)),
  })
  const dropOn = (id: string, to: Place) => ({
    onDragOver: (e: React.DragEvent) => over !== null && (e.preventDefault(), over !== id && setOver(id)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const k = e.dataTransfer.getData(DND)
      if (k) putWs(k, to)
      setOver(null)
    },
  })
  // A project's header dragged onto another project: dropped before it, or after it past its middle (acts/workspace.ts
  // orderProject).
  const [dragP, setDragP] = useState<{ k: string; to?: string; after?: boolean } | null>(null)
  const dropProj = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      const after = pastMiddle(e),
        to = (e.currentTarget as HTMLElement).dataset.key
      if (dragP!.to !== to || dragP!.after !== after) setDragP({ ...dragP!, to, after })
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDragP(null)
      if (!dragP?.to || dragP.to === dragP.k) return
      orderProject(side, dragP.k, dragP.to, !!dragP.after)
    },
  }
  // A workspace dragged onto another's row: dropped before it, or after it past its middle (acts/workspace.ts orderWs).
  const [line, setLine] = useState<{ k: string; after: boolean } | null>(null)
  // A terminal dragged from Terminals (hooks/use-spaces.ts) goes into the workspace under it.
  const [into, setInto] = useState<string | null>(null)
  const dropRow = (h: HostState, p: Project, w: Workspace, k: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (terms.drag.canSend(h.name)) return (e.preventDefault(), setInto(k))
      if (over === null) return
      e.preventDefault()
      const after = pastMiddle(e)
      if (line?.k !== k || line.after !== after) setLine({ k, after })
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node)) return
      if (line?.k === k) setLine(null)
      if (into === k) setInto(null)
    },
    onDrop: (e: React.DragEvent) => {
      setInto(null)
      if (terms.drag.canSend(h.name)) return (e.preventDefault(), terms.drag.send(w))
      const d = e.dataTransfer.getData(DND),
        after = !!line?.after
      setLine(null)
      if (!d) return
      e.preventDefault()
      e.stopPropagation() // the place's own drop would put it at the end
      setOver(null)
      if (d !== k) orderWs(h, p.id, d, k, after)
    },
  })
  // A workspace named as its project (the folder workspace) goes by its branch, in mono: no "app / app".
  const byBranch = (p: Project, w: Workspace) => wsLabel(w) === p.name && !!w.branch
  // A workspace's and a chat's row share these: the badge of a host that is not the current one, and the pin.
  const onHost = (h: HostState) =>
    h.name !== curHost && (
      <span
        className="hstack muted"
        title={t('side.onHost', { host: h.name })}
        aria-label={t('side.onHost', { host: h.name })}
      >
        <Icon
          name="server"
          size={12}
        />
      </span>
    )
  const pinAct = (on: boolean, act: () => void, keys = '') => (
    <IconButton
      icon="pin"
      className={on ? 'on' : ''}
      aria-pressed={on}
      label={t(on ? 'menu.unpin' : 'menu.pin') + keys}
      onClick={(e) => (e.stopPropagation(), act())}
    />
  )
  // A workspace's row (a project's or a group's), draggable. Its end: the ticket and the PR (plain badges: their tabs are
  // in the panel), else the diff vs base; hover covers it with the age and the actions.
  const wsLine = ({ h, p, w }: { h: HostState; p: Project; w: Workspace }) => {
    const k = key(h.name, w.id),
      ss = chatsIn(h, w)
    const { mark: m, unread, ask } = marksOf([{ host: h.name, sessions: ss }], shelf().chatPins)
    const allReleased = !!ss.length && ss.every((s) => s.status === 'released')
    const pr = prFor(h.name, w),
      task = mergedSum(taskTrees(h, w)),
      d = w.diff,
      tk = ticketOf(p.approvedOrigin, w.ticket)
    const todo = ss.map(openTodos).find(Boolean) // its chat's task list while something is left
    const label = wsLabel(w),
      at = wsActive(h, w, ss),
      rk = `w${k}`,
      pin = placeOf(shelf(), k) === 'pin'
    const showWsRun = () => (pickWs(h.name, w.id), showRun())
    return (
      <div
        key={k}
        className={`nav-it indent ws hit${h.connected ? '' : ' off'}${m ? ` mk-${m}` : allReleased ? ' st-released' : ''}${unread ? ' unread' : ''}${k === wsKey || (into === k && terms.drag.on) ? ' on' : ''}${k === flash ? ' flash' : ''}${line?.k === k ? (line.after ? ' drop-b' : ' drop-t') : ''}`}
        {...menuOn(() => wsMenu(h, w))}
        {...(renaming !== rk && dragWs(k))}
        {...dropRow(h, p, w, k)}
        onPointerEnter={(e) => e.pointerType === 'mouse' && peekSoon(k, e.currentTarget)}
        onPointerLeave={unpeek}
        onPointerDown={unpeek}
      >
        <span className="lead grow">
          <MarkGlyph
            m={m}
            n={unread}
            released={allReleased}
            ring={false}
            ask={ask}
          />
          {renaming === rk ? (
            <Rename
              value={label}
              label={t('rename.ws')}
              done={() => setRenaming(null)}
              save={(v) => call(h.name, 'workspace.rename', { id: w.id, label: v })}
            />
          ) : (
            // the row's action: a press anywhere on the row is this button's (ui.css .hit)
            <button
              type="button"
              className="ws-open hit-main"
              aria-current={k === wsKey ? 'page' : undefined}
              aria-describedby={card?.k === k ? 'ws-peek' : undefined}
              onClick={() => pickWs(h.name, w.id)}
              onDoubleClick={() => h.connected && setRenaming(rk)}
              onFocus={(e) =>
                e.currentTarget.matches(':focus-visible') && peekSoon(k, e.currentTarget.closest<HTMLElement>('.ws')!)
              }
              onBlur={unpeek}
              onKeyDown={(e) => e.key === 'Escape' && unpeek()}
            >
              <span className={byBranch(p, w) ? 'trunc muted' : 'trunc'}>{byBranch(p, w) ? w.branch : label}</span>
            </button>
          )}
        </span>
        <FactoryMark k={factoryKind(ss)} />
        {todo && (
          <span
            className="todo-prog"
            title={t('todos.title')}
          >{`${todoCount(todo).done}/${todo.length}`}</span>
        )}
        {onHost(h)}
        {w.setup?.state === 'failed' && (
          <span
            className="err"
            title={t('side.setupFailedTip', { state: setupText(w.setup) })}
            aria-label={t('side.setupFailedTip', { state: setupText(w.setup) })}
            {...pressKeys(showWsRun)}
            onClick={(e) => (e.stopPropagation(), showWsRun())}
          >
            <Icon
              name="circleX"
              size={12}
            />
          </span>
        )}
        {w.setup?.state === 'running' && (
          <span
            className="spin muted"
            role="img"
            title={`${t('dock.setup')}: ${setupText(w.setup)}`}
            aria-label={`${t('dock.setup')}: ${setupText(w.setup)}`}
          />
        )}
        {w.running ? (
          <span
            className="ok"
            title={tn('side.scriptsRunning', w.running)}
            aria-label={tn('side.scriptsRunning', w.running)}
            {...pressKeys(showWsRun)}
            onClick={(e) => (e.stopPropagation(), showWsRun())}
          >
            <Icon
              name="play"
              size={10}
            />{' '}
            {w.running}
          </span>
        ) : null}
        {unread ? <UnreadBadge n={unread} /> : null}
        {/* the hover actions cover this cell from its right edge */}
        <span className="ws-end">
          {tk && <TicketBadge x={tk} />}
          {task ? (
            <TaskBadge x={task} />
          ) : pr ? (
            <PrBadge pr={pr} />
          ) : d && (d.added || d.removed) ? (
            <Stat
              className="meta"
              add={d.added}
              del={d.removed}
            />
          ) : null}
          <span className="ws-acts">
            {at ? <span className="meta">{ago(Date.now() - at)}</span> : null}
            {pinAct(pin, () => putWs(k, pin ? null : 'pin'), ` (${kbd('P')})`)}
            {w.mode !== 'folder' && h.connected && (
              <IconButton
                icon="archive"
                label={`${t('cmd.archive')} (${kbd('A')})`}
                onClick={(e) => (e.stopPropagation(), archiveWs(h, w))}
              />
            )}
            {dots(() => wsMenu(h, w))}
          </span>
        </span>
      </div>
    )
  }

  // The row of a new workspace or chat while its screen is open: a real row's empty mark slot keeps its title in line.
  const draftLine = (label: string) => (
    <div className="nav-it indent ws on">
      <span className="lead grow">
        <MarkGlyph ring={false} />
        <span className="trunc">{label}</span>
      </span>
    </div>
  )

  // An open project with nothing under it: one row that says so and, on hover or focus, turns into the new one's act.
  // run false: no host can make one, the row only says so.
  const emptyRow = (label: string, act: string, run: false | (() => void)) => (
    <button
      type="button"
      className="nav-it indent ws empty"
      disabled={!run}
      onClick={run || undefined}
    >
      <span className="lead grow">
        <span className="glyph">
          <span className="empty-on">
            <Icon
              name="plus"
              size={12}
            />
          </span>
        </span>
        <span className="trunc empty-off">{label}</span>
        <span className="trunc empty-on">{act}</span>
      </span>
    </button>
  )

  // A chat's row (the chats layout): its mark, title, and at its end the branch of its workspace when that is not the
  // project's folder, with its PR; hover covers that with the age and the actions.
  const chatLine = (r: ChatRow) => {
    const { h, w, s, key: k, folder } = r
    const { mark: m, unread, ask } = marksOf([{ host: h.name, sessions: [s] }], shelf().chatPins)
    const pr = folder ? undefined : prFor(h.name, w),
      trees = taskTrees(h, w),
      task = mergedSum(trees),
      pin = pinnedChat(k),
      rk = `c${k}`,
      released = s.status === 'released'
    const title = s.title.replace(/\s+/g, ' ').trim() || s.id
    const open = () => pickChat(h.name, s)
    return (
      <div
        key={k}
        className={`nav-it indent ws${h.connected ? '' : ' off'}${m ? ` mk-${m}` : released ? ' st-released' : ''}${unread ? ' unread' : ''}${k === chatKey ? ' on' : ''}`}
        onClick={open}
        {...pressKeys(open)}
        {...menuOn(() => chatRowMenu(r))}
        title={`${title}\n${agentName(s.agent)} · ${t(`status.${s.status}`)}`}
      >
        <span className="lead grow">
          <MarkGlyph
            m={m}
            released={released}
            ring={false}
            ask={ask}
          />
          {renaming === rk ? (
            <Rename
              value={renameValue(s)}
              label={t('rename.chat')}
              done={() => setRenaming(null)}
              save={(v) => renameChat(call, h.name, s, v)}
            />
          ) : (
            <span
              className="trunc"
              onDoubleClick={() => h.connected && setRenaming(rk)}
            >
              {s.parent && <span className="muted">↳ </span>}
              {title}
            </span>
          )}
          <DraftMark k={k} />
        </span>
        {onHost(h)}
        <span className="ws-end">
          {!folder && !task && <span className="meta trunc">{w.branch ?? trees[0]?.w.branch ?? wsLabel(w)}</span>}
          <FactoryMark k={factoryKind([s])} />
          {task ? <TaskBadge x={task} /> : pr && <PrBadge pr={pr} />}
          <span className="ws-acts">
            <span className="meta">{ago(Date.now() - lastActive(h.name, s))}</span>
            {pinAct(pin, () => pinChat(k))}
            {h.connected && (
              <IconButton
                icon="archive"
                label={t('cmd.archiveChat')}
                onClick={(e) => (e.stopPropagation(), archiveChat(h, s))}
              />
            )}
            {dots(() => chatRowMenu(r))}
          </span>
        </span>
      </div>
    )
  }

  return (
    <aside
      className="rail side"
      inert={behind}
      style={{ width: prefs().sideWidth }}
    >
      <Resizer
        edge="right"
        set={(w) => setPrefs({ sideWidth: w })}
        min={180}
        max={() => 480}
        label={t('side.resize')}
      />
      <div
        className="rail-head"
        data-tauri-drag-region
      >
        <HostSwitch
          curH={curH}
          curHost={curHost}
          otherN={otherN}
          items={hostItems}
          card={hostCard}
          call={call}
        />
        <span className="grow" />
        {browse && (
          <IconButton
            icon="globe"
            label={t('menu.hostBrowser')}
            disabled={!curH?.connected}
            onClick={browse}
          />
        )}
      </div>
      {/* typing or a click opens the palette with that text */}
      <div className="rail-search">
        <input
          className="input"
          value=""
          placeholder={phone ? t('side.search') : `${t('side.search')} · ${kbd('k')}`}
          aria-label={t('cmd.palette')}
          onChange={(e) => palette(e.target.value)}
          onMouseDown={(e) => (e.preventDefault(), palette(''))}
        />
      </div>
      <div
        className="rail-scroll"
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && over && setOver('')}
      >
        {/* every project's and host's work, above them all */}
        <div className="rail-group">
          {pageRow('columns2', t('work.title'), work, work.n > 0 && <span className="badge-need">{work.n}</span>)}
          {lab('factory') && pageRow('zap', t('factory.title'), { on: factory.on, open: () => factory.open() }, null)}
          {pageRow('clock', t('auto.title'), automations, <AutoEnd rows={automations.rows ?? []} />)}
          {feed
            && pageRow(
              'board',
              t('board.title'),
              { on: board.all, open: feed.open },
              feed.n > 0 && (
                <span
                  className="badge-need"
                  title={tn('side.boardYou', feed.n)}
                >
                  {feed.n}
                </span>
              ),
            )}
        </div>
        {(!!foreman || (bots ? bots.rows.length + bots.add.length : 0) > 0) && (
          <BotRows
            foreman={foreman}
            bots={bots}
          />
        )}
        {needs.length + others.length + shelved.later.length > 0 && (
          <div className="rail-group">
            <div className="rail-lbl">
              {t('side.needsYou')}
              {needs.length > 0 && ` · ${needs.length}`}
            </div>
            {needs.map(({ h, p, w, s, m }) => {
              const ask = m === 'input' && pendingApproval(key(h.name, s.id)),
                q = m === 'input' && !ask && pendingQuestion(key(h.name, s.id))
              const context = ticketOf(p.approvedOrigin, w.ticket)?.key ?? (byBranch(p, w) ? w.branch : wsLabel(w))
              const reason = ask ? t('status.needs-approval') : q ? t('notify.question') : t(`mark.${m}`)
              const why = ask ? `${ask.tool} ${summary(ask.input)}` : q ? q.questions[0]?.text : t(`mark.${m}`)
              return (
                <div
                  key={key(h.name, s.id)}
                  className="nav-it needs-row"
                  onClick={() => pickChat(h.name, s)}
                  {...pressKeys(() => pickChat(h.name, s))}
                  {...menuOn(() => away.items(h, away.ofChat(h, s)))}
                  title={`${h.name} · ${p.name} · ${context || wsLabel(w)} · ${s.title || s.id}\n${why}`}
                >
                  <span className="lead">
                    <MarkGlyph
                      m={m}
                      ask={askOf(s)}
                    />
                    <span className="needtext">
                      <strong className="trunc">{s.title || wsLabel(w)}</strong>
                      <small className="trunc">
                        {reason} · {p.name}
                        {context && context !== p.name && context !== (s.title || wsLabel(w)) && ` / ${context}`}
                      </small>
                    </span>
                  </span>
                  <span className="meta">{ago(Date.now() - lastActive(h.name, s))}</span>
                  {h.connected && (
                    <span className="ws-acts">
                      <IconButton
                        icon="clock"
                        label={`${t('away.snooze')} (${kbd('L')})`}
                        onClick={(e) => (
                          e.stopPropagation(),
                          away.snooze(e.currentTarget.getBoundingClientRect(), away.ofChat(h, s))
                        )}
                      />
                      <IconButton
                        icon="check"
                        label={`${t('away.done')} (${kbd('D')})`}
                        onClick={(e) => (e.stopPropagation(), void away.put(away.ofChat(h, s)))}
                      />
                    </span>
                  )}
                </div>
              )
            })}
            {others.map(waitingLine)}
            {needs.length + others.length === 0 && (
              <div className="nav-it muted">
                <span className="lead">{t('away.nobody')}</span>
              </div>
            )}
            <SideSnoozed
              rows={shelved.later}
              chatKey={chatKey}
              a={a}
            />
          </div>
        )}
        {connecting && (
          <div
            role="status"
            aria-busy="true"
          >
            <div className="nav-it muted">
              <span className="lead">
                <span className="spin" />
                <span className="trunc">{t('side.connectingTo', { host: curHost })}</span>
              </span>
            </div>
            {[70, 50, 60].map((w) => (
              <div
                key={w}
                className="nav-it indent"
                aria-hidden="true"
              >
                <span
                  className="skel-bar"
                  style={{ width: `${w}%` }}
                />
              </div>
            ))}
          </div>
        )}
        {(pinned.length > 0 || over !== null) && (
          <div
            className="rail-group"
            {...dropOn('pin', 'pin')}
          >
            <div className="rail-lbl">{t('side.pinned')}</div>
            {pinned.map(wsLine)}
            {over !== null && <div className={`drop-zone${over === 'pin' ? ' is-over' : ''}`}>{t('side.dropPin')}</div>}
          </div>
        )}
        {(ugs.length > 0 || over !== null) && (
          <div className="rail-group">
            <div className="spread">
              <span className="rail-lbl">{t('side.groups')}</span>
              {ugs.length > 0 && (
                <IconButton
                  icon="plus"
                  label={t('menu.newGroup')}
                  onClick={() => newGroup()}
                />
              )}
            </div>
            {ugs.map((g) => {
              const { here, elsewhere } = membersOn(g, curHost, isLive),
                mine = here.flatMap(wsAt),
                gid = `g${g.id}`
              return (
                <div
                  key={g.id}
                  {...dropOn(gid, g.id)}
                >
                  {/* the name's clicks are its double-click rename's: only the rest of the row collapses */}
                  <div
                    className={`nav-it strong hit${over === gid ? ' on' : ''}`}
                    {...menuOn(() => userGroupMenu(g))}
                  >
                    <span className="lead grow">
                      <span className={`tag t-${g.color}`} />
                      {renaming === gid ? (
                        <Rename
                          value={g.name}
                          label={t('rename.group')}
                          done={() => setRenaming(null)}
                          save={async (v) => editGroup(g.id, { name: v })}
                        />
                      ) : (
                        <span
                          className="trunc"
                          style={{ position: 'relative', zIndex: 1 }}
                          onDoubleClick={() => setRenaming(gid)}
                        >
                          {g.name}
                        </span>
                      )}
                      <button
                        type="button"
                        className="hit-main"
                        aria-label={g.name}
                        aria-expanded={!g.collapsed}
                        onClick={() => editGroup(g.id, { collapsed: !g.collapsed })}
                      >
                        <Chev />
                      </button>
                    </span>
                    <span className="ws-end">
                      {mine.length > 0 && <span className="meta">{mine.length}</span>}
                      <span className="ws-acts">{dots(() => userGroupMenu(g))}</span>
                    </span>
                  </div>
                  {!g.collapsed && mine.map(wsLine)}
                  {!g.collapsed
                    && !mine.length
                    && (elsewhere ? (
                      <div className="nav-it indent meta">{tn('side.otherHosts', elsewhere)}</div>
                    ) : (
                      <div className={`drop-zone${over === gid ? ' is-over' : ''}`}>{t('side.dropHere')}</div>
                    ))}
                </div>
              )
            })}
            {over !== null && (
              <div
                className={`drop-zone${over === 'new' ? ' is-over' : ''}`}
                onDragOver={(e) => (e.preventDefault(), over !== 'new' && setOver('new'))}
                onDrop={(e) => (e.preventDefault(), newGroup(e.dataTransfer.getData(DND) || undefined), setOver(null))}
              >
                <Icon
                  name="plus"
                  size={12}
                />
                {t('side.groupName')}
              </div>
            )}
          </div>
        )}
        <SideTerms
          m={terms}
          menuOn={menuOn}
        />
        <div className="rail-group">
          <div className="spread">
            <span className="rail-lbl">{t('side.workspaces')}</span>
            <IconButton
              icon="plus"
              label={`${t('side.addProjectTip')} (${kbd('O')})`}
              onClick={() => addProject()}
            />
          </div>
          {side.map((g) => {
            const live = projWss(g),
              chats = chatsOf(g) ? projChats(g) : null,
              n = (chats ?? live).length,
              newOn = g.on.some(({ h, p }) => key(h.name, p.id) === projSel), // its New workspace screen is open
              drafting =
                newOn
                || (!!draft
                  && g.on.some(({ h, p }) =>
                    h.workspaces.some((w) => w.projectId === p.id && key(h.name, w.id) === draft),
                  )),
              pid = `p${g.key}`
            const { h: h0, p: p0 } = g.on[0]!
            // Every project folds; open with no rows here (pinned and grouped ones sit elsewhere), it says so.
            const open = projOpen(g)
            const press = () => setPrefs({ projOpen: { ...prefs().projOpen, [g.key]: !open } })
            // ponytail: one board, the first connected host's; a project on several hosts shows only that one
            const bd = g.on.find((x) => x.h.connected) ?? g.on[0]!,
              boardN = bd.p.boardYou ?? 0,
              boardOn = board.on === key(bd.h.name, bd.p.id),
              boardTip = boardN ? `${t('board.title')} · ${tn('side.boardYou', boardN)}` : t('board.title')
            const boardBtn = lab('board') && (
              <button
                type="button"
                className={`${boardN ? 'btn ghost sm' : 'icon-btn'}${boardOn ? ' on' : ''}`}
                title={boardTip}
                aria-label={boardTip}
                aria-pressed={boardOn}
                onClick={(e) => (e.stopPropagation(), board.open(bd.h.name, bd.p.id))}
              >
                <span className={boardN ? 'hstack gap-1 accent' : 'hstack gap-1'}>
                  <Icon name="board" />
                  {boardN > 0 && boardN}
                </span>
              </button>
            )
            // the project file waiting for approval: the one trust state the sidebar shows
            const ask = g.on.find((x) => x.p.trustColor === 'yellow')
            // the chats layout's history: its folder workspace's, on the first connected host that has one
            const folder = !chats
              ? undefined
              : g.on.flatMap(({ h, p }) =>
                  h.connected
                    ? h.workspaces.filter((w) => w.projectId === p.id && w.mode === 'folder').map((w) => ({ h, w }))
                    : [],
                )[0]
            return (
              <div
                key={g.key}
                data-key={g.key}
                {...(dragP ? dropProj : dropOn(pid, null))}
                className={`project${g.on.some((x) => x.h.connected) ? '' : ' off'}${dragP?.to === g.key && dragP.k !== g.key ? (dragP.after ? ' drop-b' : ' drop-t') : ''}`}
              >
                <div
                  // open: its New workspace row shows the selection
                  className={`nav-it strong hit${(newOn && !open) || over === pid ? ' on' : ''}`}
                  title={g.on.map(({ h, p }) => `${h.name}:${p.path}`).join('\n')}
                  draggable={renaming !== pid}
                  onDragStart={(e) => (
                    (e.dataTransfer.effectAllowed = 'move'),
                    e.dataTransfer.setData('text/x-dd-project', g.key),
                    setDragP({ k: g.key })
                  )}
                  onDragEnd={() => setDragP(null)}
                  {...menuOn(() => groupMenu(g))}
                >
                  <span className="lead grow">
                    <button
                      type="button"
                      className="hit-main"
                      aria-label={g.name}
                      aria-expanded={open}
                      onClick={(e) => e.detail < 2 && press()}
                      onDoubleClick={() => (
                        press(), // its first click folded or opened it: back as it was
                        g.on.some((x) => x.h.connected) && setRenaming(pid)
                      )}
                    >
                      <Chev />
                    </button>
                    {renaming === pid ? (
                      <Rename
                        value={g.name}
                        label={t('rename.project')}
                        done={() => setRenaming(null)}
                        save={(v) =>
                          Promise.all(
                            g.on
                              .filter((x) => x.h.connected)
                              .map(({ h, p }) => call(h.name, 'project.rename', { id: p.id, name: v })),
                          )
                        }
                      />
                    ) : (
                      <span className="proj-title trunc">{g.name}</span>
                    )}
                    {/* two clones under one name: each row shows its folder */}
                    {side.some((x) => x !== g && x.name === g.name) && (
                      <span className="muted trunc">{tilde(h0.name, p0.path)}</span>
                    )}
                    {ask && (
                      <TrustIcon
                        p={ask.p}
                        open={() => projectSettings(ask.h.name, ask.p.id)}
                      />
                    )}
                    {multiHost && <span className="meta trunc proj-hosts">{g.on.map((x) => x.h.name).join(', ')}</span>}
                  </span>
                  {/* the hover actions cover this cell from its right edge; a board with posts stays beside it */}
                  <span className="ws-end">
                    {!open && (
                      <Marks
                        on={g.on.map(({ h, p }) => ({
                          host: h.name,
                          sessions: h.sessions.filter((s) => s.workspace.projectId === p.id),
                        }))}
                      />
                    )}
                    {!open && n > 0 && <span className="meta proj-n">{n}</span>}
                    <span className="ws-acts">
                      {!boardN && boardBtn}
                      {chats
                        ? g.on.some((x) => x.h.connected) && (
                            <IconButton
                              icon="plus"
                              label={`${t('cmd.newChat')} (${kbd('n')})`}
                              onClick={(e) => (e.stopPropagation(), newChat(g))}
                            />
                          )
                        : addable(g).length > 0 && (
                            <IconButton
                              icon="plus"
                              label={t('side.newWsTip')}
                              onClick={(e) => (e.stopPropagation(), newWs(g))}
                            />
                          )}
                      {dots(() => groupMenu(g))}
                    </span>
                  </span>
                  {boardN > 0 && boardBtn}
                </div>
                {open
                  && (chats ? (
                    <>
                      {chats.length || drafting ? (
                        <>
                          {drafting && draftLine(t('cmd.newChat'))}
                          {chats.map(chatLine)}
                        </>
                      ) : (
                        emptyRow(
                          t('side.noChats'),
                          t('cmd.newChat'),
                          g.on.some((x) => x.h.connected) && (() => newChat(g)),
                        )
                      )}
                      {folder && (
                        <ChatHistory
                          key={key(folder.h.name, folder.w.id)}
                          call={call}
                          host={folder.h.name}
                          ws={folder.w.id}
                          done={(s) => pickChat(folder.h.name, s)}
                          label={t('history.title')}
                        />
                      )}
                    </>
                  ) : live.length || newOn ? (
                    <>
                      {newOn && draftLine(t('newWs.crumb'))}
                      {live.map(wsLine)}
                    </>
                  ) : (
                    emptyRow(t('side.noWs'), t('newWs.crumb'), addable(g).length > 0 && (() => newWs(g)))
                  ))}
              </div>
            )
          })}
          <SideDone
            rows={shelved.done}
            chatKey={chatKey}
            a={a}
          />
          <SideArchive
            side={side}
            chatKey={chatKey}
            wsKey={wsKey}
            a={a}
          />
        </div>
      </div>
      <div className="rail-foot">
        <RailLimits
          key={curHost}
          call={call}
          host={curHost}
          open={accounts.open}
        />
        <div className="util-bar">
          <span className="icon-row">
            <IconButton
              icon="chart"
              className={report.on ? 'on' : ''}
              aria-pressed={report.on}
              label={t('usage.tab.report')}
              onClick={report.open}
            />
            {curH && (
              <ProcsButton
                h={curH}
                call={call}
              />
            )}
          </span>
          <span className="icon-row">
            <IconButton
              icon="keyboard"
              label={`${t('cmd.keys')} (${kbd('/')})`}
              onClick={help}
            />
            <IconButton
              icon="settings"
              label={`${t('cmd.settings')} (${kbd(',')})`}
              onClick={() => settings()}
            />
          </span>
        </div>
      </div>
    </aside>
  )
}
