/** @jsxImportSource react */
// The app's sidebar: the host switcher, Needs you, pins, groups and the current host's projects > workspaces; and the
// marks and rows it draws, which main.tsx's tabs, palette and crumb share.
import { useState } from 'react'

import { renameChat, renameValue } from '../client/ducks.ts'
import { AGENT_NAME, hostLook } from '../client/look.ts'
import {
  type ArchivedRow,
  archivedRows,
  membersOn,
  type Group,
  type liveKey,
  type chatsNeedYou,
  type Place,
  placeOf,
  urgentChat,
  type UserGroup,
  type waitingOf,
} from '../client/sidebar.ts'
import { openTodos, todoCount } from '../client/steps.ts'
import {
  ago,
  chatMark,
  factoryKind,
  key,
  lastActive,
  MARKS,
  marksOf,
  pendingApproval,
  pendingQuestion,
  setupText,
  summary,
  ticketOf,
  wsActive,
  wsLabel,
  type Mark,
  run,
  tilde,
} from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import type { ChatKind, Project, ProjectId, PullRequest, Session, Workspace } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { ChatHistory } from './chat-history.tsx'
import type { FactoryCounts, FactoryView } from './factory.tsx'
import { useRow } from './hooks/use-slice.ts'
import type { ChatRow } from './items/sidebar.tsx'
import { kbd } from './keys.ts'
import { lab } from './models.tsx'
import { TicketBadge } from './panel-ticket.tsx'
import { PrBadge } from './pr-parts.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { ProcsButton } from './procs.tsx'
import { TrustIcon } from './settings-project.tsx'
import { shelf } from './shared.ts'
import { Chev, Icon } from './ui/icons.tsx'
import { MenuButton, type MenuItems, Popover } from './ui/menu.tsx'
import { IconButton, Resizer, Stat } from './ui/ui.tsx'

