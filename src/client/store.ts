// UI state (TUI and web app): host/session rows from the client, events per session, what each chat has seen.
import { t, tn } from '../i18n/index.ts'
import { shownCommand } from '../lib/shell-words.ts'
import {
  isAcpId,
  type SessionId,
  LIVE_CAP,
  midTurn,
  settled,
  type AgentId,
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
  type Workspace,
  checksSum,
  sameTicket,
  type WorkspaceMode,
  type WorkspaceId,
  type ProjectId,
  liveEvents,
  type HelperId,
} from '../protocol.ts'
import { type Ticket, type TicketList } from '../trackers/shared.ts'
import { listedName } from './agents/models.ts'
import { unread } from './attention.ts'
import { tabbed, workProjects } from './chat/children.ts'
import { bindHosts } from './domains/host.ts'
import {
  append,
  attachEvents,
  current,
  forget,
  readEvents,
  release,
  resetEvents,
  TAIL,
  viewed,
  type Target,
} from './events.ts'
import { shortModel, agentName } from './look.ts'
import { checkServe, notify, resetNotices, serveRefused, watchServe } from './notices.ts'
import { needSettings, peekModels, peekPrs, peekTickets, report as lost, scope } from './scope.ts'
import { ticketIdIn } from './tickets/links.ts'
import { key, msg, wsLabel, type Client, type ClientUpdate, type HostState, type Key } from './types.ts'

export { key, msg, wsLabel, type Key }
export { allEvents, hasOlder, loadOlder, pinned, reach, release, turnSince } from './events.ts'

