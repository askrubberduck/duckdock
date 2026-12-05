import { liveEvents } from '../hostd/handoff.ts'
// UI state (TUI and web app): host/session rows from the client, events per session, what each chat has seen.
import { t, tn } from '../i18n/index.ts'
import {
  type SessionId,
  isKind,
  LIVE_CAP,
  midTurn,
  settled,
  type AgentKind,
  type BgTask,
  type ContextUsage,
  type Params,
  type PermissionMode,
  type Project,
  type Session,
  type AgentEvent,
  type LiveKind,
  type SessionEvent,
  type SessionStatus,
  type SetupState,
  type UsageWindow,
  type Workspace,
  type WorkspaceMode,
  type WorkspaceId,
  type ProjectId,
} from '../protocol.ts'
import { shownCommand } from '../shell-words.ts'
import { keyOf, prefixOf, ticketPrefixes, type Ticket, type TicketList } from '../tickets-shared.ts'
import { bindHosts } from './host-domain.ts'
import { peekPrs, peekTickets, scope } from './scope.ts'
import { key, msg, wsLabel, type Client, type ClientUpdate, type HostState, type Key } from './types.ts'

export { key, msg, wsLabel, type Key }

export const state = {
  // The hosts as the hosts domain keeps them (host-domain.ts), in the client's order: frozen snapshots that a change
  // replaces, never changes. A test's assignment puts its hosts there as a client's update would.
  get hosts(): HostState[] {
    return shownHosts()
  },
  set hosts(hs: HostState[]) {
    const at = Date.now()
    scope.emit('hosts.order', { names: hs.map((h) => h.name), at }).catch(notifyError)
    for (const host of hs) scope.emit('hosts.snapshot', { host, at }).catch(notifyError)
  },
  events: new Map<Key, SessionEvent[]>(),
  seen: new Map<Key, number>(), // the last reply seq the user has looked at; see SeenStore
  selected: null as Key | null,
  notices: [] as Notice[], // oldest first, the last 50; a new array on every change
  live: new Map<Key, Map<string, { kind: LiveKind; text: string; end: number; parent?: string }>>(), // by chat, then block id: Notifications.live; end: its at plus its text's length
  outputs: new Map<string, string>(), // "host/session#id": a running command's output so far (Notifications.output), escapes dropped
  pending: new Map<Key, { id: string; name: string; at: number }>(), // a tool call the agent is still writing (Notifications.pending); at: our clock
  target: null as Target | null, // a search hit being opened (reach)
  inView: new Map<Key, ReadonlySet<string>>(), // the calls a chat's transcript shows in its running turn (callsInView)
}
// The projection: one array while the hosts' snapshots stay the same (a load tick moves the domain, not them), each with
// its drop time (HostEntry.downSince) as one object for as long as both stay.
let shownCut: { s: object | null; v: readonly HostState[] } = { s: null, v: [] }
const withDown = new WeakMap<HostState, HostState>()
function shownHosts(): HostState[] {
  const s = scope.read('hosts')
  if (shownCut.s === s) return shownCut.v as HostState[]
  const v = s.order.flatMap((name) => {
    const e = s.by[name],
      h = e?.host
    if (!h) return []
    if (!e.downSince) return [h]
    const x = withDown.get(h)
    if (x?.downSince === e.downSince) return [x]
    const y = Object.freeze({ ...h, downSince: e.downSince })
    withDown.set(h, y)
    return [y]
  })
  const same = v.length === shownCut.v.length && v.every((h, i) => h === shownCut.v[i])
  shownCut = { s, v: same ? shownCut.v : Object.freeze(v) }
  return shownCut.v as HostState[]
}
// A running ! shell's or tool call's output so far, until its end came.
export const outputOf = (k: Key, id: string) => state.outputs.get(`${k}#${id}`)
// The blocks a chat's agent is still writing (Notifications.live), oldest first: its text, and its thinking as its
// latest line; the main thread's, or with parent a sub-agent's (its call's id). Callers show them while its turn runs
// (midTurn). Their own slice (live:k): a tick redraws them alone.
export const liveBlocks = (k: Key, parent?: string) =>
  [...(state.live.get(k)?.values() ?? [])]
    .filter((x) => x.parent === parent)
    .map((x) => ({ ...x, line: x.text.trimEnd().split('\n').at(-1) ?? '' }))
const dropOutputs = (k: Key) => {
  state.live.delete(k)
  for (const o of state.outputs.keys()) if (o.startsWith(`${k}#`)) state.outputs.delete(o)
}

// What a change touched: tree (hosts, projects, workspaces, session membership and marks, selected, seen), notices,
// one chat's transcript (chat:k: events, pending, target), one session row's own fields (row:k), one chat's
// streaming blocks and command tails (live:k), drafts (the app's composer drafts, app/shared.ts), app (anything
// else: changed()).
export type Slice = 'tree' | 'notices' | 'drafts' | 'app' | `chat:${Key}` | `row:${Key}` | `live:${Key}`
let version = 0
// ponytail: an entry per chat:k and row:k ever bumped, kept for the process's life (one number each): dropping one
// would take versionOf back down, no longer a valid snapshot. Fold dropped ones into a base sum if it ever counts.
const versions = new Map<Slice, number>(),
  dirty = new Set<Slice>()
const subs = new Set<() => void>(),
  sliceSubs = new Set<{ want: (s: Slice) => boolean; fn: () => void }>()
// The global ones hear every bump; subscribeTo only a frame whose bumps include a slice it wants.
export const subscribe = (fn: () => void) => (subs.add(fn), () => void subs.delete(fn))
export const getVersion = () => version
export function subscribeTo(want: (s: Slice) => boolean, fn: () => void) {
  const x = { want, fn }
  sliceSubs.add(x)
  return () => void sliceSubs.delete(x)
}
// The sum of the wanted slices' versions: it only rises, a useSyncExternalStore snapshot.
export const versionOf = (want: (s: Slice) => boolean) => {
  let n = 0
  for (const [s, v] of versions) if (want(s)) n += v
  return n
}
// The versions move at once; subscribers hear once per frame, so a burst of events re-renders once.
let flushing: ReturnType<typeof setTimeout> | undefined
export function bump(...ss: Slice[]) {
  version++
  for (const s of ss) (versions.set(s, (versions.get(s) ?? 0) + 1), dirty.add(s))
  flushing ??= setTimeout(() => {
    flushing = undefined
    const d = [...dirty]
    dirty.clear()
    subs.forEach((fn) => fn())
    for (const x of sliceSubs) if (d.some(x.want)) x.fn()
  }, 16)
}
export const changed = () => bump('app')

export function rows(): { host: HostState; session: Session; key: Key }[] {
  return state.hosts.flatMap((host) =>
    host.sessions.map((session) => ({ host, session, key: key(host.name, session.id) })),
  )
}
export const selectedRow = () => rows().find((r) => r.key === state.selected)
export const sessionOf = (k: Key) => {
  const i = k.lastIndexOf('/')
  return state.hosts.find((h) => h.name === k.slice(0, i))?.sessions.find((s) => s.id === k.slice(i + 1))
}

// A call a running background task of its chat carries on (BgTask.tool): a codex terminal, a codex sub-agent's spawn.
// It runs past its turn (callRuns) and keeps its output tail.
export const taskRuns = (k: Key, id: string) =>
  !!sessionOf(k)?.tasks?.some((x) => x.status === 'running' && x.tool === id)

// The transcript on screen says which calls it shows (callsInView); its strip (runningOf) leaves their commands out.
// row:k: the strip's composer re-reads its row. A change only: the transcript sets it on each render.
export function setInView(k: Key, ids: ReadonlySet<string>) {
  const was = state.inView.get(k) ?? new Set<string>()
  if (was.size === ids.size && [...ids].every((x) => was.has(x))) return
  ids.size ? state.inView.set(k, ids) : state.inView.delete(k)
  bump(`row:${k}`)
}

