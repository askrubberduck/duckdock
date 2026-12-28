// How a state reads in both clients: which states exist, their words, and each one's colour role. The TUI draws text
// glyphs in its palette (tui/views.tsx C), the app icons with its classes (.ok .warn .err .dim .accent). PR states and
// checks are GitHub's own colours (the gh- roles, tokens.css --gh-*): words on their emphasis fill, glyphs in the plain one.
import { isAgent } from '../agents.ts'
import { type Lang, locale, t, tn, type MsgKey } from '../i18n/index.ts'
import type {
  AgentEvent,
  AgentAuth,
  AgentId,
  AgentKind,
  ContextPart,
  ContextUsage,
  ArchiveStatus,
  UsageLimit,
  ChatReviewFinding,
  FactoryReview,
  PrCheck,
  Project,
  ProviderOut,
  ProgramStatus,
  ProjectId,
  PullRequest,
  ReviewRound,
  ScriptState,
  Session,
  SessionEvent,
  SetupState,
  Workspace,
  WorkspaceStatus,
  McpTrouble,
  DiffStat,
  ToolStatus,
  ForgeCli,
  HostTerm,
  FolderState,
  FolderSync,
} from '../protocol.ts'
import {
  type BasePlace,
  baseOf,
  CHECKPOINT_EVERY,
  type FactoryItem,
  isOwn,
  nameOf,
  originKey,
  type Place,
  placeOf,
} from '../protocol.ts'
import type { RelayTrouble, RemoteStatus } from '../serve-schema.ts'
import type { AgentSettings, ArchiveSettings, AutoUpdate } from '../settings-schema.ts'
import { acpName } from './acp.ts'
import { archiveEvery, archivedHost, archiveStale } from './archive-rule.ts'
import type { AutoState } from './automations.ts'
import type { ChangedFile } from './changes.ts'
import type { ChildRow, ChildState } from './child-list.ts'
import { checkTitle, subchatAsks } from './children.ts'
import type { GitOp } from './git-ops-domain.ts'
import { bareHost } from './https-origin.ts'
import type { WayId } from './prefs.ts'
import type { Step, StepKind } from './steps.ts'
import { ago, type Ask, timer, tokens, type Mark } from './store.ts'
import { capped } from './tools.ts'
import type { HostState } from './types.ts'

export type GhRole = 'gh-success' | 'gh-danger' | 'gh-done' | 'gh-neutral' | 'gh-attention'
// text: the foreground (bold where a screen marks it).
export type Role = 'accent' | 'ok' | 'warn' | 'err' | 'muted' | 'text' | GhRole

// An agent's name where a person reads it; its id (AgentKind) stays in keys, classes and RPC.
export const AGENT_NAME: Record<AgentKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'opencode',
  antigravity: 'Antigravity',
  grok: 'Grok',
}
export const agentName = (a: AgentId) => (isAgent(a) ? AGENT_NAME[a] : acpName(a))
// TypeSafe's name: a gate's model, a usage row's maker beside the agents.
export const TYPESAFE_NAME = 'TypeSafe'

// A chat's mark (store.ts MARKS): its text glyph (the TUI's) and role. working and bg are a dot in their own colours,
// so an idle chat's background task does not read as a turn (the app's dot lights and its row glints).
// What a waiting chat asks (store.ts askOf), in its input mark's place: an approval "!", a question "?", a plan "≡".
export const ASK_GLYPH: Record<Ask, string> = { approval: '!', question: '?', plan: '≡' }
export const MARK_LOOK: Record<Mark, { glyph: string; role: Role }> = {
  input: { glyph: ASK_GLYPH.approval, role: 'accent' },
  working: { glyph: '●', role: 'ok' },
  error: { glyph: '✕', role: 'err' },
  unread: { glyph: '●', role: 'accent' },
  bg: { glyph: '○', role: 'muted' },
}
// A chat tab's title colour, the app's and the TUI's: released or its host away dim, else an error, else unread bright;
// none: the tab's own (a waiting tab shows its mark only, so no title reads as focus).
export const tabRole = (t: { away: boolean; released: boolean; error: boolean; unread: boolean }) =>
  t.away || t.released ? 'muted' : t.error ? 'err' : t.unread ? 'text' : undefined
// A finished background task's step (steps.ts doneStep): not the chat's running dot (MARK_LOOK.bg).
export const BG_DONE_GLYPH = '◑'
// A mark's glyph; an input mark's says what it asks (ask, store.ts askOf; absent: an approval).
export const markGlyph = (m: Mark, ask: Ask = 'approval') => (m === 'input' ? ASK_GLYPH[ask] : MARK_LOOK[m].glyph)

// A step row's mark, the app's and the TUI's: running, asking for its approval, failed (failed: the app counts a
// refusal too), cut (no result and no longer running: an interrupt), else done. glyph: a duckdock act's own mark, in
// place of its kind's; a failed step shows none.
export const stepLook = (
  s: Pick<Step, 'kind' | 'glyph' | 'isError' | 'done'>,
  running: boolean,
  asking: boolean,
  failed = s.isError,
): { state: 'run' | 'ask' | 'err' | 'cut' | 'ok'; kind: StepKind; glyph?: string } => ({
  state: running ? 'run' : asking ? 'ask' : failed ? 'err' : s.done ? 'ok' : 'cut',
  kind: s.kind,
  ...(!failed && s.glyph && { glyph: s.glyph }),
})

// A project file's trust (its words: trust.<colour>): the TUI's glyph, the app's shield (side.tsx TrustIcon) in the same role.
export const TRUST_LOOK: Record<Project['trustColor'], { glyph: string; role: Role }> = {
  green: { glyph: '⛊', role: 'ok' },
  yellow: { glyph: '⛉', role: 'warn' },
  red: { glyph: '⊘', role: 'err' },
  grey: { glyph: '○', role: 'muted' },
}