// A host's dot class and status word: the host switcher and the status bar.
export const hostSt = (h: HostState) => {
  const l = hostLook(h)
  return { ...l, dot: `${l.role}${l.pulse ? ' pulse' : ''}` }
}
const StatusDot = ({ released, idle }: { released?: boolean; idle?: boolean }) => (
  <span className="glyph">
    <span className={`dot ${released ? 'released' : idle ? 'hollow idle' : 'none'}`} />
  </span>
)
// A chat's mark (store.ts markOf), or the most urgent of a workspace's, project's or host's chats with n of them
// unread; none: idle, a faint ring (a released chat's dashed one).
export function MarkGlyph({ m, n = 0, released }: { m?: Mark; n?: number; released?: boolean }) {
  if (!m)
    return (
      <StatusDot
        released={released}
        idle
      />
    )
  const tip = m === 'unread' && n > 1 ? tn('mark.unreadN', n) : t(`mark.${m}`)
  return (
    <span
      className="glyph"
      role="img"
      title={tip}
      aria-label={tip}
    >
      {m === 'working' ? (
        <span className="spin" />
      ) : m === 'bg' ? (
        <span className="spin bg-spin" />
      ) : m === 'input' ? (
        <b className="mk-bang">!</b>
      ) : m === 'error' ? (
        <span className="err">
          <Icon
            name="x"
            size={12}
          />
        </span>
      ) : (
        <span className="dot fg" />
      )}
    </span>
  )
}
const UnreadBadge = ({ n }: { n: number }) => (
  <span
    className="badge"
    title={tn('mark.unreadN', n)}
    aria-label={tn('mark.unreadN', n)}
  >
    {n}
  </span>
)
// The most urgent mark of these chats (on one host or several), and how many are unread.
const Marks = ({ on }: { on: { h: HostState; ss: Session[] }[] }) => {
  const ms = on.map(({ h, ss }) => marksOf(h.name, ss, shelf().chatPins))
  const m = MARKS.find((x) => ms.some((y) => y.mark === x)),
    unread = ms.reduce((n, y) => n + y.unread, 0)
  return m ? (
    <>
      <MarkGlyph
        m={m}
        n={unread}
      />
      {unread ? <UnreadBadge n={unread} /> : null}
    </>
  ) : null
}
// A workspace row's hover card, right of the row: its full name (the row truncates it; skipped when it is the branch),
// branch with its PR and diff, its most urgent chat in words, agent, age, its ticket, and that chat's last reply lines when its
// events are already loaded (never read for this).
export function WsPeek({
  h,
  w,
  pr,
  at,
  close,
}: {
  h: HostState
  w: Workspace
  pr?: PullRequest
  at: DOMRect
  close: () => void
}) {
  const s = urgentChat(
    h.name,
    h.sessions.filter((x) => x.workspace.id === w.id),
  )
  const m = s && chatMark(h.name, s),
    d = w.diff,
    active = wsActive(h, w),
    branch = w.branch ?? w.dir,
    label = wsLabel(w)
  const tk = ticketOf(h.projects.find((p) => p.id === w.projectId)?.approvedOrigin, w.branch)
  const line = (useRow(s && key(h.name, s.id)) ?? s)?.said // its last line, from its row now (row:k)
  return (
    <Popover
      id="ws-peek"
      role="tooltip"
      className="ws-peek"
      anchor={at}
      side="right"
      focus={false}
      close={close}
    >
      {label !== branch && <div className="peek-name">{label}</div>}
      <div className="peek-head">
        <span className="branch trunc">{branch}</span>
        {pr && <PrBadge pr={pr} />}
        {d && (d.added || d.removed) ? (
          <Stat
            className="ws-diff"
            add={d.added}
            del={d.removed}
          />
        ) : null}
      </div>
      {(s || tk) && (
        <div className="peek-head">
          {s && (
            <span>
              {m ? t(`mark.${m}`) : t(`status.${s.status}`)} · {AGENT_NAME[s.agent]}
              {active ? ` · ${ago(Date.now() - active)}` : ''}
            </span>
          )}
          {tk && <TicketBadge x={tk} />}
        </div>
      )}
      {line && <div className="peek-line">{line}</div>}
    </Popover>
  )
}
// Keyboard for a role=button element: Enter and Space press it.
const pressKeys = (press: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onKeyDown: (e: React.KeyboardEvent) =>
    e.target === e.currentTarget
    && (e.key === 'Enter' || e.key === ' ')
    && (e.preventDefault(), e.stopPropagation(), press()),
})
// Inline rename (double-click, or Rename… in the row's menu): Enter or leaving saves a changed value, Esc keeps it.
export function Rename({
  value,
  label,
  save,
  done,
}: {
  value: string
  label: string
  save: (v: string) => Promise<unknown>
  done: () => void
}) {
  return (
    <input
      className="rename"
      autoFocus
      defaultValue={value}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') (e.preventDefault(), (e.currentTarget.value = value), e.currentTarget.blur())
      }}
      onBlur={(e) => {
        const v = e.currentTarget.value.trim()
        done()
        if (v && v !== value) void run(save(v))
      }}
    />
  )
}

type Placed = { h: HostState; p: Project; w: Workspace }
// What the sidebar does, all of it App's: its picks, menus and edits.
export interface SideActions {
  call: WsClient['call']
  hostItems: () => MenuItems
  hostBrowser: (h: HostState) => (() => unknown) | undefined // the host's Open a browser (items/host.tsx hostActs)
  settings: () => void
  palette: (q: string) => void
  addProject: () => void
  newWsIn: (host: string, p: Project) => void
  canAddWs: (h: HostState, p: Project) => boolean
  addable: (g: Group) => { h: HostState; p: Project }[]
  newWs: (g: Group) => void
  newChat: (g: Group) => void // the chats layout's + (acts/workspace.ts)
  pickChat: (host: string, s: Session) => void
  pickWs: (host: string, wsId: string) => void
  pickProject: (host: string, id: string) => void
  projectSettings: (host: string, p: Project) => void
  setRenaming: (k: string | null) => void
  waitingLine: (x: Others[number], cls: string) => React.ReactNode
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
  putWs: (k: string, to: Place) => void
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
  archivedChatMenu: (r: ArchivedRow & { s: Session }) => MenuItems
  archiveWs: (h: HostState, w: Workspace) => void
  restoreWs: (h: HostState, w: Workspace) => void
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  showRun: () => void
  peekSoon: (k: string, el: HTMLElement) => void
  unpeek: () => void
  work: { n: number; on: boolean; open: () => void } // the Work board: its Needs you count, whether it is open
  report: { on: boolean; open: () => void } // the usage report page
  board: { on: string | null; open: (host: string, project: ProjectId) => void } // on: the open board's host/project key
  // the Factory page: its view, the counts for its rows, a view or its first project's settings to open
  factory: { on: boolean; fv: FactoryView; n: FactoryCounts; open: (fv?: FactoryView | 'settings') => void }
}
type Others = { h: HostState; w: ReturnType<typeof waitingOf> }[]

