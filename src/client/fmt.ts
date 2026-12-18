import {
  agentOf,
  reviewerOf,
  factOf,
  needOf,
  type FactoryDecision,
  type FactoryItem,
  type FactoryReleases,
  type FactorySettings,
  type FactoryState,
  type ProviderOut,
  rankable,
  waitOf,
} from '../protocol.ts'
import { decidingOf, heldWindow, openBlockers, queueIn, roleName, stagesOf } from './lane.ts'
// The board's vocabulary (the Factory screen's and the TUI's): every item as PHASE, at most one COND and one DETAIL, a
// projection of its FactoryState and fields (no protocol of its own). COND by priority FAIL > YOU > STOP > WAIT <its
// object>; none while it runs normally. DETAIL is one "name value" fact, never a sentence. The words are board codes,
// not translated; phrases (the YOU strip's question, the history) are the screens' own, through i18n.
import { clock, usageLimitText } from './look.ts'

export const PHASES = [
  'BACKLOG',
  'GATE',
  'QUEUE',
  'BUILD',
  'CHECK',
  'INSPECT',
  'REVIEW',
  'MERGE',
  'HELD',
  'RELEASE',
  'KEPT',
  'DONE',
  'FAILED',
] as const
type Phase = (typeof PHASES)[number]
export const CONDS = ['FAIL', 'YOU', 'STOP', 'WAIT'] as const
type Cond = (typeof CONDS)[number]
export interface Fmt {
  phase: Phase
  cond?: Cond
  obj?: string // WAIT's object: an agent, a ticket key, CI, review, PR, merge queue, decide/product/watch, author…
  detail: string
}
// The floor's stations, left to right; the board's columns and the phases each holds.
export const STATIONS = ['GATE', 'QUEUE', 'BUILD', 'CHECK', 'INSPECT', 'REVIEW', 'MERGE', 'HELD', 'RELEASE'] as const
export const COLUMNS = {
  BACKLOG: ['BACKLOG'],
  GATE: ['GATE'],
  QUEUE: ['QUEUE'],
  WORK: ['BUILD', 'CHECK', 'INSPECT'],
  REVIEW: ['REVIEW'],
  MERGE: ['MERGE'],
  HELD: ['HELD', 'RELEASE'],
  END: ['KEPT', 'DONE', 'FAILED'],
} as const satisfies Record<string, readonly Phase[]>
export type Column = keyof typeof COLUMNS
export const columnOf = (p: Phase) => (Object.keys(COLUMNS) as Column[]).find((c) => COLUMNS[c].some((x) => x === p))!

// What fmt reads besides the item: its project's items (queue place, blockers), settings, decisions, merge queue,
// release; the host's out providers; whether the project is halted; the release's sign-off waiting (its sha).
export interface FmtCtx {
  items?: FactoryItem[]
  config?: FactorySettings
  decisions?: readonly FactoryDecision[]
  halted?: boolean
  mergeQueue?: readonly string[]
  providers?: readonly ProviderOut[]
  release?: FactoryReleases
  signoff?: string
  now?: number
}

const PHASE: Record<FactoryState, Phase> = {
  proposed: 'GATE',
  deferred: 'GATE',
  queued: 'QUEUE',
  planning: 'BUILD',
  working: 'BUILD',
  'waiting-human': 'BUILD',
  claimed: 'CHECK',
  reviewing: 'INSPECT',
  delivered: 'REVIEW',
  pr: 'REVIEW',
  merged: 'HELD',
  kept: 'KEPT',
  accepted: 'DONE',
  applied: 'DONE',
  already: 'DONE',
  escaped: 'FAILED',
  closed: 'FAILED',
  dropped: 'DONE',
}
const phaseOf = (i: FactoryItem, c?: FactorySettings): Phase =>
  i.state === 'pr'
    ? c?.merge
      ? 'MERGE'
      : 'REVIEW'
    : (i.state === 'merged' || i.state === 'kept') && waitOf(i, 'release') && !i.release
      ? 'RELEASE'
      : i.state === 'waiting-human' && i.verdict && !i.verdict.pass
        ? 'INSPECT' // its review failed past its retries
        : i.state === 'dropped' && waitOf(i, 'go')?.by === 'ticket'
          ? 'BACKLOG' // back to its author
          : (PHASE[i.state] ?? 'BUILD') // a newer hostd's state: under way

// A span as a board code: 40s, 3m, 2h, 5d.
const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60
    ? `${s}s`
    : s < 3600
      ? `${Math.floor(s / 60)}m`
      : s < 86_400
        ? `${Math.floor(s / 3600)}h`
        : `${Math.floor(s / 86_400)}d`
}
const prN = (i: FactoryItem) => {
  const n = i.pr?.n
  return n ? `#${n}` : 'PR'
}