// An automation's state and a run's (their words: auto.state.*): its glyph and role, the app's icon by AUTO_ICON there.
export const AUTO_LOOK: Record<AutoState, { glyph: string; role: Role }> = {
  draft: { glyph: '◇', role: 'warn' },
  wait: { glyph: '!', role: 'accent' },
  hold: { glyph: '✕', role: 'err' },
  error: { glyph: '✕', role: 'err' },
  unknown: { glyph: '?', role: 'warn' },
  limit: { glyph: '◔', role: 'warn' },
  running: { glyph: '●', role: 'ok' },
  starting: { glyph: '●', role: 'ok' },
  queued: { glyph: '○', role: 'muted' },
  ok: { glyph: '✓', role: 'ok' },
  skipped: { glyph: '–', role: 'muted' },
  off: { glyph: '○', role: 'muted' },
  fresh: { glyph: '○', role: 'muted' },
}

// A factory item's place (its words: factory.at.*): its glyph and role, the app's badge and the TUI's pip alike.
// A PR's states are GitHub's.
export const FACTORY_LOOK: Record<BasePlace, { glyph: string; role: Role }> = {
  proposed: { glyph: '◇', role: 'warn' },
  deferred: { glyph: '◇', role: 'muted' },
  queued: { glyph: '○', role: 'muted' },
  build: { glyph: '●', role: 'ok' },
  check: { glyph: '◔', role: 'ok' },
  review: { glyph: '◐', role: 'ok' },
  hold: { glyph: '!', role: 'warn' },
  accept: { glyph: '▣', role: 'warn' },
  accepted: { glyph: '✓', role: 'ok' },
  applied: { glyph: '✓', role: 'ok' },
  already: { glyph: '✓', role: 'ok' },
  pr: { glyph: '⎇', role: 'gh-neutral' },
  merge: { glyph: '⎇', role: 'gh-neutral' },
  window: { glyph: '✓', role: 'gh-done' },
  kept: { glyph: '✓', role: 'gh-done' },
  escaped: { glyph: '↩', role: 'gh-danger' },
  closed: { glyph: '✕', role: 'gh-danger' },
  dropped: { glyph: '–', role: 'muted' },
}
// A project's own step looks as the built-in one that it shares its place with. Its word: its title, where the item's
// steps give it, else its name.
export const placeLook = (p: Place) => FACTORY_LOOK[baseOf(p)]
export const placeWord = (p: Place, steps: FactoryItem['steps'] = []) =>
  isOwn(p) ? (steps.find((s) => s.id === p)?.title ?? nameOf(p)) : t(`factory.at.${p}`)
export const itemWord = (i: Parameters<typeof placeOf>[0] & { steps?: FactoryItem['steps'] }) =>
  placeWord(placeOf(i), i.steps)
// A reviewer's criterion: passed, failed, or not yet checked.
export const CRITERION_LOOK = {
  pass: { glyph: '✓', role: 'ok' },
  fail: { glyph: '✕', role: 'err' },
  none: { glyph: '○', role: 'muted' },
} as const satisfies Record<string, { glyph: string; role: Role }>
// A changed file's status by its role: added, modified, deleted, renamed.
export const FILE_ROLE = { A: 'ok', M: 'warn', D: 'err', R: 'text' } as const satisfies Record<
  ChangedFile['status'],
  Role
>
// A dispute's mark, on its card and block.
export const DISPUTE_GLYPH = '⚖'
// A build waiting at its provider (its seat out), a ticket blocked on another, the stopped line's band (Andon).
export const WAIT_GLYPH = '⏸'
export const BLOCKED_GLYPH = '⛔'
// A released chat (session.release, till it is reclaimed): its mark in the TUI's lists.
export const RELEASED_GLYPH = '◌'
// A received message's source (board.ts fromOf): its glyph and its colour, a tokens.css name (the app's var(--x), the
// TUI's C[x]); a failure's report is err. Never --mode-plan's blue: it is a plan's.
export const FROM_LOOK = {
  factory: { glyph: '⚡', tone: 'accent' },
  board: { glyph: '#', tone: 'tag-6' },
  chat: { glyph: '✉', tone: 'tag-2' },
  review: { glyph: '◇', tone: 'tag-5' },
} as const
// A board member's chat in the side list by its status: its glyph (TUI) and the app's row class, with its space.
export const memberLook = (status: string) =>
  status === 'working'
    ? { glyph: '●', cls: ' live' }
    : status === 'needs-approval'
      ? { glyph: '!', cls: ' wait' }
      : { glyph: '○', cls: '' }
// A message between chats (session.deliver) by its resolution: still waiting for the human, delivered or discarded.
export const msgState = (end?: { delivered: boolean }): { text: string; role: Role } =>
  !end
    ? { text: t('msg.waiting'), role: 'warn' }
    : end.delivered
      ? { text: t('msg.delivered'), role: 'ok' }
      : { text: t('msg.discarded'), role: 'muted' }
// A chat at work (protocol.ts atWork) as the update's wait lists it: its turn so far (since its message, at least a
// minute), a tool call still running past a wait on the human, or its background tasks. A message sent mid-turn moves
// activeAt (ACTIVITY), so the turn counts from it: accepted, the wire carries no turn start.
export const workState = (
  s: Pick<Session, 'status' | 'bg' | 'restartCuts' | 'activeAt' | 'createdAt'>,
  now = Date.now(),
) =>
  s.status === 'working'
    ? t('selfUpdate.chatTurn', { time: ago(Math.max(60_000, now - (s.activeAt ?? s.createdAt))) })
    : s.restartCuts
      ? t('selfUpdate.chatTool')
      : tn('selfUpdate.chatBg', s.bg ?? 0)
// A chat's context in words: what is left until it compacts, or until the window is full.
export const ctxHint = (c: ContextUsage | undefined) =>
  !c
    ? t('ctx.none')
    : c.compactAt
      ? t('ctx.untilCompact', { n: tokens(Math.max(0, c.compactAt - c.used)) })
      : t('ctx.left', { n: tokens(Math.max(0, c.window - c.used)) })