// Selecting a chat reads its events (connect's opened), once; it does not mark it seen. see(k) does, called by the
// client while k's transcript is on screen (not behind a panel or in a hidden window). Live replies to the chat last
// passed to see() count as seen as they arrive, until another chat is selected or see(null).
let shown: Key | null = null,
  opened: ((k: Key) => void) | undefined
export function select(k: Key | undefined) {
  if (!k) return
  if (state.selected && state.selected !== k && state.events.has(state.selected)) viewed.set(state.selected, Date.now()) // not a removed chat
  state.selected = k
  if (state.target && state.target.k !== k) release(state.target.k) // another chat picked: the jump is off
  if (shown !== k) shown = null
  opened?.(k)
  bump('tree')
}
// A chat on screen beside the selected one (the app's subchat panel), as see() for that one: it reads its events once,
// counts as seen, and keeps its loaded pages (evict).
let beside: Key | null = null
export function seeBeside(k: Key | null) {
  beside = k
  if (!k) return
  opened?.(k)
  if (markSeen(k)) bump('tree')
}
export function see(k: Key | null) {
  shown = k
  if (k && markSeen(k)) bump('tree')
}

export const fuzzy = (q: string, s: string) => {
  let i = 0
  for (const ch of s.toLowerCase()) if (ch === q[i]) i++
  return i === q.length
}

// A notice as its line: the glyph, then what happened and why.
export function noticeLine(e: Extract<AgentEvent, { type: 'notice' }>): { glyph: string; text: string } {
  const why = e.text ? ` · ${e.text}` : ''
  if (e.kind === 'retry')
    return { glyph: '↻', text: `${e.n ? t('ev.retryOf', { n: e.n, of: e.of ?? '?' }) : t('ev.retry')}${why}` }
  if (e.kind === 'reroute') return { glyph: '⇄', text: `${t('ev.reroute', { model: e.model ?? '?' })}${why}` }
  if (e.kind === 'compact') return { glyph: '⇣', text: `${t('ev.compact')}${why}` }
  return { glyph: '!', text: e.text }
}
// The events a transcript shows: a turn's retries as one line, its latest.
export const shownEvents = <E extends SessionEvent>(es: readonly E[]): readonly E[] => {
  const later = new Set<E>()
  let retry = false
  for (let i = es.length - 1; i >= 0; i--) {
    const e = es[i]!
    if (e.type === 'turn_start') retry = false
    else if (e.type === 'notice' && e.kind === 'retry') (retry && later.add(e), (retry = true))
  }
  return later.size ? es.filter((e) => !later.has(e)) : es
}

// Folder pickers hide dot-dirs until the typed tail starts with "." — except git repos (~/code/x/.github).
export const shownDir = (tail: string, d: { name: string; git: boolean }) =>
  d.git || tail.startsWith('.') || !d.name.startsWith('.')

// A path under the host's home dir (host.info's, in the hosts domain) shown as ~/…
export const tilde = (host: string, p: string) => {
  const h = state.hosts.find((x) => x.name === host)?.home
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p
}

export function summary(input: unknown): string {
  if (typeof input === 'string') return input.slice(0, 60)
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    const v =
      o.command
      ?? o.file_path
      ?? o.path
      ?? o.pattern
      ?? o.url
      ?? o.description
      ?? Object.values(o).find((x) => typeof x === 'string')
    if (typeof v === 'string') return (v === o.command ? shownCommand(v) : v).split('\n')[0]!.slice(0, 60)
  }
  return ''
}

// Script output: the last 200 KB, cut at a line's start (a cut escape sequence would show as text).
export const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\r/g
const CAP = 200_000
export const tail = (s: string) => (s.length > CAP ? s.slice(s.indexOf('\n', s.length - CAP) + 1) : s)
export const setupText = (s?: SetupState | null) =>
  !s
    ? t('script.notRun')
    : s.state === 'failed'
      ? t('script.failed', { why: s.code == null ? t('script.stopped') : t('script.exit', { code: s.code }) })
      : t(`script.${s.state}`)

