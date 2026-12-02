/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list below is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'

import { inWorkspace } from '../client/file-links.ts'
import { followOps } from '../client/installs.ts'
import { useLastOpen } from '../client/last.ts'
import type { LineRange } from '../client/line-threads.ts'
import { bindForwards } from '../client/port-forwards.ts'
import { defaultPick } from '../client/prs.ts'
import type { Chip } from '../client/quotes.ts'
import {
  peekPorts,
  peekStatus,
  useHostReads,
  useListReads,
  usePorts,
  useScriptPorts,
  useTerms,
} from '../client/scope.ts'
import { currentHost } from '../client/sidebar.ts'
import {
  connect,
  flushSeen,
  key,
  loadPrs,
  marksOf,
  notify,
  notifyAct,
  rows,
  select,
  state,
  subagentBrief,
  subchatsOf,
  asidesOf,
  wsLabel,
  type Key,
  msg,
} from '../client/store.ts'
import { setTicketRepos } from '../client/ticket-links.ts'
import { planOf } from '../client/tools.ts'
import type { HostState } from '../client/types.ts'
import { due } from '../client/update-offer.ts'
import { useListsPoll } from '../client/use-lists-poll.ts'
import { lastLine } from '../client/views.ts'
import { createWsClient } from '../client/ws.ts'
import { t, tn } from '../i18n/index.ts'
import {
  canSubchat,
  type AgentKind,
  type PermissionMode,
  type Project,
  type ProjectId,
  type WorkspaceId,
  type ProjectLayout,
  type SessionEvent,
  type SessionId,
  type TrustMode,
} from '../protocol.ts'
import { chatActs } from './acts/chat.ts'
import { linkActs } from './acts/links.ts'
import { prActs } from './acts/pr.ts'
import { tabActs, type TermTab } from './acts/tabs.ts'
import { toolActs } from './acts/tools.ts'
import { workspaceActs } from './acts/workspace.ts'
import { openTool } from './chat.tsx'
import type { TextBox } from './chip-text.tsx'
import type { Focus } from './diff.tsx'
import { scriptDone, useDock, useScripts } from './dock.tsx'
import type { Enqueue, FactoryCounts, FactoryView } from './factory.tsx'
import type { TabFile } from './file-view.tsx'
import { useChat } from './hooks/use-chat.ts'
import { draftId, useDraftThreads } from './hooks/use-draft-threads.ts'
import { onResize, useDrawers } from './hooks/use-drawers.ts'
import { useHostSync } from './hooks/use-host-sync.ts'
import { type KeysActions, type KeysModel, useAppKeys } from './hooks/use-keys.ts'
import { useLinkAsks } from './hooks/use-link-asks.ts'
import { usePrThreads } from './hooks/use-pr-threads.ts'
import { useSidebar } from './hooks/use-sidebar.ts'
import { COLD, useSlice } from './hooks/use-slice.ts'
import { useSub } from './hooks/use-sub.ts'
import { useWatch } from './hooks/use-watch.ts'
import { useWorkspaceGit } from './hooks/use-workspace-git.ts'
import { useWorkspace } from './hooks/use-workspace.ts'
import { chatMenu, type ChatMenuActions } from './items/chat.tsx'
import { commandItems } from './items/commands.tsx'
import { fileMenus } from './items/files.tsx'
import { hostActs as hostActsOf, switcherItems } from './items/host.tsx'
import { canAddWs } from './items/palette.tsx'
import { addable, sidebarMenus, type SidebarMenuDeps } from './items/sidebar.tsx'
import { subchatMenu } from './items/subchats.tsx'
import { imeKey } from './keys.ts'
import { links } from './markdown.tsx'
import {
  boards,
  dialogs,
  type BoardsActions,
  type BoardsModel,
  type DialogsActions,
  type DialogsModel,
} from './menus/overlays.tsx'
import { type Client, homes, type Overlay, type PlanPick, type Row, type SignInAsk } from './modals.tsx'
import { hostBrowsing, lab, offHosts, type Slot, syncLoadout } from './models.tsx'
import { ok } from './notices.ts'
import { remoteBoot, stillPairs } from './pair.tsx'
import type { PanelTab } from './panel.tsx'
import { asideCards } from './panes/aside.tsx'
import { type BarActions, type BarModel, mainBar } from './panes/bar.tsx'
import {
  chatBanners,
  chatBody,
  changesAndTerms,
  type ChatBannersActions,
  type ChatBannersModel,
  type ChatBodyActions,
  type ChatBodyModel,
  type ChangesAndTermsActions,
  type ChangesAndTermsModel,
} from './panes/chat.tsx'
import { agentMissing, composerOf } from './panes/composer.tsx'
import { type FooterActions, type FooterModel, statusBar, toasts, updateToast } from './panes/footer.tsx'
import { type SidePaneActions, type SidePaneModel, sidePane } from './panes/side.tsx'
import { subButton, subChat, subPane } from './panes/sub.tsx'
import { focusComposer, phoneDoc, useDevice } from './phone.tsx'
import { lastPref, prefs, setPrefs, type Prefs } from './prefs.ts'
import { ChipGo } from './quote.tsx'
import type { QuoteActs } from './sel-pop.tsx'
import { pushLang } from './settings-app.tsx'
import type { SettingsTab } from './settings.tsx'
import { startShared } from './shared.ts'
import { type SideActions, Sidebar } from './side.tsx'
import { endpoint, invoke, isRemote, tauri } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import type { Anchor, MenuItems } from './ui/menu.tsx'
import { Boundary, IconButton } from './ui/ui.tsx'