const PART_KEY: Record<ContextPart, MsgKey> = {
  chat: 'ctx.part.chat',
  mcp: 'ctx.part.mcp',
  system: 'ctx.part.system',
  memory: 'ctx.part.memory',
  skills: 'ctx.part.skills',
}
// What fills a chat's context, each part with its size; none: its agent does not say.
export const ctxParts = (c: ContextUsage) => c.parts?.map((p) => [t(PART_KEY[p.id]), tokens(p.tokens)] as const) ?? []
type CompactAt = NonNullable<AgentSettings['compactAt']> | ''
export const COMPACT_PICKS: CompactAt[] = ['', '200k', '400k', 'full'] // '': the agent's own
export const compactAtLabel = (v: CompactAt) =>
  v === '' ? t('agents.compactAt.auto') : v === 'full' ? t('agents.compactAt.full') : v.toUpperCase()
// A context's size in thousands: a fork's context card (its user event's context) in characters, a chat's in tokens.
export const ctxSize = (n: number) => t('handoff.ctxSize', { k: Math.max(1, Math.round(n / 1000)) })
// What a factory item spent: "12 turns · $3.10"; short (a TUI row): "12t · $3.10".
export const spent = (turns: number, cost: number, short = false) =>
  `${short ? t('count.turnsShort', { n: turns }) : tn('count.turns', turns)} · ${usd(cost)}`

export const prState = (p: PullRequest) => (p.state === 'open' && p.draft ? 'draft' : p.state)
// What keeps an open PR from its merge (the Merge button's why), first cause first.
export const prBlock = (p: Pick<PullRequest, 'checks' | 'review' | 'mergeable'>) =>
  p.mergeable === 'conflict'
    ? 'conflict'
    : p.checks === 'fail'
      ? 'failed'
      : p.review === 'changes'
        ? 'changes'
        : p.review === 'required'
          ? 'review'
          : p.mergeable === 'blocked'
            ? 'blocked'
            : undefined
// A PR's status in one word, the same in every place that shows it (its words: pr.verdict.*). Running checks come
// before a required review or GitHub's block: they may still fail.
export type PrStatus =
  | Exclude<ReturnType<typeof prState>, 'open'>
  | NonNullable<ReturnType<typeof prBlock>>
  | 'pending'
  | 'ready'
export function prStatus(p: PullRequest): PrStatus {
  const st = prState(p)
  if (st !== 'open') return st
  const b = prBlock(p)
  return b === 'conflict' || b === 'failed' || b === 'changes' ? b : p.checks === 'pending' ? 'pending' : (b ?? 'ready')
}
// A PR's status as GitHub colours it: ready green, running or waiting amber, failing red, draft grey, merged purple.
export const PR_STATUS_ROLE: Record<PrStatus, GhRole> = {
  draft: 'gh-neutral',
  merged: 'gh-done',
  closed: 'gh-danger',
  conflict: 'gh-danger',
  failed: 'gh-danger',
  changes: 'gh-attention',
  pending: 'gh-attention',
  review: 'gh-attention',
  blocked: 'gh-attention',
  ready: 'gh-success',
}
export const prRole = (p: PullRequest) => PR_STATUS_ROLE[prStatus(p)]
// The status in words; failed: the failed checks counted (0: not known).
export const prWords = (p: PullRequest, failed = 0) => {
  const s = prStatus(p)
  return s === 'failed' && failed
    ? tn('pr.verdict.failed', failed)
    : t(`pr.verdict.${s === 'failed' ? 'failing' : s}`, { base: p.base })
}
// A CI check's state as GitHub colours it.
export const CHECK_ROLE: Record<PrCheck['state'], GhRole> = {
  pass: 'gh-success',
  fail: 'gh-danger',
  pending: 'gh-attention',
  skipped: 'gh-neutral',
}
export const CHECK_GLYPH: Record<PrCheck['state'], string> = {
  pass: '✓',
  fail: '✕',
  pending: '…',
  skipped: '–',
}
// Ticket status category dot class (to do hollow, started amber, done green).
export const TICKET_DOT: Record<'todo' | 'started' | 'done' | 'canceled', string> = {
  todo: 'hollow',
  started: 'warn',
  done: 'ok',
  canceled: '',
}
// A PR's review state (PullRequest.review) or a review round's verdict (FactoryReview.verdict): approved ok, changes
// asked err, else still to come.
export const REVIEW_ROLE = {
  approved: 'ok',
  approve: 'ok',
  changes: 'err',
  required: 'warn',
  comment: 'warn',
} as const satisfies Record<NonNullable<PullRequest['review']> | FactoryReview['verdict'], Role>
// A path's rework ↺ (lane.ts reworkOf): built again red, reviewed again yellow, requeued dim.
export const REWORK_GLYPH = '↺'
export type Rework = 'fail' | 'retry' | 'rereview' | 'requeue'
export const REWORK_ROLE = {
  fail: 'err',
  retry: 'err',
  rereview: 'warn',
  requeue: 'muted',
} as const satisfies Record<Rework, Role>

// A host: its dot's role (connecting pulses), its state in a word, and down: since when it is quiet (else the word).
export function hostLook(h: HostState) {
  const word = h.connected
    ? t(h.outdated ? (h.outdated === 'hostd' ? 'side.outdated' : 'side.clientOlder') : 'side.connected')
    : t(h.error ? 'common.disconnected' : 'side.connecting')
  return {
    role: (h.connected ? (h.outdated === 'hostd' ? 'warn' : 'ok') : h.error ? 'err' : 'warn') as Role,
    pulse: !h.connected && !h.error,
    word,
    down: h.downSince ? t('side.quietAt', { at: fmtTime(h.downSince) }) : word,
  }
}

type SignIn = { method?: string; who?: string }
const keyOrLogin =
  (key: string) =>
  (info: Map<string, string>): SignIn => {
    const login = info.get('login')
    if (login === key) return { method: t('agents.api'), who: login }
    return { method: login, who: info.get('email') ?? info.get('account') }
  }