export const state = {
  // The hosts as the hosts domain keeps them (domains/host.ts), in the client's order: frozen snapshots that a change
  // replaces, never changes. A test's assignment puts its hosts there as a client's update would.
  get hosts(): HostState[] {
    return shownHosts()
  },
  set hosts(hs: HostState[]) {
    const at = Date.now()
    scope.emit('hosts.order', { names: hs.map((h) => h.name), at }).catch(notify)
    for (const host of hs)
      scope.emit('hosts.snapshot', { host, at }).catch((e) => notify(e, 'error', { cause: `host:${host.name}` }))
  },
  events: new Map<Key, SessionEvent[]>(),
  seen: new Map<Key, number>(), // the last reply seq the user has looked at; see SeenStore
  selected: null as Key | null,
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

// What a change touched: tree (hosts, projects, workspaces, session membership and marks, selected, seen),
// one chat's transcript (chat:k: events, pending, target), one session row's own fields (row:k), one chat's
// streaming blocks and command tails (live:k), drafts (the app's composer drafts, app/shared.ts), app (anything
// else: changed()).
export type Slice = 'tree' | 'drafts' | 'app' | `chat:${Key}` | `row:${Key}` | `live:${Key}`
let version = 0
// ponytail: an entry per chat:k and row:k ever bumped, kept for the process's life (one number each): dropping one
// would take versionOf back down, no longer a valid snapshot. Fold dropped ones into a base sum if it ever counts.
const versions = new Map<Slice, number>(),
  dirty = new Set<Slice>()
const subs = new Set<{ want: (s: Slice) => boolean; fn: () => void }>()
// A subscriber hears only a frame whose bumps include a slice it wants.
export function subscribeTo(want: (s: Slice) => boolean, fn: () => void) {
  const x = { want, fn }
  subs.add(x)
  return () => void subs.delete(x)
}
// The sum of the wanted slices' versions: it only rises, a useSyncExternalStore snapshot. One slice reads its own;
// a predicate walks them once per bump (version), as a render asks for it again between bumps.
const sums = new WeakMap<(s: Slice) => boolean, { version: number; n: number }>()
export const versionOf = (want: Slice | ((s: Slice) => boolean)) => {
  if (typeof want === 'string') return versions.get(want) ?? 0
  const was = sums.get(want)
  if (was?.version === version) return was.n
  let n = 0
  for (const [s, v] of versions) if (want(s)) n += v
  sums.set(want, { version, n })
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
    for (const x of subs) if (d.some(x.want)) x.fn()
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
// Chats on screen beside the selected one (the app's child panes: a chat's slot, a moved-out child), each as see() for
// that one while on: it reads its events once, counts as seen, and keeps its loaded pages (evict).
export const beside = new Set<Key>()
export function seeBeside(k: Key, on: boolean) {
  if (!on) return void beside.delete(k)
  beside.add(k)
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
// A model_switch's new model as the host lists it, its agent before it when that changed too.
type ModelSwitch = Extract<SessionEvent, { type: 'model_switch' }>
function switchedTo({ session, from, to }: ModelSwitch) {
  const h = state.hosts.find((x) => x.sessions.some((s) => s.id === session)),
    project = h?.sessions.find((s) => s.id === session)?.workspace.projectId,
    models = h && peekModels(h.name, to.agent, project)?.models
  const name = to.model
    ? (listedName(models, to.model) ?? shortModel(to.model))
    : (models?.find((m) => m.isDefault)?.name ?? t('common.default'))
  return from.agent === to.agent ? name : `${agentName(to.agent)} · ${name}`
}
// What changed under the chat, as its line: its branch, its host, its agent's stop, its context, its model.
type SwitchType = 'branch_switch' | 'moved' | 'agent_stopped' | 'cleared' | 'rewound' | 'model_switch'
export function switchLine(e: Extract<SessionEvent, { type: SwitchType }>): string {
  if (e.type === 'cleared') return t('chat.cleared')
  if (e.type === 'model_switch') return t('models.switched', { model: switchedTo(e) })
  if (e.type === 'rewound') return t('fork.line')
  if (e.type === 'moved') return t('move.line', { host: e.fromHost })
  if (e.type === 'agent_stopped') return tn('stop.line', e.tasks, { why: t(`stop.${e.reason}`) })
  if (e.rename) return t('pr.renameLine', { from: e.from ?? '', to: e.to })
  return e.from ? t('pr.switchLine', { from: e.from, to: e.to }) : t('pr.switchLineDetached', { to: e.to })
}
// The events a transcript shows: a turn's retries as one line, its latest; the model picks with no turn begun between
// them as one line, from the first's model to the last's, none if they are the same.
export const shownEvents = (es: readonly SessionEvent[]): readonly SessionEvent[] => {
  const later = new Set<SessionEvent>()
  let retry = false
  for (let i = es.length - 1; i >= 0; i--) {
    const e = es[i]!
    if (e.type === 'turn_start') retry = false
    else if (e.type === 'notice' && e.kind === 'retry') (retry && later.add(e), (retry = true))
  }
  const runs = new Map<SessionEvent, SessionEvent>()
  let first: ModelSwitch | undefined, last: ModelSwitch | undefined
  for (const e of es)
    if (e.type === 'turn_start') first = last = undefined
    else if (e.type === 'model_switch') {
      if (last) later.add(last)
      first ??= e
      last = e
      if (first !== e) runs.set(e, { ...e, from: first.from })
      if (first.from.agent === e.to.agent && first.from.model === e.to.model) later.add(e)
    }
  return later.size ? es.filter((e) => !later.has(e)).map((e) => runs.get(e) ?? e) : es
}

// Folder pickers hide dot-dirs until the typed tail starts with "." — except git repos (~/code/x/.github).
export const shownDir = (tail: string, d: { name: string; git: boolean }) =>
  d.git || tail.startsWith('.') || !d.name.startsWith('.')

// A path under the host's home dir (host.info's, in the hosts domain) shown as ~/…
export const tilde = (host: string, p: string) => {
  const h = state.hosts.find((x) => x.name === host)?.home
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p
}

// A tool input's one line, cut at 60 characters with "…" as toolArg's.
const cut60 = (s: string) => s.replace(/^(.{60}).+/s, '$1…')
export function summary(input: unknown): string {
  if (typeof input === 'string') return cut60(input)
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
    if (typeof v === 'string') return cut60((v === o.command ? shownCommand(v) : v).split('\n')[0]!)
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
// The warn and err thresholds (percent) of a context: its level, and its gauge's heat.
export const CTX_AT = [80, 95] as const
export const ctxLevel = (pct: number) => (pct >= CTX_AT[1] ? 'err' : pct >= CTX_AT[0] ? 'warn' : '')
// 693000 -> "693k", 1000000 -> "1M", 1050000 -> "1.1M"
export const tokens = (n: number) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
// A duration, two units at most: "37m", "3h46m", "2d4h".
export function span(ms: number, separator = '') {
  const m = Math.max(0, Math.round(ms / 60_000)),
    h = Math.floor(m / 60)
  const u = (k: 'dur.m' | 'dur.h' | 'dur.d', n: number) => (n ? t(k, { n }) : '')
  return m < 60
    ? t('dur.m', { n: m })
    : m < 1440
      ? [u('dur.h', h), u('dur.m', m % 60)].filter(Boolean).join(separator)
      : [u('dur.d', Math.floor(h / 24)), u('dur.h', h % 24)].filter(Boolean).join(separator)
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
// A workspace, project or host, its chats on one host or several: their most urgent mark, how many chats have an
// unread reply (a working or asking one too: its row goes bold), and how many ask the user (the app's Dock badge; an
// unread reply does not). A chat without a tab (tabbed: a checker, an archived chat) counts no unread: the human cannot
// read it there. pins: the pinned chats' keys (Shelf.chatPins; the TUI pins none), a pinned child has its tab.
export function marksOf(on: readonly { host: string; sessions: readonly Session[] }[], pins: readonly string[] = []) {
  const cs = on.flatMap(({ host, sessions }) =>
    sessions.map((s) => {
      const k = key(host, s.id),
        tab = tabbed(s, false, pins.includes(k))
      return { s, m: tab ? chatMark(host, s) : sessionMark(s, false), unread: tab && unreadOf(k, s) }
    }),
  )
  const asking = cs.find((c) => c.m === 'input')?.s
  return {
    mark: MARKS.find((m) => cs.some((c) => c.m === m)),
    unread: cs.filter((c) => c.unread).length,
    waiting: cs.filter((c) => c.m === 'input').length,
    ask: asking && askOf(asking), // the first waiting chat's
  }
}
const lastReply = (k: Key) => sessionOf(k)?.replySeq ?? 0
const unreadOf = (k: Key, s?: Session) => unread(s, state.seen.get(k))
export const isUnread = (k: Key) => unreadOf(k, sessionOf(k))
// A factory builder's open question to the human (Session.asking, not answered yet) asks as
// an approval does.
export const asksHuman = (s: Session) => s.asking?.by === 'human'
// Waiting for the human (chatMark's input): an approval or question of its own, or its factory item's need of the human
// (Session.owes, a question to the human among them).
export const waits = (s: Session) => s.status === 'needs-approval' || !!s.owes
// What a waiting chat waits for (its input mark's glyph, look.ts ASK_GLYPH): its newest ask, a question or an approval,
// which is a plan when it is the plan's (Session.planSeq); with neither, its factory item's question or need.
export type Ask = 'approval' | 'question' | 'plan'
export function askOf(s: Session): Ask {
  const a = s.approval,
    q = s.question
  if (q && (!a || q.seq > a.seq)) return 'question'
  if (a) return a.seq === s.planSeq ? 'plan' : 'approval'
  return asksHuman(s) ? 'question' : 'approval'
}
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
// - said: the sidebar's hover card (app sidebar.tsx), the turn's notification (app main.tsx, at a status change);
// - lastSeq: the chat pane's loading (app panes/chat.tsx), the store's behind();
// - replySeq: unread (unreadOf), which the tree part of sync compares on its own (the mark can hide it);
// - context: the usage ring (app app/settings/usage.tsx);
// - suggestion: the composer (app panes/composer.tsx);
// - turnStat: the running turn's files (app panes/chat.tsx, through ChatLive's row).
// A field added here needs its readers moved to row:k first, and no tree view may read it (the sidebar, tabs,
// palette, dock, counts, the order). todos is not one: the sidebar's workspace line shows its done/total.
const ROW_ONLY: ReadonlySet<string> = new Set<keyof Session>([
  'said',
  'lastSeq',
  'replySeq',
  'context',
  'suggestion',
  'turnStat',
])
// Whether a row's change moves the tree: a field outside ROW_ONLY, its mark or its unread (apart: the mark hides it
// behind working, input, error and bg). A new or a gone row moves it. A field compares by value: a row off the wire is
// a new object whole, its nested ones too.
function movesTree(host: string, was: Session | undefined, now: Session | undefined) {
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
  + (w.mode === 'worktree'
    ? t('confirm.removeWsTree', { dir: w.dir })
    : w.mode === 'task'
      ? t('confirm.removeTask')
      : '')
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
// The newest live main-thread assistant reply text (skips rewound events and subagents).
export function lastAssistantText(evs: SessionEvent[]) {
  return liveEvents(evs).findLast(
    (e): e is Extract<SessionEvent, { type: 'assistant_text' }> =>
      e.type === 'assistant_text' && !e.parent && !!e.text.trim(),
  )?.text
}
// A subagent's task and, once it ended, its report (its call's latest result: a background one's first result is
// claude's launch note, its report comes as a second): the quote a subchat that continues it starts with.
export function subagentBrief(evs: SessionEvent[], a: BgTask) {
  const r =
      a.tool && a.status !== 'running' ? evs.findLast((e) => e.type === 'tool_result' && e.id === a.tool) : undefined,
    out = r?.type === 'tool_result' ? report(r.output).trim() : ''
  return [a.description.trim() && t('sub.agentTask', { task: a.description }), out].filter(Boolean).join('\n\n')
}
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
// A text that is a /compact: what its summary keeps ('' for none); null: not one.
export const compactOf = (text: string) => {
  const m = /^\/compact(?:\s+([\s\S]*))?$/.exec(text.trim())
  return m ? (m[1] ?? '').trim() : null
}
// A chat's last message sent or turn ended (Session.activeAt), else its creation; a workspace's: its chats' latest
// (0: none).
export const lastActive = (_host: string, s: Session) => s.activeAt ?? s.createdAt
export const wsActive = (h: HostState, w: Workspace, ss = h.sessions.filter((s) => s.workspace.id === w.id)) =>
  Math.max(0, ...ss.map((s) => lastActive(h.name, s)))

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
  ask?: Ask // what a waiting one asks
  unread: number
  at: number
}
export function find(q: string, hosts = state.hosts, pins: readonly string[] = []): Hit[] {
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
      if (!project || w.parent) return [] // a task's worktree: the task's hit
      const where = [wsLabel(w), w.name, w.branch, project.name, h.name]
      const ss = h.sessions.filter((s) => s.workspace.id === w.id)
      const own = {
        host: h,
        project,
        ws: w,
        key: key(h.name, w.id),
        ...marksOf([{ host: h.name, sessions: ss }], pins),
        at: wsActive(h, w),
        r: rank(where),
      }
      return [
        ...(project.auto ? [] : [own]), // duckdock's own folder for a bot or an automation: its chats alone
        ...ss.map((s) => ({
          host: h,
          project,
          ws: w,
          session: s,
          key: key(h.name, s.id),
          mark: chatMark(h.name, s),
          ask: askOf(s),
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

// What interrupt stops (app Stop and ., TUI esc): a turn under way, one asking too, the agent's background work
// (Session.bg), or a shell the chat runs (session.shell).
export function canInterrupt(k: Key, s: Pick<Session, 'status' | 'bg'>) {
  if (midTurn(s.status) || s.bg) return true
  const evs = state.events.get(k) ?? [],
    ended = new Set(evs.flatMap((e) => (e.type === 'shell_end' ? [e.id] : [])))
  return evs.some((e) => e.type === 'shell' && !ended.has(e.id))
}
// A chat past its usage limit can resume by hand: its host is on, it is settled and not resuming already.
export const canResume = (host: Pick<HostState, 'connected'>, s: Pick<Session, 'status' | 'limit'>) =>
  !!s.limit && host.connected && settled(s.status) && !s.limit.resuming
// The chats waiting for the human (waits), in row order round from the one after from, from itself last (app ⌥⌘↓, TUI !),
// less except. The count of "other chats waiting" is this list (app, TUI).
export function waitingAfter(from: Key | null | undefined, except?: Key | null) {
  const all = rows(),
    i = all.findIndex((x) => x.key === from)
  return [...all.slice(i + 1), ...all.slice(0, i + 1)].filter((x) => x.key !== except && waits(x.session))
}
// Unread non-archived chats, in row order round from the one after from, less except.
export function unreadAfter(from: Key | null | undefined, except?: Key | null) {
  const all = rows(),
    i = all.findIndex((x) => x.key === from)
  return [...all.slice(i + 1), ...all.slice(0, i + 1)].filter(
    (x) => x.key !== except && !x.session.archivedAt && isUnread(x.key),
  )
}

// A chat's newest approval request and question still waiting (Session.approval, .question), open or not.
export const pendingApproval = (k: Key) => sessionOf(k)?.approval
export const pendingQuestion = (k: Key) => sessionOf(k)?.question

// All unresolved approval requests in the current turn, oldest first, always containing latest when defined.
export function openApprovals(
  events: readonly SessionEvent[],
  latest?: Extract<SessionEvent, { type: 'approval_request' }>,
): Extract<SessionEvent, { type: 'approval_request' }>[] {
  if (!latest) return []
  const done = new Set<string>()
  for (const e of events) if (e.type === 'approval_resolved') done.add(e.id)
  const from = events.findLastIndex((e) => e.type === 'turn_end') + 1
  const open = events
    .slice(from)
    .filter(
      (e): e is Extract<SessionEvent, { type: 'approval_request' }> => e.type === 'approval_request' && !done.has(e.id),
    )
  return open.some((e) => e.id === latest.id) ? open : [...open, latest]
}

// The UI asks when a project opens or a workspace is picked, each 60 s while it has focus, and on refresh (which
// skips hostd's 60 s cache). A failed call is kept as the listing's error, shown as is.
// Only the latest read of a listing lands (domains/lists.ts).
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

// One PR in full. The listing's row owns the PR's status: if the view's checks differ, the listing is read again (hostd
// makes the two agree).
export async function loadPrView(
  client: Pick<Client, 'call'>,
  host: string,
  project: ProjectId,
  number: number,
  refresh = false,
) {
  const v = await client.call(host, 'pr.view', { project, number, ...(refresh && { refresh }) })
  const row = peekPrs(host, project)?.prs.find((p) => p.number === number && p.state === 'open')
  if (row && !v.error && checksSum(v.checks) !== row.checks) void loadPrs(client, host, project)
  return v
}

// A project's tickets (trackers/tickets.ts), asked as its PRs are; list: serve's (the app) or trackers/tickets.ts's own (the TUI).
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
export const projectOrigin = (host: string, project: ProjectId) =>
  state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === project)?.approvedOrigin
// The id of the ticket a factory item's or a post's key names, in its project (ticketIdIn).
export const ticketIdOf = (host: string, project: ProjectId, key: string) =>
  ticketIdIn(key, projectOrigin(host, project))
// The link survives a missing listing, an outage and reassignment.
export function ticketOf(
  origin: string | null | undefined,
  link: Workspace['ticket'],
): Ticket | { key: string } | undefined {
  if (!link) return undefined
  return peekTickets(origin ?? '')?.tickets.find((x) => sameTicket(x, link)) ?? { key: link.key }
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
    agent: AgentId
    permission?: PermissionMode
    prompt?: string
    model?: string
    effort?: string
    fast?: boolean
    helper?: HelperId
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
      ...(p.helper && { helper: p.helper }),
      ...(p.options && { options: p.options }),
      ...(p.plan !== undefined && { plan: p.plan }),
    },
  )
}

// workspace.create's params but its project.
export type WsParams = Omit<Params<'workspace.create'>, 'project' | 'rid'>
// Where a new chat of a project runs: its folder workspace (made if it has none, with: what that create also sends, for
// hostd to refuse as it does; hostd keeps one, never archived), a workspace of it, or a new one.
export type ChatPlace =
  | { k: 'folder'; with?: { branch?: string; pr?: number } }
  | { k: 'workspace'; id: WorkspaceId }
  | { k: 'create'; params: WsParams }
// A project's folder workspace on host, made if it has none: startChat's folder, the app's new chat outside git.
export const folderWs = async (
  call: Client['call'],
  host: string,
  project: ProjectId,
  extra?: { branch?: string; pr?: number },
) =>
  (await call(host, 'workspace.list', { project })).find((w) => w.mode === 'folder')
  ?? (await call(host, 'workspace.create', { project, mode: 'folder', ...extra }))
// The workspace at place, made if place makes one.
export const placeWs = async (
  call: Client['call'],
  host: string,
  project: ProjectId,
  place: ChatPlace,
): Promise<WorkspaceId> =>
  place.k === 'workspace'
    ? place.id
    : place.k === 'create'
      ? (await call(host, 'workspace.create', { project, ...place.params })).id
      : (await folderWs(call, host, project, place.with)).id
// A chat started in project on host, at place (the factory's refine, the kit chat).
export async function startChat(
  call: Client['call'],
  host: string,
  project: ProjectId,
  place: ChatPlace,
  chat: Omit<Params<'session.create'>, 'workspace' | 'rid'>,
): Promise<Session> {
  return call(host, 'session.create', { workspace: await placeWs(call, host, project, place), ...chat })
}

export function connect(client: Client, seen?: SeenStore) {
  attachEvents(client)
  bindHosts(client.call)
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
        notify(err, 'info')
        if (retry) return
        retry = setTimeout(() => ((retry = undefined), current === client && sync()), wait)
        wait = Math.min(wait * 2, 30_000)
      },
    )
  }
  watchServe((client as { connected?: () => boolean }).connected)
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
    const failed = (e: unknown) => notify(e, 'error', { cause: `host:${u?.host}` })
    if (u?.host && c) scope.emit('hosts.row', { host: u.host, change: c }).catch(failed)
    else if (whole) scope.emit('hosts.snapshot', { host: whole, at }).catch(failed)
    else state.hosts = client.hosts()
    sync()
    if (!u?.host || !s) return void (state.hosts !== before && bump('tree'))
    const k = key(u.host, s.id)
    if (movesTree(u.host, was, sessionOf(k))) bump('tree', `row:${k}`)
    else bump(`row:${k}`)
  }
  const sync = () => {
    checkServe()
    if (seen && !saved)
      for (const h of state.hosts)
        if (h.connected && !seeded.has(h.name)) {
          seeded.add(h.name)
          for (const s of h.sessions) markSeen(key(h.name, s.id))
        }
    if (shown) markSeen(shown)
    for (const k of beside) markSeen(k)
    // the name of an agent over ACP is in its host's settings
    for (const h of state.hosts)
      if (h.connected && h.sessions.some((s) => isAcpId(s.agent))) needSettings(client.call, h.name)
    // the open chat read first
    for (const { host, session, key: k } of rows().sort(
      (a, b) => Number(b.key === state.selected) - Number(a.key === state.selected),
    )) {
      // A turn may have merged or opened its PR (gh in the chat): once it ends, its project's PRs fresh, past hostd's
      // cache. ponytail: a merge mid-turn shows at the turn's end; watch tool calls if that matters.
      const was = turned.get(k),
        ws = session.workspace
      turned.set(k, session.status)
      if (was && midTurn(was) && settled(session.status))
        for (const id of workProjects(host, ws))
          if (host.projects.some((p) => p.id === id && p.git)) void loadPrs(client, host.name, id, true)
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
    if (u.type === 'load') return void scope.emit('hosts.load', { host: u.host, load: u.load }).catch(lost)
    if (u.type === 'usage')
      return void scope.emit('hosts.usage', { host: u.host, agent: u.agent, u: u.usage, at: Date.now() }).catch(lost)
    // A workspace's lasts while it is listed; hosts/conn.ts's failure (no workspace) while its host is down.
    if (u.type === 'notice')
      return void (u.host
        ? notify(u.text, undefined, {
            cause: u.workspace ? `ws:${u.host}/${u.workspace}` : u.text.startsWith('✕') ? `host:${u.host}` : undefined,
          })
        : serveRefused(u.text))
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
  for (const m of [state.events, state.seen, state.outputs, state.pending, state.live]) m.clear()
  resetNotices()
  resetEvents()
  clearTimeout(flushing)
  clearTimeout(saving)
  flushing = saving = undefined
  seenStore = opened = undefined
  shown = null
  beside.clear()
  bindHosts(undefined)
  scope.emit('hosts.reset').catch(() => {})
  scope.emit('lists.reset').catch(() => {})
  scope.emit('board.reset').catch(() => {})
}
