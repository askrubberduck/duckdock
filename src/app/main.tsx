/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in client/store.ts and client/scope.ts, as the TUI's. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list (items/commands.tsx) is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { useEffect, useRef, useState } from 'react'

import { autoOfNote } from '../client/automations/automations.ts'
import { useAutomations } from '../client/automations/reads.ts'
import { botNeeds, listed, newHelper, type Offer, useHelpers } from '../client/bots/helpers.ts'
import type { BoxPick } from '../client/box/box.ts'
import { parentOf } from '../client/chat/children.ts'
import { inWorkspace } from '../client/chat/file-links.ts'
import { foremenNeeds, useForemen } from '../client/factory/foremen.ts'
import { FEEDBACK } from '../client/feedback.ts'
import { followOps } from '../client/installs/installs.ts'
import { due } from '../client/installs/update-offer.ts'
import { followMoves } from '../client/kits/reads.ts'
import { useLastOpen } from '../client/last.ts'
import { chatPane, isPanel } from '../client/layout.ts'
import { FOLDER, type Placed } from '../client/new-ws.ts'
import { run } from '../client/notices.ts'
import { bindForwards } from '../client/ports/forwards.ts'
import { portUrl } from '../client/ports/ports.ts'
import { useScriptPorts } from '../client/ports/scripts.ts'
import { defaultPick } from '../client/prs/prs.ts'
import { keepHidden, peekStatus, useHostReads, useListReads, usePorts } from '../client/scope.ts'
import { hostProjects } from '../client/sidebar.ts'
import { isShell } from '../client/spaces.ts'
import { connectedHosts, key, marksOf, rows, waitingAfter, select, state, type Key } from '../client/store.ts'
import { inTree, taskTrees, type TaskRepo } from '../client/task-folder.ts'
import { ticketIdIn } from '../client/tickets/links.ts'
import { t, tn } from '../i18n/index.ts'
import {
  canPutAway,
  type PermissionMode,
  type Project,
  type ProjectId,
  type ProjectLayout,
  type SessionId,
} from '../protocol.ts'
import type { Ticket } from '../trackers/shared.ts'
import { awayActs } from './acts/away.ts'
import { linkActs } from './acts/links.ts'
import { prActs } from './acts/pr.ts'
import { isHostTab, tabActs, type TermTab } from './acts/tabs.ts'
import { toolActs } from './acts/tools.ts'
import { workspaceActs } from './acts/workspace.ts'
import { type Slot } from './agents/models.tsx'
import type { WsClient, Row } from './app-types.ts'
import { startApp } from './boot.tsx'
import { BOT_PANE } from './bots/page.tsx'
import { links, TicketScope } from './chat/markdown.tsx'
import type { PlanPick } from './chat/perm-plan.tsx'
import { ChipGo } from './chat/quote.tsx'
import { DraftCopy } from './drafts.ts'
import { LaneSide } from './factory/lane.tsx'
import type { TabFile } from './files/file-view.tsx'
import { childOf, childPane, panelOf, tabsOf } from './hooks/panes-area.ts'
import { composingOf } from './hooks/use-chat.ts'
import { ownerOf, SLOT, useChildren } from './hooks/use-children.ts'
import { useChipGo } from './hooks/use-chip-go.ts'
import { ComposerSweep } from './hooks/use-composer.ts'
import { useDockPanel } from './hooks/use-dock-panel.ts'
import { useDraftThreads } from './hooks/use-draft-threads.ts'
import { useHostSync } from './hooks/use-host-sync.ts'
import { useKeys } from './hooks/use-keys.ts'
import { useLayout } from './hooks/use-layout.ts'
import { useLinkAsks } from './hooks/use-link-asks.ts'
import { useOpeners } from './hooks/use-openers.ts'
import { useOverlay } from './hooks/use-overlay.ts'
import { usePanes } from './hooks/use-panes.ts'
import { usePrThreads } from './hooks/use-pr-threads.ts'
import { useReady } from './hooks/use-ready.ts'
import { useSidebar } from './hooks/use-sidebar.ts'
import { COLD, useSlice } from './hooks/use-slice.ts'
import { useSpaces } from './hooks/use-spaces.ts'
import { useWatch } from './hooks/use-watch.ts'
import { useWorkspaceGit } from './hooks/use-workspace-git.ts'
import { useWorkspace, type WsRow } from './hooks/use-workspace.ts'
import { useWsEvents } from './hooks/use-ws-events.ts'
import { HostTermPages } from './hosts/host-terms.tsx'
import { newBotItems } from './items/bots.ts'
import { chatMenu, type ChatMenuActions } from './items/chat.tsx'
import { commandItems } from './items/commands.tsx'
import { fileMenus } from './items/files.tsx'
import { hostActs as hostActsOf, switcherItems } from './items/host.tsx'
import { addable, sidebarMenus, type SidebarMenuDeps } from './items/sidebar.tsx'
import { mainArea, type MainAreaActions, type MainAreaModel } from './layout/main-area.tsx'
import {
  boards,
  dialogs,
  type BoardsActions,
  type BoardsModel,
  type DialogsActions,
  type DialogsModel,
} from './layout/overlays.tsx'
import { termKey } from './layout/pane-menu.ts'
import { isPage, type MenuOn, type OpenBot, type ShowChanges } from './overlay.ts'
import { usePanel } from './panel/panel.tsx'
import { type BarActions, type BarModel, phoneHead } from './panes/bar.tsx'
import {
  chatView,
  useChatPane,
  type ChatStateDeps,
  type ChatViewActions,
  type ChatViewModel,
  type ChatPanes,
} from './panes/chat-pane.tsx'
import type { ChangesAndTermsActions } from './panes/chat.tsx'
import { HostCard } from './panes/host-card.tsx'
import { type SidePaneActions, type SidePaneModel, sidePane } from './panes/right-column.tsx'
import { BOT_SIDE, ChildPane, type ChatPaneDeps } from './panes/sub.tsx'
import { Toasts, updateToast } from './panes/toasts.tsx'
import { focusComposer } from './phone/phone.tsx'
import { hiddenPref, lastPref, movesPref } from './prefs.ts'
import { hostBrowsing, lab, loadout, offHosts, screens } from './shared-prefs.ts'
import { shelf } from './shared.ts'
import { type SideActions, Sidebar } from './sidebar/sidebar.tsx'
import { invoke, isRemote, tauri } from './tauri.ts'
import type { Anchor, MenuItems } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

