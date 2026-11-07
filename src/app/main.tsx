/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list below is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'

import type { ChangedFile } from '../client/changes.ts'
import { installable, installCmd, installDone, updateCmd, type Installable } from '../client/install.ts'
import type { Op } from '../client/journal.ts'
import { labsTyped } from '../client/labs.ts'
import { factoryCounts } from '../client/lane.ts'
import { reopen, useLastOpen } from '../client/last.ts'
import { loginArgv, loginAuth, loginName, LOGINS, nativeCmd, type LoginKind } from '../client/native.ts'
import { diffBases, prOf, stackOf } from '../client/prs.ts'
import {
  addToHost,
  currentHost,
  everywhere,
  groups,
  groupWss,
  inProjOrder,
  landing,
  liveKey,
  needsYou,
  prune,
  placeOf,
  urgentChat,
  waitingOf,
  type Group,
  type Place,
  type UserGroup,
} from '../client/sidebar.ts'
import { openTodos, pagerCmd } from '../client/steps.ts'
import {
  ago,
  byActivity,
  canInterrupt,
  chatMark,
  checkOf,
  checkTitle,
  withChecks,
  connect,
  dismiss,
  find,
  flushSeen,
  getVersion,
  hitPath,
  isUnread,
  key,
  lastActive,
  loadPrs,
  loadTickets,
  loadUpdates,
  MARKS,
  marksOf,
  notify,
  noticeActs,
  notifyAct,
  pendingApproval,
  pendingQuestion,
  recall,
  rows,
  select,
  selectedRow,
  state,
  subscribe,
  wsLabel,
  waitingAfter,
  type Key,
} from '../client/store.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../client/ticket-lane.ts'
import { answerPlan, type PlanAct, planOf } from '../client/tools.ts'
import type { HostState } from '../client/types.ts'
import { buildingIn, feed, lastLine, onViewEnd, track } from '../client/views.ts'
import { workCards } from '../client/work.ts'
import { createWsClient } from '../client/ws.ts'
import { t, tn } from '../i18n/index.ts'
import {
  AGENTS,
  PLAN_AGENTS,
  type AgentKind,
  type ApprovalDecision,
  type PermissionMode,
  type Project,
  type PullRequest,
  type Result,
  type ScriptState,
  type Session,
  type SessionEvent,
  type ToolStatus,
  type TrustMode,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import { decomposeDraft, keyOf as ticketKey, type Ticket } from '../tickets-shared.ts'
import { ContextChip, RunningStrip } from './agents.tsx'
import { useAttachments } from './attach.tsx'
import { commentBlock, type Confirm, fileItems, type LineRange, useChanges } from './changes.tsx'
import {
  ApprovalStrip,
  Chat,
  QuestionCard,
  Deliver,
  type ForkAt,
  HostDown,
  OpenEvent,
  retryOf,
  ReviewAct,
  TodoStrip,
} from './chat.tsx'
import { Composer } from './composer.tsx'
import { scriptDone, Side, useDock, useScripts } from './dock.tsx'
import { putDraft, useDrafts } from './drafts.ts'
import { type Enqueue, Factory, type FactoryCounts, type FactoryView } from './factory.tsx'
import { approvalKey, imeKey, isMod, kbd, keyOf, MAC, SHIFT } from './keys.ts'
import { laneFeed, LanePin, LaneSide, useLane } from './lane.tsx'
import { LinkHost, links } from './markdown.tsx'
import {
  AddHost,
  AddProject,
  boardDialogEsc,
  type Client,
  defaultPerm,
  HandoffModal,
  homes,
  ImportModal,
  Keymap,
  Labs,
  linkVia,
  MoveModal,
  NewWorkspace,
  Notices,
  OpenAsk,
  type Overlay,
  ViewLog,
  parent,
  PermChip,
  planKey,
  type PlanPick,
  type Row,
  run,
  sshReason,
  tilde,
  useHostSettings,
  usePlanDefault,
  type WsParams,
} from './modals.tsx'
import {
  canSeed,
  fastOf,
  lab,
  loadout,
  loadStatus,
  midTurn,
  ModelMenu,
  needsSeed,
  nextEffort,
  openLinks,
  peek,
  peekStatus,
  seedLoadout,
  setLoadout,
  type Slot,
  switchBy,
  syncLoadout,
  useAvailability,
} from './models.tsx'
import { notices, shown as shownNotices } from './notices.ts'
import { remoteBoot, stillPairs } from './pair.tsx'
import { Panel, type PanelTab } from './panel.tsx'
import { type PhoneTab, phoneDoc, PhoneTabs, usePhone } from './phone.tsx'
import { Report } from './report.tsx'
import {
  lastPref,
  prefs,
  pushLang,
  setPrefs,
  Settings,
  type Prefs,
  type SettingsTab,
  TrustIcon,
  useLoad,
} from './settings.tsx'
import { dismissLost, lostOf, shelf, shelfOp, startShared } from './shared.ts'
import { hostSt, MarkGlyph, Rename, type SideActions, Sidebar, WsPeek } from './side.tsx'
import { useSlash } from './slash.tsx'
import { copy, endpoint, invoke, isRemote, tauri } from './tauri.ts'
import { Term } from './term.tsx'
import { Icon } from './ui/icons.tsx'
import { type Anchor, Menu, MenuButton, type MenuItems, PickList, type PickItem } from './ui/menu.tsx'
import { Boundary, ConfirmDialog, Dialog, Empty, IconButton, Tab, Tabs } from './ui/ui.tsx'
import { ViewPane, viewKey } from './view.tsx'
import { Work } from './work.tsx'

// The desktop app draws in its title bar (tauri.conf.json titleBarStyle Overlay): style.css makes room for the window buttons
if (tauri) {
  // full screen hides the window buttons, and their room goes: the window covers the whole screen only then
  const room = () =>
    document.documentElement.toggleAttribute(
      'data-tauri',
      !(innerWidth >= screen.width && innerHeight >= screen.height),
    )
  room()
  addEventListener('resize', room)
}

// Desktop notification for live approval requests / turn ends / errors the user isn't looking at, as
// enabled in app prefs (no-op in a browser).
type Attention = 'approval_request' | 'question' | 'turn_end' | 'error' | 'message'
// message: another chat's waits for the user's Deliver, as an approval does
const NOTIFY: Record<Attention, Exclude<keyof Prefs['notify'], 'script'>> = {
  approval_request: 'approval',
  question: 'approval',
  turn_end: 'turn',
  error: 'error',
  message: 'approval',
}
function onAttention(row: Row, kind: Attention) {
  const pref = NOTIFY[kind]
  if (!prefs().notify[pref]) return
  const body = t(`notify.${pref}`)
  invoke('notify', { title: `${row.session.id} · ${row.host.name}`, body })
}

// A run script ending (dock.tsx scriptDone) while the window is in the background: its title where known (the selected
// workspace's scripts), else its name.
function onScriptExit(u: Parameters<typeof scriptDone>[0] & { host: string; workspace: string }, title: string) {
  const body = scriptDone(u, title)
  if (!body || document.hasFocus()) return
  const w = state.hosts.find((h) => h.name === u.host)?.workspaces.find((x) => x.id === u.workspace)
  invoke('notify', { title: `${w ? wsLabel(w) : u.workspace} · ${u.host}`, body })
}

// @pierre/diffs + shiki: their own chunk, fetched once a workspace's changes are shown so the first open does not wait on it
const loadDiff = () => import('./diff.tsx')
const ChangesView = lazy(loadDiff)
const EDITORS: Record<Prefs['editor'], () => string> = {
  code: () => 'VS Code',
  zed: () => 'Zed',
  custom: () => t('settings.app.customCommand'),
}
const scriptTitle = (s: ScriptState) => s.title ?? s.name

// k null: not tied to a chat (agent login), shown in every workspace.
// title/note as t() arguments, rendered with the current language
type Msg = Parameters<typeof t>
// retry: offered next to the exit note (a failed login or install).
interface Tab {
  id: number
  k: Key | null
  host: string
  title: Msg
  argv: string[]
  relay?: boolean
  note?: Msg
  onExit?: (code: number) => void
  retry?: () => void
}

// A keyboard command: key is e.key with ⌘ (an upper-case letter means ⌘⇧). bare: a key without ⌘, shown as is (its
// own handler takes it). off: not applicable now. The palette's actions and the keymap both list this table.
interface Cmd {
  id: string
  key?: string
  bare?: string
  label: string
  run: () => void
  off?: boolean
  keywords?: string
}
// On a paired device (serve --remote, REMOTE_METHODS) what it may not do is never offered: terminals and the agent's own
// CLI, hosts and projects, installs, removal, the editor, forks, handoffs, review, model and plan switches.
const REMOTE_OFF = new Set([
  'createFrom',
  'hosts',
  'addProject',
  'editor',
  'native',
  'shell',
  'run',
  'review',
  'dock',
  'remove',
  'remote',
  'import',
  'addHost',
  'handoff',
  'fork',
  'plan',
  'effort',
  'labs',
])
const remoteCut = (cs: Cmd[]) => (isRemote ? cs.map((c) => (REMOTE_OFF.has(c.id) ? { ...c, off: true } : c)) : cs)

const ok = (text: string) => notify(text, 'ok') // a success toast (green)
// A done-at-once action's toast with Undo, in place of a confirm: notice id -> its undo.
const undoable = (text: string, undo: () => void) => notifyAct(text, 'ok', t('toast.undo'), undo)
// Tauri ignores target=_blank: serve opens links in the system browser.
const sysOpen = (client: Client, url: string) =>
  tauri ? void run(client.openUrl(url)) : void window.open(url, '_blank', 'noopener')

// Loads each item now and every 60 s while the window has focus, and again when the items change.
function usePoll<T>(items: readonly T[], load: (x: T) => void) {
  useEffect(() => {
    const go = (all: boolean) => (all || document.hasFocus()) && items.forEach(load)
    go(true)
    const timer = setInterval(() => go(false), 60_000)
    return () => clearInterval(timer)
  }, [items.join()])
}

// The tab row's history: the workspace's agent conversations no chat holds (a removed chat's too), asked on open;
// one picked comes back as a chat (session.import into this workspace).
type Past = Result<'workspace.history'>[number]
function ChatHistory({
  call,
  host,
  ws,
  done,
}: {
  call: Client['call']
  host: string
  ws: string
  done: (s: Session) => void
}) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const [list, setList] = useState<Past[] | null>(null)
  const open = (r: DOMRect) => (
    setAt(r),
    setList(null),
    call(host, 'workspace.history', { id: ws }).then(setList, (e) => (setAt(null), run(Promise.reject(e))))
  )
  const items: MenuItems = !list
    ? [{ label: t('history.loading'), disabled: true }]
    : !list.length
      ? [{ label: t('history.none'), disabled: true }]
      : list.map((x) => ({
          label: x.title.replace(/\s+/g, ' ').trim() || x.agentSessionId,
          hint: `${x.agent} · ${ago(Date.now() - x.at)}`,
          act: () =>
            void run(
              call(host, 'session.import', { agent: x.agent, agentSessionId: x.agentSessionId, workspace: ws }).then(
                done,
              ),
            ),
        }))
  return (
    <>
      <button
        className="new-chat history"
        aria-label={t('history.title')}
        title={t('history.title')}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => (at ? setAt(null) : open(e.currentTarget.getBoundingClientRect()))}
      >
        <Icon name="history" />
      </button>
      {at && (
        <Menu
          anchor={at}
          items={items}
          close={() => setAt(null)}
        />
      )}
    </>
  )
}

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion)
  const [view, setView] = useState<string>('chat') // chat | changes (All changes, its tab open: allOpen) | t<id>
  const [allOpen, setAllOpen] = useState(false)
  const [overlay, setOverlay] = useState<Overlay | null>(null)
  const [facN, setFacN] = useState<FactoryCounts>({ needs: 0, gate: 0 }) // the open Factory's, for its sidebar rows
  const [renaming, setRenaming] = useState<string | null>(null) // "w", "c", "g" or "p" + its key
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const sending = useRef(false)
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
  // A phone (phone.tsx): the sidebar's list, the open chat or its right column (side), one at a time; a pick opens the chat.
  const phone = usePhone()
  useLayoutEffect(() => phoneDoc(phone), [phone]) // before the first paint: no desktop flash on a phone
  const [pane, setPane] = useState<'list' | 'main' | 'side'>('list')
  const leftOpen = !phone && prefs().leftOpen // the sidebar (⌘B); a phone's is its list pane
  const rightOpen = !folded && prefs().sideOpen // the right column shows (dock.tsx Side)
  const toggleSide = () =>
    narrow ? (setUnfold(!rightOpen), setPrefs({ sideOpen: true })) : setPrefs({ sideOpen: !rightOpen })
  const [tick, setTick] = useState(0)
  // The selected workspace's status and diff asked again: the window back (an editor or shell elsewhere), a dock
  // terminal's command done. Not tick: that reloads PRs, tickets and scripts too.
  const [seen, setSeen] = useState(0)
  useEffect(() => {
    const back = () => setSeen((n) => n + 1)
    addEventListener('focus', back)
    return () => removeEventListener('focus', back)
  }, [])
  // The Dock icon's badge: chats that wait for an answer or have an unread reply (no-op in a browser).
  const attention = state.hosts.reduce((n, h) => n + marksOf(h.name, h.sessions).waiting, 0)
  useEffect(() => invoke('badge', { n: attention }), [attention])
  // New chat composer: shown for a workspace without chats, or after ⌘N.
  const [compose, setCompose] = useState(false)
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const [plan, setPlan] = useState<PlanPick>('')
  const [sel, setSel] = useState<Slot | null>(null) // picked in the composer; null: the first slot this host can run
  const [noted, setNoted] = useState<Key | null>(null) // a chat whose model changed: "from the next turn" until then
  const [handoffReq, setHandoffReq] = useState<{ k: Key; n: number } | null>(null) // "Continue with…": that chat's model menu opens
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
  const input = useRef<HTMLTextAreaElement>(null)

  const picked = selectedRow()
  const wsKey = projSel ? null : (wsSel ?? (picked ? key(picked.host.name, picked.session.workspace.id) : null))
  const bare = state.hosts
    .flatMap((h) => h.projects.map((p) => ({ h, p })))
    .find((x) => key(x.h.name, x.p.id) === projSel)
  const wsRow = state.hosts
    .flatMap((host) => host.workspaces.map((ws) => ({ host, ws })))
    .find((r) => key(r.host.name, r.ws.id) === wsKey)
  const project = wsRow?.host.projects.find((p) => p.id === wsRow.ws.projectId)
  const order = (wsKey && shelf().chatOrder[wsKey]) || []
  const pinnedChat = (k: string) => shelf().chatPins.includes(k)
  const pinChat = (k: string) => shelfOp({ t: 'chat.pin', key: k, on: !pinnedChat(k) })
  const orderAt = (k: string) => (order.indexOf(k) + 1 || order.length + 1) - (pinnedChat(k) ? 1e6 : 0) // stable sort: pinned first, unordered chats keep theirs, last
  // a reviewer's or inspector's tab right after the chat it checks (store.ts withChecks)
  const chats = withChecks(
    rows()
      .filter((r) => wsRow && r.host.name === wsRow.host.name && r.session.workspace.id === wsRow.ws.id)
      .sort((a, b) => orderAt(a.key) - orderAt(b.key)),
    (r) => r.session,
  )
  const checked = (s: Session) => {
    const of = checkOf(s)
    return of ? chats.find((c) => c.session.id === of)?.session : undefined
  }
  // A chat tab dragged onto another: dropped before it, or after it past its middle.
  const [dragChat, setDragChat] = useState<{ k: string; to?: string; after?: boolean } | null>(null)
  const dropChat = () => {
    if (!dragChat?.to || !wsKey || dragChat.to === dragChat.k) return
    const ks = chats.map((c) => c.key).filter((k) => k !== dragChat.k)
    ks.splice(ks.indexOf(dragChat.to) + (dragChat.after ? 1 : 0), 0, dragChat.k)
    shelfOp({ t: 'chat.order', ws: wsKey, keys: ks })
  }
  const cur = chats.find((r) => r.key === state.selected)
  // The chat open last in each workspace, reopened on coming back to it (this run only, as the TUI's).
  const lastChat = useRef(new Map<string, string>())
  if (wsRow && cur) lastChat.current.set(key(wsRow.host.name, wsRow.ws.id), cur.key)
  const composing = !!wsRow && (compose || !cur)
  // Each chat keeps its own draft, as does each workspace's new-chat composer ("new:" + the workspace). They outlive a
  // quit and a reload (a restarted serve, desktop/src-tauri main.rs, whose error page shows the open one's text).
  const draftFor = !wsRow ? undefined : composing ? `new:${wsKey}` : cur?.key
  const [drafts, setDrafts] = useDrafts(draftFor)
  const text = (draftFor && drafts.get(draftFor)) || ''
  const setDraft = (k: string | undefined, v: string | ((was: string) => string)) =>
    k && setDrafts((m) => putDraft(m, k, typeof v === 'function' ? v(m.get(k) ?? '') : v))
  const setText = (v: string | ((was: string) => string)) => setDraft(draftFor, v)
  const pending = cur && pendingApproval(cur.key)
  const quest = cur && !pending ? pendingQuestion(cur.key) : undefined
  const events = cur ? (state.events.get(cur.key) ?? []) : []
  // With no approval pending, the latest message from another chat still held: y delivers it, n discards it.
  // length: the store may append in place.
  const lastHeld = useMemo(() => {
    const resolved = new Set(events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    return events.findLast(
      (e): e is Extract<SessionEvent, { type: 'message' }> => e.type === 'message' && !resolved.has(e.id),
    )
  }, [events, events.length])
  const held = cur && !pending ? lastHeld : undefined
  // The chat's cost so far: its turns' (hostd's Status panel sums the same); undefined until one reports it. Per new
  // event, not per render (length: the store may append in place).
  const cost = useMemo(
    () =>
      events.reduce<number | undefined>(
        (n, e) => (e.type === 'turn_end' && e.costUsd !== undefined ? (n ?? 0) + e.costUsd : n),
        undefined,
      ),
    [events, events.length],
  )
  const lastEnd = events.findLast((e) => e.type === 'turn_end') // the palette's Fork forks here
  const call: Client['call'] = (h, m, p) => client.call(h, m, p)
  // The last turn failed: Retry (y) sends its message again, images too.
  const failedMsg = cur?.session.status === 'error' ? retryOf(events) : undefined
  const retry =
    cur
    && failedMsg
    && (() =>
      void run(
        Promise.all(
          (failedMsg.images ?? []).map((x) =>
            call(cur.host.name, 'session.image', { session: cur.session.id, id: x.id }),
          ),
        ).then((images) =>
          call(cur.host.name, 'session.send', {
            session: cur.session.id,
            text: failedMsg.text,
            ...(images.length && { images }),
          }),
        ),
      ))
  const att = useAttachments(view === 'chat' || view === 'changes' ? draftFor : undefined) // the composer is under All changes too
  const bang = !isRemote && /^!\S/.test(text) // runs as session.shell (never from a paired device)
  const toChat = () => setView('chat')
  const wsRef = useRef(wsKey)
  wsRef.current = wsKey
  const hostSettings = useHostSettings(call, wsRow?.host.name, overlay?.k === 'settings')
  const why = useAvailability(call, wsRow?.host.name, !!wsRow?.host.connected, project?.id)
  // The composer's model: the pick, else the first loadout slot this host can run, else the host's agent default.
  const pickSel: Slot = sel ?? loadout().find((s) => !why(s)) ?? { agent: 'claude', model: '' }
  // the new chat's agent options, kept while its host, project and agent stay the picked ones (a project's agents differ)
  const optsKey = `${wsRow?.host.name}\0${project?.id}\0${pickSel.agent}`
  const [newOpts, setNewOpts] = useState<{ key: string; v: Record<string, string> } | null>(null)
  const pickOpts = newOpts?.key === optsKey ? newOpts.v : {}
  // The composer's command menu: the chat's commands, or in the new-chat composer the picked agent's.
  const slash = useSlash(
    call,
    wsRow?.host.name,
    composing ? { agent: pickSel.agent, ...(project && { project: project.id }) } : cur && { session: cur.session.id },
    text,
    setText,
  )
  const agent = pickSel.agent
  const defPerm = defaultPerm(hostSettings, agent, project?.trustMode === 'unsafe')
  const defPlan = usePlanDefault(call, wsRow?.host.name, project?.id, overlay?.k === 'settings')
  const newPlan = plan ? plan === 'on' : !!defPlan // what a new chat gets: the pick, else the project's setting
  const chatPlan = (on: boolean) =>
    cur && run(call(cur.host.name, 'session.configure', { session: cur.session.id, plan: on }))
  // Send is refused up front, with why: the agent is not on this host (else the send makes the chat, then fails), or
  // serve is gone. Unknown status counts as installed.
  const sendAgent = composing ? agent : cur?.session.agent
  const st = wsRow && peekStatus(wsRow.host.name)
  const missing = !!st && !!sendAgent && !st.tools[sendAgent]
  const offline = !client.connected(),
    hostDown = !!wsRow && !wsRow.host.connected

  // Composer choices are per visit: a bypass picked here must not carry into an unsafe project.
  function resetComposer() {
    setCompose(false)
    setPerm('')
    setPlan('')
    setSel(null)
  }
  // A pick (the sidebar's, an item's chat) leaves the Work board or the usage report.
  const leaveWork = () => setOverlay((o) => (o?.k === 'work' || o?.k === 'report' || o?.k === 'factory' ? null : o))
  function pickWs(host: string, wsId: string) {
    const k = key(host, wsId)
    leaveWork()
    setPane('main')
    setWsSel(k)
    setProjSel(null)
    resetComposer()
    setPrefs({ recent: [k, ...prefs().recent.filter((x) => x !== k)].slice(0, 5) })
    const here = rows().filter((r) => r.host.name === host && r.session.workspace.id === wsId)
    const open = reopen(
      here.map((r) => r.key),
      lastChat.current.get(k),
      (x) => {
        const r = here.find((y) => y.key === x)!
        return chatMark(r.host.name, r.session)
      },
    )
    if (open) select(open)
    toChat()
  }
  function pickChat(host: string, s: Session) {
    leaveWork()
    setPane('main')
    setWsSel(key(host, s.workspace.id))
    setProjSel(null)
    resetComposer()
    select(key(host, s.id))
    toChat()
  }
  // The switcher (sidebar.ts landing); nothing to open there: its empty state.
  function switchHost(h: HostState) {
    const to = landing(h, prefs().lastWs[h.name])
    if (to.chat) return pickChat(h.name, to.chat)
    if (to.ws) return pickWs(h.name, to.ws)
    setPrefs({ host: h.name })
    setWsSel('') // not the selected chat's workspace: the empty state
    setProjSel(null)
    resetComposer()
  }
  const settled = useLastOpen(
    lastPref,
    wsRow ? { host: wsRow.host.name, ws: wsRow.ws.id, ...(cur && { chat: cur.session.id }) } : null,
    (host, ws, chat) => {
      setWsSel(key(host, ws))
      if (chat) select(chat)
    },
  )
  // Opening a workspace anywhere (a pick, the palette, a restore) makes its host the current one and its last there; not
  // the store's first selection before the restore (settled), which would overwrite that host's last.
  const openAt = wsRow && ([wsRow.host.name, wsRow.ws.id] as const)
  useEffect(() => {
    const [h, w] = openAt ?? []
    if (settled && h && w && (prefs().host !== h || prefs().lastWs[h] !== w))
      setPrefs({ host: h, lastWs: { ...prefs().lastWs, [h]: w } })
  }, [openAt?.[0], openAt?.[1], settled])

  // First run: the loadout is seeded once from the connected hosts' model settings (local's, when it has a row).
  const seeding = useRef(false)
  const connected = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => {
    if (!needsSeed() || seeding.current || !canSeed(state.hosts)) return
    seeding.current = true
    void Promise.all(
      connected.map((h) =>
        call(h, 'settings.get', {}).then(
          (v) => ({ name: h, settings: v.host }),
          () => null,
        ),
      ),
    )
      .then((r) => void (needsSeed() && setLoadout(seedLoadout(r.filter((x) => x !== null)), true)))
      .finally(() => (seeding.current = false))
  }, [connected.join(), needsSeed()])
  // Leaving settings, the host (re)connecting, the window coming back: a login or install there or elsewhere may have
  // changed what this host can run.
  const statusHost = wsRow?.host.connected ? wsRow.host.name : null
  useEffect(
    () => void (!overlay && statusHost && loadStatus(call, statusHost, true)),
    [overlay?.k === 'settings', statusHost],
  )
  useEffect(
    () => void (state.hosts.every((h) => !h.projects.length) && loadStatus(call, 'local', true)),
    [overlay?.k === 'settings', connected.join()],
  )
  useEffect(() => {
    const back = () => statusHost && loadStatus(call, statusHost, true)
    addEventListener('focus', back)
    return () => removeEventListener('focus', back)
  }, [statusHost])

  useEffect(() => {
    if (view === 'chat' && !overlay) input.current?.focus()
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
      if (row && (k !== state.selected || !document.hasFocus())) onAttention(row, u.event.type)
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
  // PRs of every git project on a connected host: now, each 60 s while the window has focus, and on picking a
  // workspace (hostd caches 60 s); the panel's refresh skips that cache.
  usePoll(
    state.hosts.flatMap((h) =>
      h.connected ? h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const) : [],
    ),
    ([h, p]) => void loadPrs(client, h, p),
  )
  useEffect(() => void (wsHost && project?.git && loadPrs(client, wsHost, project.id)), [wsKey])
  // Tickets of every connected project's origin, as its PRs (one listing per origin; serve caches 60 s).
  usePoll(
    [
      ...new Set(
        state.hosts.flatMap((h) => (h.connected ? h.projects.flatMap((p) => (p.origin ? [p.origin] : [])) : [])),
      ),
    ],
    (o) => void loadTickets(client.tickets.list, o),
  )
  const tl = project?.origin ? state.tickets.get(project.origin) : undefined
  const curTicket = ticketKey(wsRow?.ws.branch)
  // the chat's ticket lane (lane.tsx): its pin, task card, this run's cards and needs-you
  const lane = useLane(client, cur?.host.name ?? '', cur?.host.connected ? cur.session : undefined, {
    origin: project?.origin ?? undefined,
    tracker: !!tl && !tl.unset,
    title: tl?.tickets.find((x) => x.key === curTicket)?.title,
  })
  const prsOf = (host: string, projectId: string) => state.prs.get(key(host, projectId))?.prs ?? []
  const prFor = (host: string, w: Workspace) => prOf(prsOf(host, w.projectId), w.branch, w.createdAt)
  // In place: a dirty tree asks first, then saves it to a checkpoint (force). A PR another workspace has opens that one.
  async function switchPr(h: HostState, w: Workspace, pr: PullRequest) {
    const other = h.workspaces.find(
      (x) => x.id !== w.id && x.projectId === w.projectId && !x.archivedAt && prOf([pr], x.branch, x.createdAt),
    )
    if (other) return pickWs(h.name, other.id)
    if (pr.state !== 'open') return notify(t('pr.mergedRow', { n: pr.number }), 'error')
    const branch = pr.crossRepo ? `pr/${pr.number}` : pr.head
    const go = (force: boolean) =>
      call(h.name, 'workspace.switch', { id: w.id, pr: pr.number, ...(force && { force }) }).then((r) => {
        if (r.existing) return (notify(t('pr.existing', { branch, name: wsLabel(r) })), pickWs(h.name, r.id))
        ok(t('pr.switched', { name: wsLabel(w), branch: r.branch ?? branch }))
        setTick((n) => n + 1)
      })
    const ask = () =>
      setOverlay({
        k: 'confirm',
        text: t('pr.dirty', { name: wsLabel(w), n: pr.number, branch }),
        label: t('pr.switchForce'),
        act: () => go(true),
      })
    if ((await call(h.name, 'workspace.status', { id: w.id })).dirty) return ask()
    // the tree changed since: hostd's refusal asks the same question
    await go(false).catch((e: Error) => (e?.message?.startsWith('uncommitted changes') ? ask() : Promise.reject(e)))
  }
  async function createWs(host: string, p: Project, v: WsParams) {
    const w = await call(host, 'workspace.create', { project: p.id, ...v })
    if (w.existing) notify(t('pr.existing', { branch: w.branch ?? '', name: wsLabel(w) }))
    pickWs(host, w.id)
    flashWs(key(host, w.id))
    return w
  }
  // The ticket as a workspace's new-chat draft, unless one is typed there: never sent by itself (untrusted text). Its
  // key and title only: the agent reads it with ticket_get, the chat's task card shows it (no pasted copy).
  const fillTicket = (host: string, p: Project, w: Workspace, x: Ticket, breakdown: boolean) =>
    (breakdown
      ? client.tickets
          .view(x.key, p.origin ?? undefined)
          .catch(() => ({ ticket: x, body: '', comments: [] }))
          .then(decomposeDraft)
      : Promise.resolve(t('lane.startDraft', { key: x.key, title: x.title }))
    ).then((d) => setDraft(`new:${key(host, w.id)}`, (was) => was || d))
  // hostd refuses a busy workspace (an agent turn, approval, task or shell) unless forced: go(false), then that asks
  // again (ask: an overlay's own confirm, main's would replace it).
  const unlessBusy = (
    go: (force: boolean) => Promise<unknown>,
    text: string,
    label: string,
    ask: Confirm = (text, label, act) => setOverlay({ k: 'confirm', text, label, act }),
  ) =>
    go(false).catch((e: Error) => {
      if (!/busy/.test(e?.message ?? '')) throw e
      ask(text, label, () => go(true))
    })
  // At once, Undo in its toast restores it (the branch and chats are kept); a busy one still asks.
  const archiveWs = (h: HostState, w: Workspace, ask?: Confirm) =>
    run(
      unlessBusy(
        (force) =>
          call(h.name, 'workspace.archive', { id: w.id, ...(force && { force }) }).then(() =>
            undoable(t('toast.archived', { name: wsLabel(w) }), () => restoreWs(h, w)),
          ),
        t('confirm.archiveBusy', { name: wsLabel(w) }),
        t('confirm.archiveForce'),
        ask,
      ),
    )
  const restoreWs = (h: HostState, w: Workspace) =>
    run(
      call(h.name, 'workspace.restore', { id: w.id }).then(
        () => (ok(t('toast.restored', { name: wsLabel(w) })), pickWs(h.name, w.id)),
      ),
    )
  const curPr = wsRow?.ws.branch && project ? prFor(wsRow.host.name, wsRow.ws) : undefined
  const curStack = curPr ? stackOf(prsOf(wsRow!.host.name, project!.id), curPr) : null
  // The panel's and All changes': workspace.status while either shows; the PR by the live branch once loaded, else
  // Workspace.branch; one diff for the panel's list and the main view (changes.tsx).
  const shownWs = !!wsRow && (rightOpen || view === 'changes')
  // Kept on screen while a refresh is asked (reset only by another workspace): a null between would blink the panel.
  const [wst, wstErr] = useLoad<WorkspaceStatus | null>(
    () => (wsRow && shownWs ? call(wsRow.host.name, 'workspace.status', { id: wsRow.ws.id }) : Promise.resolve(null)),
    [wsRow?.host.name, wsRow?.ws.id, wsRow?.ws.branch, tick, seen, shownWs],
    [wsRow?.host.name, wsRow?.ws.id],
  )
  const liveBranch = wst?.branch ?? wsRow?.ws.branch ?? null
  // The selected workspace's git kept current as a git client does: once its status first shows and then each minute
  // while the window has focus, its status and diff asked again, its remote fetched first (quietly) when the last
  // fetch is over 2 min old.
  const wstRef = useRef(wst)
  wstRef.current = wst
  const poll = () => {
    const st = wstRef.current,
      again = () => setSeen((n) => n + 1)
    if (!wsRow?.host.connected) return
    if (st?.branch && st.origin && (!st.fetchedAt || Date.now() - st.fetchedAt > 2 * 60_000))
      void call(wsRow.host.name, 'workspace.git', { id: wsRow.ws.id, op: 'fetch' }).then(again, again)
    else again()
  }
  const polled = useRef('')
  useEffect(() => {
    const k = wsRow ? key(wsRow.host.name, wsRow.ws.id) : ''
    if (wst && polled.current !== k) ((polled.current = k), poll())
  }, [wst])
  const pollRef = useRef(poll)
  pollRef.current = poll
  useEffect(() => {
    const timer = setInterval(() => document.hasFocus() && pollRef.current(), 60_000)
    return () => clearInterval(timer)
  }, [wsRow?.host.name, wsRow?.ws.id])
  const prList = wsRow && project ? state.prs.get(key(wsRow.host.name, project.id)) : undefined
  const thePr = wsRow && prList && !prList.error ? prOf(prList.prs, liveBranch, wsRow.ws.createdAt) : undefined
  const thePrStack = thePr ? stackOf(prList!.prs, thePr) : null
  const confirm: Confirm = (text, label, act, danger) => setOverlay({ k: 'confirm', text, label, act, danger })
  const changes = useChanges({
    client,
    at: wsRow && { host: wsRow.host.name, ws: wsRow.ws.id },
    on: shownWs,
    branch: liveBranch,
    chat: cur && { id: cur.session.id, k: cur.key },
    tick: tick + seen,
    bases: diffBases(thePr, thePrStack),
    confirm,
    canRevert: wsRow?.ws.mode === 'worktree',
    pr: thePr,
  })
  useEffect(() => void (!wsRow && view === 'changes' && setView('chat')), [!!wsRow, view])
  useEffect(() => void (shownWs && loadDiff()), [shownWs])
  // All changes in the main area (a file: scrolled to), and the panel's Changes beside it.
  const showChanges = (path?: string) => (
    path && changes.show(path),
    showPanel('changes'),
    setAllOpen(true),
    setView('changes')
  )
  // A line comment: into the chat's draft (a new chat's when composing), after what is typed there.
  const comment = (path: string, r: LineRange, text: string) => {
    const block = commentBlock(path, r, text)
    setText((was) => (was.trim() ? `${was.trimEnd()}\n\n${block}` : block))
    ok(t('diff.commentAdded'))
  }

  // A running chat's model as a slot; configure changes it from the next turn.
  const chatSel = (r: Row): Slot => ({
    agent: r.session.agent,
    model: r.session.model ?? '',
    ...(r.session.effort && { effort: r.session.effort }),
    ...(r.session.fast && { fast: true }),
  })
  const configure = (r: Row, m: Slot) =>
    run(
      call(r.host.name, 'session.configure', {
        session: r.session.id,
        model: m.model || null,
        effort: m.effort || null,
        fast: m.fast || null,
      }).then(() => setNoted(r.key)),
    )
  // A model picked for a running chat: its own agent's in place, another agent's after the handoff confirm.
  function switchModel(r: Row, s: Slot) {
    const how = switchBy(r.session.agent, r.session.status, s)
    if (how === 'busy') notify(t('handoff.busy'), 'error')
    else if (how === 'handoff') setOverlay({ k: 'handoff', r, slot: s })
    else void configure(r, s)
  }
  const busy = (r: Row) => midTurn(r.session.status)
  // "Continue with…": the chat's model menu, other agents only.
  const continueWith = (r: Row) => (
    pickChat(r.host.name, r.session),
    setHandoffReq((x) => ({ k: r.key, n: (x?.n ?? 0) + 1 }))
  )
  useEffect(() => void (handoffReq && setHandoffReq(null)), [handoffReq]) // the menu took it (child effects run first)
  // ^⌘1…8: a loadout slot this host can run.
  function pickSlot(i: number) {
    const s = loadout()[i]
    if (!s || why(s) || !wsRow) return
    if (composing) return setSel(s)
    if (cur) switchModel(cur, s)
  }
  function cycleEffort() {
    const r = composing ? null : cur
    const m = r ? chatSel(r) : pickSel
    const host = r?.host.name ?? wsRow?.host.name
    if (!host) return
    const list = peek(host, m.agent, project?.id)?.models
    const info = list?.find((x) => (m.model ? x.id === m.model : x.isDefault))
    if (!info?.efforts.length) return
    const next = { ...m, effort: nextEffort(info.efforts, m.effort ?? '') || undefined }
    if (r) void configure(r, next)
    else setSel(next)
  }

  // A chat of cur's host by id (a handoff's other end); the id once it is gone.
  const chatLink = (id: string) => {
    const r = cur && rows().find((x) => x.key === key(cur.host.name, id))
    return r
      ? { title: r.session.title || id, agent: r.session.agent, open: () => pickChat(r.host.name, r.session) }
      : { title: id }
  }
  // Other chats waiting for an approval; nextWaiting opens the next one after this chat.
  const waiting = rows().filter((r) => r.key !== cur?.key && r.session.status === 'needs-approval')
  function nextWaiting() {
    const r = waitingAfter(state.selected).find((x) => x.key !== state.selected)
    if (r) pickChat(r.host.name, r.session)
  }
  const approve = (d: ApprovalDecision, id = pending?.id) =>
    cur
    && id
    && cur.host.connected
    && run(call(cur.host.name, 'session.approve', { session: cur.session.id, id, decision: d }))
  // "Always" grants more than this one call: the key and the buttons ask first, naming what it grants.
  const askAlways = (a: { id: string; always?: string }) =>
    setOverlay({
      k: 'confirm',
      text: t('ap.alwaysConfirm', { scope: a.always ?? '' }),
      label: t('ap.alwaysScope', { scope: a.always ?? '' }),
      danger: false,
      act: async () => approve('always', a.id),
    })
  // The transcript's and the strip's buttons: Always asks first there too.
  const answer = (d: ApprovalDecision, id: string, scope?: string) =>
    d === 'always' ? askAlways({ id, always: scope }) : approve(d, id)
  // A plan's answer takes the composer's text with it; a hand-off opens the chat it starts.
  const thePlan = planOf(pending)
  const planAct = (a: PlanAct) => {
    if (!cur || !pending || thePlan === undefined || !cur.host.connected || sending.current) return
    const host = cur.host.name
    sent(answerPlan(call, host, cur.session, pending.id, thePlan, a, text.trim()).then((s) => s && pickChat(host, s)))
  }

  function openTab(t: Omit<Tab, 'id'>) {
    const id = nextTab.current++
    setTabs((ts) => [...ts, { ...t, id }])
    setView(`t${id}`)
    return id
  }
  const patchTab = (id: number, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  function closeTab(id: number) {
    setTabs((ts) => ts.filter((t) => t.id !== id))
    setView((v) => (v === `t${id}` ? 'chat' : v)) // functional: login's onExit holds an old closure
  }

  // Native agent TUI in tmux `dd-<id>-native`. Reclaim only when that tmux session is gone; a detach
  // (or closing the tab) leaves the session released and reopening reattaches.
  async function native(r = cur) {
    if (!r) return
    const {
      host: { name: host },
      session: s,
      key: k,
    } = r
    const rel = await call(host, 'session.release', { session: s.id })
    if (!rel.agentSessionId) {
      await call(host, 'session.reclaim', { session: s.id })
      throw new Error(t('err.noAgentSession'))
    }
    const name = `dd-${s.id}-native`
    const cmd = nativeCmd(s.agent, rel.agentSessionId, rel.exe)
    const id = openTab({
      k,
      host,
      title: ['tab.native', { id: s.id }],
      argv: ['tmux', 'new', '-A', '-s', name, '-c', rel.dir, ...cmd],
      onExit: () =>
        run(
          (async () => {
            const code = await new Promise<number>((res, rej) =>
              client.openPty(host, ['tmux', 'has-session', '-t', name], 80, 24, () => {}, res).catch(rej),
            )
            if (code === 1) {
              await call(host, 'session.reclaim', { session: s.id })
              patchTab(id, { note: ['tab.nativeExited'] })
            } else {
              patchTab(id, { note: ['tab.nativeDetached'] })
              notify(t('toast.nativeDetached', { id: s.id }))
            }
          })(),
        ),
    })
  }

  // An event's part not shown (session.dump), in the host's pager in a terminal tab; closed when the pager quits.
  async function openEvent(seq: number, r = cur) {
    if (!r) return
    const host = r.host.name,
      { path } = await call(host, 'session.dump', { session: r.session.id, seq })
    const id = openTab({
      k: r.key,
      host,
      title: ['tab.event', { seq }],
      argv: pagerCmd(path),
      onExit: (code) => code === 0 && closeTab(id),
    })
  }

  function remove(r = cur) {
    if (!r) return
    const { host, session: s } = r
    setOverlay({
      k: 'confirm',
      text: t('confirm.removeChat', { id: s.id, title: s.title }),
      act: () => call(host.name, 'session.remove', { session: s.id }),
    })
  }
  const interrupt = (r = cur) => r && run(call(r.host.name, 'session.interrupt', { session: r.session.id }))
  function remote(r: Row) {
    if (remoteBusy.has(r.key)) return // one switch at a time: hostd refuses a second while the first runs
    setRemoteBusy((s) => new Set(s).add(r.key))
    void run(call(r.host.name, 'session.remote', { session: r.session.id, on: !r.session.remote })).finally(() =>
      setRemoteBusy((s) => (s.delete(r.key), new Set(s))),
    )
  }
  // A turn's ⋯: a fork opens in its chat (in its new workspace), a reset asks first.
  // workspace.review of a chat (or the workspace's latest), at a turn; its card comes as the chat's event.
  const review = (h: string, ws: string, session?: string, turn?: number) =>
    void run(call(h, 'workspace.review', { id: ws, ...(session && { session }), ...(turn !== undefined && { turn }) }))
  const forkAt =
    (r: Row): ForkAt =>
    (how, seq) =>
      how === 'review'
        ? review(r.host.name, r.session.workspace.id, r.session.id, seq)
        : how === 'reset'
          ? setOverlay({
              k: 'confirm',
              text: t('fork.resetConfirm'),
              label: t('fork.resetBtn'),
              act: () => call(r.host.name, 'session.rewind', { session: r.session.id, seq }),
            })
          : void run(
              call(r.host.name, 'session.fork', {
                session: r.session.id,
                seq,
                ...(how === 'workspace' && { newWorkspace: true }),
              }).then((s) => pickChat(r.host.name, s)),
            )

  // ↑/↓ on the first/last line recall this chat's sent messages, back to the draft; an edit makes the recalled
  // text the draft.
  function histKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !cur
      || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')
      || e.altKey
      || e.metaKey
      || e.ctrlKey
      || e.shiftKey
      || imeKey(e.nativeEvent)
    )
      return
    const ta = e.currentTarget,
      up = e.key === 'ArrowUp'
    const h = hist.current.k === cur.key ? hist.current : (hist.current = { k: cur.key, i: -1, draft: '', shown: '' })
    if (h.i >= 0 && ta.value !== h.shown) h.i = -1
    const sent = events.flatMap((x) => (x.type === 'user' ? [x.text] : [])).reverse()
    const i = recall(
      sent.length,
      h.i,
      up,
      ta.value.slice(0, ta.selectionStart).split('\n').length - 1,
      ta.value.split('\n').length,
    )
    if (i === null) return
    e.preventDefault()
    if (h.i < 0) h.draft = ta.value
    h.i = i
    setText((h.shown = i < 0 ? h.draft : sent[i]!))
  }
  function send() {
    if (sending.current || !wsRow || (missing && !bang) || offline || hostDown || (!text.trim() && !att.atts.length))
      return
    if (composing) {
      const host = wsRow.host.name
      const m = pickSel
      const images = att.atts.map(({ mime, data }) => ({ mime, data })),
        clear = att.clear
      const fast = fastOf(host, m, project?.id)
      sent(
        call(host, 'session.create', {
          workspace: wsRow.ws.id,
          agent: m.agent,
          ...(perm && { permission: perm }),
          ...(m.model && { model: m.model }),
          ...(m.effort && { effort: m.effort }),
          ...(fast && { fast: true }),
          ...(Object.keys(pickOpts).length && { options: pickOpts }),
          ...(plan && PLAN_AGENTS.includes(m.agent) && { plan: plan === 'on' }),
          prompt: text,
          ...(images.length && { images }),
        }).then((s) => (clear(), setPrefs({ bypassNoted: true }), pickChat(host, s))),
      )
    } else if (cur && text.trim() === '/compact')
      sent(call(cur.host.name, 'session.compact', { session: cur.session.id }))
    else if (cur && bang)
      sent(call(cur.host.name, 'session.shell', { session: cur.session.id, command: text.slice(1) }))
    else if (cur) {
      const images = att.atts.map(({ mime, data }) => ({ mime, data }))
      const clear = att.clear // this chat's, even if another is open by the time it resolves
      sent(
        call(cur.host.name, 'session.send', { session: cur.session.id, text, ...(images.length && { images }) }).then(
          clear,
        ),
      )
    }
  }
  // The text (and images) go once hostd took them; refused, they stay. One send at a time; text typed meanwhile stays.
  function sent(p: Promise<unknown>) {
    sending.current = true
    const was = text,
      k = draftFor // that chat's, even if another is open by the time it resolves
    void run(p.then(() => setDraft(k, (x) => (x === was ? '' : x)))).finally(() => (sending.current = false))
  }

  const openEditor = (host: string, dir: string, file?: string, editor = prefs().editor) =>
    run(
      client
        .openEditor(host, dir, file, editor, prefs().editorTemplate)
        .then((r) =>
          notify(
            r.fallback
              ? t('toast.editorFallback', { editor, dir })
              : t('toast.editorOpened', { argv: r.argv.join(' ') }),
          ),
        ),
    )
  const editorItems = (host: string, dir: string, file?: string): MenuItems => [
    ...(['code', 'zed', 'custom'] as const).map((e) => ({
      label: EDITORS[e](),
      checked: e === prefs().editor,
      act: () => (setPrefs({ editor: e }), openEditor(host, dir, file, e)),
    })),
    null,
    { label: t('menu.copyPath'), act: () => copy(file ? `${dir}/${file}` : dir) },
  ]
  const split = (path: string) => [parent(path), path.slice(path.lastIndexOf('/') + 1)] as const
  // A workspace file's menu (changes.tsx fileItems): f, a changed file's (its Discard).
  const fileMenu = (path: string, view: () => void, f?: ChangedFile): MenuItems =>
    !wsRow
      ? []
      : fileItems({
          path,
          abs: `${wsRow.ws.dir}/${path}`,
          view,
          editors: editorItems(wsRow.host.name, wsRow.ws.dir, path).slice(0, 3),
          deleted: f?.status === 'D',
          ...(f && { discard: { on: changes.revertable(f), run: () => changes.revert(f) } }),
        })

  // A link, as Settings › Open links says, else asked. host: the one it can go through (a chat's link: the open
  // workspace's); pty: a login's, through its own tunnel.
  function openLink(url: string, host?: string, pty?: number) {
    const via = linkVia(host),
      m = openLinks()
    if (m === 'host' && via) void run(client.openUrl(url, { host: via, pty }))
    else if (m !== 'ask') sysOpen(client, url)
    else setAsks((a) => [...a, { url, host: via, pty }])
  }
  links.open = (url, host = wsRow?.host.name) => void openLink(url, host) // no host given: the workspace's (its PR)
  const openRef = useRef(openLink)
  openRef.current = openLink
  // Asks wait in turn on top of whatever is open; a login's go with it.
  const [asks, setAsks] = useState<{ url: string; host?: string; pty?: number }[]>([])
  // The last ask closed and nothing took the focus back (a clicked link is gone from it): the composer, as after a dialog.
  useEffect(
    () =>
      void (
        !asks.length
        && document.activeElement === document.body
        && view === 'chat'
        && !overlay
        && input.current?.focus()
      ),
    [asks.length],
  )
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === 'openAsk') openRef.current(u.url, u.host, u.pty)
      if (u.type === 'ptyExit') setAsks((a) => a.filter((x) => x.pty !== u.pty))
    })
    return () => void off()
  }, [])
  const settings = (
    tab: SettingsTab = 'general',
    extra: { host?: string; project?: string; agent?: AgentKind; sec?: string } = {},
  ) => setOverlay({ k: 'settings', tab, host: extra.host ?? wsRow?.host.name, ...extra })
  const projectSettings = (host: string, p: Project) => settings('project', { host, project: key(host, p.id) })
  const facSetUp = (host: string, id: string) => settings('project', { host, project: key(host, id), sec: 'factory' })
  // The Factory in a view; its Settings row: the first set-up project's Factory section.
  const openFactory = (fv?: FactoryView | 'settings', pre?: Enqueue) =>
    fv === 'settings' ? facN.first && facSetUp(facN.first.host, facN.first.id) : setOverlay({ k: 'factory', fv, pre })
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  // Views (the "views" lab): a workspace's from its menu and the palette; their builds' ends as toasts. Not on a
  // paired device: no view.*.
  const viewsOn = lab('views') && !isRemote
  // Shown over whatever is open (the Factory, Settings), which its close returns to.
  links.view = ({ back, ...v }) =>
    setOverlay((o) => ({ k: 'view', ...v, back: back ?? (o?.k === 'view' ? o.back : (o ?? undefined)) }))
  const viewFailed = (host: string, name: string, key: string, log: string) =>
    notifyAct(t('view.toastFailed', { name, key, line: lastLine(log) }), 'error', t('view.log'), () =>
      setOverlay({ k: 'viewLog', title: t('view.logTitle', { name, key }), log }),
    )
  const errText = (e: unknown, name: string) => String((e as Error)?.message ?? e).replace(`${name} failed: `, '')
  const wsViewOpen = (host: string, w: Workspace, name: string) =>
    void track(host, w.id, name, call(host, 'view.open', { workspace: w.id, name })).then(
      ({ port }) => links.view({ host, port, name, target: wsLabel(w), at: { workspace: w.id } }),
      (e) => viewFailed(host, name, wsLabel(w), errText(e, name)),
    )
  const wsViewRun = (host: string, w: Workspace, name: string) =>
    void track(
      host,
      w.id,
      name,
      call(host, 'view.run', { workspace: w.id, name }).then((s) =>
        s.state === 'failed' ? Promise.reject(new Error(s.log ?? '')) : s,
      ),
    ).then(
      () =>
        notifyAct(t('view.toastReady', { name, key: wsLabel(w) }), 'ok', t('view.open'), () =>
          wsViewOpen(host, w, name),
        ),
      (e) => viewFailed(host, name, wsLabel(w), errText(e, name)),
    )
  const viewsOf = (h: HostState, projectId: string) =>
    viewsOn ? (h.projects.find((p) => p.id === projectId)?.views ?? []) : []
  // Every list read (the Factory, the Work board) says where builds stand; while one is under way as last seen, its
  // project's line is read again as it changes till it ends, nothing more.
  useEffect(() => {
    if (!viewsOn) return
    onViewEnd((host, item, v) =>
      v.state === 'failed'
        ? viewFailed(host, v.name, item.key, v.log ?? '')
        : notifyAct(
            t('view.toastReady', { name: v.name, key: item.key }),
            'ok',
            t('view.open'),
            () =>
              void call(host, 'view.open', { project: item.project, key: item.key, name: v.name }).then(
                ({ port }) =>
                  links.view({
                    host,
                    port,
                    name: v.name,
                    target: item.key,
                    at: { project: item.project, key: item.key },
                  }),
                (e) => viewFailed(host, v.name, item.key, errText(e, v.name)),
              ),
          ),
    )
    const read = (only?: { host: string; project: string }) =>
      buildingIn().forEach(
        ({ host, project }) =>
          (!only || (only.host === host && only.project === project))
          && void call(host, 'factory.list', { project }).then(
            (r) => feed(host, r.items, project),
            () => {},
          ),
      )
    const timer = setInterval(read, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && read(u)))
    return () => void (onViewEnd(null), clearInterval(timer), off())
  }, [viewsOn])
  useEffect(() => void (!facLab && setOverlay((o) => (o?.k === 'factory' ? null : o))), [facLab])
  // The Factory closed: its counts for the sidebar row and the phone's tab, every host's line read as it changes.
  const facClosed = facLab && overlay?.k !== 'factory'
  useEffect(() => {
    if (!facClosed) return
    let live = true
    const load = () =>
      void Promise.all(
        connected.map((h) =>
          call(h, 'factory.list', {}).then(
            (r) => (feed(h, r.items), factoryCounts(r)),
            () => ({ needs: 0, gate: 0 }),
          ),
        ),
      ).then(
        (ns) =>
          live
          && setFacN((f) => ({
            ...f,
            needs: ns.reduce((s, n) => s + n.needs, 0),
            gate: ns.reduce((s, n) => s + n.gate, 0),
          })),
      )
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      off = onFactory(client, load)
    return () => void ((live = false), clearInterval(timer), off())
  }, [facClosed, connected.join()])
  // A push tapped (serve --remote's sw.js): Needs you, by /?needs on a page it opened, else its message to this one.
  useEffect(() => {
    if (!isRemote) return
    const needs = () => setOverlay({ k: 'factory', fv: 'needs' })
    if (new URLSearchParams(location.search).has('needs')) (history.replaceState(null, '', '/'), needs())
    const on = (e: MessageEvent) => e.data === 'needs' && needs()
    navigator.serviceWorker?.addEventListener('message', on)
    return () => navigator.serviceWorker?.removeEventListener('message', on)
  }, [])
  // Exit 0 is confirmed by host.status (retried: the CLI may write its credentials late); a failed
  // login keeps its tab, whose output is the only diagnostics. Closing the tab kills the login; serve still
  // reports that exit, which is not a result (tabsRef: the closure's tabs are stale).
  async function authOk(host: string, kind: LoginKind) {
    for (const ms of [0, 500, 1000, 2000]) {
      await new Promise((r) => setTimeout(r, ms))
      if (loginAuth(await call(host, 'host.status', { refresh: kind === 'gh' }).catch(() => null), kind)?.auth === 'ok')
        return true
    }
    return false
  }
  // Run by the path hostd uses: an agent outside the ssh shell's PATH, or set in its settings, logs in too.
  // relay: its URLs come back as asks (openLink), a remote one's through the host's network; device: codex's device code.
  async function login(host: string, kind: LoginKind, device = false) {
    setOverlay(null)
    const [st, hs] = await Promise.all([
      call(host, 'host.status', {}).catch(() => null),
      kind === 'gh' ? null : call(host, 'settings.get', {}).catch(() => null),
    ])
    const agent = loginName(kind)
    const id = openTab({
      k: null,
      host,
      title: ['tab.login', { agent, host }],
      argv: loginArgv(kind, hs?.host, st?.tools[kind]?.path, device),
      relay: true,
      onExit: (code) =>
        run(
          (async () => {
            if (!tabsRef.current.some((x) => x.id === id)) return
            if (code === -1) return notify(t('login.lost', { agent, host }), 'error')
            // Done: back where it was (the toast says so), not into Settings › Agents.
            if (code === 0 && (await authOk(host, kind))) return (ok(t('login.ok', { agent, host })), closeTab(id))
            patchTab(id, { retry: () => (closeTab(id), login(host, kind, device)) })
            notify(t(code === 0 ? 'login.notYet' : 'login.fail', { agent, host, code }), 'error')
          })(),
        ),
    })
  }
  // A missing tool installed, or one updated (up: the way it was installed), on the host in a terminal tab (sudo and
  // installer prompts work there). Then hostd re-reads its login PATH and says whether the tool is there; a failed
  // run keeps its tab, which says why. After an update, hostd checks for updates again.
  function install(host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) {
    const argv = up ? updateCmd(tool, up.via) : installCmd(tool),
      k = up ? 'update' : 'install'
    if (!argv) return
    setOverlay(null)
    const id = openTab({
      k: null,
      host,
      title: [`tab.${k}`, { tool, host }],
      argv,
      onExit: (code) =>
        run(
          (async () => {
            if (!tabsRef.current.some((x) => x.id === id)) return
            const r = await installDone(client, host, tool, code, !!up)
            if (r !== 'ok')
              return (
                patchTab(id, { retry: () => (closeTab(id), install(host, tool, up)) }),
                notify(t(`${k}.${r}`, { tool, host, code }), 'error')
              )
            ok(t(`${k}.ok`, { tool, host }))
            if (up) void loadUpdates(client, host, true) // before the page below asks: hostd hands it this check
            closeTab(id)
            settings(tool === 'claude' || tool === 'codex' ? 'agents' : 'advanced', {
              host,
              ...((tool === 'claude' || tool === 'codex') && { agent: tool }),
            })
          })(),
        ),
    })
  }
  const dock = useDock(
    client,
    wsRow ? { host: wsRow.host.name, id: wsRow.ws.id, dir: wsRow.ws.dir } : null,
    () => setTick((n) => n + 1),
    () => setSeen((n) => n + 1),
  )
  const shown = useRef(false)
  useEffect(() => void (shown.current ? setUnfold(true) : (shown.current = true)), [panel, dock.tab])
  const showRun = () => (setUnfold(true), dock.show('run'))
  // a panel tab asked for from outside the column (sidebar badges, All changes) shows the column too
  const showPanel = (x: PanelTab) => (setPanel(x), setUnfold(true), setPrefs({ sideOpen: true }))
  const defScript = scripts.find((s) => s.default) ?? scripts[0]

  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const curH = currentHost(state.hosts, wsRow?.host.name, prefs().host),
    curHost = curH?.name ?? 'local'
  const addProject = (host = curHost, q = '~/') => setOverlay({ k: 'project', host, q })
  async function addProjectAt(host: string, path: string) {
    const p = await call(host, 'project.add', { path })
    const dirs = prefs().recentDirs
    setPrefs({
      recentDirs: {
        ...dirs,
        [host]: [parent(p.path), ...(dirs[host] ?? []).filter((x) => x !== parent(p.path))].slice(0, 5),
      },
    })
    // Nothing is created here: an existing workspace opens, else the project's empty state offers one.
    const ws = (await call(host, 'workspace.list', { project: p.id }))[0]
    setOverlay(null)
    if (ws) pickWs(host, ws.id)
    else pickProject(host, p.id)
  }
  function pickProject(host: string, id: string) {
    leaveWork()
    setPane('main')
    setPrefs({ host })
    setProjSel(key(host, id))
    resetComposer()
    toChat()
  }
  const canAddWs = (h: HostState, p: Project) =>
    p.git || !h.workspaces.some((w) => w.projectId === p.id && w.mode === 'folder')
  // One click: a worktree (or the folder workspace) named by its id, then the composer.
  const quickWs = (host: string, p: Project) =>
    run(
      call(host, 'workspace.create', { project: p.id, mode: p.git ? 'worktree' : 'folder' }).then(
        (w) => (ok(t('toast.wsCreated', { name: wsLabel(w) })), pickWs(host, w.id), flashWs(key(host, w.id))),
      ),
    )
  const newChat = () => (wsRow ? (setCompose(true), toChat()) : addProject())
  const createFrom = (host: string, p: Project) => setOverlay({ k: 'workspace', host, project: p })
  const addHost = () => setOverlay({ k: 'host' })

  const here = wsRow && project ? { h: wsRow.host, p: project } : bare // the project ⌘⇧N adds to
  const cmds: Cmd[] = remoteCut([
    { id: 'palette', key: 'k', label: t('cmd.palette'), run: () => setOverlay({ k: 'palette', q: '' }) },
    { id: 'newChat', key: 'n', label: t('cmd.newChat'), run: newChat, off: !wsRow },
    {
      id: 'newWs',
      key: 'N',
      label: t('cmd.newWs'),
      run: () => here && quickWs(here.h.name, here.p),
      off: !here || !canAddWs(here.h, here.p),
    },
    {
      id: 'createFrom',
      label: t('cmd.createFrom'),
      run: () => here && createFrom(here.h.name, here.p),
      off: !here || !canAddWs(here.h, here.p),
      keywords: 'branch pull request pr',
    },
    {
      id: 'archive',
      key: 'A',
      label: t('cmd.archive'),
      run: () => wsRow && archiveWs(wsRow.host, wsRow.ws),
      off: !wsRow || wsRow.ws.mode !== 'worktree' || !!wsRow.ws.archivedAt,
    },
    {
      id: 'pin',
      key: 'P',
      label: t(wsKey && placeOf(shelf(), wsKey) === 'pin' ? 'cmd.unpin' : 'cmd.pin'),
      run: () => wsKey && putWs(wsKey, placeOf(shelf(), wsKey) === 'pin' ? null : 'pin'),
      off: !wsRow || !!wsRow.ws.archivedAt,
    },
    {
      id: 'rename',
      bare: 'F2',
      label: t('cmd.renameWs'),
      run: () => wsKey && setRenaming(`w${wsKey}`),
      off: !wsRow?.host.connected || !!wsRow.ws.archivedAt,
    },
    {
      id: 'hosts',
      key: 'H',
      label: t('cmd.hosts'),
      run: () => {
        const b = document.querySelector('.host-sw')
        if (b) setCtx({ at: b.getBoundingClientRect(), items: hostItems() })
      },
    },
    { id: 'addProject', key: 'O', label: t('cmd.addProject'), run: () => addProject(), keywords: 'repo folder open' },
    {
      id: 'editor',
      key: 'e',
      label: t('cmd.editor', { editor: EDITORS[prefs().editor]() }),
      run: () => wsRow && openEditor(wsRow.host.name, wsRow.ws.dir),
      off: !wsRow,
    },
    { id: 'native', key: 'o', label: t('cmd.native'), run: () => run(native()), off: !cur },
    { id: 'shell', key: 't', label: t('cmd.shell'), run: () => dock.add(), off: !wsRow },
    {
      id: 'run',
      key: 'r',
      label: t('cmd.run', { name: defScript ? scriptTitle(defScript) : '' }),
      off: !defScript,
      run: () => defScript && (defScript.running ? dock.stop([defScript.name]) : dock.run(defScript.name)),
    },
    {
      id: 'review',
      label: t('review.action'),
      run: () => cur && review(cur.host.name, cur.session.workspace.id, cur.session.reviewOf ?? cur.session.id),
      off: !cur,
      keywords: 'review verdict approve reject codex claude',
    },
    {
      id: 'changes',
      label: t('menu.showChanges'),
      run: () => showChanges(),
      off: !wsRow,
      keywords: 'diff review all changes',
    },
    { id: 'sidebar', key: 'b', label: t('bar.left'), run: () => setPrefs({ leftOpen: !prefs().leftOpen }), off: phone },
    { id: 'panel', key: 'd', label: t('bar.side'), run: toggleSide, off: !wsRow },
    {
      id: 'dock',
      key: 'j',
      label: t('cmd.dock'),
      run: () =>
        rightOpen
          ? setPrefs({ dockMin: !prefs().dockMin })
          : (setUnfold(true), setPrefs({ sideOpen: true, dockMin: false })),
      off: !wsRow,
      keywords: 'terminal setup run scripts fold',
    },
    {
      id: 'interrupt',
      key: '.',
      label: t('cmd.interrupt'),
      run: () => interrupt(),
      off: !cur || !canInterrupt(cur.key, cur.session.status),
    },
    { id: 'remove', key: 'Backspace', label: t('cmd.removeChat'), run: () => remove(), off: !cur || composing }, // the composer hides the chat
    {
      id: 'remote',
      label: t('cmd.remote'),
      run: () => cur && remote(cur),
      off: !cur || composing || remoteBusy.has(cur.key),
      keywords: 'claude.ai mirror',
    },
    { id: 'import', key: 'i', label: t('cmd.import'), run: () => setOverlay({ k: 'import' }) },
    { id: 'addHost', label: t('cmd.addHost'), run: addHost, keywords: 'ssh' },
    { id: 'settings', key: ',', label: t('cmd.settings'), run: () => settings() },
    {
      id: 'notices',
      label: t('cmd.notices'),
      run: () => setOverlay({ k: 'notices' }),
      keywords: 'toasts errors log history',
    },
    {
      id: 'status',
      key: 'S',
      label: t('cmd.status'),
      run: () => {
        const b = document.querySelector('.statusbar')
        b && setCtx({ at: b.getBoundingClientRect(), items: statusItems() })
      },
      keywords: 'hosts projects workspaces summary',
    },
    { id: 'keys', key: '/', label: t('cmd.keys'), run: () => setOverlay({ k: 'keys' }), keywords: 'shortcuts hotkeys' },
    {
      id: 'usage',
      key: 'u',
      label: t('cmd.usage'),
      run: () => setOverlay({ k: 'usage' }),
      off: !wsRow || view !== 'chat' || (!cur && !composing),
      keywords: 'limits plan quota credits context compact',
    },
    {
      id: 'work',
      label: t('work.cmd'),
      run: () => setOverlay({ k: 'work' }),
      keywords: 'board tickets issues kanban factory',
    },
    {
      id: 'factory',
      label: t('factory.cmd'),
      run: () => openFactory(),
      keywords: 'line queue andon agents',
      off: !lab('factory'),
    },
    ...(wsRow
      ? viewsOf(wsRow.host, wsRow.ws.projectId).flatMap((name) => [
          {
            id: `view:${name}`,
            label: t('view.cmd', { name }),
            run: () => wsViewOpen(wsRow.host.name, wsRow.ws, name),
            keywords: `views map ${wsLabel(wsRow.ws)}`,
          },
          {
            id: `viewRun:${name}`,
            label: t('view.cmdRebuild', { name }),
            run: () => wsViewRun(wsRow.host.name, wsRow.ws, name),
            keywords: 'views map build',
          },
        ])
      : []),
    {
      id: 'labs',
      label: t('labs.title'),
      run: () => setOverlay({ k: 'labs' }),
      keywords: 'labs experiments эксперименты',
    }, // the palette lists it only once "labs" is typed whole
    {
      id: 'report',
      label: t('cmd.report'),
      run: () => setOverlay({ k: 'report' }),
      keywords: 'usage cost tokens spend accounts',
    },
    {
      id: 'handoff',
      label: t('cmd.handoff'),
      run: () => cur && continueWith(cur),
      off: !cur || composing || busy(cur),
      keywords: 'handoff agent claude codex opencode',
    },
    {
      id: 'fork',
      label: t('fork.tab'),
      run: () => cur && lastEnd && forkAt(cur)('tab', lastEnd.seq),
      off: !cur || composing || busy(cur) || !lastEnd,
      keywords: 'fork branch copy',
    },
    // ⇧Tab: the composer's key
    {
      id: 'plan',
      bare: `${SHIFT}Tab`,
      label: t('cmd.plan'),
      run: () => (composing ? setPlan(newPlan ? 'off' : 'on') : chatPlan(!cur?.session.plan)),
      off: !(composing ? PLAN_AGENTS.includes(agent) : cur && PLAN_AGENTS.includes(cur.session.agent)),
      keywords: 'plan mode',
    },
    { id: 'effort', key: '?', label: t('cmd.cycleEffort'), run: cycleEffort, off: !wsRow || (!composing && !cur) },
  ])
  const cmd = (id: string) => cmds.find((c) => c.id === id)!
  const side = inProjOrder(groups(state.hosts, curHost), (g) => g.key, prefs().projOrder),
    needs = needsYou(state.hosts, curHost)
  const working = overlay?.k === 'work',
    workN = workCards(state.hosts, state.prs, state.tickets).filter((c) => c.column === 'needs').length
  // Other hosts' asking or failed chats: the switcher's pill, a line per host in Needs you and the status bar.
  const others = state.hosts
    .filter((h) => h.name !== curHost)
    .map((h) => ({ h, w: waitingOf(h) }))
    .filter((x) => x.w.length)
  const otherN = others.reduce((n, x) => n + x.w.length, 0)
  // Pinned and grouped workspaces show there, not in their project; only the current host's.
  const { groups: ugs, pins } = shelf(),
    isLive = liveKey(state.hosts),
    placed = new Set([...pins, ...ugs.flatMap((g) => g.members)])
  const wsAt = (k: string) => {
    const w = curH?.workspaces.find((x) => key(curHost, x.id) === k && !x.archivedAt),
      p = w && curH!.projects.find((x) => x.id === w.projectId)
    return p ? [{ h: curH!, p, w: w! }] : []
  }
  const pinned = pins.flatMap(wsAt)
  const projWss = (g: Group) => groupWss(g).filter((x) => !x.w.archivedAt && !placed.has(key(x.h.name, x.w.id)))
  // Workspaces in sidebar order, for ⌘1…9.
  const wsOrder = [
    ...pinned,
    ...ugs.flatMap((g) => (g.collapsed ? [] : g.members.flatMap(wsAt))),
    ...side.flatMap(projWss),
  ]
  useEffect(() => {
    const n = prune(shelf(), state.hosts) // removed workspaces leave pins and groups
    if (!n) return
    const keep = new Set([...n.pins, ...n.groups.flatMap((g) => g.members)])
    shelfOp(
      ...[...pins, ...ugs.flatMap((g) => g.members)]
        .filter((k) => !keep.has(k))
        .map((key): Op => ({ t: 'place', key, where: null })),
    )
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (imeKey(e)) return // Enter/Escape confirm or cancel the IME, wherever its field sits
      const t = e.target as HTMLElement
      if (t.closest?.('.menu, .open-ask')) return // the open menu (an ask) has the keys
      const inTerm = !!t.closest?.('.xterm')
      const mod = isMod(e, MAC, inTerm)
      const editable = t.isContentEditable || !!t.matches?.('input, textarea, select')
      const typing = t !== input.current && editable
      if (e.key === 'Backspace' && (typing || (t === input.current && text))) return // ⌘⌫ edits text there
      const k = keyOf(e)
      // The usage popover is no modal: Esc closes it, other shortcuts close it and act (⌘U toggles it).
      const usage = overlay?.k === 'usage'
      const ov = usage ? null : overlay
      if (usage && e.key === 'Escape') return setOverlay(null)
      if (usage && (mod || e.altKey) && !['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) {
        setOverlay(null)
        if (mod && !e.altKey && k === 'u') return e.preventDefault()
      }
      // ^⌘1…8 (Ctrl+Alt off Mac): a loadout slot, while the composer or a chat is in view.
      if ((MAC ? e.ctrlKey && e.metaKey : e.ctrlKey && e.altKey) && /^Digit[1-8]$/.test(e.code)) {
        e.preventDefault()
        if (!ov && !inTerm && view === 'chat') pickSlot(Number(e.code.slice(5)) - 1)
        return
      }
      const c = mod && !e.altKey ? cmds.find((x) => x.key === k) : undefined
      if (c && !(c.id === 'settings' && ov?.k === 'settings')) {
        // open settings take ⌘, (to close)
        e.preventDefault()
        e.stopPropagation()
        if (!ov && !c.off) c.run()
        return
      }
      if (mod && !e.altKey && !(e.ctrlKey && e.metaKey) && !ov && /^[1-9]$/.test(k)) {
        const x = wsOrder[Number(k) - 1]
        if (x) pickWs(x.h.name, x.w.id)
        return e.preventDefault()
      }
      // settings guards its draft; a form waits for its submit; the report's rename field cancels only itself
      if (e.key === 'Escape' && boardDialogEsc(ov, t)) return
      if (e.key === 'Escape' && ov?.k === 'work' && ov.item) return setOverlay({ k: 'work' }) // an item: back to the board
      if (
        e.key === 'Escape'
        && ov
        && ov.k !== 'settings'
        && ov.k !== 'view'
        && !document.querySelector('.modal[aria-busy=true]')
        && !t.closest?.('.report-table input, .q-card')
      )
        return setOverlay(null) // a question card's Esc declines it
      if (ov || inTerm) return
      if (e.key === 'F2' && !editable && !cmd('rename').off) return (e.preventDefault(), cmd('rename').run())
      if (e.key === 'Escape' && view !== 'chat' && !(view === 'changes' && editable)) return toChat() // a comment box's Esc is its own
      if (e.key === 'Escape' && compose && cur) return setCompose(false)
      if (mod && e.altKey && e.key === 'ArrowDown') return (nextWaiting(), e.preventDefault())
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (editable && (t as HTMLTextAreaElement).value) return // typing there: the text's own ⌥↑ / ⌥↓ (macOS paragraphs)
        const all = rows()
        const i = all.findIndex((x) => x.key === state.selected) + (e.key === 'ArrowUp' ? -1 : 1)
        const r = all[(i + all.length) % all.length]
        if (r) pickChat(r.host.name, r.session)
        return e.preventDefault()
      }
      const answer =
        view === 'chat' && !composing && (pending || held) && !hostDown
          ? approvalKey(e, editable, !!pending?.always)
          : null
      if (answer) {
        e.preventDefault()
        if (answer === 'askAlways') return askAlways(pending!)
        if (held)
          void run(
            call(cur!.host.name, 'session.deliver', {
              session: cur!.session.id,
              id: held.id,
              deliver: answer === 'allow',
            }),
          )
        else if (thePlan !== undefined) planAct(answer === 'allow' ? 'approve' : 'deny')
        else void approve(answer)
        input.current?.focus()
      } else if (view === 'chat' && !composing && retry && !hostDown && approvalKey(e, editable, false) === 'allow')
        (e.preventDefault(), retry())
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // Right-click and the hover ⋯ button open the same menu.
  const menuOn = (items: () => MenuItems) => ({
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
  // A host's logins: each LOGINS kind, and on a remote host codex's device code.
  const loginsOf = (h: HostState) => [
    ...LOGINS.map((a) => ({ a, device: false })),
    ...(h.name === 'local' ? [] : [{ a: 'codex' as const, device: true }]),
  ]
  const hostMenu = (h: HostState): MenuItems => [
    ...(!h.connected && h.error ? [{ label: h.error, glyph: <Icon name="alert" />, disabled: true }, null] : []),
    ...(!h.connected ? [{ label: t('menu.reconnect'), act: () => run(client.reconnectHost(h.name)) }] : []),
    ...(h.outdated && h.connected
      ? [
          {
            label: `${t(h.outdated === 'hostd' ? 'side.outdated' : 'side.clientOlder')}: ${t(h.outdated === 'hostd' ? 'side.restartHostd' : 'side.restartAnyway')}`,
            act: () =>
              setOverlay({
                k: 'confirm',
                text: t(h.outdated === 'hostd' ? 'confirm.restartHostd' : 'confirm.restartNewerHostd', {
                  name: h.name,
                }),
                label: t('confirm.restartBtn'),
                act: () => client.call(h.name, 'host.shutdown', { force: true }),
              }),
          },
          null,
        ]
      : []),
    ...(!h.outdated && h.connected
      ? [
          {
            label: t('menu.restartHostd'),
            act: () =>
              setOverlay({
                k: 'confirm',
                text: t('confirm.forceHostd', { name: h.name, v: h.version ?? '' }),
                label: t('confirm.restartBtn'),
                act: () => client.call(h.name, 'host.shutdown', { force: true }),
              }),
          },
        ]
      : []),
    { label: t('menu.addProjectHere'), disabled: !h.connected, act: () => addProject(h.name) },
    { label: t('menu.hostSettings'), act: () => settings('agents', { host: h.name }) },
    ...loginsOf(h).map(({ a, device }) => ({
      label: device ? t('menu.loginDevice') : t('menu.login', { agent: loginName(a) }),
      disabled: !h.connected,
      act: () => login(h.name, a, device),
    })),
    ...(h.name === 'local'
      ? []
      : [
          null,
          {
            label: t('side.removeHost'),
            danger: true,
            act: () =>
              setOverlay({
                k: 'confirm',
                text: t('confirm.removeHost', { name: h.name }),
                act: () => client.removeHost(h.name),
              }),
          },
        ]),
  ]
  // The switcher: a row per host (picking one switches), the current host's menu, Add host.
  const hostItems = (): MenuItems => [
    ...state.hosts.map((h) => {
      const { dot, word, down } = hostSt(h),
        n = waitingOf(h).length,
        working = h.sessions.filter((s) => s.status === 'working').length
      return {
        label: h.name,
        checked: h.name === curHost,
        title: h.error,
        act: () => h.name !== curHost && switchHost(h),
        glyph: <span className={`dot ${dot}`} />,
        note: !h.connected ? (
          [down, ...(h.error ? [sshReason(h.error)] : [])].join(' · ')
        ) : (
          <>
            {[word, ...(working ? [tn('side.working', working)] : [])].join(' · ')}
            {n > 0 && (
              <>
                {' '}
                · <span className="badge solid">{n}</span> {tn('side.needYou', n)}
              </>
            )}
          </>
        ),
        end: !h.connected && (
          <button
            className="sm"
            onClick={() => run(client.reconnectHost(h.name))}
          >
            {t('menu.reconnect')}
          </button>
        ),
      }
    }),
    ...(isRemote
      ? []
      : [
          null,
          ...(curH ? [{ label: t('side.hostActions', { host: curHost }), sub: hostMenu(curH) }] : []),
          { label: t('cmd.addHost'), glyph: <Icon name="plus" />, act: addHost },
        ]),
  ]
  // The status bar's summary: every host › project › workspace with its most urgent chat's mark. A host switches there
  // (a down one's Reconnect), a project opens, a workspace opens that chat (none: the workspace).
  const statusItems = (): MenuItems =>
    state.hosts.flatMap((h, i) => {
      const { dot, word } = hostSt(h),
        wss = h.workspaces.filter((w) => !w.archivedAt)
      return [
        ...(i ? [null] : []),
        {
          label: h.name,
          hint: word,
          title: h.error,
          act: () => h.name !== curHost && switchHost(h),
          glyph: <span className={`dot ${dot}`} />,
          end: !h.connected && (
            <button
              className="sm"
              onClick={() => run(client.reconnectHost(h.name))}
            >
              {t('menu.reconnect')}
            </button>
          ),
        },
        ...h.projects.flatMap((p) => [
          {
            label: p.name,
            act: () => pickProject(h.name, p.id),
            glyph: (
              <span className="mi-ind">
                <Icon
                  name="folder"
                  size={12}
                />
              </span>
            ),
          },
          ...byActivity(
            h,
            wss.filter((w) => w.projectId === p.id),
          ).map((w) => {
            const ss = h.sessions.filter((s) => s.workspace.id === w.id),
              s = urgentChat(h.name, ss),
              m = s && chatMark(h.name, s)
            return {
              label: wsLabel(w),
              hint: m && t(`mark.${m}`),
              act: () => (m ? pickChat(h.name, s!) : pickWs(h.name, w.id)),
              glyph: (
                <span className="mi-ind2">
                  <MarkGlyph m={m} />
                </span>
              ),
            }
          }),
        ]),
      ]
    })
  // A host's chats outside archived workspaces (the summary menu's) by mark, most urgent first: the status bar's counts.
  // bg counts as working: MarkGlyph draws both as the same spinner, so two counts would read as one state split in two.
  const markCounts = (h: HostState) =>
    MARKS.flatMap((m) => {
      if (m === 'bg') return []
      const n = h.sessions.filter((s) => {
        const c = chatMark(h.name, s)
        return (
          !h.workspaces.find((w) => w.id === s.workspace.id)?.archivedAt && (c === m || (m === 'working' && c === 'bg'))
        )
      }).length
      return n ? [{ m, n }] : []
    })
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
  const projectMenu = (h: HostState, p: Project): MenuItems => {
    const add = canAddWs(h, p) && h.connected
    return [
      { label: t('menu.newWs'), kbd: kbd('N'), disabled: !add, act: () => quickWs(h.name, p) },
      { label: t('menu.newWsDetails'), disabled: !add, act: () => createFrom(h.name, p) },
      null,
      ...(isRemote ? [] : [{ label: t('menu.openEditor'), act: () => openEditor(h.name, p.path) }]),
      { label: t('menu.copyPath'), hint: p.path, act: () => copy(`${h.name}:${p.path}`) },
      ...(isRemote
        ? []
        : [
            null,
            {
              label: t('menu.trust'),
              disabled: !h.connected,
              sub: (['ask', 'trusted', 'unsafe'] as const).map((m) => ({
                label: t(`trust.mode.${m}`),
                checked: p.trustMode === m,
                // trusted applies later edits unseen: confirm it like the TUI does
                act: () =>
                  m === 'trusted'
                    ? setOverlay({
                        k: 'confirm',
                        text: t('confirm.trusted', { name: p.name }),
                        label: t('trust.mode.trusted'),
                        danger: false,
                        act: () => setTrust(h.name, p, m),
                      })
                    : run(setTrust(h.name, p, m)),
              })),
            },
            { label: t('menu.projectSettings'), act: () => projectSettings(h.name, p) },
            null,
            { label: t('side.removeProject'), danger: true, act: () => removeProject(h, p) },
          ]),
    ]
  }
  const removeProject = (h: HostState, p: Project) => {
    const wss = h.workspaces.filter((w) => w.projectId === p.id)
    setOverlay({
      k: 'confirm',
      text: wss.length
        ? tn('confirm.removeProjectWs', wss.length, { name: p.name })
        : t('confirm.removeProject', { name: p.name }),
      act: () => call(h.name, 'project.remove', { id: p.id, force: true }),
    })
  }
  // A project on several hosts asks which one gets the new workspace (the selected workspace's host, else local, first).
  const addable = (g: Group) => g.on.filter(({ h, p }) => h.connected && canAddWs(h, p))
  // A host with two of the group's projects (two clones of one origin) names each by its path.
  const onName = (g: Group, h: HostState, p: Project) =>
    g.on.filter((x) => x.h === h).length > 1 ? `${h.name}:${p.path}` : h.name
  const hostPick = (g: Group, go: (h: HostState, p: Project) => void): MenuItems => {
    const on = addable(g),
      first = on.find((x) => x.h.name === wsRow?.host.name) ?? on.find((x) => x.h.name === 'local') ?? on[0]
    return [...on.filter((x) => x === first), ...on.filter((x) => x !== first)].map(({ h, p }) => ({
      label: t('side.onHost', { host: onName(g, h, p) }),
      act: () => go(h, p),
    }))
  }
  const newWs = (g: Group, at: Anchor) => {
    const go = (h: HostState, p: Project) => quickWs(h.name, p)
    const on = addable(g)
    if (on.length === 1) void go(on[0]!.h, on[0]!.p)
    else if (on.length) setCtx({ at, items: hostPick(g, go) })
  }
  // Not set up there: a clone of the origin (the new project joins this one), else a folder picked on that host.
  const addTo = (g: Group, host: string) => {
    const p = addToHost(call, g, host)
    if (!p) return addProject(host)
    notify(t('side.cloning', { name: g.name, host }))
    void run(p.then((x) => ok(t('side.cloned', { name: x.name, host }))))
  }
  const groupMenu = (g: Group): MenuItems => {
    const on = everywhere(state.hosts, g).on,
      missing = state.hosts.filter((h) => h.connected && !on.some((x) => x.h.name === h.name))
    const add = {
      label: t('side.addToHost'),
      disabled: isRemote || !missing.length,
      sub: missing.map((h) => ({ label: h.name, act: () => addTo(g, h.name) })),
    }
    const rename = {
      label: t('menu.rename'),
      disabled: isRemote || !g.on.some((x) => x.h.connected),
      act: () => setRenaming(`p${g.key}`),
    }
    if (g.on.length === 1) {
      const items = projectMenu(g.on[0]!.h, g.on[0]!.p),
        i = items.indexOf(null)
      return [...items.slice(0, i), add, rename, ...items.slice(i)] // with the new workspace items
    }
    const none = !addable(g).length
    return [
      { label: t('menu.newWs'), disabled: none, sub: hostPick(g, (h, p) => quickWs(h.name, p)) },
      { label: t('menu.newWsDetails'), disabled: none, sub: hostPick(g, (h, p) => createFrom(h.name, p)) },
      add,
      rename,
      // settings and remove per host up here too, not only in the host's submenu
      ...(isRemote
        ? []
        : g.on.map(({ h, p }) => ({
            label: t('menu.projectSettingsOn', { host: onName(g, h, p) }),
            act: () => projectSettings(h.name, p),
          }))),
      null,
      ...g.on.map(({ h, p }) => ({ label: onName(g, h, p), sub: projectMenu(h, p) })),
      ...(isRemote
        ? []
        : [
            null,
            ...g.on.map(({ h, p }) => ({
              label: t('side.removeProjectFrom', { host: onName(g, h, p) }),
              danger: true,
              act: () => removeProject(h, p),
            })),
          ]),
    ]
  }
  // A dirty tree is saved to a checkpoint either way.
  const removeWs = (h: HostState, w: Workspace) =>
    unlessBusy(
      (force) => call(h.name, 'workspace.remove', { id: w.id, ...(force && { force }) }),
      t('confirm.removeWsBusy', { name: wsLabel(w) }),
      t('confirm.removeWsForce'),
    )
  // Groups and pins (sidebar.ts): read at act time, a menu may outlive a change.
  const putWs = (k: string, to: Place) => (shelfOp({ t: 'place', key: k, where: to }), flashWs(k))
  const editGroup = (id: string, p: Partial<Pick<UserGroup, 'name' | 'color' | 'collapsed'>>) =>
    shelfOp({ t: 'group.edit', id, ...p })
  const newGroup = (k?: string) => {
    const gs = shelf().groups,
      id = `g${Date.now().toString(36)}`
    shelfOp({ t: 'group.create', id, name: t('side.groupName'), color: (gs.length % 6) + 1 })
    if (k) putWs(k, id)
    setRenaming(`g${id}`)
  }
  // Out of its group at once; Undo puts it back where it was in it.
  const ungroup = (k: string, g: UserGroup) => {
    const i = g.members.indexOf(k)
    putWs(k, null)
    // The group deleted since: it comes back holding this one; undoing that delete adds the rest.
    undoable(t('toast.ungrouped', { name: g.name }), () =>
      shelfOp(
        { t: 'group.create', id: g.id, name: g.name, color: g.color, collapsed: g.collapsed },
        { t: 'place', key: k, where: g.id, at: i },
      ),
    )
  }
  // At once; Undo brings it back as it was: its place in the list, name, colour and members in order.
  const deleteGroup = (g: UserGroup) => {
    const at = shelf().groups.findIndex((x) => x.id === g.id)
    shelfOp({ t: 'group.delete', id: g.id })
    undoable(t('toast.groupDeleted', { name: g.name }), () =>
      shelfOp(
        { t: 'group.create', id: g.id, name: g.name, color: g.color, collapsed: g.collapsed, at },
        ...g.members.map((key, j): Op => ({ t: 'place', key, where: g.id, at: j })),
      ),
    )
  }
  const shelfItems = (k: string): MenuItems => {
    const at = placeOf(shelf(), k),
      g = shelf().groups.find((x) => x.id === at)
    return [
      {
        label: t(at === 'pin' ? 'menu.unpin' : 'menu.pin'),
        kbd: kbd('P'),
        act: () => putWs(k, at === 'pin' ? null : 'pin'),
      },
      {
        label: t('menu.addToGroup'),
        sub: [
          ...shelf().groups.map((g) => ({
            label: g.name,
            checked: g.id === at,
            glyph: <span className={`tag t-${g.color}`} />,
            act: () => putWs(k, g.id),
          })),
          null,
          { label: t('menu.newGroup'), act: () => newGroup(k) },
        ],
      },
      ...(g ? [{ label: t('menu.removeFromGroup'), act: () => ungroup(k, g) }] : []),
    ]
  }
  const userGroupMenu = (g: UserGroup): MenuItems => [
    { label: t('menu.rename'), act: () => setRenaming(`g${g.id}`) },
    {
      label: t('menu.color'),
      sub: [1, 2, 3, 4, 5, 6].map((c) => ({
        label: `${t('menu.color')} ${c}`,
        bare: true,
        checked: g.color === c,
        glyph: <span className={`tag t-${c}`} />,
        act: () => editGroup(g.id, { color: c }),
      })),
    },
    null,
    { label: t('menu.deleteGroup'), danger: true, act: () => deleteGroup(g) },
  ]
  // Pin and group, move, archive or restore.
  const placeItems = (h: HostState, w: Workspace): MenuItems => {
    const to = state.hosts.filter((x) => x.connected && x.name !== h.name)
    return [
      ...(w.archivedAt ? [] : shelfItems(key(h.name, w.id))),
      ...(w.mode === 'worktree' && !w.archivedAt && to.length && !isRemote
        ? [
            {
              label: t('move.menu'),
              disabled: !h.connected,
              sub: to.map((x) => ({
                label: x.name,
                act: () => setOverlay({ k: 'move', host: h.name, ws: w, to: x.name }),
              })),
            },
          ]
        : []),
      ...(w.mode !== 'worktree'
        ? []
        : w.archivedAt
          ? [{ label: t('side.restore'), disabled: !h.connected, act: () => restoreWs(h, w) }]
          : [{ label: t('cmd.archive'), kbd: kbd('A'), disabled: !h.connected, act: () => archiveWs(h, w) }]),
    ]
  }
  const wsMenu = (h: HostState, w: HostState['workspaces'][number]): MenuItems => {
    const ss = rows().filter((r) => r.host.name === h.name && r.session.workspace.id === w.id)
    // the sidebar row's and the header's (by the crumb): one list, frequent first, Remove last
    if (isRemote)
      return [
        { label: t('cmd.newChat'), disabled: !h.connected, act: () => (pickWs(h.name, w.id), setCompose(true)) },
        { label: t('menu.showChanges'), act: () => (pickWs(h.name, w.id), showChanges()) },
        null,
        { label: t('menu.rename'), disabled: !h.connected, act: () => setRenaming(`w${key(h.name, w.id)}`) },
        ...(w.branch ? [{ label: t('menu.copyBranch'), hint: w.branch, act: () => copy(w.branch!) }] : []),
        null,
        ...placeItems(h, w),
      ]
    return [
      {
        label: t('cmd.newChat'),
        kbd: kbd('n'),
        disabled: !h.connected,
        act: () => (pickWs(h.name, w.id), setCompose(true)),
      },
      {
        label: t('cmd.shell'),
        kbd: kbd('t'),
        disabled: !h.connected,
        act: () => (pickWs(h.name, w.id), dock.add({ host: h.name, id: w.id, dir: w.dir })),
      },
      {
        label: t('bar.openIn', { editor: EDITORS[prefs().editor]() }),
        kbd: kbd('e'),
        act: () => openEditor(h.name, w.dir),
      },
      { label: t('menu.openWith'), sub: editorItems(h.name, w.dir).slice(0, 3) },
      ...(w.port !== undefined
        ? [
            {
              label: t('menu.openPort', { port: w.port }),
              title: t('bar.portTip', { port: w.port }),
              act: () => links.open(`http://localhost:${w.port}`, h.name),
            },
          ]
        : []),
      // a view (ViewSettings): built first unless ready, then opened from the host
      ...viewsOf(h, w.projectId).map((name) => ({
        label: t('menu.view', { name }),
        title: t('view.openTip', { name }),
        disabled: !h.connected,
        act: () => wsViewOpen(h.name, w, name),
      })),
      { label: t('menu.showChanges'), act: () => (pickWs(h.name, w.id), showChanges()) },
      {
        label: t('review.action'),
        title: t('review.tip'),
        disabled: !h.connected || !ss.some((r) => !r.session.reviewOf),
        act: () => review(h.name, w.id),
      },
      null,
      { label: t('menu.rename'), kbd: 'F2', disabled: !h.connected, act: () => setRenaming(`w${key(h.name, w.id)}`) },
      { label: t('menu.copyPath'), hint: tilde(h.name, w.dir), act: () => copy(w.dir) },
      ...(w.branch ? [{ label: t('menu.copyBranch'), hint: w.branch, act: () => copy(w.branch!) }] : []),
      null,
      ...placeItems(h, w),
      null,
      {
        label: t('side.removeWs'),
        danger: true,
        act: () =>
          setOverlay({
            k: 'confirm',
            text:
              (ss.length
                ? tn('confirm.removeWsChats', ss.length, { name: wsLabel(w) })
                : t('confirm.removeWs', { name: wsLabel(w) }))
              + (w.mode === 'worktree' ? t('confirm.removeWsTree', { dir: w.dir }) : ''),
            act: () => removeWs(h, w),
          }),
      },
    ]
  }
  // A workspace row's hover card (WsPeek): after 400 ms of a mouse over it or keyboard focus on it (not touch); gone on
  // leaving, a press or Esc.
  const peekSoon = (k: string, el: HTMLElement) => (
    clearTimeout(peekTimer.current),
    (peekTimer.current = setTimeout(() => setCard({ k, at: el.getBoundingClientRect() }), 400))
  )
  const unpeek = () => (clearTimeout(peekTimer.current), setCard(null))
  const peekAt =
    card
    && state.hosts.flatMap((h) => h.workspaces.map((w) => ({ h, w }))).find((x) => key(x.h.name, x.w.id) === card.k)
  // A chat tab's: what acts on this chat only (the workspace's are by the crumb).
  const chatMenu = (r: Row): MenuItems =>
    isRemote
      ? [
          { label: t('cmd.interrupt'), disabled: !canInterrupt(r.key, r.session.status), act: () => interrupt(r) },
          {
            label: t('ctx.compact'),
            disabled: !r.host.connected || busy(r),
            act: () => run(call(r.host.name, 'session.compact', { session: r.session.id })),
          },
          null,
          { label: t(pinnedChat(r.key) ? 'menu.unpin' : 'menu.pin'), act: () => pinChat(r.key) },
          { label: t('menu.rename'), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
          { label: t('menu.copyId'), act: () => copy(r.session.id) },
        ]
      : [
          {
            label: t('cmd.interrupt'),
            kbd: kbd('.'),
            disabled: !canInterrupt(r.key, r.session.status),
            act: () => interrupt(r),
          },
          {
            label: t('cmd.handoff'),
            disabled: busy(r),
            hint: busy(r) ? t('handoff.busy') : undefined,
            act: () => continueWith(r),
          },
          ...(r.session.reviewOf
            ? []
            : [
                {
                  label: t('review.action'),
                  title: t('review.tip'),
                  disabled: !r.host.connected,
                  act: () => review(r.host.name, r.session.workspace.id, r.session.id),
                },
              ]),
          { label: t('cmd.native'), kbd: kbd('o'), act: () => (pickChat(r.host.name, r.session), run(native(r))) },
          {
            label: t(remoteBusy.has(r.key) ? 'remote.switching' : 'remote.title'),
            checked: !!r.session.remote,
            disabled: remoteBusy.has(r.key) || !r.host.connected,
            title: t(r.session.remote ? 'remote.offTip' : 'remote.onTip'),
            act: () => remote(r),
          },
          ...(r.session.remote
            ? [
                {
                  label: r.session.remote.replace(/^https:\/\//, ''),
                  title: t('remote.linkTip'),
                  act: () => links.open(r.session.remote!, r.host.name),
                },
              ]
            : []),
          null,
          { label: t(pinnedChat(r.key) ? 'menu.unpin' : 'menu.pin'), act: () => pinChat(r.key) },
          { label: t('menu.rename'), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
          { label: t('menu.copyId'), act: () => copy(r.session.id) },
          null,
          { label: t('cmd.removeChat'), kbd: kbd('Backspace'), danger: true, act: () => remove(r) },
        ]

  // Palette: everything findable, in group order; recent workspaces first.
  function paletteItems(q: string): (PickItem & { run: () => void })[] {
    const wss = state.hosts.flatMap((h) =>
      h.workspaces.map((w) => ({ h, w, p: h.projects.find((p) => p.id === w.projectId) })),
    )
    const wsItem =
      (group: string) =>
      ({ h, w, p }: (typeof wss)[number]) => ({
        id: `${group}${key(h.name, w.id)}`,
        group,
        label: `${p?.name ?? '?'} › ${wsLabel(w)}`,
        hint: `${h.name}${w.branch ? ` · ${w.branch}` : ''}`,
        keywords: `${h.name} ${w.name}`,
        run: () => pickWs(h.name, w.id),
        glyph: (
          <MarkGlyph
            m={
              marksOf(
                h.name,
                h.sessions.filter((s) => s.workspace.id === w.id),
              ).mark
            }
          />
        ),
      })
    const found = find(q),
      now = Date.now()
    return [
      ...(!isRemote && (q.startsWith('/') || q.startsWith('~'))
        ? [
            {
              id: 'addAt',
              group: t('pal.actions'),
              label: t('pal.addAt', { path: q, host: curHost }),
              keywords: '',
              run: () => addProject(curHost, q),
            },
          ]
        : []),
      ...prefs()
        .recent.flatMap((k) => wss.filter((x) => key(x.h.name, x.w.id) === k))
        .map(wsItem(t('pal.recent'))),
      // find's order: best match, then most recent.
      ...found.flatMap((x) =>
        x.session
          ? [
              {
                id: `c${x.key}`,
                group: t('pal.chats'),
                label: hitPath(x),
                hint: `${x.host.name} · ${x.session.agent} · ${ago(now - x.at)}`,
                glyph: (
                  <MarkGlyph
                    m={x.mark}
                    released={x.session.status === 'released'}
                  />
                ),
                cls: `st-${x.session.status}`,
                keywords: `${x.host.name} ${x.ws.name} ${x.ws.branch ?? ''} ${x.session.id} ${x.session.agent}`,
                run: (
                  (s) => () =>
                    pickChat(x.host.name, s)
                )(x.session),
              },
            ]
          : [],
      ),
      ...found
        .filter((x) => !x.session && !x.ws.archivedAt)
        .map((x) => ({
          id: `${t('pal.workspaces')}${x.key}`,
          group: t('pal.workspaces'),
          label: hitPath(x),
          hint: `${x.host.name}${x.ws.branch ? ` · ${x.ws.branch}` : ''}${x.at ? ` · ${ago(now - x.at)}` : ''}`,
          glyph: (
            <MarkGlyph
              m={x.mark}
              n={x.unread}
            />
          ),
          keywords: `${x.host.name} ${x.ws.name}`,
          run: () => pickWs(x.host.name, x.ws.id),
        })),
      // Open PRs: one in this workspace's stack switches here, one some workspace has opens it, else a new one.
      ...state.hosts.flatMap((h) =>
        (h.connected ? h.projects : []).flatMap((p) =>
          prsOf(h.name, p.id)
            .filter((x) => x.state === 'open')
            .map((x) => {
              const w = h.workspaces.find(
                (w) => w.projectId === p.id && !w.archivedAt && prOf([x], w.branch, w.createdAt),
              )
              const sw = !w && !isRemote && wsRow?.host.name === h.name && curStack?.includes(x) // workspace.switch: not from a paired device
              return {
                id: `pr${h.name}/${p.id}#${x.number}`,
                group: t('pal.prs'),
                label: `#${x.number} ${x.title}`,
                hint: `${p.name} · ${x.head} · ${w ? t('pal.prOpen', { name: wsLabel(w) }) : sw ? t('pal.prSwitch') : t('pal.prCreate')}`,
                glyph: <span className={`dot ${x.draft ? '' : 'ok'}`} />,
                keywords: `${h.name} ${p.name} ${x.head} ${x.author} pr`,
                run: () =>
                  w
                    ? pickWs(h.name, w.id)
                    : sw
                      ? run(switchPr(h, wsRow!.ws, x))
                      : run(createWs(h.name, p, { mode: 'worktree', pr: x.number })),
              }
            }),
        ),
      ),
      ...cmds
        .filter((c) => !c.off && c.id !== 'palette' && (c.id !== 'labs' || labsTyped(q)))
        .map((c) => ({
          id: c.id,
          group: t('pal.actions'),
          label: c.label,
          kbd: kbd(c.key) ?? c.bare,
          keywords: c.keywords,
          run: c.run,
        })),
      ...state.hosts.flatMap((h) =>
        h.projects
          .flatMap((p) => [
            ...(canAddWs(h, p) && h.connected
              ? [
                  {
                    id: `nw${h.name}/${p.id}`,
                    label: t('pal.newWsIn', { name: p.name }),
                    hint: h.name,
                    run: () => quickWs(h.name, p),
                  },
                ]
              : []),
            ...(isRemote
              ? []
              : [
                  {
                    id: `ps${h.name}/${p.id}`,
                    label: t('pal.projectSettings', { name: p.name }),
                    hint: h.name,
                    run: () => projectSettings(h.name, p),
                  },
                ]),
          ])
          .map((x) => ({ ...x, group: t('pal.projects'), keywords: h.name })),
      ),
      // a paired device: no hosts' actions (projects, settings, logins: a terminal)
      ...(isRemote ? [] : state.hosts).flatMap((h) =>
        [
          ...(h.connected
            ? [{ id: `ap${h.name}`, label: t('pal.addProjectOn', { host: h.name }), run: () => addProject(h.name) }]
            : []),
          {
            id: `hs${h.name}`,
            label: t('pal.hostSettings', { host: h.name }),
            run: () => settings('agents', { host: h.name }),
          },
          ...(h.connected
            ? loginsOf(h).map(({ a, device }) => ({
                id: `${device ? 'ld' : 'li'}${h.name}${a}`,
                label: device
                  ? t('pal.loginDevice', { host: h.name })
                  : t('pal.login', { agent: loginName(a), host: h.name }),
                run: () => login(h.name, a, device),
              }))
            : []),
        ].map((x) => ({ ...x, group: t('pal.hosts') })),
      ),
    ]
  }

  const chatKeys = new Set(chats.map((c) => c.key))
  const wsTabs = tabs.filter((t) => !t.k || chatKeys.has(t.k))
  const activeTab = wsTabs.find((t) => view === `t${t.id}`)
  const noProjects = state.hosts.every((h) => !h.projects.length)
  const connecting = !curH || (!curH.connected && !curH.error && !curH.projects.length) // nothing to list until it answers
  const localSt = noProjects ? peekStatus('local') : null // first launch: say when no agent is installed
  const behind = overlay?.k === 'settings' // full screen: what it covers takes no focus, keys or clicks
  const noSend = (missing && !bang) || offline || hostDown
  const sendTip = offline
    ? t('chat.sendOffline')
    : hostDown
      ? t('chat.sendHostDown', { host: wsRow!.host.name })
      : noSend
        ? t('loadout.notInstalled', { agent: sendAgent!, host: wsRow!.host.name })
        : undefined
  const sendWarn = missing && !bang && wsRow && sendAgent && (
    <div
      className="banner warn agent-missing"
      role="alert"
    >
      <span className="grow">{t('chat.agentMissing', { agent: sendAgent, host: wsRow.host.name })}</span>
      {installable(sendAgent) && !isRemote && (
        <button onClick={() => install(wsRow.host.name, sendAgent)}>{t('install.button')}</button>
      )}
      {!isRemote && (
        <button
          className="link"
          onClick={() => settings('agents', { host: wsRow.host.name, agent: sendAgent })}
        >
          {t('chat.agentSettings')}
        </button>
      )}
    </div>
  )
  // What both composers share; why: a refused Send's reason under it (a missing agent has the banner above).
  const composer = {
    warn: sendWarn,
    slash,
    att,
    input,
    text,
    setText,
    send,
    sendOff: noSend,
    sendTip,
    why: offline ? sendTip : undefined,
  } // a down host: the banner over the chat
  // The composer: a new chat's or the chat's, under the chat or All changes.
  const composerEl = composing ? (
    <Composer
      {...composer}
      rows={phone ? 1 : 4}
      placeholder={t(phone ? 'chat.whatToDoPhone' : 'chat.whatToDo', { name: wsLabel(wsRow!.ws) })}
      mode={PLAN_AGENTS.includes(agent) && newPlan ? 'plan' : undefined}
      // the first chat ever: say once what the default means and where it changes
      // a device keeps the project's plan default (serve --remote refuses plan: false): no badge to drop it
      plan={
        PLAN_AGENTS.includes(agent) && !isRemote ? { on: newPlan, set: (on) => setPlan(on ? 'on' : 'off') } : undefined
      }
      onKey={(e) => PLAN_AGENTS.includes(agent) && !isRemote && planKey(e, () => setPlan(newPlan ? 'off' : 'on'))}
      note={
        !prefs().bypassNoted
        && (perm || defPerm) === 'bypass' && <div className="small bypass-note">{t('chat.bypassFirst')}</div>
      }
      chips={
        <>
          {!isRemote && (
            <PermChip
              value={perm}
              set={setPerm}
              def={defPerm}
              prefix={t('common.permission')}
            />
          )}
          <span className="dim small hint">{t(cur ? 'chat.composeHintBack' : 'chat.composeHint')}</span>
        </>
      }
      // a paired device: the project's agent, model and permission, no agent options (serve --remote refuses them)
      model={
        isRemote ? undefined : (
          <>
            <ModelMenu
              call={call}
              host={wsRow!.host.name}
              project={project?.id}
              value={pickSel}
              set={setSel}
              editLoadout={() => settings('models')}
              options={pickOpts}
              setOption={(id, v) => {
                const { [id]: _, ...rest } = pickOpts
                setNewOpts({ key: optsKey, v: v === null ? rest : { ...rest, [id]: v } })
              }}
              openAgent={(a) => settings('agents', { host: wsRow!.host.name, agent: a })}
            />
            <ContextChip
              client={client}
              host={wsRow!.host.name}
              agent={pickSel.agent}
              open={overlay?.k === 'usage'}
              setOpen={(o) => setOverlay(o ? { k: 'usage' } : null)}
              keyHint={kbd('u')!}
              details={() => settings('agents', { host: wsRow!.host.name, agent: pickSel.agent })}
            />
          </>
        )
      }
    />
  ) : cur ? (
    <Composer
      {...composer}
      rows={phone ? 1 : 3}
      placeholder={
        phone
          ? t('chat.placeholderPhone')
          : pending
            ? t('chat.approvalPlaceholder')
            : cur.session.plan
              ? t('chat.planPlaceholder', { agent: cur.session.agent })
              : t('chat.placeholder')
      }
      mode={bang ? 'shell' : cur.session.plan ? 'plan' : undefined}
      plan={
        PLAN_AGENTS.includes(cur.session.agent) && !isRemote ? { on: !!cur.session.plan, set: chatPlan } : undefined
      }
      strip={
        <RunningStrip
          client={client}
          host={cur.host.name}
          session={cur.session}
          events={events}
        />
      }
      onKey={(e) => {
        if (e.key === 'Escape' && (pending || held)) return (e.currentTarget.blur(), true) // y / n / a answer from outside the text
        if (PLAN_AGENTS.includes(cur.session.agent) && planKey(e, () => chatPlan(!cur.session.plan))) return true
        histKey(e)
      }}
      chips={<>{bang && <span className="small hint shell-hint">{t('shell.mode')}</span>}</>}
      model={
        isRemote ? undefined : (
          <>
            <ModelMenu
              call={call}
              host={cur.host.name}
              project={project?.id}
              fixed={cur.session.agent}
              value={chatSel(cur)}
              set={(m) => switchModel(cur, m)}
              busy={busy(cur) ? t('handoff.busy') : undefined}
              handoff={handoffReq?.k === cur.key ? handoffReq.n : undefined}
              editLoadout={() => settings('models')}
              openAgent={(a) => settings('agents', { host: cur.host.name, agent: a })}
              note={noted === cur.key ? t('models.nextTurn') : undefined}
              options={cur.session.options}
              setOption={(id, v) =>
                run(
                  call(cur.host.name, 'session.configure', { session: cur.session.id, options: { [id]: v } }).then(() =>
                    setNoted(cur.key),
                  ),
                )
              }
            />
            <ContextChip
              client={client}
              host={cur.host.name}
              agent={cur.session.agent}
              session={cur.session}
              cost={prefs().showCost ? cost : undefined}
              open={overlay?.k === 'usage'}
              setOpen={(o) => setOverlay(o ? { k: 'usage' } : null)}
              keyHint={kbd('u')!}
              compact={
                busy(cur) ? undefined : () => run(call(cur.host.name, 'session.compact', { session: cur.session.id }))
              }
              details={() => settings('agents', { host: cur.host.name, agent: cur.session.agent })}
            />
          </>
        )
      }
      stop={
        canInterrupt(cur.key, cur.session.status)
        && !text.trim()
        && !att.atts.length && (
          <button
            className="sm icon-only"
            title={`${t('cmd.interrupt')} (${kbd('.')})`}
            aria-label={t('cmd.interrupt')}
            onClick={() => interrupt()}
          >
            <Icon
              name="stop"
              size={12}
            />
          </button>
        )
      }
    />
  ) : null
  // The phone's tabs are the overlays: Factory's Needs you and line, Work; Chats is none, at the list.
  const phoneTab: PhoneTab =
    overlay?.k === 'factory' ? (overlay.fv === 'needs' ? 'needs' : 'factory') : overlay?.k === 'work' ? 'work' : 'chats'
  const goTab = (x: PhoneTab) =>
    x === 'chats'
      ? (setOverlay(null), setPane('list'))
      : x === 'work'
        ? setOverlay({ k: 'work' })
        : openFactory(x === 'needs' ? 'needs' : 'line')
  const sideActions: SideActions = {
    call,
    hostItems,
    settings: () => settings(),
    palette: (q) => setOverlay({ k: 'palette', q }),
    addProject: () => addProject(),
    quickWs,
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
    archiveWs,
    restoreWs,
    prFor,
    showRun,
    peekSoon,
    unpeek,
    work: { n: workN, on: working, open: () => setOverlay({ k: 'work' }) },
    report: { on: overlay?.k === 'report', open: () => setOverlay({ k: 'report' }) },
    factory: {
      on: overlay?.k === 'factory',
      fv: overlay?.k === 'factory' ? (overlay.fv ?? 'line') : 'line',
      n: facN,
      open: openFactory,
    },
  }

  return (
    <div
      className={`app${working || overlay?.k === 'report' || overlay?.k === 'factory' || overlay?.k === 'view' ? ' on-work' : ''}${phone ? ` phone pane-${pane === 'side' && !wsRow ? 'list' : pane}` : leftOpen ? '' : ' left-off'}`}
    >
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
        wsKey={wsKey}
        projSel={projSel}
        flash={flash}
        renaming={renaming}
        card={card}
        a={sideActions}
      />

      <main
        className="main"
        inert={behind}
      >
        <div
          className="bar"
          data-tauri-drag-region
        >
          {phone ? (
            <IconButton
              icon="arrowLeft"
              className="phone-back"
              label={t('phone.back')}
              onClick={() => setPane('list')}
            />
          ) : (
            <IconButton
              icon="panelLeft"
              className={`side-toggle${leftOpen ? ' on' : ''}`}
              aria-pressed={leftOpen}
              label={t('bar.left')}
              onClick={cmd('sidebar').run}
            />
          )}
          {wsRow
            && !(activeTab && !activeTab.k) && ( // a host's tab (login, install) is no workspace's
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
                      open={isRemote ? undefined : () => projectSettings(wsRow.host.name, project)}
                    />
                  )}
                  <span className="tt">
                    {wsLabel(wsRow.ws) === project?.name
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
                          {t('review.chip', { mark: v.pass === null ? '…' : v.pass ? '✓' : '✗', n: v.round })}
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
              </>
            )}
          <div className="tabrow">
            <Tabs>
              {/* first, before the chats; an icon and the file count, named by its tooltip */}
              {allOpen && wsRow && (
                <Tab
                  on={view === 'changes'}
                  onClick={() => setView('changes')}
                  close={() => (setAllOpen(false), setView((v) => (v === 'changes' ? 'chat' : v)))}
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
              {chats.map((c) => {
                const m = chatMark(c.host.name, c.session)
                const title = c.session.title.replace(/\s+/g, ' ').trim() || c.session.id // one line, also for titles made before hostd kept only the first
                const of = checkOf(c.session),
                  ofS = checked(c.session) // a checker: named less its chat's title, the tab before
                if (renaming === `c${c.key}`)
                  return (
                    <Rename
                      key={c.key}
                      value={c.session.title}
                      label={t('rename.chat')}
                      done={() => setRenaming(null)}
                      save={(v) => call(c.host.name, 'session.rename', { session: c.session.id, title: v })}
                    />
                  )
                const on = view === 'chat' && !composing && c === cur,
                  pin = pinnedChat(c.key)
                return (
                  // a mark's glyph only when there is one (an idle tab keeps no slot); working is the underline's sweep instead.
                  // close: remove() asks first; Delete on the tab does the same. A pinned tab has neither, only its menu's.
                  <Tab
                    key={c.key}
                    on={on}
                    close={c.host.connected && !pin && !isRemote ? () => remove(c) : undefined}
                    closeLabel={t('cmd.removeChat')}
                    extra={
                      <MenuButton
                        className="x more"
                        label={`${t('menu.more')}: ${title}`}
                        items={() => chatMenu(c)}
                      >
                        <Icon name="more" />
                      </MenuButton>
                    }
                    onDoubleClick={() => c.host.connected && setRenaming(`c${c.key}`)}
                    className={`chat-tab st-${c.session.status}${of ? ' check' : ''}${m ? ` mk-${m}` : ''}${isUnread(c.key) ? ' unread' : ''}${dragChat?.to === c.key && dragChat.k !== c.key ? (dragChat.after ? ' drop-r' : ' drop-l') : ''}`}
                    title={`${of ? t(c.session.reviewOf ? 'check.reviews' : 'check.inspects', { title: ofS?.title ?? of }) : title}\n${c.session.agent} · ${t(`status.${c.session.status}`)} ·${ago(Date.now() - lastActive(c.host.name, c.session))}\n${t('rename.tip')}`}
                    draggable
                    onDragStart={(e) => (
                      (e.dataTransfer.effectAllowed = 'move'),
                      e.dataTransfer.setData('text/x-dd-chat', c.key),
                      setDragChat({ k: c.key })
                    )}
                    onDragOver={(e) => {
                      if (!dragChat) return
                      e.preventDefault()
                      const r = e.currentTarget.getBoundingClientRect(),
                        after = e.clientX > r.left + r.width / 2
                      if (dragChat.to !== c.key || dragChat.after !== after)
                        setDragChat({ ...dragChat, to: c.key, after })
                    }}
                    onDrop={(e) => (e.preventDefault(), dropChat())}
                    onDragEnd={() => setDragChat(null)}
                    onClick={() => pickChat(c.host.name, c.session)}
                    {...menuOn(() => chatMenu(c))}
                    onKeyDown={(e) =>
                      c.host.connected
                      && !pin
                      && !isRemote
                      && (e.key === 'Delete' || e.key === 'Backspace')
                      && (e.preventDefault(), remove(c))
                    }
                  >
                    {pin && (
                      <Icon
                        name="pin"
                        size={12}
                      />
                    )}
                    {of && (
                      <Icon
                        name="eye"
                        size={12}
                      />
                    )}
                    {m && m !== 'working' && <MarkGlyph m={m} />}
                    <span className="tt">{of ? checkTitle(c.session, ofS) : title}</span>
                  </Tab>
                )
              })}
              {wsTabs.map((x) => (
                <Tab
                  key={x.id}
                  on={view === `t${x.id}`}
                  onClick={() => setView(`t${x.id}`)}
                  close={() => closeTab(x.id)}
                >
                  {t(...x.title)}
                </Tab>
              ))}
            </Tabs>
            <button
              className={`new-chat${composing && view === 'chat' ? ' on' : ''}`}
              disabled={!wsRow}
              aria-label={t('cmd.newChat')}
              title={`${t('cmd.newChat')} (${kbd('n')})`}
              onClick={newChat}
            >
              <Icon name="plus" />
            </button>
            {wsRow && !isRemote && (
              <ChatHistory
                key={wsKey}
                call={call}
                host={wsRow.host.name}
                ws={wsRow.ws.id}
                done={(s) => pickChat(wsRow.host.name, s)}
              />
            )}
          </div>
          <div className="acts">
            {/* the right column (panel over dock) as one, ⌘D; ⌘J folds the dock. A phone's: its own pane */}
            <IconButton
              icon="panelRight"
              className={rightOpen && !phone ? 'on' : ''}
              aria-pressed={phone ? undefined : rightOpen}
              disabled={!wsRow}
              label={t('bar.side')}
              onClick={phone ? () => setPane('side') : toggleSide}
            />
          </div>
        </div>
        {!client.connected() && (
          <div
            className="banner warn flat"
            role="status"
          >
            <span className="grow">{t('bar.disconnected')}</span>
            {isRemote && (
              <button
                className="sm"
                onClick={() => void client.reconnect()}
              >
                {t('menu.reconnect')}
              </button>
            )}
          </div>
        )}
        {client.connected() && hostDown && (
          <div
            className="banner warn flat"
            role="status"
          >
            <span className="grow">{t('chat.hostDown', { host: wsRow!.host.name })}</span>
            <button
              className="sm"
              onClick={() => run(client.reconnectHost(wsRow!.host.name))}
            >
              {t('menu.reconnect')}
            </button>
          </div>
        )}
        {wsRow?.ws.archivedAt && (
          <div className="banner warn flat">
            {wsRow.ws.movedTo ? t('move.archivedNote', { host: wsRow.ws.movedTo.host }) : t('side.archivedNote')}{' '}
            <button
              className="link"
              disabled={!wsRow.host.connected}
              onClick={() => restoreWs(wsRow.host, wsRow.ws)}
            >
              {t('side.restore')}
            </button>
          </div>
        )}
        {view === 'chat'
          && lostOf(draftFor)
            .slice(0, 1)
            .map((x) => (
              <div
                key={x.id}
                className="banner warn flat"
                role="status"
              >
                <span className="grow">{t('lost.notice')}</span>
                <button
                  className="sm"
                  onClick={() => run(client.lostText(x.id).then((r) => r.text !== null && copy(r.text)))}
                >
                  {t('lost.copy')}
                </button>
                <button
                  className="sm"
                  onClick={() => dismissLost(x.id)}
                >
                  {t('lost.dismiss')}
                </button>
              </div>
            ))}
        {view === 'chat' && !composing && cur && lane && (
          <LanePin
            pin={lane.pin}
            mine={lane.mine}
            open={() => (showPanel('ticket'), phone && setPane('side'))}
          />
        )}
        {view === 'chat'
          && (composing ? (
            <div className="compose">
              <div className="empty-chat">
                <span
                  className="logo"
                  role="img"
                  aria-label="duckdock"
                />
                <p>{t('chat.listening')}</p>
              </div>
              {composerEl}
            </div>
          ) : cur ? (
            <Boundary key={cur.key}>
              <HostDown.Provider value={hostDown}>
                <LinkHost.Provider value={cur.host.name}>
                  <OpenEvent.Provider value={isRemote ? undefined : (seq) => void run(openEvent(seq))}>
                    <ReviewAct.Provider
                      value={{
                        open: (path) => showChanges(path),
                        dismiss: (finding, reason) =>
                          run(
                            call(cur.host.name, 'workspace.review_dismiss', {
                              session: cur.session.id,
                              finding,
                              reason,
                            }),
                          ),
                      }}
                    >
                      <Deliver.Provider
                        value={{
                          keyed: held?.id,
                          act: (id, deliver) =>
                            void run(call(cur.host.name, 'session.deliver', { session: cur.session.id, id, deliver })),
                        }}
                      >
                        <Chat
                          key={cur.key}
                          k={cur.key}
                          lane={lane ? laneFeed(lane, events) : undefined}
                          events={events}
                          agent={cur.session.agent}
                          status={cur.session.status}
                          ws={wsLabel(wsRow!.ws)}
                          dir={tilde(cur.host.name, cur.session.workspace.dir)}
                          approve={answer}
                          changes={() => showChanges()}
                          link={chatLink}
                          from={cur.session.handoffFrom}
                          checks={{
                            of: checkOf(cur.session)
                              ? { id: checkOf(cur.session)!, how: cur.session.reviewOf ? 'reviews' : 'inspects' }
                              : undefined,
                            by: chats
                              .filter((c) => checkOf(c.session) === cur.session.id)
                              .map((c) => ({
                                title: checkTitle(c.session, cur.session),
                                open: () => pickChat(c.host.name, c.session),
                              })),
                          }}
                          fork={isRemote ? undefined : forkAt(cur)}
                          retry={retry || undefined}
                          image={(id) => call(cur.host.name, 'session.image', { session: cur.session.id, id })}
                          strip={pending?.id}
                          hidden={!!overlay && overlay.k !== 'usage'}
                          asking={cur.session.asking}
                          answerAsk={(text) => {
                            // the card's the call itself (refused: its text stays), the error shown aside
                            const a = cur.session.asking
                              ? call(cur.host.name, 'factory.answer', {
                                  project: cur.session.asking.project,
                                  key: cur.session.asking.key,
                                  text,
                                })
                              : Promise.reject(new Error(t('factory.answerGone')))
                            void run(a)
                            return a
                          }}
                        />
                      </Deliver.Provider>
                    </ReviewAct.Provider>
                  </OpenEvent.Provider>
                </LinkHost.Provider>
                {pending && (
                  <ApprovalStrip
                    key={pending.id}
                    ask={pending}
                    approve={answer}
                    plan={planAct}
                    waiting={waiting.length ? { n: waiting.length, jump: nextWaiting } : undefined}
                  />
                )}
                {quest && (
                  <QuestionCard
                    key={`${cur.key}/${quest.id}`}
                    q={quest}
                    answer={(answers) =>
                      cur.host.connected
                      && run(call(cur.host.name, 'session.answer', { session: cur.session.id, id: quest.id, answers }))
                    }
                  />
                )}
              </HostDown.Provider>
              {openTodos(cur.session) && (
                <TodoStrip
                  key={cur.key}
                  items={cur.session.todos!}
                />
              )}
              {composerEl}
            </Boundary>
          ) : (
            <div className="empty">
              {bare ? (
                <>
                  <p>
                    <b>{bare.p.name}</b>{' '}
                    <span className="dim">
                      {bare.h.name}:{bare.p.path}
                    </span>
                  </p>
                  <p className="dim">{t('empty.noWs')}</p>
                  <div className="actions">
                    <button
                      className="primary"
                      disabled={!bare.h.connected || !canAddWs(bare.h, bare.p)}
                      onClick={() => quickWs(bare.h.name, bare.p)}
                    >
                      <Icon
                        name="plus"
                        size={12}
                      />{' '}
                      {t('empty.newWs')} <kbd>{kbd('N')}</kbd>
                    </button>
                    <button
                      disabled={!bare.h.connected || !canAddWs(bare.h, bare.p)}
                      onClick={() => createFrom(bare.h.name, bare.p)}
                    >
                      {t('menu.newWsDetails')}
                    </button>
                  </div>
                </>
              ) : connecting ? (
                <p className="dim">{t('side.connectingTo', { host: curHost })}</p>
              ) : noProjects ? (
                <p>{t('empty.noProjects')}</p>
              ) : (
                <p className="dim">{t('chat.pick')}</p>
              )}
              {!bare && !isRemote && (
                <div className="actions">
                  <button
                    className="primary"
                    autoFocus={noProjects}
                    onClick={() => addProject('local')}
                  >
                    {t('empty.addLocal')} <kbd>{kbd('O')}</kbd>
                  </button>
                  <button onClick={addHost}>{t('cmd.addHost')}</button>
                </div>
              )}
              {noProjects && localSt && !isRemote && !AGENTS.some((a) => localSt.tools[a]) && (
                <p className="dim agents-none">
                  {t('empty.noAgents')}{' '}
                  <button
                    className="link"
                    onClick={() => settings('agents', { host: 'local' })}
                  >
                    {t('chat.agentSettings')}
                  </button>
                </p>
              )}
              <p className="dim">{t('empty.paletteHint')}</p>
            </div>
          ))}
        {view === 'changes' && wsRow && (
          <>
            <Boundary key={wsKey}>
              <Suspense fallback={<Empty>{t('panel.loadingDiff')}</Empty>}>
                <ChangesView
                  c={changes}
                  menu={{ dots, items: (f) => fileMenu(f.path, () => changes.show(f.path), f) }}
                  comment={comment}
                />
              </Suspense>
            </Boundary>
            {!phone && composerEl /* a phone's screen is the diff's */}
          </>
        )}
        <div
          className="terms"
          style={{ display: activeTab ? 'flex' : 'none' }}
        >
          {tabs.map((x) => (
            <Boundary
              key={x.id}
              close={() => closeTab(x.id)}
              hidden={x !== activeTab}
            >
              <Term
                client={client}
                host={x.host}
                argv={x.argv}
                relay={x.relay}
                active={x === activeTab}
                onExit={(code) => (patchTab(x.id, { note: x.note ?? ['tab.exited', { code }] }), x.onExit?.(code))}
              />
            </Boundary>
          ))}
          {activeTab?.note && (
            <div className="banner warn flat">
              <span className="grow">{t(...activeTab.note)}</span>
              {activeTab.retry && <button onClick={activeTab.retry}>{t('tab.retry')}</button>}
            </div>
          )}
        </div>
      </main>

      <Side
        client={client}
        d={dock}
        host={wsRow?.host.name}
        ws={wsRow?.ws}
        tick={tick}
        inert={behind}
        folded={folded}
        head={
          phone && pane === 'side' && wsRow ? (
            <div className="bar phone-side-bar">
              <IconButton
                icon="arrowLeft"
                className="phone-back"
                label={t('phone.backChat')}
                onClick={() => setPane('main')}
              />
              <span className="tt">
                {project && wsLabel(wsRow.ws) !== project.name
                  ? `${project.name} / ${wsLabel(wsRow.ws)}`
                  : wsLabel(wsRow.ws)}
              </span>
            </div>
          ) : undefined
        }
        acts={
          defScript && (
            <button
              className="x"
              title={`${t('bar.runTip', { name: scriptTitle(defScript), command: defScript.command })} (${kbd('r')})`}
              aria-label={cmd('run').label}
              onClick={cmd('run').run}
            >
              {defScript.running ? (
                <span className="ok">
                  <Icon
                    name="stop"
                    size={12}
                  />
                </span>
              ) : (
                <Icon
                  name="play"
                  size={12}
                />
              )}
            </button>
          )
        }
        panel={
          wsRow && (
            <Boundary key={wsKey}>
              <Panel
                client={client}
                host={wsRow.host.name}
                ws={wsRow.ws}
                tick={tick}
                tab={panel}
                setTab={setPanel}
                editor={(file) => openEditor(wsRow.host.name, wsRow.ws.dir, file)}
                confirm={confirm}
                st={wst}
                stErr={wstErr}
                branch={liveBranch}
                thePr={thePr}
                stack={thePrStack}
                changes={changes}
                open={showChanges}
                menu={{ on: menuOn, dots, file: fileMenu }}
                refresh={() => (
                  setTick((n) => n + 1),
                  project?.git && loadPrs(client, wsRow.host.name, project.id, true)
                )}
                pr={{
                  list: prList,
                  others: wsRow.host.workspaces.filter((w) => w.projectId === wsRow.ws.projectId),
                  switchTo: isRemote ? undefined : (x) => run(switchPr(wsRow.host, wsRow.ws, x)),
                  jump: (w) => pickWs(wsRow.host.name, w.id),
                  archive: () => archiveWs(wsRow.host, wsRow.ws),
                  fix:
                    cur && wsRow.host.connected
                      ? (text) => call(cur.host.name, 'session.send', { session: cur.session.id, text })
                      : undefined,
                }}
                ticket={
                  curTicket && tl && !tl.unset
                    ? { key: curTicket, view: () => client.tickets.view(curTicket, project?.origin ?? undefined) }
                    : undefined
                }
                work={
                  curTicket ? { key: curTicket, open: () => setOverlay({ k: 'work', item: curTicket }) } : undefined
                }
                lane={
                  lane && (
                    <LaneSide
                      lane={lane}
                      page={curTicket ? () => setOverlay({ k: 'work', item: curTicket }) : undefined}
                    />
                  )
                }
              />
            </Boundary>
          )
        }
      />

      {overlay?.k === 'work' && (
        <Boundary
          key="work"
          className="work"
          close={() => setOverlay(null)}
        >
          <Work
            client={client}
            item={overlay.item}
            setItem={(item) => setOverlay({ k: 'work', item })}
            close={() => setOverlay(null)}
            openChat={pickChat}
            start={(host, project, ticket) => setOverlay({ k: 'workspace', host, project, ticket })}
            factory={(pre) => openFactory(undefined, pre)}
            archive={archiveWs}
            menu={{ on: menuOn, dots, at: (at, items) => setCtx({ at, items }) }}
          />
        </Boundary>
      )}
      {overlay?.k === 'factory' && lab('factory') && (
        <Boundary
          key="factory"
          className="work"
          close={() => setOverlay(null)}
        >
          <Factory
            client={client}
            pre={overlay.pre}
            fv={overlay.fv}
            go={(fv) => openFactory(fv)}
            close={() => setOverlay(null)}
            openChat={pickChat}
            openTicket={(item) => setOverlay({ k: 'work', item })}
            setUp={facSetUp}
            onCounts={setFacN}
          />
        </Boundary>
      )}
      {overlay?.k === 'view' && (
        <Boundary
          key={viewKey(overlay)}
          className="work"
          close={() => setOverlay(null)}
        >
          <ViewPane
            client={client}
            v={overlay}
            close={() => setOverlay(overlay.back ?? null)}
          />
        </Boundary>
      )}
      {overlay?.k === 'report' && (
        <Boundary
          key="report"
          className="work"
          close={() => setOverlay(null)}
        >
          <Report
            client={client}
            close={() => setOverlay(null)}
          />
        </Boundary>
      )}

      <footer
        className="statusbar"
        inert={behind}
      >
        {state.hosts.map((h) => {
          const { dot, word } = hostSt(h)
          return (
            <button
              key={h.name}
              className={`ghost sbtn${h.name === curHost ? ' cur' : ''}`}
              title={[word, h.error].filter(Boolean).join(' · ')}
              onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: statusItems() })}
            >
              <span className={`dot ${dot}`} />
              <span className="mono">{h.name}</span>
              {h.connected ? (
                markCounts(h).map(({ m, n }) => (
                  <span
                    key={m}
                    className="sb-mark"
                  >
                    <MarkGlyph m={m} />
                    {n}
                  </span>
                ))
              ) : (
                <span className="dim">{word}</span>
              )}
            </button>
          )
        })}
        <span className="grow" />
        <span
          className="hints dim"
          aria-label={t('cmd.keys')}
        >
          <button
            className="ghost sbtn"
            onClick={cmd('keys').run}
          >
            <kbd>{kbd('/')}</kbd>
            {t('sbar.keys')}
          </button>
          <button
            className="ghost sbtn"
            onClick={cmd('palette').run}
          >
            <kbd>{kbd('k')}</kbd>
            {t('sbar.commands')}
          </button>
        </span>
      </footer>
      {phone && (
        <PhoneTabs
          on={phoneTab}
          go={goTab}
          needs={facN.needs}
          factory={lab('factory')}
        />
      )}
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
      {card && peekAt && (
        <WsPeek
          h={peekAt.h}
          w={peekAt.w}
          pr={prFor(peekAt.h.name, peekAt.w)}
          at={card.at}
          close={unpeek}
        />
      )}
      {overlay?.k === 'palette' && (
        <Dialog
          className="palette"
          onClose={() => setOverlay(null)}
        >
          <PickList
            items={paletteItems(overlay.q)}
            q={overlay.q}
            setQ={(q) => setOverlay({ k: 'palette', q })}
            placeholder={t('pal.placeholder')}
            empty={t('pal.empty')}
            onPick={(x) => (setOverlay(null), x.run())}
          />
        </Dialog>
      )}
      {overlay?.k === 'keys' && (
        <Keymap
          cmds={cmds}
          close={() => setOverlay(null)}
        />
      )}
      {overlay?.k === 'notices' && <Notices close={() => setOverlay(null)} />}
      {overlay?.k === 'labs' && <Labs close={() => setOverlay(null)} />}
      {overlay?.k === 'viewLog' && (
        <ViewLog
          title={overlay.title}
          log={overlay.log}
          close={() => setOverlay(null)}
        />
      )}
      {overlay?.k === 'settings' && (
        <Boundary
          key="settings"
          className="settings-screen"
          close={() => setOverlay(null)}
        >
          <Settings
            client={client}
            tickets={client.tickets}
            init={overlay}
            close={() => setOverlay(null)}
            login={login}
            install={install}
            addHost={addHost}
            reconnect={(h) => run(client.reconnectHost(h))}
            openFile={(host, path) => openEditor(host, ...split(path))}
            fileItems={(host, path) => editorItems(host, ...split(path))}
          />
        </Boundary>
      )}
      {overlay?.k === 'confirm' && (
        <ConfirmDialog
          text={overlay.text}
          label={overlay.label}
          danger={overlay.danger}
          act={() => run(overlay.act())}
          close={() => setOverlay(null)}
        />
      )}
      {overlay?.k === 'project' && (
        <AddProject
          call={call}
          host={overlay.host}
          q={overlay.q}
          set={(host, q) => setOverlay({ k: 'project', host, q })}
          add={addProjectAt}
          close={() => setOverlay(null)}
        />
      )}
      {overlay?.k === 'workspace' && (
        <NewWorkspace
          client={client}
          host={overlay.host}
          p={overlay.project}
          ticket={overlay.ticket}
          close={() => setOverlay(null)}
          create={(v) => createWs(overlay.host, overlay.project, v)}
          jump={(w) => pickWs(overlay.host, w.id)}
          filled={(w, x, b) => void fillTicket(overlay.host, overlay.project, w, x, b)}
        />
      )}
      {overlay?.k === 'handoff' && (
        <HandoffModal
          call={call}
          r={overlay.r}
          slot={overlay.slot}
          close={() => setOverlay(null)}
          done={(s) => pickChat(overlay.r.host.name, s)}
          def={defaultPerm(hostSettings, overlay.slot.agent, project?.trustMode === 'unsafe')}
        />
      )}
      {overlay?.k === 'move' && (
        <MoveModal
          client={client}
          host={overlay.host}
          w={overlay.ws}
          to={overlay.to}
          close={() => setOverlay(null)}
          done={(to, w, warn) => (
            shelfOp({ t: 'rekey', from: key(overlay.host, overlay.ws.id), to: key(to, w.id) }),
            setOverlay(null),
            ok([t('move.done', { name: wsLabel(overlay.ws), host: to }), ...warn].join(' · ')),
            pickWs(to, w.id)
          )}
        />
      )}
      {overlay?.k === 'import' && (
        <ImportModal
          call={call}
          hosts={hostNames}
          host={curHost}
          close={() => setOverlay(null)}
          done={(h, s) => pickChat(h, s)}
        />
      )}
      {overlay?.k === 'host' && (
        <AddHost
          client={client}
          close={() => setOverlay(null)}
        />
      )}
      {asks[0]
        && (() => {
          const a = asks[0]
          return (
            <OpenAsk
              key={`${a.pty}:${a.url}`}
              {...a}
              close={() => setAsks((x) => x.slice(1))}
              go={(how) =>
                how === 'copy'
                  ? copy(a.url)
                  : how === 'host'
                    ? run(client.openUrl(a.url, { host: a.host, pty: a.pty }))
                    : sysOpen(client, a.url)
              }
            />
          )
        })()}
      <div
        className="toasts"
        role="status"
        aria-live="polite"
      >
        {shownNotices(notices()).map((x) => (
          <div
            key={x.id}
            className={`toast ${x.level}`}
            role={x.level === 'error' ? 'alert' : undefined}
          >
            <Icon name={x.level === 'error' ? 'alert' : x.level === 'ok' ? 'check' : 'info'} />
            <span className="grow">
              {x.text}
              {x.count > 1 && <span className="badge">×{x.count}</span>}
            </span>
            {noticeActs.has(x.id) && (
              <button
                className="sm"
                onClick={() => (dismiss(x.id), noticeActs.get(x.id)!.run())}
              >
                {noticeActs.get(x.id)!.label}
              </button>
            )}
            <IconButton
              icon="x"
              className="rm"
              label={t('toast.dismiss')}
              onClick={() => dismiss(x.id)}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

const NARROW = 1024
const onResize = (f: () => void) => (addEventListener('resize', f), () => removeEventListener('resize', f))

const root = createRoot(document.getElementById('root')!)
const boot = (client: ReturnType<typeof createWsClient>) => {
  client.ready.catch(() => client.reconnect()) // serve not up yet: keep retrying
  void startShared(client).then((seen) => connect(client, seen)) // the seen seqs from serve's state.db
  addEventListener('pagehide', flushSeen) // also fires on close and reload
  // Hidden, the window keeps its events (approval notifications; tauri.conf.json throttles, never suspends) but no
  // spinner or pulse runs.
  const hidden = () => document.documentElement.toggleAttribute('data-hidden', document.hidden)
  document.addEventListener('visibilitychange', hidden)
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
  const phone = usePhone()
  useLayoutEffect(() => phoneDoc(phone), [phone])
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
    (e) => root.render(<div className="pad err">{t('err.serve', { err: String(e?.message ?? e) })}</div>),
  )