const SIGN_IN: Record<AgentKind | ForgeCli, (info: Map<string, string>) => SignIn> = {
  claude(info) {
    const login = info.get('login'),
      provider = info.get('provider')?.toLowerCase()
    if (login === 'ANTHROPIC_API_KEY') return { method: t('agents.api'), who: login }
    if (login === 'api_key' || login === 'api_key_helper') return { method: t('agents.api') }
    if (provider === 'bedrock' || provider === 'vertex')
      return { method: provider === 'bedrock' ? 'Bedrock' : 'Vertex' }
    const subscription = /^claude\.ai(?: \((.+)\))?$/.exec(login ?? '')
    const plan = subscription?.[1]
    const method = subscription
      ? plan
        ? plan[0]!.toUpperCase() + plan.slice(1)
        : 'Claude.ai'
      : login === 'console'
        ? 'Console'
        : login
    return { method, who: info.get('email') ?? info.get('account') ?? info.get('org') }
  },
  codex(info) {
    const login = info.get('login')
    const method =
      login && /^(?:API key configured|Logged in using an API key)/i.test(login)
        ? t('agents.api')
        : login?.replace(/^Logged in using /i, '')
    return { method, who: info.get('email') ?? info.get('account') }
  },
  opencode: (info) => ({ method: t('agents.signIn.providers'), who: info.get('provider') }),
  antigravity: keyOrLogin('GEMINI_API_KEY'),
  grok: keyOrLogin('XAI_API_KEY'),
  gh: (info) => ({ who: info.get('email') ?? info.get('account') }),
  glab: (info) => ({ who: info.get('account') }),
}

export function signInLook(agent: keyof typeof SIGN_IN, auth: AgentAuth | undefined) {
  const lost = auth?.auth === 'missing' ? auth.lostLogin : undefined
  const rows = lost ? lost.info : auth?.auth === 'ok' ? auth.info : undefined
  const tip = rows
    ?.filter(([key]) => key !== 'version')
    .map(([key, value]) => `${t(`agents.info.${key}` as MsgKey)}: ${value}`)
    .join('\n')
  const signIn = auth?.auth === 'ok' || lost ? SIGN_IN[agent](new Map(rows)) : {}
  const observed = lost && t('agents.signIn.lost', { ago: ago(Date.now() - lost.at) })
  return {
    method: signIn.method,
    who: observed || signIn.who,
    tip: (lost ? [observed, tip, auth?.detail] : [tip || auth?.detail]).filter(Boolean).join('\n'),
  }
}

export function agentHostLook(
  h: HostState,
  auth: AgentAuth | undefined,
  tool: 'ok' | 'absent' | 'old', // the agent's CLI there: found, not found, or a version it must replace
  error: string,
) {
  const link = hostLook(h)
  if (!h.connected)
    return {
      ...link,
      hollow: true,
      login: false,
      word: h.downSince
        ? t('agents.hostOfflineSince', { ago: ago(Date.now() - h.downSince) })
        : h.error
          ? t('agents.hostOffline')
          : link.word,
    }
  if (error) return { role: 'err' as const, word: t('agents.checkFailed'), login: false }
  if (auth?.off) return { role: 'muted' as const, word: t('agents.off'), hollow: true, login: false }
  if (tool === 'absent')
    return { role: 'muted' as const, word: t('agents.status.notInstalled'), hollow: true, login: false }
  if (tool === 'ok' && auth?.auth === 'missing')
    return { role: 'accent' as const, word: t('agents.needLogin'), login: true }
  return { ...link, login: false }
}
// A host tool's row on the host page: as an agent's (offline, not installed, sign in required), else ready, or a forge
// CLI's sign-in (forge: its state and the CLI) with its account.
export function hostToolLook(
  h: HostState,
  x: ToolStatus | null | undefined,
  forge?: { auth: AgentAuth | undefined; cli: ForgeCli },
) {
  const l = agentHostLook(h, forge?.auth, x ? 'ok' : 'absent', '')
  if (!h.connected || !x || l.login) return l
  if (!forge?.auth) return { ...l, word: t('settings.adv.toolReady') }
  if (forge.auth.auth !== 'ok') return { ...l, role: 'muted' as const, word: t('agents.status.unknown') }
  const who = signInLook(forge.cli, forge.auth).who
  return { ...l, word: [t('agents.status.ok'), who].filter(Boolean).join(' · ') }
}
// The link that gives a project layer's own value back: a copy (copy) of a repository (origin) falls to the
// repository's layer, else to back (the host's, or a row's default).
export const projectInherit = (copy: boolean, origin: boolean, back = t('settings.asHost')) =>
  copy && origin ? t('settings.project.asRepo') : back
// Days or never (archive clean, retentionDays; undefined: never), and checkpoints' every or off, as both frontends say them.
export const daysWord = (v: number | 'off' | undefined) =>
  v === undefined || v === 'off' ? t('archive.neverBox') : t('archive.days', { n: v })
// When hostd updates the tools by itself (AutoUpdate), as both frontends say it.
export const autoUpdateWord = (v: AutoUpdate) =>
  v === 'off' || v === 'quiet' ? t(`autoUpdate.${v}`) : t('autoUpdate.at', { time: v.replace('-', '–') })
export const cpWord = (c: { on?: boolean; every?: number } | undefined) =>
  c?.on ? t('archive.cpEvery', { n: c.every ?? CHECKPOINT_EVERY }) : t('archive.cpOff')
// A host's archive by its last run, both frontends' row status: off, restoring, running, failed (since its last try),
// no copy for long (stale: connected and its status read), never, else fresh (when). read: its status is known (a
// hub's member reads it from the hub).
type ArchiveState = 'off' | 'restoring' | 'running' | 'failed' | 'stale' | 'never' | 'fresh'
export function archiveLook(
  s: ArchiveSettings | undefined,
  host: string,
  st: ArchiveStatus | undefined,
  x: { connected: boolean; read: boolean; restoring: boolean },
  now = Date.now(),
): { state: ArchiveState; role: Role; word: string } {
  const at = st?.at ? fmtTime(st.at, now) : t('archive.never')
  if (!archivedHost(s, host)) return { state: 'off', role: 'muted', word: `${t('archive.off')} · ${at}` }
  if (x.restoring) return { state: 'restoring', role: 'ok', word: t('archive.restoring') }
  if (st?.running) return { state: 'running', role: 'ok', word: t('archive.running') }
  if (st?.error) {
    const word = t('archive.failed', { ago: ago(now - (st.tried ?? now)) })
    return { state: 'failed', role: 'err', word: st.at ? `${word} · ${t('archive.lastCopy', { at })}` : word }
  }
  if (x.connected && x.read && archiveStale(s, st, now))
    return { state: 'stale', role: 'warn', word: `${at} · ${t('archive.stale', { n: 3 * archiveEvery(s) })}` }
  return st?.at ? { state: 'fresh', role: 'ok', word: at } : { state: 'never', role: 'muted', word: at }
}