// The macOS desktop app draws in its title bar (tauri.conf.json titleBarStyle Overlay; Linux keeps native decorations):
// style.css makes room for the window buttons. Full screen hides them: the shell calls ddFull (main.rs on_window_event),
// as the window's size cannot tell full screen from a window that fills a screen with no menu bar.
if (tauri && /Mac/.test(navigator.userAgent)) {
  const el = document.documentElement
  el.setAttribute('data-tauri', '')
  ;(globalThis as { ddFull?: (full: boolean) => void }).ddFull = (full) => el.toggleAttribute('data-tauri', !full)
}

// Desktop notification for live approval requests / turn ends / errors the user isn't looking at, as
// enabled in app prefs (no-op in a browser).
type Attention = 'approval_request' | 'question' | 'turn_end' | 'error' | 'message'
// message: another chat's waits for the user's Deliver, as an approval does
const NOTIFY: Record<Attention, Exclude<keyof Prefs['notify'], 'script' | 'board'>> = {
  approval_request: 'approval',
  question: 'approval',
  turn_end: 'turn',
  error: 'error',
  message: 'approval',
}
let clicked: Key | null = null // the chat of a clicked notification, until App opens it
const notifyBody = (row: Row, e: Extract<SessionEvent, { type: Attention }>) =>
  e.type === 'turn_end'
    ? [t('notify.turn'), row.session.said].filter(Boolean).join('\n')
    : e.type === 'approval_request'
      ? t('notify.approval', { tool: e.tool })
      : e.type === 'question'
        ? t('notify.question')
        : e.type === 'message'
          ? t('notify.message', { from: e.fromTitle })
          : t('notify.error', { message: e.message.split('\n')[0]! })
function onAttention(row: Row, e: Extract<SessionEvent, { type: Attention }>) {
  if (!prefs().notify[NOTIFY[e.type]]) return
  const s = row.session,
    where = [wsLabel(s.workspace), row.host.name !== 'local' && row.host.name].filter(Boolean).join(' · ')
  // key: the chat a click opens, also after an app restart (desktop notes.rs, App's ddNotify)
  invoke('notify', { title: `${s.title.trim() || s.id} · ${where}`, body: notifyBody(row, e), key: row.key })
}

// A run script ending (dock.tsx scriptDone) while the window is in the background: its title where known (the selected
// workspace's scripts), else its name.
function onScriptExit(u: Parameters<typeof scriptDone>[0] & { host: string; workspace: string }, title: string) {
  const body = scriptDone(u, title)
  if (!body || document.hasFocus()) return
  const w = state.hosts.find((h) => h.name === u.host)?.workspaces.find((x) => x.id === u.workspace)
  invoke('notify', { title: `${w ? wsLabel(w) : u.workspace} · ${u.host}`, body })
}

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

