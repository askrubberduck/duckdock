/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list below is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { useEffect, useRef, useState } from 'react'

import { parentOf } from '../client/children.ts'
import { inWorkspace } from '../client/file-links.ts'
import { followOps } from '../client/installs.ts'
import { followMoves } from '../client/kit-reads.ts'
import { useLastOpen } from '../client/last.ts'
import { chatPane, isPanel, panelPane } from '../client/layout.ts'
import { FOLDER, type Placed } from '../client/new-ws.ts'
import {} from '../client/notices.ts'
import { bindForwards } from '../client/port-forwards.ts'
import { defaultPick } from '../client/prs.ts'
import { keepHidden, peekStatus, useHostReads, useListReads, usePorts, useScriptPorts } from '../client/scope.ts'
import { key, marksOf, rows, waitingAfter, select, state, type Key } from '../client/store.ts'
import { due } from '../client/update-offer.ts'
import { t, tn } from '../i18n/index.ts'
import { type AgentKind, type PermissionMode, type Project, type WorkspaceId, type ProjectLayout } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import { linkActs } from './acts/links.ts'
import { prActs } from './acts/pr.ts'
import { isHostTab, tabActs, type TermTab } from './acts/tabs.ts'
import { toolActs } from './acts/tools.ts'
import { workspaceActs } from './acts/workspace.ts'
import type { WsClient, Row } from './app-types.ts'
import { startApp } from './boot.tsx'
import { DraftCopy } from './drafts.ts'
import type { Enqueue, FactoryCounts, FactoryView } from './factory.tsx'
import type { TabFile } from './file-view.tsx'
import { childPane, panelOf } from './hooks/panes-area.ts'
import { composingOf } from './hooks/use-chat.ts'
import { ownerOf, SLOT, useChildren } from './hooks/use-children.ts'
import { useChipGo } from './hooks/use-chip-go.ts'
import { ComposerSweep } from './hooks/use-composer.ts'
import { useDockPanel } from './hooks/use-dock-panel.ts'
import { useDraftThreads } from './hooks/use-draft-threads.ts'
import { useHostSync } from './hooks/use-host-sync.ts'
import { useHostTerms } from './hooks/use-host-terms.ts'
import { useKeys } from './hooks/use-keys.ts'
import { useLayout } from './hooks/use-layout.ts'
import { useLinkAsks } from './hooks/use-link-asks.ts'
import { useOpeners } from './hooks/use-openers.ts'
import { usePanes } from './hooks/use-panes.ts'
import { usePrThreads } from './hooks/use-pr-threads.ts'
import { useSidebar } from './hooks/use-sidebar.ts'
import { COLD, useSlice } from './hooks/use-slice.ts'
import { useViews } from './hooks/use-views.ts'
import { useWatch } from './hooks/use-watch.ts'
import { useWorkspaceGit } from './hooks/use-workspace-git.ts'
import { useWorkspace } from './hooks/use-workspace.ts'
import { useWsEvents } from './hooks/use-ws-events.ts'
import { HostTermPages } from './host-terms.tsx'
import { chatMenu, type ChatMenuActions } from './items/chat.tsx'
import { commandItems } from './items/commands.tsx'
import { fileMenus } from './items/files.tsx'
import { hostActs as hostActsOf, switcherItems } from './items/host.tsx'
import { canAddWs } from './items/palette.tsx'
import { addable, sidebarMenus, type SidebarMenuDeps } from './items/sidebar.tsx'
import { LaneSide } from './lane.tsx'
import { mainArea, type MainAreaActions, type MainAreaModel } from './layout/main-area.tsx'
import { links } from './markdown.tsx'
import {
  boards,
  dialogs,
  type BoardsActions,
  type BoardsModel,
  type DialogsActions,
  type DialogsModel,
} from './menus/overlays.tsx'
import { hostBrowsing, lab, offHosts, type Slot } from './models.tsx'
import type { Overlay, SignInAsk } from './overlay.ts'
import { usePanel } from './panel.tsx'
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
import { type FooterActions, type FooterModel, statusBar, Toasts, updateToast } from './panes/footer.tsx'
import { type SidePaneActions, type SidePaneModel, sidePane } from './panes/side.tsx'
import { ChildPane, type ChatPaneDeps } from './panes/sub.tsx'
import type { PlanPick } from './perm-plan.tsx'
import { focusComposer } from './phone.tsx'
import { hiddenPref, lastPref, movesPref } from './prefs.ts'
import { ChipGo } from './quote.tsx'
import type { SettingsTab } from './settings.tsx'
import { shelf } from './shared.ts'
import { type SideActions, Sidebar } from './side.tsx'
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