// A host's restart-hostd confirm: an outdated one restarted, a newer one replaced by this client's build, a current
// one put there again.
export const restartText = (h: HostState) =>
  h.outdated === 'client'
    ? t('confirm.restartNewerHostd', { name: h.name })
    : t(h.outdated ? 'confirm.restartHostd' : 'confirm.forceHostd', { name: h.name, v: h.version ?? '' })

// The branch against its upstream (WorkspaceStatus.upstream, sync), in words.
export function syncState(st: WorkspaceStatus) {
  const s = st.sync
  return !st.upstream
    ? t('git.unpublished')
    : !s
      ? t('git.gone')
      : s.ahead && s.behind
        ? t('git.diverged', { a: s.ahead, b: s.behind })
        : s.ahead
          ? t('git.toPush', { n: s.ahead })
          : s.behind
            ? t('git.toPull', { n: s.behind })
            : t('git.upToDate')
}

// A running workspace.git op in words (Fetching…).
export const gitOpWord = (op: GitOp) =>
  op === 'stackRebase' || op === 'stackContinue'
    ? t('git.op', { op: 'rebase' })
    : t(
        op === 'fetch'
          ? 'git.fetching'
          : op === 'pull'
            ? 'git.pulling'
            : op === 'push'
              ? 'git.pushing'
              : 'git.aborting',
      )
// Why a workspace.git op may not run now, else undefined: an op already running (busy), a status read that failed (stale),
// a merge or rebase under way (pull, push and a stack rebase), no upstream (pull), a branch that diverged (push). The app disables its
// button with the reason as its title; the TUI says it.
export function gitRefusal(op: GitOp, st: WorkspaceStatus, busy: GitOp | undefined, stale: boolean) {
  if (busy) return gitOpWord(busy)
  if (stale) return t('panel.stale')
  if ((op === 'pull' || op === 'push' || op === 'stackRebase') && st.op) return t('git.op', { op: st.op })
  if (op === 'pull' && !st.upstream) return t('git.unpublished')
  if (op === 'push' && st.sync?.ahead && st.sync.behind) return t('git.pullFirst')
}

// A script's run, setup or run script alike: its phase (none while it never ran or was stopped) and the phase's role
// (running pulses); a run script's state in words.
export const SCRIPT_ROLE: Record<SetupState['state'], Role> = { running: 'ok', ok: 'ok', failed: 'err' }
export const scriptPhase = (s: ScriptState): SetupState['state'] | undefined =>
  s.running ? 'running' : s.code == null ? undefined : s.code === 0 ? 'ok' : 'failed'
// A run script's own word on its state (OSC 7501, Workspace.scriptStatus) and its role: blocked and error as a chat's
// wait and error. idle says nothing.
export const PROGRAM_ROLE: Record<ProgramStatus['state'], Role> = {
  idle: 'muted',
  working: 'accent',
  done: 'ok',
  blocked: 'warn',
  error: 'err',
}
export const programWord = (p?: ProgramStatus) =>
  !p || p.state === 'idle'
    ? ''
    : p.kind
      ? t('program.blockedKind', { kind: t(`program.kind.${p.kind}`) })
      : t(`program.${p.state}`)
// A terminal by its program's name, with its number where another of the list has that name.
export const termLabel = (list: HostTerm[], x: HostTerm) =>
  list.some((y) => y.name === x.name && y.n !== x.n) ? `${x.name} ${x.n}` : x.name
export const scriptState = (s: ScriptState) =>
  s.running
    ? t('script.running')
    : s.code === undefined
      ? t('script.idle')
      : s.code === null
        ? t('script.stopped')
        : t('script.exit', { code: s.code })

const fmt = (o: Intl.DateTimeFormatOptions, ts: number) => new Intl.DateTimeFormat(locale(), o).format(ts)
const DAY = 86_400_000
// A day and time, as "Dec 20, 05:24 PM"; none: empty.
export const when = (ms?: number) =>
  ms
    ? new Date(ms).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : ''
// A time of day and a date in the interface language (en 2:32 PM, ru 09:32): the app, the TUI and the factory's. A 24 h
// clock keeps two hour digits. clockWidth: its widest, for a column (the TUI board's).
export const clock = (ts: number) => {
  const h12 = new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).resolvedOptions().hour12
  return fmt({ hour: h12 ? 'numeric' : '2-digit', minute: '2-digit' }, ts)
}
export const clockWidth = () => Math.max(...[23, 12].map((h) => clock(new Date(2026, 0, 1, h, 59).getTime()).length))
export const kilobytes = (n: number) =>
  new Intl.NumberFormat(locale(), { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 }).format(
    n && Math.max(0.1, n / 1024),
  )
export const countText = (n: number) => new Intl.NumberFormat(locale()).format(n)
export const dateText = (ts: number) => fmt({}, ts)
// A day in words: December 21, and the year when it is far.
export const dayText = (ts: number) =>
  fmt(
    {
      day: 'numeric',
      month: 'long',
      ...(Math.abs(ts - Date.now()) > 300 * DAY && { year: 'numeric' }),
    },
    ts,
  )
