// How a state reads in both clients: which states exist, their words, and each one's colour role. The TUI draws text
// glyphs in its palette (tui/views.tsx C), the app icons with its classes (.ok .warn .err .dim .accent). PR states and
// checks are GitHub's own colours (the gh- roles, tokens.css --gh-*): words on their emphasis fill, glyphs in the plain one.
import { locale, t, tn, type MsgKey } from '../i18n/index.ts'
import type {
  AgentEvent,
  AgentAuth,
  AgentKind,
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
  ViewState,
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
import type { RemoteStatus } from '../serve-schema.ts'
import type { ArchiveSettings } from '../settings-schema.ts'
import { archiveEvery, archivedHost, archiveStale } from './archive-rule.ts'
import type { ChangedFile } from './changes.ts'
import type { ChildRow, ChildState } from './child-list.ts'
import { checkTitle, subchatAsks } from './children.ts'
import type { GitOp } from './git-ops-domain.ts'
import type { WayId } from './prefs.ts'
import type { Step, StepKind } from './steps.ts'
import { ago, type Ask, timer, tokens, type Mark } from './store.ts'
import { TAILNET_ADMIN, TAILNET_DNS, tailscaleLogin } from './tailscale-links.ts'
import { capped } from './tools.ts'
import type { HostState } from './types.ts'

type GhRole = 'gh-success' | 'gh-danger' | 'gh-done' | 'gh-neutral' | 'gh-attention'
// text: the foreground (bold where a screen marks it).
export type Role = 'accent' | 'ok' | 'warn' | 'err' | 'muted' | 'text' | GhRole

// An agent's name where a person reads it; its id (AgentKind) stays in keys, classes and RPC.
export const AGENT_NAME: Record<AgentKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  grok: 'Grok',
}
// TypeSafe's name: the factory's decide and watch model, a usage row's maker beside the agents.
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