// The macOS desktop app draws in its title bar (tauri.conf.json titleBarStyle Overlay; Linux keeps native decorations):
// style.css makes room for the window buttons. Full screen hides them: the shell calls ddFull (main.rs on_window_event),
// as the window's size cannot tell full screen from a window that fills a screen with no menu bar.
if (tauri && /Mac/.test(navigator.userAgent)) {
  const el = document.documentElement
  el.setAttribute('data-tauri', '')
  ;(globalThis as { ddFull?: (full: boolean) => void }).ddFull = (full) => el.toggleAttribute('data-tauri', !full)
}

let clicked: Key | null = null // what a clicked notification opens (a chat, failNote's key), until App does
;(globalThis as { ddNotify?: (k: Key) => void }).ddNotify = (k) => void (clicked = k) // until App's own

function App({ client }: { client: WsClient }) {
  // the tree's renders read the store and peek the hosts' answers and the lists: they re-render with App
  useSlice(COLD)
  useHostReads()
  useListReads()
  const { screen, dialog, overlay, setScreen, leaveScreen, setDialog } = useOverlay()
  const [renaming, setRenaming] = useState<string | null>(null) // "w", "c", "g" or "p" + its key
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null)
  const [hostOpen, setHostOpen] = useState<{ host: string; at: Anchor } | null>(null) // the host card
  const [tabs, setTabs] = useState<TermTab[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const [wsSel, setWsSel] = useState<string | null>(null) // "host/workspaceId"
  const [projSel, setProjSel] = useState<string | null>(null) // "host/projectId": a project picked without a workspace
  const [repoSel, setRepo] = useState<string | null>(null) // "host/workspaceId": the task's repository the panel shows
  const [remoteBusy, setRemoteBusy] = useState(new Set<Key>()) // chats whose Remote Control switch is in flight
  const layout = useLayout(screen, dialog)
  const { phone, tablet, drawers, leftOpen } = layout
  const [tick, setTick] = useState(0)
  const [prHard, setPrHard] = useState(0) // the PR views' explicit refreshes (acts/pr.ts): pr.view past hostd's cache
  // The selected workspace's status and diff asked again: the window back (an editor or shell elsewhere), a dock
  // terminal's command done. Not tick: that reloads PRs, tickets and scripts too.
  const [seen, setSeen] = useState(0)
  useEffect(() => {
    const back = () => setSeen((n) => n + 1)
    addEventListener('focus', back)
    return () => removeEventListener('focus', back)
  }, [])
  // The Dock icon's badge: chats waiting for the human (input marks; an unread reply does not count; no-op in a browser).
  const attention = state.hosts.reduce(
    (n, h) => n + marksOf([{ host: h.name, sessions: h.sessions }], shelf().chatPins).waiting,
    0,
  )
  useEffect(() => invoke('badge', { n: attention }), [attention])
  // The desktop app menu's items (desktop/src-tauri main.rs on_menu_event).
  useEffect(() => {
    ;(globalThis as { ddMenu?: (id: string) => void }).ddMenu = (id) => {
      if (id === 'check-update') checkUpdate()
      const kind = FEEDBACK.find((k) => id === `feedback-${k}`)
      if (kind) feedback(kind)
    }
  })
  // New chat composer: shown for a workspace without chats, or after ⌘N.
  const [compose, setCompose] = useState(false)
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const [box, setBox] = useState<BoxPick | null>(null)
  const [plan, setPlan] = useState<PlanPick>('')
  const [sel, setSel] = useState<Slot | null>(null) // picked in the composer; null: the first slot this host can run
  // the New workspace screen's (a project without a workspace): where the chat runs, Start work's ticket
  const [place, setPlace] = useState<Placed>(FOLDER)
  const [preset, setPreset] = useState<Ticket | null>(null)
  const [card, setCard] = useState<{ k: string; at: DOMRect } | null>(null) // a workspace row's hover card
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [flash, setFlash] = useState<string | null>(null) // a workspace just created or moved in the sidebar: its row lights up
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flashWs = (k: string) => (
    clearTimeout(flashTimer.current),
    setFlash(k),
    (flashTimer.current = setTimeout(() => setFlash(null), 1600))
  )
  useEffect(() => void document.querySelector('.side .flash')?.scrollIntoView({ block: 'nearest' }), [flash])
  const nextTab = useRef(1)

  const call: WsClient['call'] = (h, m, p) => client.call(h, m, p)
  const workspace = useWorkspace({ wsSel, projSel })
  const { wsKey, bare, wsRow, project, pinnedChat, pinChat, chats, chatTabs, tops, checked, orderChat, cur } = workspace
  // A task's repositories, and the one the panel and All changes show; gitRow, gitProject: it, else the workspace itself.
  const task = wsRow?.ws.mode === 'task' ? taskTrees(wsRow.host, wsRow.ws) : undefined,
    repo = task?.find((x) => key(wsRow!.host.name, x.w.id) === repoSel)
  const rowOf = (x: TaskRepo) => ({ host: wsRow!.host, ws: x.w }),
    gitRow = repo ? rowOf(repo) : wsRow,
    gitProject = repo ? wsRow!.host.projects.find((p) => p.id === repo.w.projectId) : project
  const chatKeys = new Set(chats.map((c) => c.key))
  const mainTabs = tabs.filter((x) => !isHostTab(x))
  const wsTabs = mainTabs.filter((x) => (x.ws ? !!wsRow && x.ws === wsKey : !x.k || chatKeys.has(x.k)))
  const panes = usePanes({
    wsKey,
    wsRow,
    tabs: mainTabs,
    wsTabs,
    tops,
    layout,
    late: { restore: (...a) => restoreTab(...a), leave: () => resetComposer() },
  })
  const { view, setView, shown, rightOpen, toggleSide } = panes // view: the focused group's shown pane, "chat" (a chat, the new chat) or "t<id>"
  const activeTab = wsTabs.find((x) => view === `t${x.id}`)
  const onChanges = wsTabs.some((x) => x.changes && shown.includes(`t${x.id}`)),
    chatOn = !!cur && shown.includes(chatPane(cur.key))
  const paneChats = useRef<ChatPanes>(new Map()).current
  const kids = useChildren({
    cur,
    pinned: pinnedChat,
    panes,
    typeAt: (p) => focusComposer(paneChats.get(p)?.keys.input.current ?? null, false),
  })
  // a child pinned or unpinned leaves its pane: pinned, its tab's pane shows it; unpinned, its parent's slot
  const pinHere = (k: Key) => (
    chats.some((c) => c.key === k && parentOf(c.session)) && panes.drop(chatPane(k)),
    pinChat(k)
  )
  // The selected chat's pane (panes/chat-pane.tsx): here, as its composer, banners and state serve the whole window.
  const paneDeps: ChatStateDeps = {
    chat: { client, screen, call, wsKey, wsRow, bare, project },
    acts: {
      ...workspace,
      call,
      copyChat: (...a) => client.copyChat(...a),
      setDialog,
      pickChat: (...a) => pickChat(...a),
      remoteBusy,
      setRemoteBusy,
      createWs: (...a) => createWs(...a),
      pickWs: (...a) => pickWs(...a),
      setCompose,
    },
  }
  const botLab = lab('bots'),
    botPage = botLab && screen?.k === 'bot' ? screen : null
  const owner = botPage
    ? kids.focus === BOT_SIDE
      ? BOT_SIDE
      : BOT_PANE
    : ownerOf(kids.focus, composingOf(wsRow, compose, cur, bare), panes.pane)
  const form = {
    compose,
    perm,
    setPerm,
    box,
    setBox,
    plan,
    setPlan,
    sel,
    setSel,
    place,
    setPlace,
    preset,
  }
  const toChat = () => setView('chat')
  // Composer choices are per visit: a bypass picked here must not carry into an unsafe project.
  function resetComposer() {
    setCompose(false)
    setPerm('')
    setBox(null)
    setPlan('')
    setSel(null)
    setPlace(FOLDER)
    setPreset(null)
  }
  const chat = useChatPane(cur, owner === 'app' && (view === 'chat' || onChanges), paneDeps, false, form)
  const { composing, draftFor, setText, lastEnd, stoppable, quotes, agent, newPlan, handoff, chatPlan } = chat.s
  const focused = () => paneChats.get(owner)
  // the owner's composer: a chat's pane, else App's (the new chat, under All changes)
  const input = {
    get current() {
      return (focused() || chat).keys.input.current
    },
  }
  const settled = useLastOpen(
    lastPref,
    wsRow ? { host: wsRow.host.name, ws: wsRow.ws.id, ...(cur && { chat: cur.session.id }) } : null,
    (host, ws, chat) => {
      setWsSel(key(host, ws))
      if (chat) select(chat)
    },
  )
  const ready = useReady(settled, cur)
  useHostSync({ screen, wsRow, call, settled })

  useEffect(() => {
    if (view === 'chat' && !overlay) focusComposer(input.current, composing)
  }, [view, state.selected, composing, wsKey, overlay])
  useEffect(
    () => void document.querySelector('.tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    [view, state.selected, composing],
  )
  const { scripts } = useWsEvents({ client, wsKey, wsRow, runs: gitRow, project, tick, setTick })
  const git = useWorkspaceGit({
    client,
    onChanges,
    onPanel: !phone && shown.some(isPanel),
    setDialog,
    rightOpen,
    tick,
    seen,
    setSeen,
    call,
    wsRow: gitRow,
    project: gitProject,
    main: { ...(wsRow && { ws: wsRow.ws }), ...(project && { project }) },
    cur,
  })
  const {
    tl,
    curTicket,
    lane,
    prsOf,
    prFor,
    curStack,
    wst,
    wstErr,
    liveBranch,
    prList,
    thePr,
    thePrStack,
    confirm,
    changes,
  } = git
  // All changes in the main area (a file: scrolled to), and the panel's Changes beside it.
  const showRepo: ShowChanges = (path, pick, at = wsRow && { host: wsRow.host.name, ws: wsRow.ws.id }) => (
    pick !== undefined && changes.choose(pick),
    path && changes.show(path),
    phone
      ? drawers.close()
      : showPanel(
          'changes',
        ), // a phone's right pane hides the main area, and keeps its own tab
    at && (!task || repo || path) && openChanges(at.host, at.ws)
  )
  // As a task's chat names a path: its repository's first, which the panel then shows.
  const inRepo = (path: string) => (repo ? `${repo.path}/${path}` : path)
  const showIn = (x: TaskRepo, path?: string, pick?: string) => {
    setRepo(key(wsRow!.host.name, x.w.id))
    if (pick !== undefined) changes.choose(pick, x.w.id)
    showRepo()
    if (path) changes.show(path, true, x.w.id)
    openChanges(wsRow!.host.name, wsRow!.ws.id)
  }
  // A turn is the whole task's: All changes over its repositories, the panel back on their list.
  const showTurn = (pick: string) => {
    setRepo(null)
    changes.choose(pick, wsRow!.ws.id)
    if (phone) drawers.close()
    openChanges(wsRow!.host.name, wsRow!.ws.id)
  }
  // From History, which stays shown; a turn of another chat of the workspace: that chat first. A task's turn is showTurn's.
  const showPick = (pick: string, by?: SessionId) => {
    if (!wsRow) return
    const { host, ws } = wsRow
    const other = by && by !== cur?.session.id ? host.sessions.find((s) => s.id === by) : undefined
    if (other) pickChat(host.name, other)
    if (task && by) setRepo(null)
    changes.choose(pick, task && by ? ws.id : undefined, by)
    if (phone) drawers.close()
    const open = () => openChanges(host.name, ws.id)
    if (other) setTimeout(open) // the chat picked takes the view first
    else open()
  }
  const showChanges: ShowChanges = (path, pick, at) => {
    if (task && pick?.startsWith('t:')) return showTurn(pick)
    const x = task && path && inTree(task, path)
    return x ? showIn(x.at, x.path, pick) : showRepo(path, pick, at)
  }
  const drafts = useDraftThreads(quotes, draftFor, t('thread.you'), repo?.path)
  const { comment, goChip, focus, replyEdit, setReplyEdit, artComment } = useChipGo({
    quotes,
    draftFor,
    paneDrafts: paneChats,
    wsRow,
    cur,
    setView,
    showChanges,
    inRepo,
    late: { openWsFile: (f, pin) => openWsFile(f, pin) },
  })

  // Other chats waiting for the human (waits); nextWaiting opens the next one after this chat.
  const waiting = waitingAfter(null, cur?.key)

  const { asks, setAsks } = useLinkAsks({ client, view, overlay, input, composing })
  useScriptPorts((url, host) => links.host(url, host)) // a script began to listen
  useEffect(() => bindForwards((id) => client.unforwardPort(id)), []) // a workspace port's forward, once it stops
  // the selected workspace's listening ports (the dock's Ports tab, its host's workspace menus), read while one is
  // selected; on a paired device only its screen's: localhost is its own there
  const wsPorts = usePorts(gitRow?.host.name, gitRow?.ws.id, !isRemote || screens()),
    ports = isRemote ? [] : wsPorts
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  const foremen = useForemen(client, facLab)
  const { settings, projectSettings, facSetUp, openFactory, curH, curHost, addProject, addHost, hostCard, feedback } =
    useOpeners({ wsRow, setScreen, setDialog, setHostOpen })
  const autos = useAutomations(client, true)
  const bots = useHelpers(client, botLab)
  const openBot: OpenBot = (host, id) => (drawers.picked(), setScreen({ k: 'bot', host, id }))
  const newBot = (host: string, o?: Offer) =>
    void run(newHelper(call, host, loadout(), o).then((id) => openBot(host, id)))
  useWatch({ client, screen, setScreen, leaveScreen, facLab, autos: autos.rows })
  const { dock, unfoldSide, showRun, showPanel, defScript } = useDockPanel({
    client,
    wsRow,
    runs: gitRow,
    ports,
    scripts,
    setTick,
    setSeen,
    setDialog,
    panes,
    layout,
  })

  const hostNames = connectedHosts()

  const { openEditor } = linkActs({ client })
  const { openTab, restoreTab, closeTab, openFile, pinTab, openPr, openChanges, openScreen, openEvent, patchTab } =
    tabActs({
      ...workspace,
      nextTab,
      setView,
      setTabs,
      setScreen,
      leaveScreen,
      client,
      call,
      tabsRef,
    })
  const { login, logout, mcpLogin, install, opSteps, kitTerm, selfUpdate, checkUpdate } = toolActs({
    client,
    call,
    tabsRef,
    setScreen,
    setDialog,
    settings,
    openTab,
    closeTab,
    patchTab,
  })
  // a dock tab (term:<n>); none: it ended
  const dockTerm = (pane: string) => {
    const x = dock.mine.find((y) => termKey(y) === pane && !y.ended)
    return x && { host: x.host, workspace: x.id, n: x.n, row: dock.rowOf(x) }
  }
  const hostTerms = useSpaces({
    client,
    hosts: state.hosts,
    curHost,
    curH,
    tabs,
    screen,
    setScreen,
    leaveScreen,
    setDialog,
    seen: dock.seen,
    closeTab,
    patchTab,
    guest: panes.dragged ? dockTerm(panes.dragged) : undefined,
    guestDrag: panes,
    arrived(host, ws, n, at) {
      if (!at) pickWs(host, ws.id) // dropped at a place, it is on this workspace's page: its new chat's form stays
      dock.take({ host, id: ws.id, dir: ws.dir }, n, at)
    },
  })
  // A file or an artifact of the workspace (the panel's lists, a transcript card) in a main-area tab; a phone's drawer
  // hides the main area, so it closes.
  const openWsFile = (f: TabFile, pin?: boolean) =>
    wsRow
    && (openFile(wsRow.host.name, wsRow.ws.id, { ...f, path: inWorkspace(wsRow.ws.dir, f.path, wsRow.host.home) }, pin),
    phone && drawers.close())
  useEffect(() => keepHidden(hiddenPref), [])
  useEffect(() => followMoves(client, movesPref), [client]) // a host's move into a group that waits for the host
  useEffect(() => followOps(client, opSteps), [client]) // its steps hold refs and setters only: the first render's do
  // The update waited for (the offer's When they go quiet): installed once no chat works.
  const update = hostBrowsing().update
  useEffect(() => {
    const v = update?.brew ? due() : null
    if (v && update?.brew) selfUpdate(v, update.brew)
  })
  const {
    pickWs,
    pickChat,
    navBack,
    navForward,
    switchHost,
    switchPr,
    createWs,
    archiveWs,
    restoreWs,
    addProjectAt,
    openProject,
    newWsIn,
    newChatIn,
    removeProject,
    newWs,
    newChat: newChatOf,
    addTo,
    removeWs,
    newGroup,
    ungroup,
    deleteGroup,
    putWs,
    orderProject,
    orderWs,
    editGroup,
  } = workspaceActs({
    ...workspace,
    toChat,
    resetComposer,
    setWsSel,
    setProjSel,
    // a pick: the left drawer shut (and the phone's right pane), the keys no longer a child's
    picked: () => (drawers.picked(), kids.setFocus(null)),
    setScreen,
    leaveScreen,
    setDialog,
    setTick,
    call,
    flashWs,
    client,
    addProject,
    setRenaming,
    setCompose,
    setPreset,
    setRepo,
  })
  // A click on a notification (desktop notes.rs): its automation, or its chat once the row is here (a click that
  // launched the app comes before the hosts' sync).
  useEffect(() => {
    const go = () => {
      const auto = clicked && autoOfNote(clicked)
      if (auto) return ((clicked = null), setScreen({ k: 'automations', id: auto }))
      if (clicked && isShell(clicked)) return void (hostTerms.goTo(clicked) && (clicked = null))
      const r = clicked && rows().find((x) => x.key === clicked)
      if (r) ((clicked = null), pickChat(r.host.name, r.session))
    }
    ;(globalThis as { ddNotify?: (k: Key) => void }).ddNotify = (k) => ((clicked = k), go())
    go()
  })
  // Another workspace's waits until that one shows with its stored tabs, which may have its screen.
  const [screenOf, setScreenOf] = useState<string | null>(null)
  const showScreen = (url?: string, at = wsRow && { host: wsRow.host.name, ws: wsRow.ws.id }) => {
    if (!at) return
    const k = key(at.host, at.ws)
    if (k !== wsKey) return (pickWs(at.host, at.ws), setScreenOf(k))
    if (phone) drawers.close()
    leaveScreen(isPage)
    openScreen(at.host, at.ws, url)
  }
  useEffect(() => {
    if (!screenOf || (screenOf === wsKey && !panes.restored)) return
    setScreenOf(null) // another one was picked meanwhile: none
    if (screenOf === wsKey) showScreen()
  })
  links.screen = screens() ? (url) => showScreen(url) : undefined
  links.ticket = (item) => setScreen({ k: 'work', item })
  const {
    continueWith,
    pickSlot,
    cycleEffort,
    remove,
    archiveChat,
    restoreChat,
    remote,
    native,
    keepWarm,
    forkAt,
    subAt,
    busy,
    nextWaiting,
    nextUnread,
    interrupt,
    review,
    exportMd,
  } = chat.acts
  const sidebar = useSidebar({ screen, card, setCard, peekTimer, bare, wsRow, project, curH, curHost })
  const {
    here,
    side,
    needs,
    away: shelved,
    working,
    workN,
    others,
    otherN,
    ugs,
    isLive,
    wsAt,
    pinned,
    projWss,
    projOpen,
    chatsOf,
    projChats,
    hereChats,
    wsOrder,
    peekSoon,
    unpeek,
    peekAt,
  } = sidebar
  // ⌘N: in a project of the chats layout its new chat, else the open workspace's composer; the New workspace screen
  // stays with its place.
  const newChat = () =>
    bare && !wsRow
      ? toChat()
      : here && hereChats
        ? newChatIn(here.h.name, here.p)
        : wsRow
          ? (setCompose(true), kids.setFocus(null), cur ? toChat() : panes.unfocus())
          : addProject()
  const cmd = (id: string) => cmds.find((c) => c.id === id)!

  // Right-click and the hover ⋯ button open the same menu.
  const menuOn: MenuOn = (items) => ({
    onMouseDown: (e: React.MouseEvent) => e.button === 2 && e.preventDefault(), // keep focus (the composer) for the menu to return it
    onContextMenu: (e: React.MouseEvent) => (
      e.preventDefault(),
      e.stopPropagation(),
      setCtx({ at: { x: e.clientX, y: e.clientY }, items: items() })
    ),
  })
  const dots = (items: () => MenuItems) => (
    <IconButton
      icon="more"
      className="dots reveal"
      label={t('menu.more')}
      onClick={(e) => (e.stopPropagation(), setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items() }))}
    />
  )
  const hostActs = { client, setDialog, addProject, settings }
  const hostItems = () => switcherItems({ curHost, curH }, { ...hostActs, switchHost, addHost })
  // One line per other host with chats waiting: a click switches there and opens the first (an asking one first).
  const waitingLine = ({ h, w }: (typeof others)[number]) => {
    const failed = w.every((x) => x.m === 'error')
    return (
      <button
        key={h.name}
        type="button"
        className="nav-it"
        title={t(failed ? 'side.failedOnTip' : 'side.waitingOnTip', { host: h.name })}
        onClick={() => pickChat(h.name, w[0]!.s)}
      >
        <span className="lead">
          <span className="badge-need">{w.length}</span>
          <span className="trunc">{tn(failed ? 'side.failedOn' : 'side.waitingOn', w.length, { host: h.name })}</span>
        </span>
        <span className="meta">›</span>
      </button>
    )
  }
  const setLayout = (h: string, p: Project, layout: ProjectLayout) =>
    call(h, 'settings.setLocal', { project: p.id, patch: { layout } })
  const setFeed = (...[h, at, off]: Parameters<SidebarMenuDeps['setFeed']>) =>
    'session' in at ? call(h, 'board.off', { ...at, off }) : call(h, 'board.workspaceOff', { ...at, off })
  const noProjects = state.hosts.every((h) => !hostProjects(h).length)
  const noHosts = !state.hosts.length && offHosts().length > 0 // "local" is one unless off: every host off
  const connecting = !noHosts && (!curH || (!curH.connected && !curH.error && !curH.projects.length)) // nothing to list until it answers
  const localSt = noProjects && state.hosts.some((h) => h.name === 'local') ? peekStatus('local') : null // first launch: say when no agent is installed
  const behind = screen?.k === 'settings' // full screen: what it covers takes no focus, keys or clicks
  const { editorItems, fileMenu } = fileMenus({ wsRow: gitRow, ...git, openEditor })
  const away = awayActs({
    call,
    shown: (screen && isPage(screen)) || composing ? undefined : cur,
    pickChat,
    prFor,
    setCtx,
    setDialog,
  })
  const { groupMenu, userGroupMenu, wsMenu, chatRowMenu, archivedChatMenu } = sidebarMenus({
    ...workspace,
    setDialog,
    openEditor,
    projectSettings,
    newWsIn,
    removeProject,
    setRenaming,
    addTo,
    putWs,
    orderProject,
    orderWs,
    newGroup,
    ungroup,
    editGroup,
    deleteGroup,
    archiveWs,
    restoreWs,
    editorItems,
    showScreen: (host, ws) => showScreen(undefined, { host, ws }),
    removeWs,
    curHost,
    newChatIn,
    setLayout,
    setFeed,
    pinnedChat,
    pinChat: pinHere,
    remove,
    archiveChat,
    restoreChat,
    prFor,
    away,
  })
  const chatMenuActs: ChatMenuActions = {
    setRenaming,
    pinnedChat,
    pinChat: pinHere,
    pickChat,
    busy,
    continueWith,
    native,
    remove,
    interrupt,
    remote,
    keepWarm,
    review,
    exportMd,
    away,
  }
  const chatTabMenu = (r: Row) => chatMenu({ remoteBusy }, chatMenuActs, r)
  const sideActions: SideActions = {
    call,
    hostItems,
    hostCard: (host, at) => setHostOpen({ host, at }),
    help: () => setDialog({ k: 'keys' }),
    hostBrowser: (h) => hostActsOf(h, hostActs).browser,
    settings: () => settings(),
    palette: (q) => setDialog({ k: 'palette', q }),
    addProject: () => addProject(),
    addable,
    newWs,
    newChat: newChatOf,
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
    pinChat: pinHere,
    archiveChat,
    restoreChat,
    away,
    archivedChatMenu,
    archiveWs,
    restoreWs,
    prFor,
    showRun,
    peekSoon,
    unpeek,
    terms: hostTerms,
    work: { n: workN, on: working, open: () => setScreen({ k: 'work' }) },
    report: { on: screen?.k === 'report', open: () => setScreen({ k: 'report' }) },
    accounts: { on: screen?.k === 'accounts', open: () => setScreen({ k: 'accounts' }) },
    bots: botLab
      ? {
          rows: listed(bots.rows, botPage?.id),
          on: botPage && key(botPage.host, botPage.id),
          open: (r) => openBot(r.host, r.x.id),
          add: isRemote ? [] : newBotItems(bots, newBot),
        }
      : null,
    automations: {
      rows: autos.rows,
      on: screen?.k === 'automations',
      open: () => setScreen({ k: 'automations' }),
    },
    board: {
      on: screen?.k === 'board' && !screen.all ? key(screen.host, screen.project) : null,
      all: screen?.k === 'board' && !!screen.all,
      open: (host, project, all) => setScreen({ k: 'board', host, project, ...(all && { all }) }),
    },
    factory: {
      n: foremenNeeds(foremen.rows),
      on: screen?.k === 'factory',
      open: () => openFactory(),
    },
  }

  // after the acts it runs (hostItems, putWs): it reads them at once
  const cmds = commandItems(
    {
      view,
      remoteBusy,
      rightOpen,
      wsKey,
      wsRow,
      cur,
      composing,
      lastEnd,
      stoppable,
      agent,
      newPlan,
      handoff,
      dock,
      defScript,
      hostTerms,
      here,
      hereChats,
      screens: screens(),
      canAway: !!cur?.host.connected && !composing && canPutAway(cur.session),
      canSplit: panes.canSplit,
      botHosts: botLab && !isRemote ? bots.hosts.toSorted((a, b) => +(b === curHost) - +(a === curHost)) : [],
    },
    {
      snooze: () =>
        cur
        && away.snooze(
          document.querySelector('.main .crumb')?.getBoundingClientRect() ?? { x: 8, y: 48 }, // a phone has none
          away.ofChat(cur.host, cur.session),
        ),
      markDone: () => {
        if (!cur) return
        const done = cur.session.away && cur.session.away.until === undefined
        void (done ? away.back(cur.host.name, cur.session) : away.put(away.ofChat(cur.host, cur.session)))
      },
      newBot,
      setScreen,
      leaveScreen,
      setDialog,
      setRenaming,
      setCtx,
      unfoldSide,
      toggleSide,
      foldDock: panes.foldDock,
      toggleLeft: drawers.toggleLeft,
      setPlan,
      chatPlan,
      archiveWs,
      showChanges,
      openScreen: () => showScreen(),
      busy,
      continueWith,
      cycleEffort,
      native,
      remove,
      interrupt,
      remote,
      review,
      exportMd,
      forkAt,
      subAt,
      btwDraft: () => (setText('/btw '), input.current?.focus()),
      openEditor,
      settings,
      openFactory,
      addProject,
      newWsIn,
      newChat,
      addHost,
      hostItems,
      checkUpdate,
      feedback,
      hostCard,
      putWs,
      setFeed,
      split: (dir) => panes.split(panes.pane, dir), // the pane as it is: a chat's view is "chat"
    },
  )
  const menuAlert =
    phone && needs.length + otherN + foremenNeeds(foremen.rows) + bots.rows.reduce((n, r) => n + botNeeds(r), 0) > 0 // what waits behind the phone's menu
  const sideToggle = (
    <IconButton
      icon={phone ? 'menu' : 'panelLeft'}
      className={`side-toggle panel-toggle${leftOpen ? ' on' : ''}${menuAlert ? ' alert' : ''}`}
      aria-pressed={leftOpen}
      label={t('bar.left')}
      onClick={drawers.toggleLeft}
    />
  )
  const barModel: BarModel = {
    view,
    renaming,
    phone,
    nav: sideToggle,
    rightOpen,
    wsKey,
    wsRow,
    bare,
    project,
    chats: chatTabs,
    cur,
    composing,
    changes,
    wsTabs,
    activeTab,
    chatsView: hereChats,
    thePr,
  }
  const barActs: BarActions = {
    setView,
    setRenaming,
    toggleSide,
    pinnedChat,
    checked,
    call,
    pickChat,
    closeTab,
    pinTab,
    remove,
    projectSettings,
    newChat,
    menuOn,
    wsMenu,
    chatMenu: chatTabMenu,
    // Diff: All changes in the main area (phone.html screen 4); Details: the panel at its last tab; Run: the dock
    phoneTab: (x) =>
      x === 'screen'
        ? showScreen()
        : x === 'changes'
          ? showChanges()
          : x === 'run'
            ? showRun()
            : (panes.foldDock(true), unfoldSide()),
    back: () => (drawers.close(), setView('chat')),
  }
  // Every chat pane's view: the selected chat's here, a child's in its pane (chatPanes).
  const chatViewModel: ChatViewModel = {
    client,
    overlay,
    phone,
    wsRow,
    project,
    bare,
    lane,
    waiting,
    curHost,
    noProjects,
    noHosts,
    connecting,
    localSt,
    replyEdit,
  }
  const chatViewActs: ChatViewActions = {
    setScreen,
    setDialog,
    call,
    settings,
    install,
    mcpLogin,
    login,
    showChanges,
    openFile: openWsFile,
    addProject,
    pickWs,
    addHost,
    restoreWs,
    showPanel,
    openBot,
    backChat: away.back,
    openEvent,
    endEdit: () => setReplyEdit(null),
    open: kids.open,
    tab: (c) => (kids.slot && childPane(kids.slot) === childPane(c) && kids.close(), panes.detach(childPane(c))),
  }
  const { composerEl, body: chatEl, banners } = chatView(chat, chatViewModel, chatViewActs)
  const prActsOf = (row: WsRow | undefined, p: Project | undefined, x?: TaskRepo) =>
    prActs({
      client,
      call,
      confirm,
      setTick,
      hard: prHard,
      setHard: setPrHard,
      wsRow: row,
      project: p,
      cur,
      pickWs,
      switchPr,
      createWs,
      archiveWs,
      openPr: (...a) => {
        if (phone) drawers.close() // the panel covers the PR's tab
        openPr(...a)
      },
      showChanges: x ? (path, pick) => showIn(x, path, pick) : showRepo,
    })
  const thePrActs = prActsOf(gitRow, gitProject)
  // the workspace and the acts of a PR tab's project: a task has one for each repository
  const prAt = (id: ProjectId) => {
    const x = task?.find((y) => y.w.projectId === id),
      row = x ? rowOf(x) : wsRow
    const acts = prActsOf(row, x ? row?.host.projects.find((p) => p.id === id) : project, x)
    return row && acts && { row, acts }
  }
  const prThreads = usePrThreads(
    client,
    wsRow?.host.name ?? '',
    gitProject?.id,
    thePr,
    tick,
    thePrActs,
    onChanges && changes.pick === defaultPick(thePr),
  )
  const changesAndTermsModel: MainAreaModel['tabs'] = {
    client,
    tabs: mainTabs,
    phone,
    wsKey,
    wsRow,
    changes,
    composerEl,
    tick,
    prAt,
    noRepo: !!task && !repo && !changes.pick.startsWith('t:'),
    drafts,
    prThreads,
    focus,
    ports: wsPorts.map(portUrl),
  }
  const changesAndTermsActs: ChangesAndTermsActions = {
    comment,
    artComment,
    openEditor,
    patchTab,
    closeTab,
    pinTab,
    setView,
    fileMenu,
    dots,
    install,
    settings,
  }
  const panelShown = panes.shown.flatMap((p) => panelOf(p) ?? []),
    // the workspace's own link; a line chat's ticket is its item's, in its project
    curLink = !cur?.session.factoryKey && wsRow?.ws.ticket?.key === curTicket ? wsRow?.ws.ticket : undefined,
    work = curTicket
      ? () => setScreen({ k: 'work', item: ticketIdIn(curTicket, project?.approvedOrigin, curLink) })
      : undefined
  const panelView = usePanel(
    client,
    gitRow && thePrActs
      ? {
          host: gitRow.host.name,
          ws: gitRow.ws,
          shown: rightOpen || panelShown.length > 0,
          tick,
          wantArts: panelShown.includes('artifacts'),
          openFile: (f, pin) => openWsFile({ ...f, path: inRepo(f.path) }, pin),
          git: !!gitProject?.git,
          ...(task && {
            task: {
              trees: task,
              ...(repo && { at: repo }),
              pick: (x) => setRepo(x && key(gitRow.host.name, x.w.id)),
            },
          }),
          confirm,
          st: wst,
          stErr: wstErr,
          branch: liveBranch,
          thePr,
          stack: thePrStack,
          changes,
          open: showRepo,
          chat: cur?.session.id,
          showPick,
          menu: { on: menuOn, dots, file: fileMenu },
          refresh: thePrActs.refresh,
          pr: { list: prList, others: gitRow.host.workspaces, acts: thePrActs },
          ticket:
            curTicket && (wsRow?.ws.ticket || (tl && !tl.unset))
              ? {
                  key: curTicket,
                  view: () =>
                    client.tickets.view(curTicket, project?.approvedOrigin ?? undefined, false, curLink?.tracker),
                }
              : undefined,
          work: curTicket && work ? { key: curTicket, open: work } : undefined,
          lane: lane && (
            <LaneSide
              lane={lane}
              page={work}
            />
          ),
        }
      : undefined,
    gitRow ? key(gitRow.host.name, gitRow.ws.id) : wsKey,
  )
  const l = panes.final(dock, panelView)
  const mainAreaActs: MainAreaActions = {
    orderChat,
    bar: barActs,
    tabs: changesAndTermsActs,
    panes,
    toTerms: (pane) => {
      const x = dockTerm(pane)
      if (x) void hostTerms.acts.fetch(x)
    },
  }
  // Each chat pane on screen (panes/chat-pane.tsx ChatPane, a child's: panes/sub.tsx): the open chat's context lent.
  const chatPanes: ChatPaneDeps = {
    pane: { ...paneDeps, acts: { ...paneDeps.acts, form: chat.s } }, // the new-chat form is the open chat's composer
    view: chatViewModel,
    viewActs: chatViewActs,
    chats: paneChats,
    behind,
    owner,
    setFocus: kids.setFocus,
    typeIn: kids.typeIn,
    call,
    setDialog,
    pin: pinChat,
    detach: (c) => (kids.close(), panes.detach(childPane(c))),
    close: kids.close,
    toChat: (k) => {
      const r = rows().find((x) => x.key === k)
      if (r) setWsSel(key(r.host.name, r.session.workspace.id)) // a parent in another workspace than its child's
      resetComposer() // the new chat's form would cover it
      kids.setFocus(null) // the child's pane may be there too
      select(k)
      panes.focus(chatPane(k))
    },
  }
  const mainAreaModel: MainAreaModel = {
    client,
    l,
    phone,
    bar: barModel,
    banners,
    chat: chatEl,
    tops: panes.tops,
    chatPanes,
    tabs: changesAndTermsModel,
    dock,
    ports,
    strip: panes.strip,
    dragged: panes.dragged,
    guest:
      wsRow && !wsRow.ws.archivedAt && hostTerms.drag.canSend(wsRow.host.name)
        ? { ...hostTerms.drag, put: (at) => hostTerms.drag.send(wsRow.ws, at) }
        : undefined,
    panel: panelView,
  }
  const area = mainArea(mainAreaModel, mainAreaActs)
  const dockOn = panes.dockOn || !area.side // no panel: the dock
  const sidePaneModel: SidePaneModel = {
    client,
    columnShown: panes.columnShown,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    dock,
    dockOn,
    behind,
    column: area.side,
    strip: panes.strip,
    width: l.width,
    phead: phone && phoneHead(barModel, barActs, dockOn ? 'run' : 'panel'),
  }
  const sidePaneActs: SidePaneActions = {
    closeSide: drawers.close,
    size: panes.sizeSide,
  }
  const openHost = hostOpen && state.hosts.find((h) => h.name === hostOpen.host)
  const boardsModel: BoardsModel = {
    client,
    autos,
    bots,
    chatPanes,
    dialog,
    screen,
    nav: drawers.drawer ? sideToggle : undefined,
  }
  const boardsActs: BoardsActions = {
    setScreen,
    setDialog,
    setCtx,
    pickChat,
    archiveWs,
    newWsIn,
    facSetUp,
    projectSettings,
    settings,
    confirm,
    openFactory,
    menuOn,
    dots,
    login,
  }
  const dialogsModel: DialogsModel = {
    client,
    screen,
    dialog,
    ctx,
    card,
    wsRow,
    curStack,
    asks,
    hostNames,
    curHost,
    cmds,
    peekAt,
  }
  const dialogsActs: DialogsActions = {
    setScreen,
    setDialog,
    setCtx,
    call,
    pickWs,
    pickChat,
    prsOf,
    prFor,
    switchPr,
    createWs,
    openEditor,
    editorItems,
    setAsks,
    settings,
    projectSettings,
    login,
    logout,
    install,
    kitTerm,
    addProject,
    addProjectAt,
    openProject,
    newWsIn,
    addHost,
    feedback,
    unpeek,
    putChats: away.put,
  }
  // The window's keys; a chat's own (y, n, a, retry) are the focused chat pane's.
  const closeActiveTab = () => {
    const p = panes.pane
    if (!p || panes.tops.has(p)) return false
    const x = wsTabs.find((t) => `t${t.id}` === p)
    if (x) return (closeTab(x.id), true)
    if (childOf(p)) return (panes.drop(p), true)
    return false
  }
  useKeys(
    { view, onChanges, screen, dialog, wsOrder, cmds },
    {
      setScreen,
      setDialog,
      setCompose,
      setBox,
      call,
      toChat,
      pickWs,
      pickChat,
      pickSlot,
      nextWaiting,
      nextUnread,
      stepTab: (d) => panes.stepTab(d, (ps) => tabsOf(ps, dock.tabs, pinnedChat)),
      closeActiveTab,
      navBack,
      navForward,
      cmd,
      onSpace: hostTerms.key,
    },
    () => (focused() || chat).keys,
  )
  const page = !!screen && isPage(screen) && (screen.k !== 'board' || lab('board')) && (screen.k !== 'bot' || botLab) // a page in place of the chat; the sidebar's cursor is on its row
  return (
    <ChipGo.Provider value={goChip}>
      <div
        className={`app${ready ? ' ready' : ''}${page ? ' on-work' : ''}${phone ? ` phone${drawers.scrim ? ' l-open' : ''}${panes.columnShown ? ' pane-side' : ''}` : tablet ? ` tablet${drawers.scrim ? ' l-open' : ''}` : leftOpen ? '' : ' left-off'}`}
      >
        {drawers.scrim && (
          <div
            className="drawer-scrim"
            onClick={drawers.close}
          />
        )}
        <Sidebar
          behind={behind}
          curH={curH}
          curHost={curHost}
          otherN={otherN}
          needs={needs}
          shelved={shelved}
          others={others}
          connecting={connecting}
          pinned={pinned}
          ugs={ugs}
          isLive={isLive}
          side={side}
          wsKey={page ? null : wsKey}
          chatKey={page || composing ? null : (cur?.key ?? null)}
          draft={page || !composing ? null : wsKey}
          projSel={page ? null : projSel}
          flash={flash}
          renaming={renaming}
          card={card}
          a={sideActions}
        />

        <TicketScope
          origin={project?.approvedOrigin}
          of={curLink ?? undefined}
        >
          <main
            className={`main${l.side ? ' aside' : ''}`}
            inert={behind}
            onFocusCapture={() => kids.setFocus(null)}
            onPointerDownCapture={() => kids.setFocus(null)}
          >
            {area.main}
          </main>

          {chatOn && !composing && kids.slot && (
            <ChildPane
              key={childPane(kids.slot)}
              c={kids.slot}
              place={SLOT}
              d={chatPanes}
            />
          )}

          {sidePane(sidePaneModel, sidePaneActs)}
        </TicketScope>

        {boards(boardsModel, boardsActs)}
        <HostTermPages
          m={hostTerms}
          nav={boardsModel.nav}
          phone={phone}
          menuOn={menuOn}
        />

        {openHost && (
          <HostCard
            h={openHost}
            at={hostOpen.at}
            close={() => setHostOpen(null)}
            acts={{ client, setDialog, settings, pickChat }}
          />
        )}
        {dialogs(dialogsModel, dialogsActs)}
        <Toasts />
        <DraftCopy k={draftFor} />
        <ComposerSweep />
        {updateToast({ update, current: hostBrowsing().version }, { selfUpdate })}
      </div>
    </ChipGo.Provider>
  )
}

startApp(App)