// Today: 14:32; within a week: Wed 14:32; else Oct 14, 14:32 (+ year when it differs).
export function fmtTime(ts: number, now = Date.now()) {
  const time = clock(ts)
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(ts)) / DAY)
  if (days === 0) return time
  if (days > 0 && days < 7) return `${fmt({ weekday: 'short' }, ts)} ${time}`
  const year = new Date(ts).getFullYear() !== new Date(now).getFullYear()
  return `${fmt({ day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) }, ts)}, ${time}`
}
export function usageLimitText(limit: UsageLimit) {
  if (limit.resuming) return t('usageLimit.resuming')
  if (limit.resetAt === null) return t('usageLimit.unknown')
  const date = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)
  const days = Math.round((date(limit.resetAt) - date(Date.now())) / DAY)
  const time = fmtTime(limit.resetAt)
  const at =
    days === 0
      ? t('usageLimit.at', { time })
      : days === 1
        ? t('usageLimit.tomorrowAt', { time: clock(limit.resetAt) })
        : time
  return t(limit.scheduled ? 'usageLimit.scheduled' : 'usageLimit.manual', { at })
}
// An out provider on the factory page (ProviderOut): who and its next probe.
export const providerOut = (p: ProviderOut) => ({
  text: t('factory.providerOut', { who: `${AGENT_NAME[p.agent]} ${p.label ?? p.account}`, at: fmtTime(p.until) }),
})
export const fullTime = (ts: number) => fmt({ dateStyle: 'full', timeStyle: 'medium' }, ts)

// Settings › General's choices in prefs.json (prefs.ts reads them), and their words in the app and the TUI.
// lang auto: the system's (the browser's, the TUI's locale env). openLinks: asked each time, the system browser, or
// through the link's host. A browser profile through the host: one-time, per host, or one shared by every host.
export type PrefLang = 'auto' | 'en' | 'ru'
export const PREF_LANGS: PrefLang[] = ['auto', 'en', 'ru']
export const langLabel = (l: PrefLang) =>
  l === 'auto' ? t('settings.app.langAuto') : l === 'en' ? 'English' : 'Русский' // each in its own language
export type OpenLinks = 'ask' | 'system' | 'host'
export const OPEN_LINKS: OpenLinks[] = ['ask', 'system', 'host']
const LINKS_KEY: Record<OpenLinks, MsgKey> = {
  ask: 'settings.app.linksAsk',
  system: 'settings.app.linksSystem',
  host: 'settings.app.linksHost',
}
export const linksLabel = (v: OpenLinks) => t(LINKS_KEY[v])
export type BrowserProfile = 'once' | 'host' | 'shared'
export const BROWSER_PROFILES: BrowserProfile[] = ['once', 'host', 'shared']
const PROFILE_KEY: Record<BrowserProfile, MsgKey> = {
  once: 'settings.app.profileOnce',
  host: 'settings.app.profileHost',
  shared: 'settings.app.profileShared',
}
export const profileLabel = (v: BrowserProfile) => t(PROFILE_KEY[v])

// Dollars as the app writes them: $2.32; a cost below a cent, <$0.01.
export const usd = (x: number) => (x > 0 && x < 0.01 ? '<$0.01' : `$${x.toFixed(2)}`)
// A model id short: claude-opus-5-5 (maybe dated, maybe [1m]) -> opus 5.5, gpt-6.1-sol -> sol 6.1, gpt-reserve ->
// reserve; other ids (codex-auto-review, opencode's provider/model, aliases) as they are.
export const shortModel = (id: string) =>
  id
    .replace(
      /^claude-([a-z]+)-(\d+(?:-\d{1,2})*?)(?:-\d{8})?(?:\[1m\])?$/,
      (_, fam: string, v: string) => `${fam} ${v.replaceAll('-', '.')}`,
    )
    .replace(/^gpt-(?:(\d+(?:\.\d+)*)-)?([a-z]+)$/, (_, v: string | undefined, name: string) =>
      v ? `${name} ${v}` : name,
    )

// A troubled MCP server's line (Session.mcp), the app's strip and the TUI's palette: duckdock's own server says what
// the agent loses with it.
export const mcpText = (x: McpTrouble) =>
  x.state === 'auth' ? 'mcp.auth' : x.name === 'duckdock' ? 'mcp.ownFailed' : ('mcp.failed' as const)
// A troubled server's name in the chat's one MCP line, the app's strip and the TUI's hint row.
export const mcpName = (x: McpTrouble) => (x.state === 'auth' ? `${x.name} ${t('mcp.authShort')}` : x.name)
// turnFoot's prev by a turn_end's seq: the latest earlier turn_end's model. A turn a stop cut has no turn_end and
// counts for nothing.
export function prevModels(es: readonly SessionEvent[]) {
  const prev = new Map<number, string>()
  let model: string | undefined
  for (const e of es)
    if (e.type === 'turn_end') {
      if (model) prev.set(e.seq, model)
      model = e.model ?? model
    }
  return prev
}

// A finished turn's footer: how long it took (ms, when known), when it ended, the model (short, only when its short name
// differs from prev's, the latest earlier turn's: a [1m] or dated id of the same model is no change), its cost, the files it changed.
export function turnFoot(end: Extract<SessionEvent, { type: 'turn_end' }>, ms?: number, prev?: string) {
  return {
    took: ms === undefined ? undefined : timer(ms),
    at: fmtTime(end.ts),
    model: end.model && shortModel(end.model) !== (prev && shortModel(prev)) ? shortModel(end.model) : undefined,
    cost: end.costUsd === undefined ? undefined : usd(end.costUsd),
    ...statFoot(end.diffstat ?? []),
  }
}
// A turn's files in its footer (turnFoot), or the running one's so far (Session.turnStat): count, lines, paths.
export const statFoot = (stat: readonly DiffStat[]) => ({
  files: stat.length,
  add: stat.reduce((n, d) => n + d.added, 0),
  del: stat.reduce((n, d) => n + d.removed, 0),
  paths: stat.map((d) => d.path),
})

// A chat review card's words (app chat.tsx, TUI views.tsx): the round's verdict, its meta line (sep: between the round
// and its sha), a finding's glyph and its state's note ("" while open).
const verdictWord = (pass: boolean) => t(pass ? 'review.approve' : 'review.reject')
export const reviewVerdict = (r: ReviewRound) =>
  r.pass === null ? (r.error ?? t('review.running')) : verdictWord(r.pass)