function App({ client }: { client: Client }) {
  // the tree's renders read the store and peek the hosts' answers and the lists: they re-render with App
  useSlice(COLD)
  useHostReads()
  useListReads()
  const [view, setView] = useState<string>('chat') // chat | t<id> (a tab's)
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
  // At or below NARROW px the right column folds by itself (prefs untouched), so the chat keeps its room; the toggle, ⌘D,
  // ⌘J, a panel tab or a dock tab opened shows it again until the width crosses back.
  const narrow = useSyncExternalStore(onResize, () => innerWidth <= NARROW)
  const [unfold, setUnfold] = useState(false)
  useEffect(() => setUnfold(false), [narrow])
  const folded = narrow && !unfold
  // A phone (phone.tsx): the chat is primary, the sidebar slides over as a left drawer and the right column opens as a
  // full-screen pane. A tablet: the columns, as drawers (useDrawers).
  const device = useDevice(),
    phone = device === 'phone',
    tablet = device === 'tablet'
  useLayoutEffect(() => phoneDoc(device), [device]) // before the first paint: no desktop flash on a phone
  const drawers = useDrawers(device, overlay)
  const leftOpen = drawers.leftOpen // the sidebar (⌘B)
  const rightOpen = tablet || phone ? drawers.right : !folded && prefs().sideOpen // the right column shows (dock.tsx Side)
  const toggleSide =
    tablet || phone
      ? drawers.toggleRight
      : () => (narrow ? (setUnfold(!rightOpen), setPrefs({ sideOpen: true })) : setPrefs({ sideOpen: !rightOpen }))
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
  const attention = state.hosts.reduce((n, h) => n + marksOf(h.name, h.sessions).waiting, 0)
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
  const [, bump] = useState(0)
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

  const call: Client['call'] = (h, m, p) => client.call(h, m, p)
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
  const activeTab = wsTabs.find((x) => view === `t${x.id}`)
  const onChanges = !!activeTab?.changes
  // The shown tab is not here (its workspace or chat is gone, or another is picked): the chat.
  useEffect(() => void (view !== 'chat' && !activeTab && setView((v) => (v === view ? 'chat' : v))), [view, activeTab])
  const sub = useSub(cur)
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
    attach: !sub.focus && (view === 'chat' || onChanges), // the composer is under All changes too
  })
  const none = () => {}
  // The subchat panel's chat, as the open chat's: its composer, what waits in it, its send.
  const subState = useChat({
    input: sub.input,
    client,
    setView,
    overlay,
    compose: false,
    setCompose: none,
    setPerm: none,
    plan: '',
    setPlan: none,
    sel: null,
    setSel: none,
    call,
    wsKey,
    wsRow: sub.row && wsRow,
    project,
    cur: sub.row,
    attach: sub.focus,
  })
  const {
    composing,
    draftFor,
    text,
    setText,
    sending,
    pendingSend,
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
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === 'scriptExit') {
        const mine = key(u.host, u.workspace) === wsRef.current,
          s = mine ? scriptsRef.current.find((x) => x.name === u.name) : undefined
        onScriptExit(u, s?.title ?? u.name)
        return void (mine && setTick((n) => n + 1))
      }
      if (u.type !== 'event') return
      const k = key(u.host, u.event.session)
      if (u.event.type === 'turn_start') return setNoted((x) => (x === k ? null : x)) // the turn that runs the new model
      if (
        u.event.type !== 'approval_request'
        && u.event.type !== 'question'
        && u.event.type !== 'turn_end'
        && u.event.type !== 'error'
        && u.event.type !== 'message'
      )
        return
      const row = rows().find((r) => r.key === k)
      if (u.event.type === 'turn_end' && row && key(u.host, row.session.workspace.id) === wsRef.current)
        setTick((n) => n + 1)
      if (row && (k !== state.selected || !document.hasFocus())) onAttention(row, u.event)
    })
    return () => void off()
  }, [])
  // tick also moves on a script exit here, after run/stop, and as the project's trust changes (its file's scripts appear or go)
  useEffect(() => setTick((n) => n + 1), [project?.trustColor, project?.trustMode])
  const wsHost = wsRow?.host.connected ? wsRow.host.name : null
  const scripts = useScripts(
    client,
    wsHost && wsRow ? { host: wsHost, id: wsRow.ws.id, running: wsRow.ws.running } : null,
    tick,
  )
  const scriptsRef = useRef(scripts)
  scriptsRef.current = scripts
  // An older hostd sends no home: paths stay absolute (listing ~ to learn it would look into macOS-protected folders).
  const wsHome = wsRow?.host.connected ? wsRow.host.home : undefined
  useEffect(() => {
    if (wsHost && wsHome && homes.get(wsHost) !== wsHome) (homes.set(wsHost, wsHome), bump((n) => n + 1))
  }, [wsHost, wsHome])
  // PRs and tickets of every connected project (client/use-lists-poll.ts), each 60 s while the window has focus; picking a
  // workspace reads its PRs at once (hostd caches 60 s); the panel's refresh skips that cache.
  useListsPoll(client, client.tickets.list, true, () => document.hasFocus())
  useEffect(() => void (wsHost && project?.git && loadPrs(client, wsHost, project.id)), [wsKey])
  // The trackers' repo map, for the ticket keys that link (ticket-links.ts); the Work board sets it again as it reads it.
  useEffect(
    () =>
      void client.tickets.config().then(
        (v) => setTicketRepos(v.repos),
        () => {},
      ),
    [],
  )
  const git = useWorkspaceGit({
    client,
    onChanges,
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
  // A line comment: a chip in the chat's draft (a new chat's when composing), after what is typed there; its card stays
  // on its lines until it goes (file: the file view's, else the diff's).
  const comment = (path: string, range: LineRange, text: string, file?: true) => {
    quotes.comment({ path, range, text, ...(file && { file }) })
    ok(t('diff.commentAdded'))
  }
  const drafts = useDraftThreads(quotes, draftFor, t('thread.you'))
  // A comment chip's click: its diff or file, scrolled to its card, the card open to edit (n: each click's own).
  const [focus, setFocus] = useState<Focus>(null)
  // A reply chip's click: the chat, its mark, the field over it to edit (the open chat's composer only).
  // k: the composer the chip is in, the chat's or the subchat's; a chat switch drops it.
  const [replyEdit, setReplyEdit] = useState<(NonNullable<QuoteActs['editing']> & { k: string }) | null>(null)
  useEffect(() => setReplyEdit(null), [draftFor])
  const goChip = (c: Chip) => {
    if (c.kind === 'reply') {
      const k = quotes.replies.includes(c)
        ? draftFor
        : subState.quotes.replies.includes(c)
          ? subState.draftFor
          : undefined
      if (k === draftFor) setView('chat')
      return void (k && setReplyEdit((e) => ({ c, n: (e?.n ?? 0) + 1, k })))
    }
    if (c.kind !== 'comment') return
    if (c.file) openWsFile({ path: c.path, art: undefined }, true) // as a file: an artifact's tab shows no drafts
    else showChanges(c.path)
    setFocus((f) => ({ id: draftId(draftFor ?? '', c), n: (f?.n ?? 0) + 1 }))
  }

  // Other chats waiting for an approval; nextWaiting opens the next one after this chat.
  const waiting = rows().filter((r) => r.key !== cur?.key && r.session.status === 'needs-approval')
  // A plan's answer takes the composer's text with it; a hand-off opens the chat it starts.
  const thePlan = planOf(pending)

  const { asks, setAsks } = useLinkAsks({ client, view, overlay, input, composing })
  useScriptPorts(notifyAct, (url, host) => links.host(url, host)) // a script began to listen
  useEffect(() => bindForwards((id) => client.unforwardPort(id)), []) // a workspace port's forward, once it stops
  // the selected workspace's listening ports (the dock's Ports tab, its host's workspace menus), read while one is
  // selected; none on a paired device, where localhost is its own
  const ports = usePorts(wsRow?.host.name, wsRow?.ws.id, !isRemote)
  const settings: OpenSettings = (tab = 'general', extra = {}) =>
    setOverlay({ k: 'settings', tab, host: extra.host ?? wsRow?.host.name, ...extra })
  const facProject = (host: string, id: ProjectId) => settings('project', { host, project: key(host, id) })
  const projectSettings = (host: string, p: Project) => facProject(host, p.id)
  const facSetUp = (host: string, id?: string) => settings('factory', { host, ...(id && { project: key(host, id) }) })
  // The Factory in a view; settings: the host's Factory page, on the first set-up project if one is.
  const openFactory: OpenFactory = (fv, pre, item) =>
    fv === 'settings'
      ? facN.first
        ? facSetUp(facN.first.host, facN.first.id)
        : settings('factory')
      : setOverlay({ k: 'factory', fv, pre, ...(item && { item }) })
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  // Views (the "views" lab): a workspace's from its menu and the palette; their builds' ends as toasts. Not on a
  // paired device: a view is a port forwarded to the Mac (url.forward).
  const viewsOn = lab('views') && !isRemote
  const viewFailed = (host: string, name: string, key: string, log: string) =>
    notifyAct(t('view.toastFailed', { name, key, line: lastLine(log) }), 'error', t('view.log'), () =>
      setOverlay({ k: 'viewLog', title: t('view.logTitle', { name, key }), log }),
    )
  const errText = (e: unknown, name: string) => msg(e).replace(`${name} failed: `, '')
  const viewsOf = (h: HostState, projectId: string) =>
    viewsOn ? (h.projects.find((p) => p.id === projectId)?.views ?? []) : []
  useWatch({ client, overlay, setOverlay, setFacN, call, connected, facLab, viewsOn, viewFailed })
  const dock = useDock(
    client,
    wsRow ? { host: wsRow.host.name, id: wsRow.ws.id, dir: wsRow.ws.dir } : null,
    () => setTick((n) => n + 1),
    () => setSeen((n) => n + 1),
    ports.length,
    useTerms(wsRow?.host.name, wsRow?.ws.id, !isRemote),
    (name, end) => setOverlay({ k: 'confirm', text: t('term.endAsk', { name }), label: t('term.end'), act: end }),
  )
  const shown = useRef(false)
  useEffect(() => void (shown.current ? setUnfold(true) : (shown.current = true)), [panel, dock.tab])
  // the right column shown though a narrow window folded it; a phone or tablet's: its right pane/drawer opened
  const unfoldSide = () => (tablet || phone ? drawers.showRight() : setUnfold(true))
  const showRun = () => (unfoldSide(), dock.show('run'))
  // a panel tab asked for from outside the column (sidebar badges, All changes) shows the column too
  const showPanel = (x: PanelTab) => (setPanel(x), unfoldSide(), setPrefs({ sideOpen: true }))
  const defScript = scripts.find((s) => s.default) ?? scripts[0]

  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const curH = currentHost(state.hosts, wsRow?.host.name, prefs().host),
    curHost = curH?.name ?? 'local'
  // No host on: Settings, whose Hosts list turns one on.
  // A path given (the palette's, a folder asked for) opens the Folder tab at it; else the tab used last.
  const addProject: AddProject = (host = curH?.name, q) =>
    host
      ? setOverlay({ k: 'project', host, q: q ?? '~/', mode: q ? 'folder' : (prefs().addMode ?? 'folder') })
      : settings()
  const addHost = () => setOverlay({ k: 'host' })

  const { openEditor, wsViewRun, wsViewOpen } = linkActs({ client, call, viewFailed, errText })
  const { openTab, closeTab, openView, openFile, pinTab, openPr, openChanges, native, openEvent, patchTab } = tabActs({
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
    setCtx,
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
  })
  // The subchat's own acts: its send, approvals, history and forks (Return to chat).
  const subActs = chatActs({
    ...workspace,
    ...subState,
    cur: sub.row,
    wsRow: sub.row && wsRow,
    setNoted,
    call,
    copyChat: (...a) => client.copyChat(...a),
    setOverlay,
    pickChat,
    setSel: none,
    thePlan: planOf(subState.pending),
    remoteBusy,
    setRemoteBusy,
    hist: sub.hist,
    input: sub.input,
    perm: '',
    plan: '',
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
  // the palette's: the current host's card, at its chip
  const hostCard = () => {
    const b = document.querySelector(`.statusbar [data-host="${CSS.escape(curHost)}"]`)
    if (b) setHostOpen({ host: curHost, at: b.getBoundingClientRect() })
  }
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
  const setTrust = (h: string, p: Project, mode: TrustMode) => call(h, 'project.setTrust', { project: p.id, mode })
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
      chatSel,
      switchModel,
      busy,
      interrupt,
      histKey,
      queueAct,
      settings,
      mcpLogin,
    },
  )
  const { editorItems, fileMenu } = fileMenus({ ...workspace, ...git, openEditor })
  const { groupMenu, userGroupMenu, wsMenu, chatRowMenu, archivedChatMenu } = sidebarMenus({
    ...workspace,
    setOverlay,
    openEditor,
    projectSettings,
    newWsIn,
    setTrust,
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
    dock,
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
    pinChat,
    remove,
    archiveChat,
    restoreChat,
    prFor,
  })
  const chatMenuActs: ChatMenuActions = {
    setRenaming,
    pinnedChat,
    pinChat,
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
    pinChat,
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
      dock,
      defScript,
      here,
      hereChats,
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
        { call, open: (k) => sub.open(cur.key, k) },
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
  const subBody =
    sub.row
    && subChat(
      {
        row: sub.row,
        input: sub.input,
        state: subState,
        replyEdit:
          replyEdit && replyEdit.k === subState.draftFor && subState.quotes.replies.includes(replyEdit.c)
            ? replyEdit
            : null,
        body: chatBodyModel,
        client,
        overlay,
        phone,
        noted,
        wsRow,
        project,
      },
      {
        acts: subActs,
        body: chatBodyActs,
        openEvent: (seq) => openEvent(seq, sub.row),
        endEdit: () => setReplyEdit(null),
        setOverlay,
        setNoted,
        call,
        settings,
        install,
        mcpLogin,
      },
    )
  const subsHere = cur ? subchatsOf(cur.host, cur.session.id) : []
  const subMenu = () =>
    cur
      ? subchatMenu(
          { host: cur.host, chat: cur.session, subagents: prefs().subagents !== false },
          {
            open: (x) => sub.open(cur.key, key(cur.host.name, x.id)),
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
  const changesAndTermsModel: ChangesAndTermsModel = {
    client,
    tabs,
    phone,
    wsKey,
    wsRow,
    changes,
    activeTab,
    composerEl,
    tick,
    prActs: thePrActs,
    drafts,
    prThreads,
    focus,
  }
  // An artifact's comment (artifacts.html step 4) goes to the chat that published it, else the open chat of its
  // workspace; Add to chat only when that chat is the open one.
  const artComment = (a: { session?: SessionId }): (QuoteActs & { session: SessionId }) | undefined => {
    if (!wsRow) return
    const host = wsRow.host.name
    const to = a.session ?? (cur?.session.workspace.id === wsRow.ws.id ? cur.session.id : undefined)
    if (!to || !wsRow.host.sessions.some((s) => s.id === to)) return
    const open = cur?.host.name === host && cur.session.id === to
    return {
      session: to,
      ...(open && { add: quotes.add }),
      reply: (quote, text) => (quotes.reply({ quote, text }, key(host, to)), open || ok(t('chat.replyAdded'))),
    }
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
  const sidePaneModel: SidePaneModel = {
    client,
    panel,
    rightOpen,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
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
    dock,
    defScript,
    behind,
    prActs: thePrActs,
  }
  const sidePaneActs: SidePaneActions = {
    setOverlay,
    setPanel,
    openFile: openWsFile,
    closeSide: drawers.close,
    confirm,
    showChanges,
    fileMenu,
    cmd,
    menuOn,
    dots,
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
  // The panel focused: y, n and a answer what waits in the subchat.
  const subKeys = sub.focus && sub.row
  useAppKeys(
    subKeys
      ? {
          ...keysModel,
          input: sub.input,
          cur: sub.row,
          text: subState.text,
          pending: subState.pending,
          held: subState.held,
          hostDown: subState.hostDown,
          thePlan: planOf(subState.pending),
        }
      : keysModel,
    subKeys
      ? {
          ...keysActs,
          retry: subState.retry,
          approve: subActs.approve,
          askAlways: subActs.askAlways,
          planAct: subActs.planAct,
        }
      : keysActs,
  )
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
          onFocusCapture={() => sub.setFocus(false)}
          onPointerDownCapture={() => sub.setFocus(false)}
        >
          {mainBar(barModel, barActs)}
          {chatBanners(chatBannersModel, chatBannersActs)}
          {view === 'chat' && !composing && subButton(subsHere, subMenu)}
          {chatBody(chatBodyModel, chatBodyActs)}
          {changesAndTerms(changesAndTermsModel, changesAndTermsActs)}
        </main>

        {view === 'chat'
          && !composing
          && sub.row
          && cur
          && subPane(
            { sub: sub.row, parent: cur.session, body: subBody, behind },
            { close: sub.close, focus: sub.setFocus, call, setOverlay },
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

const NARROW = 1024

const root = createRoot(document.getElementById('root')!)
const boot = (client: ReturnType<typeof createWsClient>) => {
  client.ready.catch(() => client.reconnect()) // serve not up yet: keep retrying
  void startShared(client).then((seen) => connect(client, seen)) // the seen seqs from serve's state.db
  addEventListener('pagehide', flushSeen) // also fires on close and reload
  // Hidden, the window keeps its events (approval notifications; tauri.conf.json throttles, never suspends) but no
  // spinner or pulse runs.
  const hidden = () => document.documentElement.toggleAttribute('data-hidden', document.hidden)
  document.addEventListener('visibilitychange', hidden)
  // The desktop's WKWebView hands an Esc the page left alone to the window, whose cancelOperation leaves native full
  // screen. So the page takes every Esc, after its own handlers: a bubble listener added while the event is in its
  // capture phase runs after every other (settings and the factory skip a prevented Esc). An IME's Esc and a search
  // field's clear keep theirs. A propagation stopped before it leaves it for the next key, which only removes it.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || imeKey(e)) return
      const last = (x: KeyboardEvent) => {
        window.removeEventListener('keydown', last)
        const search = e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value
        if (x === e && !search) e.preventDefault()
      }
      window.addEventListener('keydown', last)
    },
    true,
  )
  syncLoadout(client)
  root.render(
    <Boundary>
      <App client={client} />
    </Boundary>,
  )
}
// Served by serve --remote over the tailnet (https; the desktop's webview and dev pages are not): a paired device's
// socket on this origin, else the pairing screen (pair.tsx).
// The pairing screen keeps the phone's page state as App does (phoneDoc: the keyboard leaves its button in sight).
function PhonePage({ children }: { children: React.ReactNode }) {
  const device = useDevice()
  useLayoutEffect(() => phoneDoc(device), [device])
  return children
}
const remote = (revoked = false) =>
  void remoteBoot(
    (el) => root.render(<PhonePage>{el}</PhonePage>),
    (token) => {
      // the push phrase's language told again on every connect: one picked while the socket was down, or a browser's
      // own under "auto", reaches serve once it is back
      const c = createWsClient(`wss://${location.host}/ws`, {
        token,
        revoked: () => remote(true),
        paired: () => stillPairs(token),
        up: () => void pushLang(c.push).catch(() => {}),
      })
      boot(c)
    },
    revoked,
  )
if (isRemote) remote()
else
  endpoint().then(
    ({ port, token }) => boot(createWsClient(`ws://127.0.0.1:${port}/?token=${token}`)),
    (e) => root.render(<div className="pad err">{t('err.serve', { err: msg(e) })}</div>),
  )