let clicked: Key | null = null // the chat of a clicked notification, until App opens it
;(globalThis as { ddNotify?: (k: Key) => void }).ddNotify = (k) => void (clicked = k) // until App's own
// App's own helpers, typed once for the modules it hands them to.
export type OpenSettings = (
  tab?: SettingsTab,
  extra?: { host?: string; project?: string; agent?: AgentKind; sec?: string },
) => void
export type AddProject = (host?: string, q?: string) => void
// pick: client/changes.ts diffParams; at: a workspace not shown yet, else the shown one
export type ShowChanges = (path?: string, pick?: string, at?: { host: string; ws: WorkspaceId }) => void
export type MenuOn = (items: () => MenuItems) => {
  onMouseDown: (e: React.MouseEvent) => false | void
  onContextMenu: (e: React.MouseEvent) => void
}
// item: the card to open, an item's host/project/key
export type OpenFactory = (fv?: FactoryView | 'settings', pre?: Enqueue, item?: string) => void

function App({ client }: { client: WsClient }) {
  // the tree's renders read the store and peek the hosts' answers and the lists: they re-render with App
  useSlice(COLD)
  useHostReads()
  useListReads()
  const [overlay, setOverlay] = useState<Overlay | null>(null)
  const [signin, setSignin] = useState<SignInAsk | null>(null) // over the overlay, not instead of it
  const [facN, setFacN] = useState<FactoryCounts>({ needs: 0, gate: 0 }) // the open Factory's, for its sidebar rows
  const [renaming, setRenaming] = useState<string | null>(null) // "w", "c", "g" or "p" + its key
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null)
  const [hostOpen, setHostOpen] = useState<{ host: string; at: Anchor } | null>(null) // the status bar's host card
  const [tabs, setTabs] = useState<TermTab[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const [wsSel, setWsSel] = useState<string | null>(null) // "host/workspaceId"
  const [projSel, setProjSel] = useState<string | null>(null) // "host/projectId": a project picked without a workspace
  const [remoteBusy, setRemoteBusy] = useState(new Set<Key>()) // chats whose Remote Control switch is in flight
  const layout = useLayout(overlay)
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
    ;(globalThis as { ddMenu?: (id: string) => void }).ddMenu = (id) => id === 'check-update' && checkUpdate()
  })
  // New chat composer: shown for a workspace without chats, or after ⌘N.
  const [compose, setCompose] = useState(false)
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const [plan, setPlan] = useState<PlanPick>('')
  const [sel, setSel] = useState<Slot | null>(null) // picked in the composer; null: the first slot this host can run
  // the New workspace screen's (a project without a workspace): where the chat runs, Start work's ticket
  const [place, setPlace] = useState<Placed>(FOLDER)
  const [preset, setPreset] = useState<Ticket | null>(null)
  const [noted, setNoted] = useState<Key | null>(null) // a chat whose model changed: "from the next turn" until then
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
    late: { restore: (...a) => restoreTab(...a), leave: () => chat.s.resetComposer() },
  })
  const { view, setView, shown, rightOpen, toggleSide } = panes // view: the focused group's shown pane, "chat" (a chat, the new chat) or "t<id>"
  const activeTab = wsTabs.find((x) => view === `t${x.id}`)
  const onChanges = wsTabs.some((x) => x.changes && shown.includes(`t${x.id}`)),
    chatOn = !!cur && shown.includes(chatPane(cur.key))
  const kids = useChildren({ cur, pinned: pinnedChat, panes })
  // a child pinned or unpinned leaves its pane: pinned, its tab's pane shows it; unpinned, its parent's slot
  const pinHere = (k: Key) => (
    chats.some((c) => c.key === k && parentOf(c.session)) && panes.drop(chatPane(k)),
    pinChat(k)
  )
  // The selected chat's pane (panes/chat-pane.tsx): here, as its composer, banners and state serve the whole window.
  const paneDeps: ChatStateDeps = {
    chat: { client, setView, overlay, call, wsKey, wsRow, bare, project },
    acts: {
      ...workspace,
      setNoted,
      call,
      copyChat: (...a) => client.copyChat(...a),
      setOverlay,
      pickChat: (...a) => pickChat(...a),
      remoteBusy,
      setRemoteBusy,
      createWs: (...a) => createWs(...a),
      pickWs: (...a) => pickWs(...a),
      setCompose,
    },
  }
  const owner = ownerOf(kids.focus, composingOf(wsRow, compose, cur, bare), panes.pane)
  const form = { compose, setCompose, perm, setPerm, plan, setPlan, sel, setSel, place, setPlace, preset, setPreset }
  const chat = useChatPane(cur, owner === 'app' && (view === 'chat' || onChanges), paneDeps, false, form)
  const paneChats = useRef<ChatPanes>(new Map()).current
  const { composing, draftFor, setText, lastEnd, stoppable, quotes, toChat, wsRef, agent, newPlan, handoff, chatPlan } =
    chat.s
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
  const { connected } = useHostSync({ overlay, wsRow, call, settled })

  useEffect(() => {
    if (view === 'chat' && !overlay) focusComposer(input.current, composing)
  }, [view, state.selected, composing, wsKey, overlay])
  useEffect(
    () => void document.querySelector('.tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    [view, state.selected, composing],
  )
  const { scripts } = useWsEvents({ client, wsRef, wsKey, wsRow, project, tick, setTick, setNoted })
  const git = useWorkspaceGit({
    client,
    onChanges,
    onPanel: !phone && shown.some(isPanel),
    setOverlay,
    rightOpen,
    tick,
    seen,
    setSeen,
    call,
    wsRow,
    project,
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
  const showChanges: ShowChanges = (path, pick, at = wsRow && { host: wsRow.host.name, ws: wsRow.ws.id }) => (
    pick !== undefined && changes.choose(pick),
    path && changes.show(path),
    phone
      ? (panes.show(panelPane('changes')), drawers.close())
      : showPanel(
          'changes',
        ), // a phone's right pane hides the main area
    at && openChanges(at.host, at.ws)
  )
  const drafts = useDraftThreads(quotes, draftFor, t('thread.you'))
  const { comment, goChip, focus, replyEdit, setReplyEdit, artComment } = useChipGo({
    quotes,
    draftFor,
    paneDrafts: paneChats,
    wsRow,
    cur,
    setView,
    showChanges,
    late: { openWsFile: (f, pin) => openWsFile(f, pin) },
  })

  // Other chats waiting for the human (waits); nextWaiting opens the next one after this chat.
  const waiting = waitingAfter(null, cur?.key)

  const { asks, setAsks } = useLinkAsks({ client, view, overlay, input, composing })
  useScriptPorts((url, host) => links.host(url, host)) // a script began to listen
  useEffect(() => bindForwards((id) => client.unforwardPort(id)), []) // a workspace port's forward, once it stops
  // the selected workspace's listening ports (the dock's Ports tab, its host's workspace menus), read while one is
  // selected; none on a paired device, where localhost is its own
  const ports = usePorts(wsRow?.host.name, wsRow?.ws.id, !isRemote)
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  const { viewsOn, viewFailed, viewsOf } = useViews({ setOverlay })
  const { settings, facProject, projectSettings, facSetUp, openFactory, curH, curHost, addProject, addHost, hostCard } =
    useOpeners({ wsRow, facN, setOverlay, setHostOpen })
  useWatch({ client, overlay, setOverlay, setFacN, connected, facLab, viewsOn, viewFailed })
  const { dock, unfoldSide, showRun, showPanel, defScript } = useDockPanel({
    client,
    wsRow,
    ports,
    scripts,
    setTick,
    setSeen,
    setOverlay,
    panes,
    layout,
  })

  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name)

  const { openEditor, wsViewRun, wsViewOpen } = linkActs({ client, call, viewFailed })
  const { openTab, restoreTab, closeTab, openView, openFile, pinTab, openPr, openChanges, openEvent, patchTab } =
    tabActs({
      ...workspace,
      nextTab,
      setView,
      setTabs,
      setOverlay,
      client,
      call,
      tabsRef,
    })
  const { login, logout, mcpLogin, install, opSteps, kitTerm, selfUpdate, checkUpdate } = toolActs({
    client,
    call,
    tabsRef,
    setOverlay,
    setSignin,
    settings,
    openTab,
    closeTab,
    patchTab,
  })
  const hostTerms = useHostTerms({
    client,
    curHost,
    curH,
    tabs,
    overlay,
    setOverlay,
    seen: dock.seen,
    closeTab,
    patchTab,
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
    editGroup,
  } = workspaceActs({
    ...workspace,
    ...chat.s,
    setWsSel,
    setProjSel,
    picked: drawers.picked, // a pick: the left drawer shut (and the phone's right pane)
    setOverlay,
    setTick,
    call,
    flashWs,
    client,
    addProject,
    setRenaming,
    setCompose,
    setPreset,
  })
  // A click on a chat's notification (desktop notes.rs): that chat, once its row is here (a click that launched the
  // app comes before the hosts' sync).
  useEffect(() => {
    const go = () => {
      const r = clicked && rows().find((x) => x.key === clicked)
      if (r) ((clicked = null), pickChat(r.host.name, r.session))
    }
    ;(globalThis as { ddNotify?: (k: Key) => void }).ddNotify = (k) => ((clicked = k), go())
    go()
  })
  // A tab in its workspace's row, opened at once (it builds there), whatever it was opened from. An item's workspace
  // gone (archived, removed): the open one's row.
  links.view = (v) => {
    const ws = state.hosts.find((h) => h.name === v.host)?.workspaces.some((w) => w.id === v.ws && !w.archivedAt)
      ? v.ws
      : null
    setOverlay(null)
    if (ws) pickWs(v.host, ws)
    openView({ ...v, ws })
  }
  links.ticket = (item) => setOverlay({ k: 'work', item })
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
    interrupt,
    review,
    exportMd,
  } = chat.acts
  const sidebar = useSidebar({ overlay, card, setCard, peekTimer, bare, wsRow, project, curH, curHost })
  const {
    here,
    side,
    needs,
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
          ? (setCompose(true), toChat())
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
  const hostActs = { client, setOverlay, addProject, settings }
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
  const noProjects = state.hosts.every((h) => !h.projects.length)
  const noHosts = !state.hosts.length && offHosts().length > 0 // "local" is one unless off: every host off
  const connecting = !noHosts && (!curH || (!curH.connected && !curH.error && !curH.projects.length)) // nothing to list until it answers
  const localSt = noProjects && state.hosts.some((h) => h.name === 'local') ? peekStatus('local') : null // first launch: say when no agent is installed
  const behind = overlay?.k === 'settings' // full screen: what it covers takes no focus, keys or clicks
  const { editorItems, fileMenu } = fileMenus({ ...workspace, ...git, openEditor })
  const { groupMenu, userGroupMenu, wsMenu, chatRowMenu, archivedChatMenu } = sidebarMenus({
    ...workspace,
    setOverlay,
    openEditor,
    projectSettings,
    newWsIn,
    removeProject,
    setRenaming,
    addTo,
    putWs,
    newGroup,
    ungroup,
    editGroup,
    deleteGroup,
    archiveWs,
    restoreWs,
    editorItems,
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
  }
  const chatTabMenu = (r: Row) => chatMenu({ remoteBusy }, chatMenuActs, r)
  const sideActions: SideActions = {
    call,
    hostItems,
    hostCard: (host, at) => setHostOpen({ host, at }),
    help: () => setOverlay({ k: 'keys' }),
    hostBrowser: (h) => hostActsOf(h, hostActs).browser,
    settings: () => settings(),
    palette: (q) => setOverlay({ k: 'palette', q }),
    addProject: () => addProject(),
    newWsIn,
    canAddWs,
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
    archivedChatMenu,
    archiveWs,
    restoreWs,
    prFor,
    showRun,
    peekSoon,
    unpeek,
    terms: hostTerms,
    work: { n: workN, on: working, open: () => setOverlay({ k: 'work' }) },
    report: { on: overlay?.k === 'report', open: () => setOverlay({ k: 'report' }) },
    accounts: { on: overlay?.k === 'accounts', open: () => setOverlay({ k: 'accounts' }) },
    board: {
      on: overlay?.k === 'board' && !overlay.all ? key(overlay.host, overlay.project) : null,
      all: overlay?.k === 'board' && !!overlay.all,
      open: (host, project, all) => setOverlay({ k: 'board', host, project, ...(all && { all }) }),
    },
    factory: {
      on: overlay?.k === 'factory',
      fv: overlay?.k === 'factory' ? (overlay.fv ?? 'floor') : 'floor',
      n: facN,
      open: openFactory,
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
      canSplit: panes.canSplit,
    },
    {
      setOverlay,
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
      wsViewOpen,
      wsViewRun,
      viewsOf,
      addProject,
      newWsIn,
      newChat,
      addHost,
      hostItems,
      checkUpdate,
      hostCard,
      putWs,
      setFeed,
      split: (dir) => panes.split(panes.pane, dir), // the pane as it is: a chat's view is "chat"
    },
  )
  const menuAlert = phone && needs.length + otherN + (facLab ? facN.needs : 0) > 0 // what waits behind the phone's menu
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
    // Diff: All changes in the main area (phone.html screen 4); Files: the panel's list; Run: the dock
    phoneTab: (x) =>
      x === 'changes' ? showChanges() : x === 'run' ? (showRun(), panes.foldDock(false), unfoldSide()) : showPanel(x),
    back: () => (drawers.close(), setView('chat')),
  }
  // Every chat pane's view: the selected chat's here, a child's in its pane (chatPanes).
  const chatViewModel: ChatViewModel = {
    client,
    overlay,
    phone,
    noted,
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
    setOverlay,
    setNoted,
    call,
    settings,
    install,
    mcpLogin,
    showChanges,
    openFile: openWsFile,
    addProject,
    pickWs,
    addHost,
    restoreWs,
    showPanel,
    openEvent,
    endEdit: () => setReplyEdit(null),
    open: kids.open,
    tab: (c) => (kids.slot && childPane(kids.slot) === childPane(c) && kids.close(), panes.detach(childPane(c))),
  }
  const { composerEl, body: chatEl, banners } = chatView(chat, chatViewModel, chatViewActs)
  const thePrActs = prActs({
    client,
    call,
    confirm,
    setTick,
    hard: prHard,
    setHard: setPrHard,
    wsRow,
    project,
    cur,
    pickWs,
    switchPr,
    createWs,
    archiveWs,
    openPr,
    showChanges,
  })
  const prThreads = usePrThreads(
    client,
    wsRow?.host.name ?? '',
    project?.id,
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
    prActs: thePrActs,
    drafts,
    prThreads,
    focus,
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
  }
  const panelShown = panes.shown.flatMap((p) => panelOf(p) ?? []),
    work = curTicket ? () => setOverlay({ k: 'work', item: curTicket }) : undefined
  const panelView = usePanel(
    client,
    wsRow && thePrActs
      ? {
          host: wsRow.host.name,
          ws: wsRow.ws,
          shown: rightOpen || panelShown.length > 0,
          tick,
          wantArts: panelShown.includes('artifacts'),
          openFile: openWsFile,
          git: !!project?.git,
          confirm,
          st: wst,
          stErr: wstErr,
          branch: liveBranch,
          thePr,
          stack: thePrStack,
          changes,
          open: showChanges,
          menu: { on: menuOn, dots, file: fileMenu },
          refresh: thePrActs.refresh,
          pr: { list: prList, others: wsRow.host.workspaces, acts: thePrActs },
          ticket:
            curTicket && (wsRow?.ws.ticket || (tl && !tl.unset))
              ? {
                  key: curTicket,
                  view: () =>
                    client.tickets.view(
                      curTicket,
                      project?.approvedOrigin ?? undefined,
                      false,
                      !cur?.session.factoryKey && wsRow?.ws.ticket?.key === curTicket
                        ? wsRow.ws.ticket.tracker
                        : undefined,
                    ),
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
    wsKey,
  )
  const l = panes.final(dock, panelView)
  const mainAreaActs: MainAreaActions = {
    orderChat,
    bar: barActs,
    tabs: changesAndTermsActs,
    panes,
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
    setOverlay,
    pin: pinChat,
    detach: (c) => (kids.close(), panes.detach(childPane(c))),
    close: kids.close,
    toChat: (k) => (select(k), panes.focus(chatPane(k))),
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
    panel: panelView,
  }
  const area = mainArea(mainAreaModel, mainAreaActs)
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
    dockFolded: panes.dockFolded,
    behind,
    column: area.side,
    strip: panes.strip,
    width: l.width,
    phead: phone && phoneHead(barModel, barActs, panes.phoneTab(l)),
  }
  const sidePaneActs: SidePaneActions = {
    closeSide: drawers.close,
    size: panes.sizeSide,
    foldDock: (on) => panes.foldDock(on),
  }
  const footerModel: FooterModel = { curHost, behind, update, card: hostOpen }
  const footerActs: FooterActions = {
    setCard: setHostOpen,
    hostCard: { client, setOverlay, settings, pickChat, install },
    selfUpdate,
  }
  const boardsModel: BoardsModel = { client, overlay, nav: drawers.drawer ? sideToggle : undefined }
  const boardsActs: BoardsActions = {
    setOverlay,
    setFacN,
    setCtx,
    pickChat,
    archiveWs,
    newWsIn,
    facSetUp,
    facProject,
    openFactory,
    menuOn,
    dots,
  }
  const dialogsModel: DialogsModel = {
    client,
    overlay,
    ctx,
    card,
    wsRow,
    curStack,
    asks,
    signin,
    hostNames,
    curHost,
    cmds,
    peekAt,
  }
  const dialogsActs: DialogsActions = {
    setOverlay,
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
    setSignin,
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
    unpeek,
  }
  // The window's keys; a chat's own (y, n, a, retry) are the focused chat pane's.
  useKeys(
    { view, onChanges, overlay, wsOrder, cmds },
    { setOverlay, setCompose, call, toChat, pickWs, pickChat, pickSlot, nextWaiting, cmd },
    () => (focused() || chat).keys,
  )
  const page =
    working
    || overlay?.k === 'report'
    || overlay?.k === 'accounts'
    || overlay?.k === 'factory'
    || overlay?.k === 'term'
    || (overlay?.k === 'board' && lab('board')) // a page in place of the chat; the sidebar's cursor is on its row
  return (
    <ChipGo.Provider value={goChip}>
      <div
        className={`app${page ? ' on-work' : ''}${phone ? ` phone${drawers.scrim ? ' l-open' : ''}${panes.columnShown ? ' pane-side' : ''}` : tablet ? ` tablet${drawers.scrim ? ' l-open' : ''}` : leftOpen ? '' : ' left-off'}`}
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
          here={here}
          needs={needs}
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

        {boards(boardsModel, boardsActs)}
        <HostTermPages
          m={hostTerms}
          nav={boardsModel.nav}
        />

        {statusBar(footerModel, footerActs)}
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