// An image chip's parts: "png", "340 KB".
export const imgExt = (mime: string) => mime.slice(6).replace('jpeg', 'jpg')
export const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`

// Context and plan-limit display, shared by the app's ring and popover and the TUI status line.
export const ctxPct = (c: ContextUsage) => Math.min(100, Math.round((c.used / c.window) * 100))
// The warn and err thresholds (percent) of a context and of a plan window: their level, and their gauges' heat.
export const CTX_AT = [80, 95] as const,
  WINDOW_AT = [75, 90] as const
export const ctxLevel = (pct: number) => (pct >= CTX_AT[1] ? 'err' : pct >= CTX_AT[0] ? 'warn' : '')
export const windowLevel = (w: UsageWindow) =>
  w.status === 'rejected' || (w.usedPercent ?? 0) >= WINDOW_AT[1]
    ? 'err'
    : (w.usedPercent ?? 0) >= WINDOW_AT[0]
      ? 'warn'
      : ''
// 693000 -> "693k", 1000000 -> "1M", 1050000 -> "1.1M"
export const tokens = (n: number) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
// A duration, two units at most: "37m", "3h46m", "2d4h".
export function span(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000)),
    h = Math.floor(m / 60)
  const u = (k: 'dur.m' | 'dur.h' | 'dur.d', n: number) => (n ? t(k, { n }) : '')
  return m < 60
    ? t('dur.m', { n: m })
    : m < 1440
      ? u('dur.h', h) + u('dur.m', m % 60)
      : u('dur.d', Math.floor(h / 24)) + u('dur.h', h % 24)
}

// A running or finished step's or turn's time, one format everywhere: "35.2s", "2m 35.2s", "1h 2m". tenths: off
// with reduced motion (whole seconds). Rounds once, so 59.96 s reads "1m 0.0s", never "60.0s".
export function timer(ms: number, tenths = true) {
  const per = tenths ? 10 : 1,
    x = Math.max(0, Math.round((ms / 1000) * per)),
    min = 60 * per
  const s = (k: number) => (tenths ? (k / 10).toFixed(1) : String(k))
  if (x < min) return t('dur.s', { s: s(x) })
  if (x < 60 * min) return t('dur.ms', { m: Math.floor(x / min), s: s(x % min) })
  return t('dur.hm', { h: Math.floor(x / (60 * min)), m: Math.floor(x / min) % 60 })
}
// Since when, in one unit: "now", "3m", "2h", "5d".
export function ago(ms: number) {
  const m = Math.floor(ms / 60_000),
    h = Math.floor(m / 60)
  return m < 1
    ? t('dur.now')
    : m < 60
      ? t('dur.m', { n: m })
      : h < 24
        ? t('dur.h', { n: h })
        : t('dur.d', { n: Math.floor(h / 24) })
}
// Background tasks (Session.tasks): the list, running first, newest first (the count: Session.bg).
export const taskList = (s: Session) =>
  [...(s.tasks ?? [])].sort(
    (a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt,
  )
// The last n lines of a task's output tail, as plain text.
export const lastLines = (s: string, n = 20) => s.replace(ANSI, '').trimEnd().split('\n').slice(-n).join('\n')
// A subagent launcher (claude's Agent, formerly Task; opencode's task, subagent since 2.3): its result may be a placeholder.
export const isAgentTool = (name: string) => /^(agent|task|subagent)$/i.test(name)
// claude frames an Agent result as "[Subagent hand-back] …The report follows:" and the report indented two spaces.
const FOLLOWS = 'The report follows:'
export function report(s: string) {
  const i = s.indexOf('[Subagent hand-back]'),
    j = s.indexOf(FOLLOWS, i)
  return i < 0 || j < 0
    ? s
    : s
        .slice(j + FOLLOWS.length)
        .replace(/^\n/, '')
        .replace(/^  /gm, '')
}
// Composer history: ↑ on the first line, ↓ on the last, step through the chat's sent messages (index 0 the newest;
// -1 the draft). null: the key stays the textarea's (a line to move to, or nothing further back or forward).
export function recall(n: number, i: number, up: boolean, row: number, rows: number): number | null {
  if (up ? row > 0 : row < rows - 1) return null
  const j = Math.max(-1, Math.min(n - 1, i + (up ? 1 : -1)))
  return j === i ? null : j
}

// Notices: errors stay until dismiss(id); info and ok go after 6 s. The same text and level as the newest notice
// counts up instead of stacking, unless alone (one with an action of its own: Undo). level omitted: a "✕ " text is an
// error, anything else info (the TUI's callers and conn.ts's notices still mark errors so). The "✕ " is not part of a
// notice's text. notify("") does nothing.
type NoticeLevel = 'error' | 'info' | 'ok'
export interface Notice {
  id: number
  text: string
  level: NoticeLevel
  ts: number
  count: number
  offline?: true // serve is down: the bar's banner says so, not a toast (notices.ts)
}
let noticeId = 0,
  offline = 0, // offline: the serve-down notice's id (the disconnected one, or serve's refusal)
  serveUp: (() => boolean) | undefined // ws.ts's connected(), once connect() has it; the TUI has none
const expiry = new Map<number, ReturnType<typeof setTimeout>>()
// The dock's hub (a host whose hub has members), and the hub a host is a member of: what both frontends show.
// Two that say they are one (an old hub back after a move): the one whose members took the greater epoch.
export const dockHub = (hosts: Pick<HostState, 'name' | 'hub' | 'member'>[] = state.hosts) => {
  const hubs = hosts.filter((h) => h.hub?.length)
  if (hubs.length < 2) return hubs[0]?.name
  const epoch = (h: (typeof hubs)[number]) =>
    Math.max(0, ...h.hub!.map((m) => hosts.find((x) => x.name === m)?.member?.epoch ?? 0))
  return hubs.toSorted((a, b) => epoch(b) - epoch(a))[0]!.name
}
// The hub that has not taken this client's last edit of the shared settings yet (HostState.dockWait).
export const dockWaits = (
  hosts: Pick<HostState, 'name' | 'connected' | 'hub' | 'member' | 'dockWait'>[] = state.hosts,
) => hosts.find((h) => h.dockWait && (h.connected || !dockHub(hosts.filter((x) => x.connected))))?.name
export const hubOf = (host: string, hosts: Pick<HostState, 'name' | 'hub'>[] = state.hosts) =>
  hosts.find((h) => h.name !== host && h.hub?.includes(host))?.name

// down: it says serve is down (a call failed for it, or the standing notice itself).
export function notify(msg: string, level?: NoticeLevel, alone = false, down = false): number {
  if (!msg) return 0
  const text = msg.replace(/^✕ /, '')
  level ??= msg.startsWith('✕') ? 'error' : 'info'
  const ns = state.notices,
    last = ns.at(-1)
  // Calls failing while serve is down repeat what the offline notice says.
  const standing = down && offline > 0 ? ns.find((n) => n.id === offline) : undefined
  const same = standing ?? (!alone && last?.text === text && last.level === level ? last : undefined)
  const n: Notice = same
    ? { ...same, ts: Date.now(), count: same.count + 1 }
    : { id: ++noticeId, text, level, ts: Date.now(), count: 1, ...(down && { offline: true as const }) }
  state.notices = (same ? ns.map((x) => (x === same ? n : x)) : [...ns, n]).slice(-50)
  if (n.level !== 'error') {
    clearTimeout(expiry.get(n.id))
    const timer = setTimeout(() => dismiss(n.id), 6000)
    ;(timer as { unref?: () => void }).unref?.()
    expiry.set(n.id, timer)
  }
  bump('notices')
  return n.id
}
// A failed call's error notice; one that failed for serve being down (ws.ts offline) counts on its standing notice.
export const notifyError = (e: unknown, level: NoticeLevel = 'error') =>
  notify(msg(e), level, false, isKind(e, 'disconnected') && serveUp?.() === false)
export const run = (p: Promise<unknown>) => p.catch((e) => notifyError(e))
// A notice with an action of its own (the app's toast shows its button): Undo, a view's Open or Log.
export const noticeActs = new Map<number, { label: string; run: () => void }>()
export const notifyAct = (msg: string, level: NoticeLevel, label: string, run: () => void) =>
  void noticeActs.set(notify(msg, level, true), { label, run })
export function dismiss(id: number) {
  clearTimeout(expiry.get(id))
  expiry.delete(id)
  const ns = state.notices.filter((n) => n.id !== id)
  if (ns.length === state.notices.length) return
  state.notices = ns
  bump('notices')
}

// When a live turn_start reached this UI ("host/session#seq"), for the running-turn timer. The latest turn per chat.
export const received = new Map<string, number>()
const forget = (k: Key) => {
  for (const r of received.keys()) if (r.startsWith(`${k}#`)) received.delete(r)
}
// A turn's start for its timer (app and TUI): hostd's clock may differ from ours, so when this UI got its turn_start,
// else its ts capped at now; or: with no turn_start loaded.
export const turnSince = (k: Key, start: { seq: number; ts: number } | undefined, or = Date.now()) =>
  (start && received.get(`${k}#${start.seq}`)) ?? Math.min(Date.now(), start?.ts ?? or)

// A chat's mark, most urgent first (TUI and app). unread: a reply after the seen seq (Session.replySeq), or a message
// waiting for the user (Session.pending), seen or not. bg: background tasks run (a dev server, an agent) after the turn
// ended: still in process, so it outranks unread (whose row goes bold and counts it regardless).
export const MARKS = ['input', 'working', 'error', 'bg', 'unread'] as const
export type Mark = (typeof MARKS)[number]
export const markOf = (status: SessionStatus, unread: boolean, bg = false): Mark | undefined =>
  status === 'needs-approval'
    ? 'input'
    : status === 'working'
      ? 'working'
      : status === 'error'
        ? 'error'
        : bg
          ? 'bg'
          : unread
            ? 'unread'
            : undefined
// A workspace, project or host: its chats' most urgent mark, how many chats have an unread reply (a working or asking
// one too: its row goes bold), and how many ask the user (the app's Dock badge; an unread reply does not). A chat
// without a tab (tabbed: a checker, an archived chat) counts no unread: the human cannot read it there.
export function marksOf(host: string, ss: Session[]) {
  const ms = ss.map((s) => (tabbed(s, false) ? chatMark(host, s) : sessionMark(s, false)))
  const unread = ss.filter((s) => tabbed(s, false) && unreadOf(key(host, s.id), s)).length
  return { mark: MARKS.find((m) => ms.includes(m)), unread, waiting: ms.filter((m) => m === 'input').length }
}
const lastReply = (k: Key) => sessionOf(k)?.replySeq ?? 0
const unreadOf = (k: Key, s?: Session) => !!s?.pending || (s?.replySeq ?? 0) > (state.seen.get(k) ?? 0)
export const isUnread = (k: Key) => unreadOf(k, sessionOf(k))
// A factory builder's open question to the human (Session.asking, not the product's first, not answered yet) asks as
// an approval does.
export const asksHuman = (s: Session) => s.asking?.to === 'human' && !s.asking.product && !s.asking.answered
// Waiting for the human (chatMark's input): an approval or question of its own, or its factory item's need of the human
// (Session.owes, a question to the human among them).
export const waits = (s: Session) => s.status === 'needs-approval' || !!s.owes
// Messages from other chats the agent took (message_resolved delivered): its relay, the user event, shows each from
// then on, alone (its message row and resolution go); one not taken yet shows as its pending row only.
export const deliveredOf = (es: readonly SessionEvent[]) =>
  new Set(es.flatMap((e) => (e.type === 'message_resolved' && e.delivered ? [e.id] : [])))