// The YOU an item owes the human (needsHuman): its action, as the board says it; null: none.
function youOf(i: FactoryItem, x: FmtCtx): string | null {
  const n = needOf(i)
  if (n)
    return n.kind === 'question' || n.kind === 'approval'
      ? 'answer'
      : n.kind === 'dispute'
        ? `keep ${n.criterion}?`
        : n.kind === 'step'
          ? `accept ${i.kind}`
          : n.kind === 'report'
            ? `seen ${i.kind}`
            : n.kind === 'watch'
              ? `watch ${n.note}`
              : n.why?.code === 'protected'
                ? 'protected paths'
                : 'resolve'
  const w = i.waits.find((w) => w.by === 'human')
  return !w
    ? null
    : w.kind === 'ruling'
      ? 'confirm'
      : w.kind === 'go'
        ? 'put on line?'
        : w.kind === 'merge'
          ? `merge ${prN(i)}?`
          : `sign off ${x.release?.next ?? 'release'}`
}

// A WAIT's object and fact; null: it waits on nothing.
function heldOf(i: FactoryItem, x: FmtCtx, phase: Phase, now: number): { obj: string; detail: string } | null {
  if (waitOf(i, 'push')) return { obj: 'PR', detail: 'to PR' }
  const o = waitOf(i, 'outage'),
    until = o?.until && o.until > now ? o.until : null
  if (o?.limit) return { obj: o.agent ?? 'agent', detail: usageLimitText(o.limit) }
  // its ticket unreadable: the tracker's, read again at its retry (not its agent's)
  if (o?.by === 'ticket') return { obj: 'tracker', detail: until ? `retry ${clock(until)}` : 'ticket unreadable' }
  if (o && until) {
    const agent = o.agent ?? 'agent',
      out = x.providers?.find((p) => p.agent === agent)
    return { obj: agent, detail: out ? `probe ${clock(out.until)}` : `retry ${clock(until)}` }
  }
  const s = stagesOf(x.decisions ?? [], i),
    deciding = decidingOf(s)
  if (deciding && deciding !== 'you') {
    const d = s.product ?? s.fast.at(-1)
    return { obj: deciding, detail: [d?.subject, d?.question ?? d?.verdict].filter(Boolean).join(' ') || 'matter' }
  }
  const q = waitOf(i, 'question'),
    dispute = waitOf(i, 'dispute')
  if (q?.by === 'product' || q?.by === 'role')
    return { obj: q.by === 'product' ? 'product' : (q.who ?? ''), detail: `question ${dur(now - q.since)}` }
  if (dispute?.by === 'product') return { obj: 'product', detail: `dispute ${dispute.criterion}` }
  if (i.state === 'queued' && !rankable(i)) {
    const open = openBlockers(i, x.items ?? [])
    return { obj: open[0] ?? 'blocker', detail: `blockers ${open.length}` }
  }
  if (waitOf(i, 'go')?.by === 'ticket' || phase === 'BACKLOG') {
    const fact = i.why?.code === 'notReady' ? i.why.args.fact : undefined
    return { obj: 'author', detail: fact ? `${fact} not ready` : 'not ready' }
  }
  if (i.state === 'pr') {
    const w = waitOf(i, 'merge')?.why,
      a = w?.args ?? {},
      f = factOf(w)
    if (f === 'M1') return { obj: 'review', detail: 'M1 verdict' }
    if (f === 'M2') return { obj: 'PR', detail: 'M2 head' }
    if (f === 'M3')
      return {
        obj: 'CI',
        detail: a.failing ? `M3 ${a.failing} failing` : a.pending ? `M3 ${a.pending} left` : 'M3 CI',
      }
    if (f === 'M4') return { obj: 'review', detail: `M4 ${w?.code === 'M4' ? a.n : 'changes'}` }
    if (f === 'M7' || f === 'M8') return { obj: 'tracker', detail: f === 'M7' ? 'M7 ticket' : 'M8 canceled' }
    if (f === 'M9') return { obj: 'PR', detail: `M9 ${a.state}` }
    if (w?.code === 'ghWait' || w?.code === 'ghFailed') return { obj: 'PR', detail: 'gh error' }
    if (!x.config?.merge) return { obj: 'review', detail: prN(i) }
    const at = x.mergeQueue?.indexOf(i.key) ?? -1
    if (at > 0) return { obj: 'merge queue', detail: `#${at + 1} in queue` }
  }
  if (phase === 'RELEASE') {
    const w = waitOf(i, 'release')?.why,
      f = factOf(w)
    if (w?.code === 'R2') return { obj: String(w.args.key), detail: 'R2 settle' }
    if (f === 'R3') return { obj: 'git', detail: 'R3 tree' }
    if (f === 'R4') return { obj: 'release test', detail: w?.code === 'R4' ? 'R4 failed' : 'R4 test' }
    if (f === 'R5') return { obj: 'sign-off', detail: `R5 ${x.release?.next ?? 'release'}` }
    if (w?.code === 'noTag') return { obj: 'git', detail: 'no tag' }
  }
  return null
}