export const reviewMeta = (r: ReviewRound, sep = ' · ') =>
  [
    `r${r.round}${sep}${r.sha.slice(0, 7)}`,
    r.since && r.round > 1 ? t('review.since', { what: r.since, n: r.round - 1 }) : null,
    r.posted ? t('review.posted') : null,
  ]
    .filter(Boolean)
    .join(' · ')
export const FINDING_GLYPH: Record<ChatReviewFinding['state'], string> = { open: '●', fixed: '✓', dismissed: '–' }
export const findingNote = (f: ChatReviewFinding) =>
  f.state === 'fixed'
    ? t('review.fixed', { sha: (f.sha ?? '').slice(0, 7) })
    : f.state === 'dismissed'
      ? t('review.dismissed', { reason: f.reason ?? '' })
      : ''

// The remote panel's place: this Mac or a host's name.
export const deviceWhere = (h: string) => (h === 'local' ? t('devices.where.mac') : h)
// Where the panel may run: this Mac, the connected hosts, and where it runs now (at), each once.
export const devicePlaces = (hosts: string[], at: string) => [...new Set(['local', ...hosts, at])]
// What a move does, before it is asked: from stops, and what its devices and the proxy need then.
export const moveNote = (st: RemoteStatus) =>
  [
    st.at && st.at !== 'local' ? t('devices.where.stopsAt', { host: st.at }) : t('devices.where.stops'),
    t(st.own.proxy ? 'devices.where.noteProxy' : 'devices.where.note'),
  ].join(' ')
type Way = RemoteStatus['ways'][number]
// A device whose way is off, in words: it stays paired and can't connect. None: it is on, or not known:
// before the status is.
export const wayOff = (st: RemoteStatus | null, w: WayId) =>
  st && !st.ways.some((x) => x.way === w && x.on) ? t(w === 'rtc' ? 'devices.off.rtc' : 'devices.off.proxy') : undefined
// Why the panel itself serves nobody; copy: a path to look at.
export type Down = { text: string; copy?: string }
export const panelDown = (st: RemoteStatus): Down | undefined =>
  !st.on
    ? undefined
    : st.cause?.kind === 'stopped'
      ? { text: t('devices.cause.stopped'), copy: st.cause.log }
      : undefined
// The ways a device can pair by now, the default first.
export const servingWays = (st: RemoteStatus): Way[] =>
  st.on && !panelDown(st) ? st.ways.filter((w) => w.on && !w.cause && !w.why) : []
// What is wrong with a way that is on while the panel runs, beside the setting it is about (at). warn: a device pairs all
// the same, but the domain was not seen to lead here (front.ts doubt).
export type Trouble = Down & { at: 'port' | 'proxy' | 'direct' | 'anywhere'; tone: 'err' | 'warn' }
function relayTrouble(r: RelayTrouble) {
  if (r.kind === 'udp') return t('devices.anywhere.udp')
  if (r.kind !== 'limit' || r.limit.of === 'off') return t('devices.anywhere.silent')
  return r.limit.of === 'day'
    ? t('devices.anywhere.day', { gb: r.limit.gb, time: clock(r.limit.until) })
    : t('devices.anywhere.month', { date: dayText(r.limit.until) })
}
// Access from any network: its row, in both UIs. able: it needs direct access. None: a panel before 0.16.0 has no such.
export function anywhere(st: RemoteStatus) {
  const { anywhere: on, relay } = st.own
  if (on === undefined) return
  const able = st.ways.some((w) => w.way === 'rtc' && w.on)
  return {
    on: on && able,
    able,
    hint: able
      ? t('devices.anywhere.hint', { host: relay ? bareHost(relay) : 'Cloudflare' })
      : t('devices.anywhere.off'),
  }
}
export const troubles = (st: RemoteStatus): Trouble[] =>
  !st.on || panelDown(st)
    ? []
    : st.ways.flatMap((w): Trouble[] => {
        const { cause: c, doubt: d } = w,
          at = w.way === 'rtc' ? 'direct' : 'proxy',
          host = bareHost(w.origin ?? '')
        if (!w.on) return []
        if (c?.kind === 'udp') return [{ at: 'port', tone: 'err', text: t('devices.cause.udp', { port: c.port }) }]
        if (c?.kind === 'port') return [{ at: 'port', tone: 'err', text: t('devices.cause.port', { port: c.port }) }]
        if (c)
          return [
            { at, tone: 'err', copy: c.log, text: t(at === 'direct' ? 'devices.cause.rtc' : 'devices.cause.proxy') },
          ]
        if (d?.kind === 'silent') return [{ at, tone: 'warn', text: t('devices.doubt.silent', { host }) }]
        if (d?.kind === 'other') return [{ at, tone: 'warn', text: t('devices.doubt.other', { host, text: d.text }) }]
        if (w.relay && w.relay.kind !== 'checking')
          return [{ at: 'anywhere', tone: 'warn', text: relayTrouble(w.relay) }]
        return []
      })
// On, and not yet as it should be: the panel or a way of it, or a way in doubt. Asked again until it is (remote-access.ts).
export const notServing = (st: RemoteStatus) =>
  !!panelDown(st) || (st.on && st.ways.some((w) => w.on && (w.cause || w.why || w.doubt || w.relay)))
// What a code's QR and link do, by its way.
export const pairNote = (st: RemoteStatus, way: WayId, origin = '') =>
  t(
    way === 'proxy'
      ? 'devices.via.proxy'
      : st.own.anywhere
        ? 'devices.via.anywhere'
        : st.own.host
          ? 'devices.via.ip'
          : 'devices.via.rtc',
    { host: bareHost(origin) },
  )