export function Sidebar({
  behind,
  curH,
  curHost,
  otherN,
  here,
  needs,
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
  here?: { h: HostState; p: Project }
  needs: ReturnType<typeof chatsNeedYou>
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
  const {
    call,
    hostItems,
    hostBrowser,
    settings,
    palette,
    addProject,
    newWsIn,
    canAddWs,
    addable,
    newWs,
    pickChat,
    pickWs,
    pickProject,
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
    wsAt,
    projWss,
    projOpen,
    chatsOf,
    projChats,
    chatRowMenu,
    pinnedChat,
    pinChat,
    archiveChat,
    restoreChat,
    archivedChatMenu,
    newChat,
    archiveWs,
    restoreWs,
    prFor,
    showRun,
    peekSoon,
    unpeek,
    work,
    report,
    factory,
    board,
  } = a
  const browse = curH && hostBrowser(curH) // none: local, or a paired device (as the host menu)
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
    onDragEnd: () => setOver(null),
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
  // A project's header dragged onto another project: dropped before it, or after it past its middle. Each host keeps the
  // order of its projects (project.order); another host's projects keep theirs.
  const [dragP, setDragP] = useState<{ k: string; to?: string; after?: boolean } | null>(null)
  const dropProj = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      const r = e.currentTarget.getBoundingClientRect(),
        after = e.clientY > r.top + r.height / 2,
        to = (e.currentTarget as HTMLElement).dataset.key
      if (dragP!.to !== to || dragP!.after !== after) setDragP({ ...dragP!, to, after })
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDragP(null)
      if (!dragP?.to || dragP.to === dragP.k) return
      const ks = side.map((g) => g.key).filter((k) => k !== dragP.k)
      ks.splice(ks.indexOf(dragP.to) + (dragP.after ? 1 : 0), 0, dragP.k)
      const on = ks.flatMap((k) => side.find((g) => g.key === k)!.on).filter((x) => x.h.connected)
      for (const host of new Set(on.map((x) => x.h.name)))
        void run(call(host, 'project.order', { ids: on.filter((x) => x.h.name === host).map((x) => x.p.id) }))
    },
  }
  // A workspace named as its project (the folder workspace) goes by its branch, in mono: no "app / app".
  const byBranch = (p: Project, w: Workspace) => wsLabel(w) === p.name && !!w.branch
  // A workspace's row (a project's or a group's), draggable. Its end: the ticket and the PR (plain badges: their tabs are
  // in the panel), else the diff vs base; hover covers it with the age and the actions.
  const wsLine = ({ h, p, w }: { h: HostState; p: Project; w: Workspace }) => {
    const k = key(h.name, w.id),
      ss = h.sessions.filter((s) => s.workspace.id === w.id)
    const { mark: m, unread } = marksOf(h.name, ss, shelf().chatPins)
    const allReleased = !!ss.length && ss.every((s) => s.status === 'released')
    const pr = prFor(h.name, w),
      d = w.diff,
      tk = ticketOf(p.approvedOrigin, w.branch)
    const todo = ss.map(openTodos).find(Boolean) // its chat's task list while something is left
    const label = wsLabel(w),
      at = wsActive(h, w),
      rk = `w${k}`,
      pin = placeOf(shelf(), k) === 'pin'
    const showWsRun = () => (pickWs(h.name, w.id), showRun())
    return (
      <div
        key={k}
        className={`row ws${h.connected ? '' : ' off'}${m ? ` mk-${m}` : allReleased ? ' st-released' : ''}${unread ? ' unread' : ''}${k === wsKey ? ' sel' : ''}${k === flash ? ' flash' : ''}`}
        onClick={() => pickWs(h.name, w.id)}
        {...menuOn(() => wsMenu(h, w))}
        {...(renaming !== rk && dragWs(k))}
        tabIndex={0}
        aria-describedby={card?.k === k ? 'ws-peek' : undefined}
        onPointerEnter={(e) => e.pointerType === 'mouse' && peekSoon(k, e.currentTarget)}
        onPointerLeave={unpeek}
        onPointerDown={unpeek}
        onFocus={(e) =>
          e.target === e.currentTarget && e.currentTarget.matches(':focus-visible') && peekSoon(k, e.currentTarget)
        }
        onBlur={unpeek}
        onKeyDown={(e) =>
          e.target === e.currentTarget && (e.key === 'Escape' ? unpeek() : e.key === 'Enter' && pickWs(h.name, w.id))
        }
      >
        <MarkGlyph
          m={m}
          n={unread}
          released={allReleased}
        />
        {renaming === rk ? (
          <Rename
            value={label}
            label={t('rename.ws')}
            done={() => setRenaming(null)}
            save={(v) => call(h.name, 'workspace.rename', { id: w.id, label: v })}
          />
        ) : (
          <span
            className="name trunc"
            onDoubleClick={() => h.connected && setRenaming(rk)}
          >
            {byBranch(p, w) ? <span className="branch">{w.branch}</span> : label}
          </span>
        )}
        <FactoryMark k={factoryKind(ss)} />
        {todo && (
          <span
            className="todo-prog"
            title={t('todos.title')}
          >{`${todoCount(todo).done}/${todo.length}`}</span>
        )}
        {h.name !== curHost && (
          <span
            className="remote"
            title={t('side.onHost', { host: h.name })}
            aria-label={t('side.onHost', { host: h.name })}
          >
            <Icon
              name="server"
              size={12}
            />
          </span>
        )}
        {w.setup?.state === 'failed' && (
          <span
            className="badge err"
            title={t('side.setupFailedTip', { state: setupText(w.setup) })}
            {...pressKeys(showWsRun)}
            onClick={(e) => (e.stopPropagation(), showWsRun())}
          >
            <Icon
              name="x"
              size={10}
            />
            {t('side.setupFailed')}
          </span>
        )}
        {w.setup?.state === 'running' && (
          <span
            className="dim small"
            title={t('side.setupRunningTip')}
          >
            {t('side.setupRunning')}
          </span>
        )}
        {w.running ? (
          <span
            className="runs small"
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
          {pr ? (
            <PrBadge pr={pr} />
          ) : d && (d.added || d.removed) ? (
            <Stat
              className="ws-diff"
              add={d.added}
              del={d.removed}
            />
          ) : null}
          <span className="ws-acts">
            {at ? <span className="small age">{ago(Date.now() - at)}</span> : null}
            <IconButton
              icon="pin"
              className={pin ? 'on' : ''}
              aria-pressed={pin}
              label={`${t(pin ? 'menu.unpin' : 'menu.pin')} (${kbd('P')})`}
              onClick={(e) => (e.stopPropagation(), putWs(k, pin ? null : 'pin'))}
            />
            {w.mode === 'worktree' && h.connected && (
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

  // A chat's row (the chats layout): its mark, title, and at its end the branch of its workspace when that is not the
  // project's folder, with its PR; hover covers that with the age and the actions.
  const chatLine = (r: ChatRow) => {
    const { h, w, s, key: k, folder } = r
    const { mark: m, unread } = marksOf(h.name, [s], shelf().chatPins)
    const pr = folder ? undefined : prFor(h.name, w),
      pin = pinnedChat(k),
      rk = `c${k}`,
      released = s.status === 'released'
    const title = s.title.replace(/\s+/g, ' ').trim() || s.id
    const open = () => pickChat(h.name, s)
    return (
      <div
        key={k}
        className={`row ws side-chat${s.parent ? ' sub' : ''}${h.connected ? '' : ' off'}${m ? ` mk-${m}` : released ? ' st-released' : ''}${unread ? ' unread' : ''}${k === chatKey ? ' sel' : ''}`}
        onClick={open}
        {...pressKeys(open)}
        {...menuOn(() => chatRowMenu(r))}
        title={`${title}\n${AGENT_NAME[s.agent]} · ${t(`status.${s.status}`)}`}
      >
        <MarkGlyph
          m={m}
          released={released}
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
            className="name trunc"
            onDoubleClick={() => h.connected && setRenaming(rk)}
          >
            {title}
          </span>
        )}
        {h.name !== curHost && (
          <span
            className="remote"
            title={t('side.onHost', { host: h.name })}
            aria-label={t('side.onHost', { host: h.name })}
          >
            <Icon
              name="server"
              size={12}
            />
          </span>
        )}
        <span className="ws-end">
          {!folder && <span className="branch">{w.branch ?? wsLabel(w)}</span>}
          <FactoryMark k={factoryKind([s])} />
          {pr && <PrBadge pr={pr} />}
          <span className="ws-acts">
            <span className="small age">{ago(Date.now() - lastActive(h.name, s))}</span>
            <IconButton
              icon="pin"
              className={pin ? 'on' : ''}
              aria-pressed={pin}
              label={t(pin ? 'menu.unpin' : 'menu.pin')}
              onClick={(e) => (e.stopPropagation(), pinChat(k))}
            />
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
      className="side"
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
        className="side-head"
        data-tauri-drag-region
      >
        <MenuButton
          className="ghost host-sw"
          title={[
            curH ? `${curHost} · ${hostSt(curH).word}` : curHost,
            ...(otherN ? [tn('side.otherWaiting', otherN)] : []),
          ].join('\n')}
          items={hostItems}
        >
          {curH && <span className={`dot ${hostSt(curH).dot}`} />}
          <span className="name trunc">{curHost}</span>
          {otherN > 0 && <span className="badge solid">{otherN}</span>}
          <Icon
            name="chevronDown"
            size={12}
          />
        </MenuButton>
        <span className="grow" />
        {curH && <ProcsButton h={curH} />}
        {browse && (
          <IconButton
            icon="globe"
            label={t('menu.hostBrowser')}
            disabled={!curH?.connected}
            onClick={browse}
          />
        )}
        <IconButton
          icon="settings"
          label={`${t('cmd.settings')} (${kbd(',')})`}
          onClick={() => settings()}
        />
      </div>
      {/* typing or a click opens the palette with that text; + adds a workspace to the open project, else a project */}
      <div className="side-cmd">
        <label className="cmd-field">
          <span className="prompt">›</span>
          <input
            value=""
            placeholder={t('side.search')}
            aria-label={t('cmd.palette')}
            onChange={(e) => palette(e.target.value)}
            onMouseDown={(e) => (e.preventDefault(), palette(''))}
          />
          <kbd>{kbd('k')}</kbd>
        </label>
        {here && here.h.name === curHost ? (
          <IconButton
            icon="plus"
            label={t('side.newWsTip')}
            disabled={!here.h.connected || !canAddWs(here.h, here.p)}
            onClick={() => newWsIn(here.h.name, here.p)}
          />
        ) : (
          <IconButton
            icon="plus"
            label={`${t('side.addProjectTip')} (${kbd('O')})`}
            onClick={() => addProject()}
          />
        )}
      </div>
      <div
        className={`side-list${over !== null ? ' dragging' : ''}`}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && over && setOver('')}
      >
        {/* every project's and host's work, above them all */}
        <div
          className={`row work-row${work.on ? ' sel' : ''}`}
          onClick={work.open}
          {...pressKeys(work.open)}
        >
          <span className="glyph">
            <Icon
              name="layers"
              size={13}
            />
          </span>
          <span className="name trunc">
            <b>{t('work.title')}</b>
          </span>
          {work.n > 0 && (
            <span className="need-n wait">
              <span className="badge">{work.n}</span> {t('work.waiting')}
            </span>
          )}
        </div>
        <div
          className={`row work-row${report.on ? ' sel' : ''}`}
          onClick={report.open}
          {...pressKeys(report.open)}
        >
          <span className="glyph">
            <Icon
              name="chart"
              size={13}
            />
          </span>
          <span className="name trunc">
            <b>{t('usage.title')}</b>
          </span>
        </div>
        {lab('factory') && (
          <>
            <div
              className={`row work-row${factory.on ? ' sel' : ''}`}
              onClick={() => factory.open()}
              {...pressKeys(() => factory.open())}
            >
              <span className="glyph">
                <Icon
                  name="zap"
                  size={13}
                />
              </span>
              <span className="name trunc">
                <b>{t('factory.title')}</b>
              </span>
              {factory.n.needs > 0 && (
                <span className="need-n">
                  <span className="badge solid">{factory.n.needs}</span>
                </span>
              )}
            </div>
          </>
        )}
        {needs.length + others.length > 0 && (
          <div className="needs">
            <div className="needs-head">
              {t('side.needsYou')}
              {needs.length > 0 && <span className="dim">{needs.length}</span>}
            </div>
            {needs.map(({ h, p, w, s, m }) => {
              const ask = m === 'input' && pendingApproval(key(h.name, s.id)),
                q = m === 'input' && !ask && pendingQuestion(key(h.name, s.id))
              return (
                <div
                  key={key(h.name, s.id)}
                  className={`row need mk-${m}`}
                  onClick={() => pickChat(h.name, s)}
                  {...pressKeys(() => pickChat(h.name, s))}
                  title={`${h.name} · ${s.title || s.id}`}
                >
                  {m === 'input' ? <span className="glyph" /> : <MarkGlyph m={m} />}
                  <span className="name trunc">
                    <span className="trunc">
                      {p.name} / {byBranch(p, w) ? <b className="mono">{w.branch}</b> : <b>{wsLabel(w)}</b>}
                    </span>
                    <span className="why trunc">
                      {ask ? `${ask.tool} ${summary(ask.input)}` : q ? q.questions[0]?.text : t(`mark.${m}`)}
                    </span>
                  </span>
                  <span className="small age">{ago(Date.now() - lastActive(h.name, s))}</span>
                </div>
              )
            })}
            {others.map((x) => waitingLine(x, 'need-other'))}
          </div>
        )}
        {connecting && (
          <div
            className="connecting"
            role="status"
            aria-busy="true"
          >
            <div className="row dim">
              <span className="glyph">
                <span className="spin" />
              </span>
              <span className="name trunc">{t('side.connectingTo', { host: curHost })}</span>
            </div>
            {[70, 50, 60].map((w) => (
              <div
                key={w}
                className="row skel"
                aria-hidden="true"
              >
                <span className="glyph" />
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
            className={`pinned${over === 'pin' ? ' over' : ''}`}
            {...dropOn('pin', 'pin')}
          >
            <div className="sec-h">{t('side.pinned')}</div>
            {pinned.map(wsLine)}
            {!pinned.length && <div className="dropzone">{t('side.dropPin')}</div>}
          </div>
        )}
        {ugs.length > 0 && <div className="sec-h">{t('side.groups')}</div>}
        {ugs.map((g) => {
          const { here, elsewhere } = membersOn(g, curHost, isLive),
            mine = here.flatMap(wsAt),
            gid = `g${g.id}`
          return (
            <div
              key={g.id}
              className={`ugroup${over === gid ? ' over' : ''}`}
              {...dropOn(gid, g.id)}
            >
              {/* the name's clicks are its double-click rename's: only the rest of the row collapses */}
              <div
                className="proj-name grp-h"
                role="button"
                tabIndex={0}
                aria-expanded={!g.collapsed}
                {...menuOn(() => userGroupMenu(g))}
                onClick={() => editGroup(g.id, { collapsed: !g.collapsed })}
                onKeyDown={(e) =>
                  e.target === e.currentTarget
                  && (e.key === 'Enter' || e.key === ' ')
                  && (e.preventDefault(), editGroup(g.id, { collapsed: !g.collapsed }))
                }
              >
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
                    className="name trunc"
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => (e.stopPropagation(), setRenaming(gid))}
                  >
                    {g.name}
                  </span>
                )}
                <Chev />
                {mine.length > 0 && <span className="count">{mine.length}</span>}
                {dots(() => userGroupMenu(g))}
              </div>
              {!g.collapsed && mine.map(wsLine)}
              {!g.collapsed
                && !mine.length
                && (elsewhere ? (
                  <div className="grp-elsewhere">{tn('side.otherHosts', elsewhere)}</div>
                ) : (
                  <div className="dropzone">{t('side.dropHere')}</div>
                ))}
            </div>
          )
        })}
        {(ugs.length > 0 || over !== null) && (
          <button
            type="button"
            className={`ghost sm new-group${over === 'new' ? ' over' : ''}`}
            onClick={() => newGroup()}
            onDragOver={(e) => over !== null && (e.preventDefault(), over !== 'new' && setOver('new'))}
            onDrop={(e) => (e.preventDefault(), newGroup(e.dataTransfer.getData(DND) || undefined), setOver(null))}
          >
            <Icon
              name="plus"
              size={12}
            />{' '}
            {t('side.groupName')}
          </button>
        )}
        <div className="sec-h">
          {t('side.projects')}
          <IconButton
            icon="plus"
            className="reveal"
            label={`${t('side.addProjectTip')} (${kbd('O')})`}
            onClick={() => addProject()}
          />
        </div>
        {side.map((g) => {
          const live = projWss(g),
            chats = chatsOf(g) ? projChats(g) : null,
            n = (chats ?? live).length,
            drafting =
              !!draft
              && g.on.some(({ h, p }) => h.workspaces.some((w) => w.projectId === p.id && key(h.name, w.id) === draft)),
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
              className={`project${g.on.some((x) => x.h.connected) ? '' : ' off'}${over === pid ? ' over' : ''}${dragP?.to === g.key && dragP.k !== g.key ? (dragP.after ? ' drop-b' : ' drop-t') : ''}`}
            >
              <div
                className={`proj-name${g.on.some(({ h, p }) => key(h.name, p.id) === projSel) ? ' sel' : ''}`}
                title={g.on.map(({ h, p }) => `${h.name}:${p.path}`).join('\n')}
                draggable={renaming !== pid}
                onDragStart={(e) => (
                  (e.dataTransfer.effectAllowed = 'move'),
                  e.dataTransfer.setData('text/x-dd-project', g.key),
                  setDragP({ k: g.key })
                )}
                onDragEnd={() => setDragP(null)}
                {...menuOn(() => groupMenu(g))}
                onClick={(e) => e.detail < 2 && press()}
                {...pressKeys(press)}
                aria-expanded={open}
              >
                <Chev />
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
                  <span
                    className="name trunc"
                    onDoubleClick={(e) => (
                      e.stopPropagation(),
                      press(), // its first click folded or opened it: back as it was
                      g.on.some((x) => x.h.connected) && setRenaming(pid)
                    )}
                  >
                    {g.name}
                  </span>
                )}
                {/* two clones under one name: each row shows its folder */}
                {side.some((x) => x !== g && x.name === g.name) && (
                  <span className="dim small trunc">{tilde(h0.name, p0.path)}</span>
                )}
                {ask && (
                  <TrustIcon
                    p={ask.p}
                    open={() => projectSettings(ask.h.name, ask.p)}
                  />
                )}
                <span className="grow" />
                {!open && (
                  <Marks
                    on={g.on.map(({ h, p }) => ({ h, ss: h.sessions.filter((s) => s.workspace.projectId === p.id) }))}
                  />
                )}
                {!open && n > 0 && <span className="count">{n}</span>}
                {lab('board') && (
                  <button
                    type="button"
                    className={`x board-ic${boardN ? ' hot' : ' reveal'}${boardOn ? ' on' : ''}`}
                    title={boardTip}
                    aria-label={boardTip}
                    aria-pressed={boardOn}
                    onClick={(e) => (e.stopPropagation(), board.open(bd.h.name, bd.p.id))}
                  >
                    <Icon name="board" />
                    {boardN > 0 && boardN}
                  </button>
                )}
                {chats
                  ? g.on.some((x) => x.h.connected) && (
                      <IconButton
                        icon="plus"
                        className="add-ws reveal"
                        label={`${t('cmd.newChat')} (${kbd('n')})`}
                        onClick={(e) => (e.stopPropagation(), newChat(g))}
                      />
                    )
                  : addable(g).length > 0 && (
                      <IconButton
                        icon="plus"
                        className="add-ws reveal"
                        label={t('side.newWsTip')}
                        onClick={(e) => (e.stopPropagation(), newWs(g))}
                      />
                    )}
                {dots(() => groupMenu(g))}
              </div>
              {open
                && (chats ? (
                  <>
                    {chats.length || drafting ? (
                      <>
                        {drafting && (
                          <div className="row ws side-chat sel">
                            <MarkGlyph />
                            <span className="name trunc">{t('cmd.newChat')}</span>
                          </div>
                        )}
                        {chats.map(chatLine)}
                      </>
                    ) : (
                      <div className="proj-empty">
                        {t('side.noChats')}
                        <button
                          type="button"
                          className="ghost sm"
                          disabled={!g.on.some((x) => x.h.connected)}
                          onClick={() => newChat(g)}
                        >
                          <Icon
                            name="plus"
                            size={12}
                          />{' '}
                          {t('side.newChatBtn')}
                        </button>
                      </div>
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
                ) : live.length ? (
                  live.map(wsLine)
                ) : (
                  // the project's page: its empty state offers a new workspace
                  <button
                    type="button"
                    className="ghost proj-empty"
                    onClick={() => pickProject(h0.name, p0.id)}
                  >
                    {t('side.noWs')}
                  </button>
                ))}
            </div>
          )
        })}
        {(() => {
          // Every project's archived workspaces and chats (the chats layout's chats: in its history), in the projects' order,
          // in one section after them.
          const arch = archivedRows(side, chatsOf)
          if (!arch.length) return null
          const open = !!prefs().archOpen,
            press = () => setPrefs({ archOpen: !open })
          return (
            <div className="project archived">
              <div
                className="proj-name"
                onClick={press}
                {...pressKeys(press)}
                aria-expanded={open}
              >
                <Chev />
                <span className="name trunc">{t('side.archived', { n: arch.length })}</span>
              </div>
              {open
                && arch.map(({ h, p, w, at, s }) =>
                  s ? (
                    <div
                      key={key(h.name, s.id)}
                      className={`row ws side-chat${key(h.name, s.id) === chatKey ? ' sel' : ''}`}
                      onClick={() => pickChat(h.name, s)}
                      {...pressKeys(() => pickChat(h.name, s))}
                      {...menuOn(() => archivedChatMenu({ h, p, w, at, s }))}
                      title={`${s.title}\n${AGENT_NAME[s.agent]} · ${h.name} · ${w.branch ?? wsLabel(w)}`}
                    >
                      <StatusDot idle />
                      <span className="name trunc">{s.title.replace(/\s+/g, ' ').trim() || s.id}</span>
                      <span className="ws-end">
                        <span className="arch-p">{p.name}</span>
                        <span className="ws-acts">
                          <span className="small age">{ago(Date.now() - at)}</span>
                          {h.connected && (
                            <IconButton
                              icon="undo"
                              label={t('side.restore')}
                              onClick={(e) => (e.stopPropagation(), restoreChat(h, s))}
                            />
                          )}
                          {dots(() => archivedChatMenu({ h, p, w, at, s }))}
                        </span>
                      </span>
                    </div>
                  ) : (
                    <div
                      key={key(h.name, w.id)}
                      className={`row ws${key(h.name, w.id) === wsKey ? ' sel' : ''}`}
                      onClick={() => pickWs(h.name, w.id)}
                      {...pressKeys(() => pickWs(h.name, w.id))}
                      {...menuOn(() => wsMenu(h, w))}
                      title={`${h.name} · ${w.branch} · ${w.dir}`}
                    >
                      <StatusDot idle />
                      <span className="name trunc">
                        {wsLabel(w)}
                        {w.movedTo && <span className="dim small"> {t('move.movedTo', { host: w.movedTo.host })}</span>}
                      </span>
                      <span className="ws-end">
                        <span className="arch-p">{p.name}</span>
                        <span className="ws-acts">
                          <span className="small age">{ago(Date.now() - at)}</span>
                          {h.connected && (
                            <IconButton
                              icon="undo"
                              label={t('side.restore')}
                              onClick={(e) => (e.stopPropagation(), restoreWs(h, w))}
                            />
                          )}
                          {dots(() => wsMenu(h, w))}
                        </span>
                      </span>
                    </div>
                  ),
                )}
            </div>
          )
        })()}
      </div>
    </aside>
  )
}

// ⚙ after a factory chat's branch (null: the human's chat, none); its tooltip names the kind.
function FactoryMark({ k }: { k: ChatKind | null }) {
  if (!k) return null
  const tip = t('side.factoryChat', { kind: t(`history.kind.${k}`) })
  return (
    <span
      className="factory-mark"
      title={tip}
      aria-label={tip}
    >
      ⚙
    </span>
  )
}