export function fmt(i: FactoryItem, x: FmtCtx = {}): Fmt {
  const now = x.now ?? Date.now(),
    phase = phaseOf(i, x.config),
    tag = x.release?.next ?? 'release',
    release = waitOf(i, 'release')?.why.code
  if (phase === 'FAILED') return { phase, cond: 'FAIL', detail: i.state === 'escaped' ? 'reverted' : 'PR closed' }
  if (phase === 'RELEASE' && release === 'recipeFailed') return { phase, cond: 'FAIL', detail: 'recipe failed' }
  const you = youOf(i, x)
  if (you) return { phase, cond: 'YOU', detail: you }
  if (x.halted && (rankable(i) || (i.state === 'pr' && !!x.config?.merge) || phase === 'RELEASE'))
    return {
      phase,
      cond: 'STOP',
      detail:
        i.state === 'queued'
          ? `#${queueIn(x.items ?? [i], i.project).indexOf(i) + 1} in queue`
          : phase === 'RELEASE'
            ? tag
            : 'merge',
    }
  const w = heldOf(i, x, phase, now)
  if (w) return { phase, cond: 'WAIT', obj: w.obj, detail: w.detail }
  const since = dur(now - i.updatedAt)
  const detail = (() => {
    switch (phase) {
      case 'GATE':
        return i.why?.code === 'after' ? `after ${i.why.args.key}` : i.state
      case 'QUEUE': {
        const n = queueIn(x.items ?? [i], i.project).indexOf(i)
        return n < 0 ? 'queued' : `#${n + 1} in queue`
      }
      case 'BUILD':
        return `${agentOf(i) ?? 'agent'} ${since}`
      case 'CHECK':
        return `check ${since}`
      case 'INSPECT':
        return `${reviewerOf(i)?.agent ?? 'reviewer'} ${since}`
      case 'REVIEW':
        return `${roleName(i.acceptor)} ${since}`
      case 'MERGE':
        return `merging ${prN(i)}`
      case 'HELD': {
        const h = heldWindow(i, x.config, now)
        return h ? `${Math.ceil(h.left / 86_400_000)}d left` : 'held'
      }
      case 'RELEASE':
        return release === 'recipeRunning' ? `${tag} recipe` : `${tag} ready`
      case 'KEPT':
        return i.release ?? (i.pr ? prN(i) : 'kept')
      default: // DONE
        return i.state === 'accepted'
          ? `by ${i.acceptedBy === 'human' ? 'you' : roleName(i.acceptedBy ?? 'human')}`
          : i.state === 'applied'
            ? 'applied'
            : i.state === 'already'
              ? 'done already'
              : i.why?.code === 'outside'
                ? `${i.why.args.how} outside`
                : 'dropped'
    }
  })()
  return {
    phase,
    detail:
      i.attempts > 0 && (phase === 'BUILD' || phase === 'CHECK' || phase === 'INSPECT')
        ? `↺${i.attempts} ${detail}`
        : detail,
  }
}

// A release's sign-off is its project's (factory.release_signoff) though every held ticket asks it: of a YOU list
// (k: host/project/key) the first of a project keeps it, the rest go. A card that owes its own need (its YOU no
// sign-off) stays.
// The YOU strip's entries and the Floor's queue shown before their +N (a phone's strip: 1, the app's CSS).
export const YOU_N = 3,
  QUEUE_N = 3
export const oneSignoff = <X extends { k: string; f: Fmt }>(xs: X[], signoff: (x: X) => string | undefined) => {
  const seen = new Set<string>()
  return xs.filter((x) => {
    if (x.f.phase !== 'RELEASE' || !signoff(x) || !x.f.detail?.startsWith('sign off ')) return true
    const p = x.k.slice(0, x.k.lastIndexOf('/'))
    return !seen.has(p) && !!seen.add(p)
  })
}

// The header's cells, always in this order: LINE RUN|STOP · WORK n/wip · YOU n · WAIT n · FAIL n, then <PROVIDER> OUT
// for each provider out (only then). lit: shown at full strength (a zero is dim, never hidden). you: YOUs not on an item
// (a lesson, an admission) counted in.
export interface Cell {
  id: 'line' | 'work' | 'you' | 'wait' | 'fail' | 'out'
  text: string
  lit: boolean
  agent?: string // an out cell's provider
}
export function board(
  fmts: readonly Fmt[],
  o: { work: number; wip: number | null; stopped: boolean; providers?: readonly ProviderOut[]; you?: number },
): Cell[] {
  const n = (c: Cond) => fmts.filter((f) => f.cond === c).length,
    you = n('YOU') + (o.you ?? 0)
  return [
    { id: 'line', text: `LINE ${o.stopped ? 'STOP' : 'RUN'}`, lit: o.stopped },
    { id: 'work', text: `WORK ${o.work}/${o.wip ?? '–'}`, lit: o.work > 0 },
    { id: 'you', text: `YOU ${you}`, lit: you > 0 },
    { id: 'wait', text: `WAIT ${n('WAIT')}`, lit: n('WAIT') > 0 },
    { id: 'fail', text: `FAIL ${n('FAIL')}`, lit: n('FAIL') > 0 },
    ...[...new Set((o.providers ?? []).map((p) => p.agent))].map((a): Cell => ({
      id: 'out',
      text: `${a.toUpperCase()} OUT`,
      lit: true,
      agent: a,
    })),
  ]
}