// A running subagent works for an idle chat: its mark is working, not bg (a dev server's); an error stays.
const sessionMark = (s: Session, unread: boolean) =>
  markOf(
    waits(s)
      ? 'needs-approval'
      : s.status === 'idle' && s.tasks?.some((x) => x.kind === 'agent' && x.status === 'running')
        ? 'working'
        : s.status,
    unread,
    !!s.bg,
  )
export const chatMark = (host: string, s: Session) => sessionMark(s, unreadOf(key(host, s.id), s))

// A session row's fields that only the row's own views read: a change of these alone bumps row:k, not the tree (sync).
// Any other field counts toward the tree. Their readers, which must follow row:k:
// - said: the sidebar's hover card (app side.tsx), the turn's notification (app main.tsx, at a status change);
// - lastSeq: the chat pane's loading (app panes/chat.tsx), the store's behind();
// - replySeq: unread (unreadOf), which the tree part of sync compares on its own (the mark can hide it);
// - context: the usage ring (app usage.tsx);
// - suggestion: the composer (app panes/composer.tsx).
// A field added here needs its readers moved to row:k first, and no tree view may read it (the sidebar, tabs,
// palette, dock, counts, the order). todos is not one: the sidebar's workspace line shows its done/total.
const ROW_ONLY: ReadonlySet<string> = new Set<keyof Session>(['said', 'lastSeq', 'replySeq', 'context', 'suggestion'])
// Whether a row's change moves the tree: a field outside ROW_ONLY, its mark or its unread (apart: the mark hides it
// behind working, input, error and bg). A new or a gone row moves it. A field compares by value: a row off the wire is
// a new object whole, its nested ones too.
export function movesTree(host: string, was: Session | undefined, now: Session | undefined) {
  if (!was || !now) return true
  const k = key(host, now.id)
  for (const f of new Set([...Object.keys(was), ...Object.keys(now)]) as Set<keyof Session>)
    if (!ROW_ONLY.has(f) && was[f] !== now[f] && JSON.stringify(was[f]) !== JSON.stringify(now[f])) return true
  return chatMark(host, was) !== chatMark(host, now) || unreadOf(k, was) !== unreadOf(k, now)
}

// The ⚙ of a factory chat's row: its kind (Session.kind), on a workspace's row its first factory chat's; null: none.
export const factoryKind = (ss: Session[]) => ss.find((s) => s.kind !== 'chat')?.kind ?? null
// The confirm before project.remove (n: its workspaces) and workspace.remove (n: its chats; a worktree's dir goes too).
export const removeProjectText = (name: string, n: number) =>
  n ? tn('confirm.removeProjectWs', n, { name }) : t('confirm.removeProject', { name })
export const removeWsText = (w: Workspace, n: number) =>
  (n ? tn('confirm.removeWsChats', n, { name: wsLabel(w) }) : t('confirm.removeWs', { name: wsLabel(w) }))
  + (w.mode === 'worktree' ? t('confirm.removeWsTree', { dir: w.dir }) : '')
// A checker: a review's reviewer chat or the factory's reviewer; checkOf names the chat it checks.
export const checkOf = (s: Session) => s.reviewOf ?? s.itemReviewOf
// Chats in their order, each one's checkers right after it (in theirs); a checker of a chat not among them keeps its place.
// k, of: a chat's key and the key of the chat it checks; a list across hosts keys them by host too (ids are per hostd).
export function withChecks<T>(
  xs: T[],
  s: (x: T) => Session,
  k: (x: T) => string = (x) => s(x).id,
  of: (x: T) => string | undefined = (x) => checkOf(s(x)),
): T[] {
  const ids = new Set<string>(xs.map(k))
  return xs.filter((x) => !ids.has(of(x) ?? '')).flatMap((x) => [x, ...xs.filter((y) => of(y) === k(x))])
}
// A chat with a tab: the human's own, not archived; a checker or an archived chat only while it is the open one (a
// passing tab, closed back to the chat it checks). Its verdict shows in that chat's lane (lane.tsx), not as a tab of
// its own.
// A subchat (Session.parent) has no tab either: it opens in its parent's panel.
export const tabbed = (s: Session, open: boolean) => (!checkOf(s) && !s.parent && !s.archivedAt) || open
// A subchat's fork point: its forked event's seq, from the raw events (a rewind into the copied history keeps it);
// 0: none.
export const forkSeqOf = (evs: readonly SessionEvent[]) => evs.findLast((e) => e.type === 'forked')?.seq ?? 0
// The answer a subchat may return (session.return): its newest main-thread text after its fork, in a finished turn,
// not rewound away.
export function returnable(evs: SessionEvent[]) {
  const from = forkSeqOf(evs),
    live = liveEvents(evs),
    end = live.findLast((e) => e.type === 'turn_end')
  if (!end || end.seq <= from) return
  return live.findLast(
    (e): e is Extract<SessionEvent, { type: 'assistant_text' }> =>
      e.type === 'assistant_text' && !e.parent && e.seq > from && e.seq < end.seq,
  )
}
// A subagent's task and, once it ended, its report (its call's latest result: a background one's first result is
// claude's launch note, its report comes as a second): the quote a subchat that continues it starts with.
export function subagentBrief(evs: SessionEvent[], a: BgTask) {
  const r =
      a.tool && a.status !== 'running' ? evs.findLast((e) => e.type === 'tool_result' && e.id === a.tool) : undefined,
    out = r?.type === 'tool_result' ? report(r.output).trim() : ''
  return [a.description.trim() && t('sub.agentTask', { task: a.description }), out].filter(Boolean).join('\n\n')
}
// A chat's live subchats, oldest first (hostd lists by creation). An aside (Session.aside) is not one: its card shows it.
export const subchatsOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => s.parent === id && !s.aside && !s.archivedAt)
// The chat's subchats its agent started that still work (Session.child), and whether one waits for the human: an ask, or
// a first task held for Deliver.
export const subchatAsks = (s: Session) => s.status === 'needs-approval' || !!s.pending
export const runningSubs = (h: Pick<HostState, 'sessions'>, id: string) =>
  subchatsOf(h, id).filter((s) => s.child && (midTurn(s.status) || !!s.bg || !!s.pending))
// A chat's live asides (/btw), oldest first: the cards under its transcript.
export const asidesOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => s.parent === id && s.aside && !s.archivedAt)
// A chat's newest live event (a fork's or an aside's point); its events not loaded yet are read first.
export const lastLive = (call: Client['call'], host: string, session: SessionId, k: Key) =>
  Promise.resolve(state.events.get(k) ?? call(host, 'session.events', { session, since: 0 })).then(
    (evs) => liveEvents(evs).at(-1)?.seq,
  )
// A composer text that is a /btw: its question ('' for a bare /btw, which sends nothing); null: not one.
export const btwOf = (text: string) => {
  const m = /^\/btw(?:\s+([\s\S]*))?$/.exec(text.trim())
  return m ? (m[1] ?? '').trim() : null
}
// A checker's name beside the chat it checks: its title less that chat's (hostd titles it "review r2: <title>").
export const checkTitle = (s: Session, of?: Session) =>
  (of && s.title.endsWith(`: ${of.title}`) ? s.title.slice(0, -of.title.length - 2) : s.title) || s.id