// Where a chat of workspace w on host from can be copied (move.ts copyChat), both frontends' host list. why: none can
// (a folder outside git: no bundle to take; a project without an origin). Else every other host, with its project of
// the same approved origin (project.match's rule), or why it takes none: not connected, or no such project.
export function copyHosts(
  hosts: HostState[],
  from: string,
  w: Workspace,
): { why?: string; hosts: { name: string; project?: ProjectId; why?: string }[] } {
  const p = hosts.find((h) => h.name === from)?.projects.find((x) => x.id === w.projectId)
  if (!p?.git) return { why: t('fork.hostNoGit'), hosts: [] }
  const o = p.approvedOrigin && originKey(p.approvedOrigin)
  if (!o) return { why: t('fork.hostNoOrigin'), hosts: [] }
  const others = hosts.filter((h) => h.name !== from)
  if (!others.length) return { why: t('fork.hostNone'), hosts: [] }
  return {
    hosts: others.map((h) => {
      const there = h.projects.find((x) => x.git && x.approvedOrigin && originKey(x.approvedOrigin) === o)
      return !h.connected
        ? { name: h.name, why: t('fork.hostOff') }
        : there
          ? { name: h.name, project: there.id }
          : { name: h.name, why: t('fork.hostNoProject', { origin: p.approvedOrigin! }) }
    }),
  }
}

// What a moved or copied chat lacks on host to.
export const lacks = (to: string, x: { missingSecrets: string[]; envDropped: string[] }) => [
  ...(x.missingSecrets.length ? [t('move.secretsShort', { host: to, names: x.missingSecrets.join(', ') })] : []),
  ...(x.envDropped.length ? [t('move.envDropped', { names: x.envDropped.join(', ') })] : []),
]
// A copy's outcome (move.ts copyChat), both frontends' notice: where it landed, the secrets and env refs it lost.
export const copiedLine = (to: string, x: { missingSecrets: string[]; envDropped: string[] }) =>
  [t('fork.hostDone', { host: to }), ...lacks(to, x)].join(' · ')

// A message from another chat, as its card heads it: a subchat's returned answer (session.return), else its sender.
// A started subchat's by itself (auto) says so: the human did not pick it.
export const msgHead = (e: {
  fromTitle: string
  workspace: string
  returned?: true
  auto?: Extract<AgentEvent, { type: 'message' }>['auto']
}) =>
  e.auto === 'task'
    ? t('msg.autoTask', { title: e.fromTitle })
    : e.auto
      ? t(`msg.news.${e.auto.what}`, { title: e.fromTitle })
      : e.returned
        ? t('msg.returned', { title: e.fromTitle })
        : t('msg.from', { title: e.fromTitle, workspace: e.workspace })
// A subchat's marks wherever it shows (its rows, its head): its parent's history, the own agent it acts as, its parent's
// wait (Child). Empty with spawn.native as-is: hostd sets none of them.
export const subMarks = (s: Session) =>
  [
    s.child?.history && t('sub.history'),
    s.child?.as && t('sub.as', { name: s.child.as }),
    s.child?.wait && t('sub.parentWaits'),
  ]
    .filter(Boolean)
    .join(' · ')
// A child's row (child-list.ts), the app's list and the TUI's /subs: a subchat (its title, agent and status; an aside
// marked), a checker (its name less the chat's (of) and its round, its agent and checkWord), a subagent (its text, status and step).
const subchatRow = (s: Session) => ({
  label: `↳ ${s.title.trim() || s.id}`,
  note: [
    s.aside && t('sub.aside'),
    s.agent,
    s.child?.model,
    subchatAsks(s) ? t('run.subAsks') : t(`status.${s.status}`),
    subMarks(s),
    s.child?.from && s.child.to && timer(s.child.to - s.child.from, false),
    s.child && usd(s.child.costUsd),
  ]
    .filter(Boolean)
    .join(' · '),
})
// A checker's state: while it works, asks or failed that, else its verdict. An idle one is done, not waiting.
const checkWord = ({ s, state }: Extract<ChildRow, { s: Session }>) => {
  if (state === 'running') return t('status.working')
  if (state !== 'done') return t(`status.${s.status}`)
  return s.check && s.check.pass !== null ? verdictWord(s.check.pass) : t('tasks.completed')
}
export function childRow(r: ChildRow, of: Session) {
  if (r.kind !== 'agent')
    return r.kind === 'sub'
      ? subchatRow(r.s)
      : { label: `◇ ${checkTitle(r.s, of)}`, note: [r.s.agent, checkWord(r)].join(' · ') }
  return { label: `⚙ ${r.text}`, note: [t(`tasks.${r.status}`), r.step].filter(Boolean).join(' · ') }
}
// The children chip's text: the subchat the chat waits on, then what waits for the human, failed and works, in that
// order; none of them, how many there are.
export function childChip({ count: c, waits }: { count: Record<ChildState, number>; waits?: Session }) {
  const live = [
    waits && t('run.waitSub', { title: capped(waits.title.trim() || waits.id, 24) }),
    c.asks && tn('run.subsAsk', c.asks),
    c.failed && tn('sub.failed', c.failed),
    c.running && tn('run.subsWork', c.running),
  ].filter(Boolean)
  return live.length ? live.join(' · ') : tn('sub.kids', c.done)
}

// A group folder on one machine (protocol/folders.ts): its colour role and its word.
export const FOLDER_ROLE: Record<FolderState, Role> = {
  synced: 'ok',
  syncing: 'accent',
  installing: 'accent',
  conflicts: 'warn',
  waiting: 'warn',
  paused: 'muted',
  offline: 'muted',
  error: 'err',
}
export const folderWord = (r: Pick<FolderSync, 'state' | 'conflicts'>) =>
  t(`folders.state.${r.state}`, { n: r.conflicts })
export const trimDollars = (n: number) => `$${+n.toFixed(2)}`
// Whom the human may write to by name in a messenger. helper: one of theirs, as the example.
export const namesHint = (helper: string | undefined, foreman: boolean, lang?: Lang) =>
  helper && foreman
    ? t('bots.names.both', { name: helper }, lang)
    : helper
      ? t('bots.names.helper', { name: helper }, lang)
      : foreman
        ? t('bots.names.foreman', undefined, lang)
        : undefined
