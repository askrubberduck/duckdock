/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list below is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { useEffect, useRef, useState } from 'react'

import { subchatsOf, asidesOf } from '../client/children.ts'
import { inWorkspace } from '../client/file-links.ts'
import { followOps } from '../client/installs.ts'
import { followMoves } from '../client/kit-reads.ts'
import { useLastOpen } from '../client/last.ts'
import { bindForwards } from '../client/port-forwards.ts'
import { defaultPick } from '../client/prs.ts'
import { peekPorts, peekStatus, useHostReads, useListReads, usePorts, useScriptPorts } from '../client/scope.ts'
import {
  key,
  marksOf,
  notify,
  notifyAct,
  rows,
  waitingAfter,
  select,
  state,
  subagentBrief,
  type Key,
} from '../client/store.ts'
import { planOf } from '../client/tools.ts'
import { due } from '../client/update-offer.ts'
import { t, tn } from '../i18n/index.ts'
import {
  canSubchat,
  type AgentKind,
  type PermissionMode,
  type Project,
  type WorkspaceId,
  type ProjectLayout,
} from '../protocol.ts'
import { chatActs } from './acts/chat.ts'
import { linkActs } from './acts/links.ts'
import { prActs } from './acts/pr.ts'
import { tabActs, type TermTab } from './acts/tabs.ts'
import { toolActs } from './acts/tools.ts'
import { workspaceActs } from './acts/workspace.ts'
import type { WsClient, Row } from './app-types.ts'
import { startApp } from './boot.tsx'
import { openTool } from './chat.tsx'
import type { TextBox } from './chip-text.tsx'
import type { Enqueue, FactoryCounts, FactoryView } from './factory.tsx'
import type { TabFile } from './file-view.tsx'
import { type ChatState, useChat } from './hooks/use-chat.ts'
import { SLOT, useChildren } from './hooks/use-children.ts'
import { useChipGo } from './hooks/use-chip-go.ts'
import { useDockPanel } from './hooks/use-dock-panel.ts'
import { useDraftThreads } from './hooks/use-draft-threads.ts'
import { useHostSync } from './hooks/use-host-sync.ts'
import { type KeysActions, type KeysModel, useKeys } from './hooks/use-keys.ts'
import { useLayout } from './hooks/use-layout.ts'
import { useLinkAsks } from './hooks/use-link-asks.ts'
import { useOpeners } from './hooks/use-openers.ts'
import { usePanelView } from './hooks/use-panel-view.tsx'
import { childOf, childPane, panelOf, panelPane, usePanes } from './hooks/use-panes.ts'
import { usePrThreads } from './hooks/use-pr-threads.ts'
import { useSidebar } from './hooks/use-sidebar.ts'
import { COLD, useSlice } from './hooks/use-slice.ts'
import { useViews } from './hooks/use-views.ts'
import { useWatch } from './hooks/use-watch.ts'
import { useWorkspaceGit } from './hooks/use-workspace-git.ts'
import { useWorkspace } from './hooks/use-workspace.ts'
import { useWsEvents } from './hooks/use-ws-events.ts'
import { chatMenu, type ChatMenuActions } from './items/chat.tsx'
import { commandItems } from './items/commands.tsx'
import { fileMenus } from './items/files.tsx'
import { hostActs as hostActsOf, switcherItems } from './items/host.tsx'
import { canAddWs } from './items/palette.tsx'
import { addable, sidebarMenus, type SidebarMenuDeps } from './items/sidebar.tsx'
import { subchatMenu } from './items/subchats.tsx'
import { mainArea, paneMenuOf, type MainAreaActions, type MainAreaModel } from './layout/main-area.tsx'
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
import { asideCards } from './panes/aside.tsx'
import type { BarActions, BarModel } from './panes/bar.tsx'
import type {
  ChatBannersActions,
  ChatBannersModel,
  ChatBodyActions,
  ChatBodyModel,
  ChangesAndTermsActions,
} from './panes/chat.tsx'
import { agentMissing, composerOf } from './panes/composer.tsx'
import { type FooterActions, type FooterModel, statusBar, toasts, updateToast } from './panes/footer.tsx'
import type { PanelTab } from './panes/registry.tsx'
import { type SidePaneActions, type SidePaneModel, sidePane } from './panes/side.tsx'
import { ChildPane, subButton, type ChildDeps } from './panes/sub.tsx'
import type { PlanPick } from './perm-plan.tsx'
import { focusComposer } from './phone.tsx'
import { lastPref, movesPref, prefs } from './prefs.ts'
import { ChipGo } from './quote.tsx'
import type { SettingsTab } from './settings.tsx'
import { shelf } from './shared.ts'
import { type SideActions, Sidebar } from './side.tsx'
import { invoke, isRemote, tauri } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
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
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' }) // see histKey
  const [wsSel, setWsSel] = useState<string | null>(null) // "host/workspaceId"
  const [projSel, setProjSel] = useState<string | null>(null) // "host/projectId": a project picked without a workspace
  const [remoteBusy, setRemoteBusy] = useState(new Set<Key>()) // chats whose Remote Control switch is in flight
  const [panel, setPanel] = useState<PanelTab>('changes')
  const layout = useLayout(overlay)
  const { phone, tablet, drawers, leftOpen, rightOpen, toggleSide } = layout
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
  const attention = state.hosts.reduce((n, h) => n + marksOf(h.name, h.sessions, shelf().chatPins).waiting, 0)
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
  const lastFile = useRef(new Map<string, number>()) // by workspace key: the file tab shown last (the bar's Files tab)
  const input = useRef<TextBox>(null)

  const call: WsClient['call'] = (h, m, p) => client.call(h, m, p)
  const workspace = useWorkspace({ wsSel, projSel })
  const {
    wsKey,
    bare,
    wsRow,
    project,
    pinnedChat,
    pinChat,
    chats,
    chatTabs,
    checked,
    dragChat,
    setDragChat,
    dropChat,
    cur,
  } = workspace
  const chatKeys = new Set(chats.map((c) => c.key))
  const wsTabs = tabs.filter((x) => (x.ws ? !!wsRow && x.ws === wsKey : !x.k || chatKeys.has(x.k)))
  const panes = usePanes({ wsKey, wsRow, tabs, wsTabs, phone, late: { restore: (...a) => restoreTab(...a) } })
  const { view, setView, shown } = panes // view: the focused group's shown pane, "chat" or "t<id>"
  const activeTab = wsTabs.find((x) => view === `t${x.id}`)
  const onChanges = wsTabs.some((x) => x.changes && shown.includes(`t${x.id}`)),
    chatOn = shown.includes('chat')
  const kids = useChildren({ cur, pinned: pinnedChat, panes })
  // a moved-out child pinned leaves its pane: its tab shows it (Pin and Move out exclusive)
  const pinHere = (k: Key) => (
    !pinnedChat(k) && panes.has(childPane({ sub: k })) && panes.drop(childPane({ sub: k })),
    pinChat(k)
  )
  const chatState = useChat({
    input,
    client,
    setView,
    overlay,
    compose,
    setCompose,
    setPerm,
    plan,
    setPlan,
    sel,
    setSel,
    call,
    wsKey,
    wsRow,
    project,
    cur,
    attach: !kids.focus && (chatOn || onChanges), // the composer is under All changes too
  })
  const childDrafts = useRef(new Map<string, Pick<ChatState, 'quotes' | 'draftFor'>>()).current
  const {
    composing,
    draftFor,
    text,
    setText,
    sending,
    pendingSend,
    handoff,
    setHandoff,
    sentPulse,
    pending,
    quest,
    held,
    lastEnd,
    stoppable,
    retry,
    att,
    quotes,
    bang,
    toChat,
    wsRef,
    pickSel,
    optsKey,
    setNewOpts,
    pickOpts,
    slash,
    agent,
    defPerm,
    reviewer,
    newPlan,
    chatPlan,
    sendAgent,
    missing,
    offline,
    hostDown,
    noSend,
    sendTip,
  } = chatState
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
    onPanel: !phone && shown.some((p) => !!panelOf(p)),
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
      ? (setPanel('changes'), drawers.close())
      : showPanel(
          'changes',
        ), // a phone's right pane hides the main area
    at && openChanges(at.host, at.ws)
  )
  const drafts = useDraftThreads(quotes, draftFor, t('thread.you'))
  const { comment, goChip, focus, replyEdit, setReplyEdit, artComment } = useChipGo({
    quotes,
    draftFor,
    childDrafts,
    wsRow,
    cur,
    setView,
    showChanges,
    late: { openWsFile: (f, pin) => openWsFile(f, pin) },
  })

  // Other chats waiting for the human (waits); nextWaiting opens the next one after this chat.
  const waiting = waitingAfter(null, cur?.key)
  // A plan's answer takes the composer's text with it; a hand-off opens the chat it starts.
  const thePlan = planOf(pending)

  const { asks, setAsks } = useLinkAsks({ client, view, overlay, input, composing })
  useScriptPorts(notifyAct, (url, host) => links.host(url, host)) // a script began to listen
  useEffect(() => bindForwards((id) => client.unforwardPort(id)), []) // a workspace port's forward, once it stops
  // the selected workspace's listening ports (the dock's Ports tab, its host's workspace menus), read while one is
  // selected; none on a paired device, where localhost is its own
  const ports = usePorts(wsRow?.host.name, wsRow?.ws.id, !isRemote)
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  const { viewsOn, viewFailed, viewsOf } = useViews({ setOverlay })
  const { settings, facProject, projectSettings, facSetUp, openFactory, curH, curHost, addProject, addHost, hostCard } =
    useOpeners({ wsRow, facN, setOverlay, setHostOpen })
  useWatch({ client, overlay, setOverlay, setFacN, call, connected, facLab, viewsOn, viewFailed })
  const { dock, unfoldSide, showRun, showPanel, defScript } = useDockPanel({
    client,
    wsRow,
    ports,
    scripts,
    panel,
    setPanel,
    setTick,
    setSeen,
    setOverlay,
    panes,
    layout,
  })

  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name)

  const { openEditor, wsViewRun, wsViewOpen } = linkActs({ client, call, viewFailed })
  const {
    openTab,
    restoreTab,
    closeTab,
    openView,
    openFile,
    pinTab,
    openPr,
    openChanges,
    native,
    openEvent,
    patchTab,
  } = tabActs({
    ...workspace,
    nextTab,
    setView,
    setTabs,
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
  // A file or an artifact of the workspace (the panel's lists, a transcript card) in a main-area tab; a phone's drawer
  // hides the main area, so it closes.
  const openWsFile = (f: TabFile, pin?: boolean) =>
    wsRow
    && (openFile(wsRow.host.name, wsRow.ws.id, { ...f, path: inWorkspace(wsRow.ws.dir, f.path, wsRow.host.home) }, pin),
    phone && drawers.close())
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
    fillTicket,
    archiveWs,
    restoreWs,
    addProjectAt,
    openProject,
    pickProject,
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
    ...chatState,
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
    switchModel,
    continueWith,
    pickSlot,
    cycleEffort,
    chatLink,
    approve,
    askAlways,
    planAct,
    handPlan,
    remove,
    archiveChat,
    restoreChat,
    remote,
    forkAt,
    subAt,
    histKey,
    send,
    queueAct,
    chatSel,
    busy,
    nextWaiting,
    answer,
    interrupt,
    review,
    exportMd,
  } = chatActs({
    ...workspace,
    ...chatState,
    setNoted,
    call,
    copyChat: (...a) => client.copyChat(...a),
    setOverlay,
    pickChat,
    setSel,
    thePlan,
    remoteBusy,
    setRemoteBusy,
    hist,
    input,
    perm,
    plan,
    form: chatState,
    createWs,
    pickWs,
    setCompose,
  })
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
  // ⌘N: in a project of the chats layout its new chat (new-chat.tsx), else the open workspace's composer.
  const newChat = () =>
    here && hereChats ? newChatIn(here.h.name, here.p) : wsRow ? (setCompose(true), toChat()) : addProject()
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
  const waitingLine = ({ h, w }: (typeof others)[number], cls: string) => {
    const failed = w.every((x) => x.m === 'error')
    return (
      <button
        key={h.name}
        className={`ghost ${cls}`}
        title={t(failed ? 'side.failedOnTip' : 'side.waitingOnTip', { host: h.name })}
        onClick={() => pickChat(h.name, w[0]!.s)}
      >
        <span className="badge solid">{w.length}</span>
        <span className="lnk">{tn(failed ? 'side.failedOn' : 'side.waitingOn', w.length, { host: h.name })}</span>
        <span className="go">
          <Icon
            name="chevronRight"
            size={12}
          />
        </span>
      </button>
    )
  }
  const setLayout = (h: string, p: Project, layout: ProjectLayout) =>
    call(h, 'settings.setLocal', { project: p.id, patch: { layout } })
  const setFeed = (...[h, at, off]: Parameters<SidebarMenuDeps['setFeed']>) =>
    'session' in at ? call(h, 'board.off', { ...at, off }) : call(h, 'board.workspaceOff', { ...at, off })
  const shownFile = activeTab?.file && wsKey ? activeTab.id : undefined
  useEffect(() => void (shownFile !== undefined && wsKey && lastFile.current.set(wsKey, shownFile)), [shownFile, wsKey])
  const noProjects = state.hosts.every((h) => !h.projects.length)
  const noHosts = !state.hosts.length && offHosts().length > 0 // "local" is one unless off: every host off
  const connecting = !noHosts && (!curH || (!curH.connected && !curH.error && !curH.projects.length)) // nothing to list until it answers
  const localSt = noProjects && state.hosts.some((h) => h.name === 'local') ? peekStatus('local') : null // first launch: say when no agent is installed
  const behind = overlay?.k === 'settings' // full screen: what it covers takes no focus, keys or clicks
  const sendWarn = agentMissing({ wsRow, bang, sendAgent, missing }, { settings, install })
  // What both composers share; why: a refused Send's reason under it (a missing agent has the banner above).
  const composer = {
    warn: sendWarn,
    slash,
    att,
    quotes,
    input,
    text,
    setText,
    send,
    sendOff: noSend,
    sendTip,
    sending,
    sentPulse,
    why: offline ? sendTip : undefined,
  } // a down host: the banner over the chat
  const composerEl = composerOf(
    {
      client,
      overlay,
      phone,
      perm,
      noted,
      wsRow,
      project,
      cur,
      composing,
      text,
      pending,
      pendingSend,
      att,
      bang,
      pickSel,
      optsKey,
      pickOpts,
      agent,
      defPerm,
      reviewer,
      newPlan,
      draftFor,
      handoff,
      composer,
    },
    {
      setOverlay,
      setPerm,
      setPlan,
      setSel,
      setNoted,
      call,
      setNewOpts,
      chatPlan,
      setHandoff,
      chatSel,
      switchModel,
      busy,
      interrupt,
      histKey,
      queueAct,
      settings,
      mcpLogin,
      openSub: (x) => cur && kids.open(cur.key, { sub: key(cur.host.name, x.id) }),
      openNative: (call) => cur && lab('subagents') && kids.open(cur.key, { parent: cur.key, call }),
    },
  )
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
    dock: { add: (at) => (unfoldSide(), dock.add(at)) },
    setCompose,
    pickWs,
    showChanges,
    review,
    editorItems,
    wsViewOpen,
    viewsOf,
    portsOf: peekPorts,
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
    review,
    exportMd,
  }
  const chatTabMenu = (r: Row) => chatMenu({ remoteBusy }, chatMenuActs, r)
  const sideActions: SideActions = {
    call,
    hostItems,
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
    work: { n: workN, on: working, open: () => setOverlay({ k: 'work' }) },
    report: { on: overlay?.k === 'report' || overlay?.k === 'accounts', open: () => setOverlay({ k: 'report' }) },
    board: {
      on: overlay?.k === 'board' && !overlay.all ? key(overlay.host, overlay.project) : null,
      open: (host, project) => setOverlay({ k: 'board', host, project }),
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
      split: (dir) => panes.split(view, dir),
    },
  )
  const menuAlert = phone && needs.length + otherN + (facLab ? facN.needs : 0) > 0 // what waits behind the phone's menu
  const sideToggle = (
    <IconButton
      icon={phone ? 'menu' : 'panelLeft'}
      className={`side-toggle${leftOpen ? ' on' : ''}${menuAlert ? ' alert' : ''}`}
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
    project,
    chats: chatTabs,
    dragChat,
    cur,
    composing,
    changes,
    wsTabs,
    activeTab,
    lastFile: wsKey ? lastFile.current.get(wsKey) : undefined,
    chatsView: hereChats,
    thePr,
  }
  const barActs: BarActions = {
    setView,
    setRenaming,
    toggleSide,
    pinnedChat,
    checked,
    setDragChat,
    dropChat,
    call,
    pickChat,
    closeTab,
    remove,
    projectSettings,
    newChat,
    menuOn,
    wsMenu,
    chatMenu: chatTabMenu,
  }
  const chatBannersModel: ChatBannersModel = { client, view, wsRow, cur, composing, draftFor, hostDown, lane }
  const chatBannersActs: ChatBannersActions = { restoreWs, restoreChat, showPanel, chatLink }
  const chatBodyModel: ChatBodyModel = {
    view,
    overlay,
    bare,
    wsRow,
    cur,
    composing,
    pending,
    quest,
    hostDown,
    lane,
    waiting,
    curHost,
    noProjects,
    noHosts,
    connecting,
    localSt,
    composerEl,
    pendingSend,
    asides:
      cur
      && asideCards(
        { host: cur.host.name, asides: asidesOf(cur.host, cur.session.id), connected: cur.host.connected },
        { call, open: (k) => kids.open(cur.key, { sub: k }) },
      ),
  }
  const chatBodyActs: ChatBodyActions = {
    call,
    retry,
    showChanges,
    openFile: openWsFile,
    chatLink,
    nextWaiting,
    answer,
    planAct,
    handPlan,
    openEvent,
    forkAt,
    settings,
    addProject,
    newWsIn,
    addHost,
    quote: {
      add: quotes.add,
      reply: (quote, text, at) => quotes.reply({ quote, text, ...(at !== undefined && { at }) }),
      pending: quotes.replies,
      editing: replyEdit && replyEdit.k === draftFor && quotes.replies.includes(replyEdit.c) ? replyEdit : null, // a sent one: none
      edit: (c, text) => (quotes.retext(c, text), setReplyEdit(null)),
      ...(cur && canSubchat(cur.session) && { sub: (q: string) => subAt(cur, undefined, q) }),
    },
    setText,
  }
  const subsHere = cur ? subchatsOf(cur.host, cur.session.id) : []
  const subMenu = () =>
    cur
      ? subchatMenu(
          { host: cur.host, chat: cur.session, subagents: prefs().subagents !== false },
          {
            open: (x) => kids.open(cur.key, { sub: key(cur.host.name, x.id) }),
            create: () => subAt(cur),
            show: (a) => openTool(cur.key, a) || notify(t('sub.notLoaded')),
            cont: (a) => subAt(cur, undefined, subagentBrief(state.events.get(cur.key) ?? [], a)),
          },
        )
      : []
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
    tabs,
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
  const panelView = usePanelView(
    {
      client,
      wsKey,
      wsRow,
      project,
      panel,
      rightOpen,
      tick,
      tl,
      curTicket,
      lane,
      wst,
      wstErr,
      liveBranch,
      prList,
      thePr,
      thePrStack,
      changes,
      prActs: thePrActs,
      panelShown: phone ? [] : panes.shown.flatMap((p) => panelOf(p) ?? []),
    },
    { setOverlay, openFile: openWsFile, confirm, showChanges, fileMenu, menuOn, dots },
  )
  const l = panes.final(dock.live && dock.live.map((n) => `term:${n}`), (k) => panelView?.has(k))
  const mainAreaActs: MainAreaActions = {
    bar: barActs,
    banners: chatBannersActs,
    body: chatBodyActs,
    tabs: changesAndTermsActs,
    panes,
  }
  const paneMenu = paneMenuOf({ l, phone, bar: barModel, dock }, mainAreaActs) // a dock terminal's, a panel tab's
  const mainAreaModel: MainAreaModel = {
    client,
    l,
    phone,
    bar: barModel,
    banners: chatBannersModel,
    body: chatBodyModel,
    tabs: changesAndTermsModel,
    sub: !composing && subButton(subsHere, subMenu),
    dock,
    away: panes.away,
    dragged: panes.dragged,
    panel: panelView,
    child: (p) => {
      const c = childOf(p)
      return (
        c && (
          <ChildPane
            c={c}
            place={p}
            d={childDeps}
          />
        )
      )
    },
  }
  const sidePaneModel: SidePaneModel = {
    client,
    rightOpen,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    dock,
    defScript,
    behind,
    away: panes.away,
    panelView,
    awayPanel: panes.awayPanel,
  }
  const sidePaneActs: SidePaneActions = {
    setPanel,
    closeSide: drawers.close,
    cmd,
    menuOn,
    termMenu: (x) => paneMenu(`term:${x.n}`),
    panelMenu: (x) => paneMenu(panelPane(x)),
    dragPane: panes.drag,
  }
  const footerModel: FooterModel = { curHost, behind, update, card: hostOpen }
  const footerActs: FooterActions = {
    setCard: setHostOpen,
    cmd,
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
    fillTicket,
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
  const keysModel: KeysModel = {
    view,
    onChanges,
    overlay,
    compose,
    input,
    cur,
    composing,
    text,
    pending,
    held,
    hostDown,
    thePlan,
    wsOrder,
    cmds,
  }
  const keysActs: KeysActions = {
    setOverlay,
    setCompose,
    call,
    retry,
    toChat,
    pickWs,
    pickChat,
    pickSlot,
    nextWaiting,
    approve,
    askAlways,
    planAct,
    cmd,
  }
  useKeys(keysModel, keysActs, !kids.focus)
  // A chat's children on screen (panes/sub.tsx): each its own chat state and keys, the open chat's context lent.
  const childDeps: ChildDeps = {
    chat: { client, setView, overlay, call, wsKey, wsRow, project },
    acts: {
      ...workspace,
      setNoted,
      call,
      copyChat: (...a) => client.copyChat(...a),
      setOverlay,
      pickChat,
      remoteBusy,
      setRemoteBusy,
      form: chatState, // the new-chat form is the open chat's composer
      createWs,
      pickWs,
      setCompose,
    },
    view: { body: chatBodyModel, client, overlay, phone, noted, wsRow, project },
    viewActs: { body: chatBodyActs, setOverlay, setNoted, call, settings, install, mcpLogin },
    openEvent,
    replyEdit,
    endEdit: () => setReplyEdit(null),
    keys: { model: keysModel, acts: keysActs },
    drafts: childDrafts,
    behind,
    focus: kids.focus,
    setFocus: kids.setFocus,
    typeIn: kids.typeIn,
    call,
    setOverlay,
    pin: pinChat,
    detach: (c) => (kids.close(), panes.detach(childPane(c))),
    close: kids.close,
  }
  const page =
    working
    || overlay?.k === 'report'
    || overlay?.k === 'accounts'
    || overlay?.k === 'factory'
    || (overlay?.k === 'board' && lab('board')) // a page in place of the chat; the sidebar's cursor is on its row
  return (
    <ChipGo.Provider value={goChip}>
      <div
        className={`app${page ? ' on-work' : ''}${phone ? ` phone${drawers.scrim ? ' l-open' : ''}${rightOpen && wsRow ? ' pane-side' : ''}` : tablet ? ` tablet${drawers.scrim ? ' l-open' : ''}` : leftOpen ? '' : ' left-off'}`}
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
          className="main"
          inert={behind}
          onFocusCapture={() => kids.setFocus(null)}
          onPointerDownCapture={() => kids.setFocus(null)}
        >
          {mainArea(mainAreaModel, mainAreaActs)}
        </main>

        {chatOn && !composing && kids.slot && (
          <ChildPane
            key={childPane(kids.slot)}
            c={kids.slot}
            place={SLOT}
            d={childDeps}
          />
        )}

        {sidePane(sidePaneModel, sidePaneActs)}

        {boards(boardsModel, boardsActs)}

        {statusBar(footerModel, footerActs)}
        {dialogs(dialogsModel, dialogsActs)}
        {toasts()}
        {updateToast({ update, current: hostBrowsing().version }, { selfUpdate })}
      </div>
    </ChipGo.Provider>
  )
}

startApp(App)