// A chat's last message sent or turn ended (Session.activeAt), else its creation; a workspace's: its chats' latest
// (0: none).
export const lastActive = (_host: string, s: Session) => s.activeAt ?? s.createdAt
export const wsActive = (h: HostState, w: Workspace) =>
  Math.max(0, ...h.sessions.filter((s) => s.workspace.id === w.id).map((s) => lastActive(h.name, s)))
// Within each project, the most recently active workspace first (sort is stable: ties keep hostd's order).
export const byActivity = (h: HostState, wss: Workspace[]) =>
  wss
    .map((w) => [w, wsActive(h, w)] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([w]) => w)

// The finder (TUI ctrl+k, app palette): every chat, and every workspace, matched against its title, workspace label,
// name and branch, project and host. Best field first: exact, then prefix (of the field or a word in it), substring,
// fuzzy over all; ties (with nothing typed: input, then unread first) by last activity.
export interface Hit {
  host: HostState
  project: Project
  ws: Workspace
  session?: Session
  key: Key
  mark?: Mark
  unread: number
  at: number
}
export function find(q: string, hosts = state.hosts): Hit[] {
  q = q.trim().toLowerCase()
  const rank = (fields: (string | null | undefined)[]) => {
    const fs = fields.filter((f): f is string => !!f).map((f) => f.toLowerCase())
    if (!q) return 1
    if (fs.includes(q)) return 4
    if (fs.some((f) => f.startsWith(q) || f.split(/[\s/._-]+/).some((w) => w.startsWith(q)))) return 3
    return fs.some((f) => f.includes(q)) ? 2 : fuzzy(q, fs.join(' ')) ? 1 : 0
  }
  const hits = hosts.flatMap((h) =>
    h.workspaces.flatMap((w) => {
      const project = h.projects.find((p) => p.id === w.projectId)
      if (!project) return []
      const where = [wsLabel(w), w.name, w.branch, project.name, h.name]
      const ss = h.sessions.filter((s) => s.workspace.id === w.id)
      return [
        { host: h, project, ws: w, key: key(h.name, w.id), ...marksOf(h.name, ss), at: wsActive(h, w), r: rank(where) },
        ...ss.map((s) => ({
          host: h,
          project,
          ws: w,
          session: s,
          key: key(h.name, s.id),
          mark: chatMark(h.name, s),
          unread: 0,
          at: lastActive(h.name, s),
          r: rank([s.title, s.id, ...where]),
        })),
      ]
    }),
  )
  // Waiting for input, then unread, ahead of the rest (of a rank, a query's); with a query, a chat's own mark only, so
  // a waiting chat comes before its workspace of the same name.
  const prio = (x: (typeof hits)[number]) =>
    q && !('session' in x)
      ? 0
      : x.mark === 'input'
        ? 2
        : x.mark === 'unread' || x.unread || ('session' in x && unreadOf(x.key, x.session))
          ? 1
          : 0
  return hits
    .filter((x) => x.r)
    .sort((a, b) => b.r - a.r || prio(b) - prio(a) || b.at - a.at)
    .map(({ r: _, ...x }) => x)
}
// "project › workspace › chat"
// A chat titled as its workspace (its first one, often) shows the name once.
export const hitPath = (x: Hit) =>
  [x.project.name, wsLabel(x.ws), x.session?.title !== wsLabel(x.ws) && x.session?.title].filter(Boolean).join(' › ')

// Where seen seqs outlive the client (TUI: state.db, client/state.ts; app: localStorage). load: undefined when
// never saved, and then the chats a host has when it first connects count as seen, so a first run does not flag
// every old chat. ponytail: never pruned, one entry per chat ever seen; prune against the hosts' lists if it grows.
export interface SeenStore {
  load(): Record<Key, number> | undefined
  save(seen: Record<Key, number>): void
}
let seenStore: SeenStore | undefined, saving: ReturnType<typeof setTimeout> | undefined
function markSeen(k: Key) {
  const n = lastReply(k)
  if (n <= (state.seen.get(k) ?? 0)) return false
  state.seen.set(k, n)
  clearTimeout(saving)
  if (seenStore) saving = setTimeout(flushSeen, 300)
  return true
}
// Saves now what markSeen() would save shortly; on quit and window close.
export function flushSeen() {
  clearTimeout(saving)
  seenStore?.save(Object.fromEntries(state.seen))
}

// What a chat keeps in memory: the newest TAIL events (session.events limit), older pages of PAGE on demand
// (loadOlder), cut back to TAIL once the chat has not been selected for EVICT_MS. Tool output over OUT_CAP keeps
// its head and tail.
const TAIL = 300,
  PAGE = 300,
  EVICT_MS = 5 * 60_000,
  OUT_CAP = 64_000
function capped(e: SessionEvent): SessionEvent {
  if (e.type !== 'tool_result' || e.output.length <= OUT_CAP) return e
  const h = OUT_CAP / 2
  return {
    ...e,
    output: `${e.output.slice(0, h)}\n… ${t('common.charsCut', { n: e.output.length - OUT_CAP })} …\n${e.output.slice(-h)}`,
  }
}
// Puts e in its seq place: a push when it is the newest (live), a binary search otherwise. false: already there.
function insert(arr: SessionEvent[], e: SessionEvent) {
  let lo = arr.length
  if (lo && arr[lo - 1]!.seq >= e.seq) {
    let hi = lo
    lo = 0
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (arr[mid]!.seq < e.seq) lo = mid + 1
      else hi = mid
    }
    if (arr[lo]?.seq === e.seq) return false
  }
  arr.splice(lo, 0, e)
  return true
}

function append(k: Key, evs: SessionEvent[], live: boolean) {
  // Live events can arrive before the backlog reply, so merge by seq. A new array per call (no sort): the TUI and
  // app memoize on its identity.
  const arr = state.events.get(k)?.slice() ?? []
  for (const raw of evs) {
    const e = capped(raw)
    if (!insert(arr, e)) continue
    // a call a background task carries on keeps its tail past its result (opencode's background shell)
    if ((e.type === 'tool_result' && !taskRuns(k, e.id)) || e.type === 'shell_end') state.outputs.delete(`${k}#${e.id}`)
    // A turn's end ends its calls (an interrupted one gets no result), as hostd's callsEnd: those whose latest
    // tool_call is before it (an older page's turn_end ends none of today's; a codex id may come again). ! shells and
    // calls a background task carries on run on.
    if (e.type === 'turn_end' && [...state.outputs.keys()].some((o) => o.startsWith(`${k}#`))) {
      const last = new Map<string, number>()
      arr.forEach((x, i) => x.type === 'tool_call' && last.set(`${k}#${x.id}`, i))
      const at = arr.indexOf(e)
      for (const o of state.outputs.keys())
        if ((last.get(o) ?? at) < at && !taskRuns(k, o.slice(k.length + 1))) state.outputs.delete(o)
    }
    if ((e.type === 'tool_call' && e.id === state.pending.get(k)?.id) || e.type === 'turn_end') state.pending.delete(k)
    if (e.type === 'turn_end' || e.type === 'turn_start') state.live.delete(k) // a start: what a gone process left
    else if (e.type === 'assistant_text' || e.type === 'thinking' || e.type === 'tool_result' || e.type === 'tool_call')
      for (const [id, x] of state.live.get(k) ?? [])
        if (
          e.type === 'tool_call'
            ? id === e.id // a call whose input streamed as text (claude's plan file)
            : e.type === 'tool_result'
              ? x.parent === e.id // a sub-agent's end
              : x.parent === e.parent && x.kind === (e.type === 'thinking' ? 'thinking' : 'text')
        )
          state.live.get(k)!.delete(id)
    if (live && e.type === 'turn_start') (forget(k), received.set(`${k}#${e.seq}`, Date.now()))
  }
  state.events.set(k, arr)
  if (live) trim(k)
}