// A factory item's place (its words: factory.at.*): its glyph and role, the app's badge and the TUI's pip alike.
// A PR's states are GitHub's.
export const FACTORY_LOOK: Record<BasePlace, { glyph: string; role: Role }> = {
  proposed: { glyph: '◇', role: 'warn' },
  deferred: { glyph: '◇', role: 'muted' },
  queued: { glyph: '○', role: 'muted' },
  plan: { glyph: '◌', role: 'ok' },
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
// A view's last build: ready, building, failed.
export const VIEW_LOOK = {
  ready: { glyph: '◆', role: 'ok' },
  building: { glyph: '◌', role: 'muted' },
  failed: { glyph: '✕', role: 'err' },
} as const satisfies Record<ViewState['state'], { glyph: string; role: Role }>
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
// TUI's C[x]); a failure's report is err.
export const FROM_LOOK = {
  factory: { glyph: '⚡', tone: 'accent' },
  board: { glyph: '#', tone: 'tag-1' },
  chat: { glyph: '✉', tone: 'tag-2' },
  review: { glyph: '◇', tone: 'tag-6' },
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
// A fork's context card (its user event's context): its size, in thousands of characters.
export const ctxSize = (context: string) => t('handoff.ctxSize', { k: Math.max(1, Math.round(context.length / 1000)) })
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
export const dateText = (ts: number) => fmt({}, ts)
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

// Remote access as the Devices screen says it: off, on without an address, on here, on another host; a host's name.
export const deviceWhere = (h: string) => (h === 'local' ? t('devices.where.mac') : h)
// Where the panel may run: this Mac, the connected hosts, and where it runs now (at), each once.
export const devicePlaces = (hosts: string[], at: string) => [...new Set(['local', ...hosts, at])]
// The ways a device reaches the panel (serve/front.ts), in the order both frontends show them.
type Way = NonNullable<RemoteStatus['ways']>[number]
const WAY_ORDER: Record<WayId, number> = { rtc: 0, tailscale: 1, proxy: 2 }
export const wayName = (w: WayId) =>
  w === 'tailscale' ? 'Tailscale' : t(w === 'rtc' ? 'devices.way.rtc' : 'devices.way.proxy')
const WAY_HINT = {
  rtc: 'devices.way.rtcHint',
  tailscale: 'devices.way.tailscaleHint',
  proxy: 'devices.way.proxyHint',
} as const
export const wayHint = (w: WayId) => t(WAY_HINT[w])
// A panel before 0.12.0 has the tailnet alone, and its cause is the status's own.
export const waysOf = (st: RemoteStatus): Way[] =>
  st.ways?.toSorted((a, b) => WAY_ORDER[a.way] - WAY_ORDER[b.way]) ?? [
    { way: 'tailscale', on: true, origin: st.origin },
  ]
// A device's way that is off: it stays paired and can't connect. Not before the status is known.
export const wayOff = (st: RemoteStatus | null, w: WayId) => !!st && !waysOf(st).some((x) => x.way === w && x.on)
// Why the panel serves nobody whatever the way: its own cause, or no way is on.
export const panelDown = (st: RemoteStatus): Down | undefined =>
  !st.on
    ? undefined
    : (downOf(st, st)
      ?? (waysOf(st).some((w) => w.on) ? undefined : { text: t('devices.cause.noWay'), act: { kind: 'none' } }))
// Why one way that is on serves nobody, while the panel itself runs.
export const wayDown = (st: RemoteStatus, w: Way): Down | undefined =>
  !st.on || panelDown(st) || !w.on
    ? undefined
    : w.way !== 'tailscale' && w.cause?.kind === 'stopped'
      ? { ...downOf(st, w)!, text: t(w.way === 'rtc' ? 'devices.cause.rtcStopped' : 'devices.cause.proxyStopped') }
      : downOf(st, w)
// What the panel could not make sure of about a way that serves (front.ts doubt): a device pairs by it all the same.
export function wayDoubt(st: RemoteStatus, w: Way): Omit<Down, 'act'> | undefined {
  const d = w.doubt
  if (!d || d.kind === 'checking' || !st.on || !w.on || panelDown(st)) return
  const host = w.origin?.replace(/^https:\/\//, '') ?? ''
  return d.kind === 'silent'
    ? { text: t('devices.doubt.silent', { host }), note: t('devices.doubt.silentHint') }
    : { text: t('devices.doubt.other', { host }), note: t('devices.doubt.otherHint'), detail: d.text }
}
// A way's state in a word, while it and the panel are on.
export function wayBadge(st: RemoteStatus, w: Way): { text: string; tone: '' | 'ok' | 'warn' | 'err' } | undefined {
  if (!st.on || !w.on || panelDown(st)) return
  if (w.cause?.kind === 'address') return { text: t('devices.way.noAddress'), tone: 'warn' }
  if (wayDown(st, w)) return { text: t('devices.state.down'), tone: 'err' }
  if (w.doubt?.kind === 'checking') return { text: t('devices.way.checking'), tone: '' }
  return w.doubt ? { text: t('devices.way.doubt'), tone: 'warn' } : { text: t('devices.way.up'), tone: 'ok' }
}
// Where the human's own proxy must lead: a port of the machine the panel runs on.
export const proxyTarget = (w: Way) => `http://127.0.0.1:${w.port}`
// What to do with it, before the address itself: on another machine it says which.
export const proxyTo = (st: RemoteStatus) =>
  st.at && st.at !== 'local' ? t('devices.proxy.toHost', { host: st.at }) : t('devices.proxy.to')
// The ways a device can pair by now.
export const servingWays = (st: RemoteStatus): Way[] =>
  st.on && !panelDown(st) ? waysOf(st).filter((w) => w.on && !wayDown(st, w)) : []
// On, and not yet as it should be: the panel or a way of it, or a way in doubt. Asked again until it is (remote-access.ts).
export const notServing = (st: RemoteStatus) =>
  !!panelDown(st) || waysOf(st).some((w) => wayDown(st, w) || (st.on && w.on && w.doubt))
// It serves nobody only because the human has not set the own address yet: no failure.
const waitsAddress = (st: RemoteStatus) =>
  !panelDown(st) && waysOf(st).every((w) => !w.on || w.cause?.kind === 'address')
export const accessTone = (st: RemoteStatus) =>
  !st.on ? '' : servingWays(st).length ? 'ok' : waitsAddress(st) ? 'warn' : 'err'
// Remote access's state in a word, with where the panel runs while on: the TUI's row. short: the word alone (the page's
// badge, whose Runs on line says where).
export const accessBadge = (st: RemoteStatus, short = false) =>
  !st.on
    ? t('devices.state.off')
    : !servingWays(st).length
      ? t(waitsAddress(st) ? 'devices.way.noAddress' : 'devices.state.down')
      : short
        ? t('devices.state.onShort')
        : t('devices.state.on', { where: deviceWhere(st.at ?? 'local') })
// What a frontend does about a cause: open a link, copy a command or a path, show a QR of the link, or nothing.
type CauseAct =
  | { kind: 'link'; url: string; label: string }
  | { kind: 'copy'; text: string; label: string }
  | { kind: 'qr'; url: string }
  | { kind: 'none' }
// A cause as both frontends show it: text; note, a second sentence; detail, tailscale's own words (plain text); the act.
// None: it serves. A status with why alone (a panel before 0.10.0) gives its raw why, and its sign-in QR while it has a link.
export type Down = { text: string; note?: string; detail?: string; act: CauseAct }
function downOf(st: RemoteStatus, x: Pick<Way, 'why' | 'cause' | 'login'>): Down | undefined {
  const c = x.cause,
    login = tailscaleLogin(x.login) ? x.login : undefined
  const qr: CauseAct = login ? { kind: 'qr', url: login } : { kind: 'none' }
  if (!c)
    return x.why
      ? {
          text: t('devices.access.why', { why: x.why }),
          ...(login && { note: t('devices.access.login') }),
          act: qr,
        }
      : undefined
  switch (c.kind) {
    case 'stopped':
      return { text: t('devices.cause.stopped'), act: { kind: 'copy', text: c.log, label: t('menu.copyPath') } }
    case 'login':
      return { text: t('devices.cause.login'), note: t('devices.access.login'), act: qr }
    case 'approval':
      return {
        text: t('devices.cause.approval', { name: c.name }),
        act: { kind: 'link', url: TAILNET_ADMIN, label: t('devices.cause.admin') },
      }
    case 'node':
      return {
        text: t('devices.cause.node', { host: deviceWhere(st.at ?? 'local') }),
        note: t('devices.cause.nodeHint'),
        ...(c.text && { detail: c.text }),
        act: { kind: 'none' },
      }
    case 'https':
      return {
        text: t('devices.cause.https'),
        act: { kind: 'link', url: TAILNET_DNS, label: t('devices.cause.httpsOn') },
      }
    case 'serve':
      return {
        text: t('devices.cause.serve', { port: c.port }),
        act: { kind: 'copy', text: `tailscale serve --bg ${c.port}`, label: t('host.copyCmd') },
      }
    case 'udp':
      return { text: t('devices.cause.udp', { port: c.port }), note: t('devices.cause.udpHint'), act: { kind: 'none' } }
    case 'port':
      return {
        text: t('devices.cause.port', { port: c.port }),
        note: t('devices.cause.udpHint'),
        act: { kind: 'none' },
      }
    case 'address':
      return { text: t('devices.cause.address'), act: { kind: 'none' } }
  }
}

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

// A copy's outcome (move.ts copyChat), both frontends' notice: where it landed, the secrets and env refs it lost.
export const copiedLine = (to: string, x: { missingSecrets: string[]; envDropped: string[] }) =>
  [
    t('fork.hostDone', { host: to }),
    ...(x.missingSecrets.length ? [t('move.secretsShort', { host: to, names: x.missingSecrets.join(', ') })] : []),
    ...(x.envDropped.length ? [t('move.envDropped', { names: x.envDropped.join(', ') })] : []),
  ].join(' · ')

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