// Whether a chat has events before the ones in memory (seqs start at 1 and have no gaps).
export const hasOlder = (k: Key) => (state.events.get(k)?.[0]?.seq ?? 1) > 1
// Loads the page before the oldest event in memory; clients call it when the transcript is scrolled to its top.
// Resolves when merged (or at once: nothing older, or already loading).
const loading = new Map<Key, Promise<void>>()
let current: Client | undefined // connect()'s
// One session.events read per host at a time: hostd drops a connection whose unsent output passes limits.outBytes and
// a reply may be a quarter of that, so reading every chat at once (connect, a host back) cut the connection, failing
// every call on it, and again on each reconnect. go: still wanted when its turn comes. ponytail: a read that never
// answers holds the host's others; the connection's close rejects it. The open chat's read goes next, ahead of the
// others queued: on connect every chat queues, and over a phone's link the last one waited for all of them.
type Lane = { busy: boolean; q: { session: string; run: () => Promise<unknown> }[] }
const lanes = new Map<string, Lane>()
function nextRead(host: string, l: Lane) {
  if (l.busy || !l.q.length) return
  const i = Math.max(
    0,
    l.q.findIndex((j) => key(host, j.session) === state.selected),
  )
  l.busy = true
  void l.q
    .splice(i, 1)[0]!
    .run()
    .finally(() => ((l.busy = false), nextRead(host, l)))
}
function readEvents(client: Client, host: string, p: Params<'session.events'>, go = () => true) {
  const l = lanes.get(host) ?? { busy: false, q: [] }
  lanes.set(host, l)
  return new Promise<SessionEvent[]>((done, fail) => {
    l.q.push({
      session: p.session,
      // current !== client: a later connect() (a test's next mount) took the store; this one's reads stop.
      run: () =>
        Promise.resolve()
          .then(() => (current === client && go() ? client.call(host, 'session.events', p) : []))
          .then(done, fail),
    })
    nextRead(host, l)
  })
}
export function loadOlder(k: Key): Promise<void> {
  const first = state.events.get(k)?.[0],
    r = rows().find((x) => x.key === k)
  if (!current || !r || !first || first.seq <= 1) return Promise.resolve()
  const client = current
  const p =
    loading.get(k)
    ?? readEvents(client, r.host.name, { session: r.session.id, since: 0, before: first.seq, limit: PAGE })
      .then(
        (evs) => {
          if (state.events.get(k)?.[0]?.seq !== first.seq) return // trimmed meanwhile: the page would leave a gap
          append(k, evs, false)
          bump(`chat:${k}`)
        },
        (err: Error) => void notifyError(err),
      )
      .finally(() => loading.delete(k))
  loading.set(k, p)
  return p
}
// A chat's every event, page by page from the newest (an export): its own reads, the chat's window in memory
// untouched. A page may be short: hostd cuts a reply by bytes.
export async function allEvents(host: string, session: SessionId): Promise<SessionEvent[]> {
  const pages: SessionEvent[][] = []
  const client = current
  // before from the first page: a read without it subscribes the connection to the chat (server.ts)
  for (let before = Number.MAX_SAFE_INTEGER; ;) {
    if (!client) throw new Error(t('bar.offline'))
    const page = await readEvents(client, host, { session, since: 0, limit: PAGE, before })
    if (current !== client) throw new Error(t('bar.offline')) // a reconnect: its reads came back empty
    if (!page.length) break
    pages.unshift(page.map(capped))
    before = page[0]!.seq
    if (before <= 1) break
  }
  return pages.flat()
}
// The chat whose transcript sits at its bottom, as its client says (pinned): past TAIL + PAGE it goes back to TAIL,
// as live events come too, so a long chat renders a bounded tail. Scrolled up, loadOlder pages back in.
let bottom: Key | null = null
export function pinned(k: Key, atBottom: boolean) {
  if (atBottom && reaching.has(k)) return // opened at its bottom on the way to a hit: the pages loaded stay
  if (atBottom) ((bottom = k), trim(k) && bump(`chat:${k}`))
  else if (bottom === k) bottom = null
}
function trim(k: Key) {
  const arr = state.events.get(k)
  if (k !== bottom || !arr || arr.length <= TAIL + PAGE) return false
  state.events.set(k, arr.slice(-TAIL))
  return true
}
// Chats not selected for EVICT_MS go back to their newest TAIL events.
const viewed = new Map<Key, number>() // when each chat stopped being the selected one
let evicting: ReturnType<typeof setInterval> | undefined
function evict() {
  const now = Date.now()
  const cut: Slice[] = []
  for (const [k, arr] of state.events) {
    if (
      k === state.selected
      || k === beside
      || reaching.has(k)
      || arr.length <= TAIL
      || now - (viewed.get(k) ?? 0) < EVICT_MS
    )
      continue
    state.events.set(k, arr.slice(-TAIL))
    cut.push(`chat:${k}`)
  }
  if (cut.length) bump(...cut)
}

// Opening a chat at a search hit (DD-145 §8): its pages load back from the tail it opened with, as loadOlder does,
// until the hit's seq is in memory (ready: the view places the hit, then calls release). While k reaches, pinned and
// evict leave its pages alone. Two reads in a row that bring nothing (a failed read, no connection) give up.
// ponytail: waits up to 5 s for the chat's first read; a chat that never loads gives up then.
export type Target = { k: Key; seq: number; ready: boolean }
const reaching = new Set<Key>()
export function reach(k: Key, seq: number) {
  reaching.add(k)
  if (bottom === k) bottom = null
  const mine: Target = { k, seq, ready: false }
  state.target = mine
  bump(`chat:${k}`)
  const on = () => state.target === mine
  void (async () => {
    for (let i = 0; on() && !state.events.get(k)?.length && i < 50; i++) await new Promise((r) => setTimeout(r, 100))
    let idle = 0
    while (on()) {
      const first = state.events.get(k)?.[0]?.seq
      if (first !== undefined && first <= seq) return ((state.target = { ...mine, ready: true }), bump(`chat:${k}`))
      if (first === undefined || idle >= 2) return (notify(t('toast.matchNotReached'), 'error'), release(k))
      await loadOlder(k)
      idle = (state.events.get(k)?.[0]?.seq ?? first) < first ? 0 : idle + 1
    }
  })()
}
// The jump is over (placed, given up, cancelled): k's pages go back to pinned's rules.
export function release(k: Key) {
  reaching.delete(k)
  if (state.target?.k === k) ((state.target = null), bump(`chat:${k}`))
}

// What interrupt stops (app Stop and ., TUI esc): a turn under way, one asking too, or a shell the chat runs (session.shell).
export function canInterrupt(k: Key, status: SessionStatus) {
  if (midTurn(status)) return true
  const evs = state.events.get(k) ?? [],
    ended = new Set(evs.flatMap((e) => (e.type === 'shell_end' ? [e.id] : [])))
  return evs.some((e) => e.type === 'shell' && !ended.has(e.id))
}
// The chats waiting for the human (waits), in row order round from the one after from, from itself last (app ⌥⌘↓, TUI !),
// less except. The count of "other chats waiting" is this list (app, TUI).
export function waitingAfter(from: Key | null | undefined, except?: Key) {
  const all = rows(),
    i = all.findIndex((x) => x.key === from)
  return [...all.slice(i + 1), ...all.slice(0, i + 1)].filter((x) => x.key !== except && waits(x.session))
}

// A chat's newest approval request and question still waiting (Session.approval, .question), open or not.
export const pendingApproval = (k: Key) => sessionOf(k)?.approval
export const pendingQuestion = (k: Key) => sessionOf(k)?.question

// The UI asks when a project opens or a workspace is picked, each 60 s while it has focus, and on refresh (which
// skips hostd's 60 s cache). A failed call is kept as the listing's error, shown as is.
// Only the latest read of a listing lands (lists-domain.ts).
let listN = 0
export async function loadPrs(client: Pick<Client, 'call'>, host: string, project: ProjectId, refresh = false) {
  const k = key(host, project),
    n = ++listN
  scope.emit('lists.ask', { list: 'prs', k, n }).catch(() => {})
  const r = await client
    .call(host, 'pr.list', { project, ...(refresh && { refresh }) })
    .catch((e: Error) => ({ prs: [], error: e.message, fetchedAt: Date.now() }))
  scope.emit('lists.prs', { k, n, r }).catch(() => {})
  return peekPrs(host, project) ?? r
}

// A project's tickets (tickets.ts), asked as its PRs are; list: serve's (the app) or tickets.ts's own (the TUI).
export async function loadTickets(
  list: (origin: string, refresh?: boolean) => Promise<TicketList>,
  origin: string,
  refresh = false,
) {
  const n = ++listN
  scope.emit('lists.ask', { list: 'tickets', k: origin, n }).catch(() => {})
  const r = await list(origin, refresh).catch((e: Error) => ({ tickets: [], error: e.message, fetchedAt: Date.now() }))
  scope.emit('lists.tickets', { k: origin, n, r }).catch(() => {})
  return peekTickets(origin) ?? r
}
// The listed ticket a branch names (keyOf); one not listed (done, someone else's, the factory's) as its key only, when
// a listed ticket has its prefix (work.ts's keyIn: not patch-1 or release-2). ponytail: no prefix known while nothing
// of that team or project is listed; the tracker map's team/project (keyIn's) would cover that.
export function ticketOf(
  origin: string | null | undefined,
  branch: string | null | undefined,
): Ticket | { key: string } | undefined {
  const k = keyOf(branch),
    ts = origin ? peekTickets(origin)?.tickets : undefined
  if (!k || !ts) return undefined
  return (
    ts.find((x) => x.key === k)
    ?? (ticketPrefixes(ts, scope.read('lists').repos).has(prefixOf(k)) ? { key: k } : undefined)
  )
}

// Old-style "new session at path": add (or reuse) the project, reuse its folder workspace or make a
// worktree, then start a chat there. ponytail: stands in until the UI grows project/workspace views.
export async function newChat(
  client: Client,
  host: string,
  p: {
    path: string
    mode: WorkspaceMode
    branch?: string
    pr?: number
    agent: AgentKind
    permission?: PermissionMode
    prompt?: string
    model?: string
    effort?: string
    fast?: boolean
    options?: Record<string, string>
    plan?: boolean
  },
): Promise<Session> {
  const project = await client.call(host, 'project.add', { path: p.path })
  const extra = { ...(p.branch && { branch: p.branch }), ...(p.pr && { pr: p.pr }) }
  return startChat(
    client.call,
    host,
    project.id,
    p.mode === 'folder' ? { k: 'folder', with: extra } : { k: 'create', params: { mode: p.mode, ...extra } },
    {
      agent: p.agent,
      ...(p.permission && { permission: p.permission }),
      ...(p.prompt && { prompt: p.prompt }),
      ...(p.model && { model: p.model }),
      ...(p.effort && { effort: p.effort }),
      ...(p.fast && { fast: true }),
      ...(p.options && { options: p.options }),
      ...(p.plan !== undefined && { plan: p.plan }),
    },
  )
}

// Where a new chat of a project runs: its folder workspace (made if it has none, with: what that create also sends, for
// hostd to refuse as it does; hostd keeps one, never archived), a workspace of it, or a new one (workspace.create's
// params but its project).
export type ChatPlace =
  | { k: 'folder'; with?: { branch?: string; pr?: number } }
  | { k: 'workspace'; id: WorkspaceId }
  | { k: 'create'; params: Omit<Params<'workspace.create'>, 'project' | 'rid'> }
// A project's folder workspace on host, made if it has none: startChat's folder, the app's new chat outside git.
export const folderWs = async (
  call: Client['call'],
  host: string,
  project: ProjectId,
  extra?: { branch?: string; pr?: number },
) =>
  (await call(host, 'workspace.list', { project })).find((w) => w.mode === 'folder')
  ?? (await call(host, 'workspace.create', { project, mode: 'folder', ...extra }))
// A chat started in project on host, at place (the factory's refine, the chats layout's new chat).
export async function startChat(
  call: Client['call'],
  host: string,
  project: ProjectId,
  place: ChatPlace,
  chat: Omit<Params<'session.create'>, 'workspace' | 'rid'>,
): Promise<Session> {
  const ws =
    place.k === 'workspace'
      ? place.id
      : place.k === 'create'
        ? (await call(host, 'workspace.create', { project, ...place.params })).id
        : (await folderWs(call, host, project, place.with)).id
  return call(host, 'session.create', { workspace: ws, ...chat })
}

export function connect(client: Client, seen?: SeenStore) {
  current = client
  bindHosts(client.call)
  evicting ??= setInterval(evict, 60_000)
  ;(evicting as { unref?: () => void }).unref?.()
  const saved = (seenStore = seen)?.load()
  const seeded = new Set<string>() // first run: hosts whose chats were marked seen
  for (const [k, n] of Object.entries(saved ?? {})) if (typeof n === 'number') state.seen.set(k, n)
  // Only the selected chat, and each one read before, reads its events: the others' rows carry what their marks need
  // (Session.replySeq, activeAt, approval, question). It reads its newest after the last it keeps that has none missing
  // before it, and so subscribes (hostd bounds the reply); past a gap from what is kept, that tail replaces it and older pages load on demand.
  // Read again when its host comes back, when a live event skips a seq or the chat's lastSeq is past the newest kept
  // (one lost on the way, the last one too), and after a failed read, on a timer doubling to 30 s while they fail.
  // One read per chat at a time.
  const subscribed = new Set<Key>()
  const reading = new Map<Key, object>() // the read under way; a reply to one forgotten meanwhile is ignored
  const turned = new Map<Key, SessionStatus>() // each chat's status as the last sync saw it
  let wait = 1000,
    retry: ReturnType<typeof setTimeout> | undefined
  const behind = (k: Key, lastSeq = rows().find((x) => x.key === k)?.session.lastSeq ?? 0) => {
    const arr = state.events.get(k) ?? [],
      last = arr.at(-1)?.seq ?? 0
    return (arr.length > 0 && last - arr[0]!.seq >= arr.length) || lastSeq > last
  }
  const read = (k: Key) => {
    const r = rows().find((x) => x.key === k)
    if (reading.has(k) || !r?.host.connected) return
    const mine = {},
      kept = state.events.get(k) ?? []
    let i = 0
    while (i + 1 < kept.length && kept[i + 1]!.seq === kept[i]!.seq + 1) i++
    const since = kept[i]?.seq ?? 0
    reading.set(k, mine)
    subscribed.add(k)
    readEvents(client, r.host.name, { session: r.session.id, since, limit: TAIL }, () => reading.get(k) === mine).then(
      (evs) => {
        if (current !== client || reading.get(k) !== mine) return
        reading.delete(k)
        wait = 1000
        const last = evs.at(-1)?.seq ?? 0
        if (since && evs[0] && evs[0].seq > since + 1)
          state.events.set(
            k,
            (state.events.get(k) ?? []).filter((e) => e.seq > last),
          )
        append(k, evs, false)
        if (evs.length && behind(k)) read(k) // one lost while this was read; nothing new: the next update reads again
        bump(`chat:${k}`)
      },
      (err: Error) => {
        if (current !== client || reading.get(k) !== mine) return // its host went down: read again once it is back
        reading.delete(k)
        subscribed.delete(k)
        notifyError(err, 'info')
        if (retry) return
        retry = setTimeout(() => ((retry = undefined), current === client && sync()), wait)
        wait = Math.min(wait * 2, 30_000)
      },
    )
  }
  // ws.ts (over serve): one standing notice while serve is down, once it has been up.
  const up = (client as { connected?: () => boolean }).connected
  serveUp = up
  let wasUp = false
  // The one way in of the client's hosts: an update becomes the hosts domain's action. A row's change folds there, a
  // whole host is its snapshot, a bare update the list's order and each host's snapshot. Then the store follows, and
  // what moved bumps: one row's change its row:k, and the tree only when it moves it (movesTree); a whole host the tree
  // when its snapshot is new.
  const take = (u?: Extract<ClientUpdate, { type: 'hosts' }>) => {
    const at = Date.now(),
      c = u?.host ? u.change : undefined,
      s = c && 'session' in c ? c.session : undefined,
      before = state.hosts,
      was = u?.host && s ? sessionOf(key(u.host, s.id)) : undefined
    const whole = u?.host && !c && client.hosts().find((h) => h.name === u.host)
    if (u?.host && c) scope.emit('hosts.row', { host: u.host, change: c }).catch(notifyError)
    else if (whole) scope.emit('hosts.snapshot', { host: whole, at }).catch(notifyError)
    else state.hosts = client.hosts()
    sync()
    if (!u?.host || !s) return void (state.hosts !== before && bump('tree'))
    const k = key(u.host, s.id)
    if (movesTree(u.host, was, sessionOf(k))) bump('tree', `row:${k}`)
    else bump(`row:${k}`)
  }
  const sync = () => {
    if (up?.()) {
      wasUp = true
      if (offline) (dismiss(offline), (offline = 0))
    } else if (up && wasUp && !offline) offline = notify(t('bar.disconnected'), 'error', false, true)
    if (seen && !saved)
      for (const h of state.hosts)
        if (h.connected && !seeded.has(h.name)) {
          seeded.add(h.name)
          for (const s of h.sessions) markSeen(key(h.name, s.id))
        }
    if (shown) markSeen(shown)
    if (beside) markSeen(beside)
    // the open chat read first
    for (const { host, session, key: k } of rows().sort(
      (a, b) => Number(b.key === state.selected) - Number(a.key === state.selected),
    )) {
      // A turn may have merged or opened its PR (gh in the chat): once it ends, its project's PRs fresh, past hostd's
      // cache. ponytail: a merge mid-turn shows at the turn's end; watch tool calls if that matters.
      const was = turned.get(k),
        ws = session.workspace
      turned.set(k, session.status)
      if (was && midTurn(was) && settled(session.status) && host.projects.some((p) => p.id === ws.projectId && p.git))
        void loadPrs(client, host.name, ws.projectId, true)
      if (!host.connected) (subscribed.delete(k), reading.delete(k))
      else if (subscribed.has(k) ? behind(k, session.lastSeq) : k === state.selected || state.events.has(k)) read(k)
    }
    const live = new Set(rows().map((r) => r.key))
    for (const k of new Set([...turned.keys(), ...state.events.keys()]))
      if (!live.has(k))
        (subscribed.delete(k),
          reading.delete(k),
          turned.delete(k),
          state.events.delete(k),
          viewed.delete(k),
          forget(k),
          dropOutputs(k))
    if (!state.selected || !selectedRow()) {
      const first = rows()[0]?.key
      if (first) select(first)
      else state.selected = null
    }
  }
  opened = (k) => void (subscribed.has(k) || read(k))
  client.on((u) => {
    if (current !== client) return // a later connect() (a test's next client) took the store
    if (u.type === 'hosts') return take(u)
    if (u.type === 'load') return void scope.emit('hosts.load', { host: u.host, load: u.load }).catch(console.error)
    if (u.type === 'usage')
      return void scope
        .emit('hosts.usage', { host: u.host, agent: u.agent, u: u.usage, at: Date.now() })
        .catch(console.error)
    if (u.type === 'notice') {
      if (u.host) return void notify(u.text)
      // serve's own (a refusal): it says why, not "reconnecting", and goes like that one on reconnect.
      if (offline) dismiss(offline)
      return void (offline = notify(u.text))
    }
    if (u.type === 'output') {
      const k = key(u.host, u.session)
      if (!subscribed.has(k)) return // another client's, as an event's
      // its end came first, or its turn's, unless a background task carries it on: no tail to show (newest first, as a
      // codex id may come again in a later process)
      const evs = state.events.get(k) ?? [],
        at = evs.findLastIndex(
          (e) =>
            'id' in e
            && e.id === u.id
            && (e.type === 'tool_call' || e.type === 'shell' || e.type === 'tool_result' || e.type === 'shell_end'),
        ),
        last = evs[at]
      if ((last?.type === 'tool_result' && !taskRuns(k, u.id)) || last?.type === 'shell_end') return
      if (last?.type === 'tool_call' && !taskRuns(k, u.id) && evs.some((e, i) => i > at && e.type === 'turn_end'))
        return
      // live:k, with a streamed block: the tail's lines redraw, the transcript does not.
      return void (state.outputs.set(`${k}#${u.id}`, u.tail.replace(ANSI, '')), bump(`live:${k}`))
    }
    if (u.type === 'live') {
      const k = key(u.host, u.session)
      if (!subscribed.has(k)) return // another client's, as an event's
      const blocks = state.live.get(k) ?? state.live.set(k, new Map()).get(k)!
      const x = blocks.get(u.id)
      const end = u.at + u.chunk.length
      if (u.full) blocks.set(u.id, { kind: u.kind, text: u.chunk, end, ...(u.parent && { parent: u.parent }) })
      else if (x?.end === u.at) blocks.set(u.id, { ...x, text: (x.text + u.chunk).slice(-LIVE_CAP), end })
      else return // a gap (joined mid-block, or lost one): the next whole one fills it
      return void bump(`live:${k}`)
    }
    if (u.type === 'pending')
      return void (
        state.pending.set(key(u.host, u.session), { id: u.id, name: u.name, at: Date.now() }),
        bump(`chat:${key(u.host, u.session)}`)
      )
    if (u.type !== 'event') return // script output: not shown in the TUI yet
    const k = key(u.host, u.event.session),
      last = state.events.get(k)?.at(-1)?.seq
    if (!subscribed.has(k)) return // another client's (serve shares its hostd connection)
    append(k, [u.event], true)
    if (last !== undefined && u.event.seq > last + 1) read(k)
    bump(`chat:${k}`)
  })
  take()
}

// Tests only (app-harness.tsx): the store as before the first connect(), its timers stopped. Subscribers stay theirs.
// The client connect() was given keeps its listener: the caller drops that client's updates itself.
export function resetStore() {
  state.selected = null
  state.notices = []
  for (const m of [state.events, state.seen, state.outputs, state.pending, state.live]) m.clear()
  for (const timer of expiry.values()) clearTimeout(timer)
  clearTimeout(flushing)
  clearTimeout(saving)
  clearInterval(evicting)
  for (const m of [expiry, noticeActs, received, loading, lanes, viewed]) m.clear()
  flushing = saving = evicting = undefined
  seenStore = current = opened = undefined
  shown = beside = bottom = state.target = null
  reaching.clear()
  offline = 0 // noticeId runs on: tui/notices.ts's logged keeps the ids it took
  bindHosts(undefined)
  scope.emit('hosts.reset').catch(() => {})
  scope.emit('lists.reset').catch(() => {})
  scope.emit('board.reset').catch(() => {})
}
