import type { Database } from 'bun:sqlite'

// The factory line's rows (factory-store.ts): their types and the decoders of their JSON columns.
import {
  type AgentKind,
  type DecideQuestion,
  type FactoryAcceptor,
  type FactoryClassBy,
  type FactoryDecision,
  type FactoryItem,
  type FactoryKind,
  type FactoryLesson,
  type FactoryState,
  type FactoryVerdict,
  type FactoryWhy,
  type FactoryWrite,
  type Params,
  type ProviderOut,
  type ViewState,
  type SessionId,
  type WorkspaceId,
  type ProjectId,
  whyText,
} from '../protocol.ts'
import { isDoc, notReady } from './factory-policy.ts'

// A journal row's matter: its item's run, subject, ask and criterion (journalSince's decision).
export const MATTER = "key || ' ' || run || ' ' || subject || ' ' || at || ' ' || criterion"

// An item's columns to write but its state and ver: only the machine's transition writes those (factory-machine.ts).
export type ItemPatch = Partial<Omit<ItemRow, 'project' | 'key' | 'state' | 'ver'>>
// The factory tables' rows (createFactoryStore's columns), JSON columns as text: decoded where read.
export type ItemRow = {
  ver: number
  ticket_tracker: import('../tickets-shared.ts').Tracker | null
  project: ProjectId
  key: string
  state: FactoryState
  prompt: string
  attempts: number
  turns: number
  cost_usd: number
  stall: number
  workspace: WorkspaceId | null
  reason: string | null
  why: string | null
  merge_why: string | null
  release_why: string | null
  run: number
  created_at: number
  updated_at: number
  sha: string | null
  round: number
  dirty: number | null
  base: string | null
  criteria: string | null
  seat: number
  comment: string | null
  watch: string | null
  ask: string | null
  wait_until: number | null
  waits: number
  held_until: number | null
  held_days: number | null
  spent: number
  pr_base: string | null
  merged_at: number | null
  source: FactoryItem['source']
  spawned_from: string | null
  acceptor: FactoryAcceptor
  max_usd: number | null
  max_turns: number | null
  file: number
  kind: FactoryKind
  doc: number | null
  blocked_by: string | null
  blocked: number
  asking: string | null
  answer: string | null
  asks: number
  asks_attempt: number
  dispute: string | null
  disputes: number
  dropped_criteria: string | null
  lowered: number
  accepted_by: string | null
  report: number
  lessons: string | null
  done: string
  builder_agent: AgentKind | null
  builder_model: string | null
  builder_asked: string | null
  pick_agent: AgentKind | null
  pick_model: string | null
  check_out: string | null
  release: string | null
  url: string | null
  acceptance: string | null
  ticket_at: string | null
  spec: string | null
  desc: string | null
  gate_by: string | null
  parent: string | null
  parent_title: string | null
  seen_at: string | null
  signed: string | null
  merge_wait: string | null
  merge_step: string | null
  release_wait: string | null
  writes: string | null
  rows: string | null
  views: string | null
  view_dir: string | null
  class: string | null
  class_by: FactoryClassBy | null
  rank: number
  already: string | null
  prompt_ver: string | null
  tokens_in: number | null
  tokens_out: number | null
  cache_read: number | null
  chain: string | null
  plan: string | null
  subtasks: string | null
  split: number | null
  risk: number
  race: string | null
}
// A chat binding (factory_chats): one chat of a run in one role. role: builder, reviewer (one a seat), planner, or
// role:<name> (a role of [roles]). session: its chat (null: none yet, or let go). agent, fallback: a reviewer's
// (FactoryItem's reviewerAgent, fallback). sent, turns: the messages the line sent it for the matter open now, and its
// turns counted (fewer turns than messages: a turn a restart cut short). judged: a builder's, the seq of the chat's last
// turn event the line judged (the human's engine v2 design, 2026-12-17, I4); other roles' answers are counted instead.
export type ChatRole = 'builder' | 'reviewer' | 'planner' | `role:${string}`
export type ChatRow = {
  project: ProjectId
  key: string
  run: number
  role: ChatRole
  seat: number
  session: SessionId | null
  agent: AgentKind | null
  fallback: AgentKind | null
  sent: number
  turns: number
  judged: number
  created_at: number
}
// A step of a run's builder chain (ItemRow.chain): the round before its window, and its builder's agent and model, set
// once its window ends in a divergence (none: the first window, or a mark of the human's queue: whoever builds then);
// why: the summary of the failures that moved the run to it.
export type ChainStep = { round: number; agent?: AgentKind; model?: string | null; why?: string }
// A turn's charge on its run: its dollars and tokens (factory-policy.ts chargeOf).
export type Charge = { usd: number; in: number; out: number; cacheRead: number }
export type RunRow = Pick<
  ItemRow,
  | 'project'
  | 'key'
  | 'run'
  | 'state'
  | 'spent'
  | 'reason'
  | 'workspace'
  | 'pr_base'
  | 'merged_at'
  | 'held_until'
  | 'kind'
  | 'accepted_by'
  | 'lessons'
  | 'done'
  | 'builder_agent'
  | 'builder_model'
  | 'builder_asked'
  | 'ticket_at'
  | 'spec'
  | 'held_days'
  | 'prompt_ver'
  | 'tokens_in'
  | 'tokens_out'
  | 'cache_read'
> & { ts: number; prompt: string | null; writes?: undefined; ask?: undefined; asking?: undefined } // read off either row: a run has none
export type LogRow = {
  project: ProjectId
  key: string
  ts: number
  from_state: FactoryState | null
  to_state: FactoryState
  reason: string | null
  run: number
  by: string | null
  p: number | null
}
// Who decided a move, and the decide model's confidence (protocol.ts FactoryLog).
export type By = { by?: string | null; p?: number | null }
export type VerdictRow = {
  project: ProjectId
  key: string
  run: number
  round: number
  seat: number
  sha: string | null
  pass: number
  criteria: string
  notes: string
  ts: number
  agent: AgentKind | null
  model: string | null
}
export type DecisionRow = {
  id: number
  project: ProjectId
  key: string
  run: number
  subject: FactoryDecision['subject']
  at: number
  matter: string
  verdict: string | null
  reason: string | null
  text: string | null
  by: string
  watch: string | null
  outcome: FactoryDecision['outcome']
  pending: number
  sent: number
  turns: number
  watch_usd: number
  ts: number
  updated_at: number
  revises: number | null
  journal: string | null
  criterion: string
  question: DecideQuestion | null
  p: number | null
  hash: string | null
}
export type WatchEvalRow = {
  project: ProjectId
  model: string
  n: number
  agree: number
  at: number
  weekly: number
  watch_usd: number
  done: number
  question: DecideQuestion | ''
}
export type ProductRow = {
  project: ProjectId
  workspace: WorkspaceId | null
  session: SessionId | null
  decision: number | null
}
export type LessonRow = {
  id: number
  project: ProjectId
  text: string
  state: FactoryLesson['state']
  helped: number
  harmed: number
  key: string
  run: number
  ts: number
  updated_at: number
}
export type TicketRow = {
  project: ProjectId
  key: string
  comment: string | null
  text: string | null
  version: string | null
}
export type ResultRow = { project: ProjectId; key: string; run: number; round: number; text: string; ts: number }
export type SearchRow = {
  project: ProjectId
  key: string
  run: number
  outcome: string
  text: string
  why: string
  more: string
}
export type SeqRow = { project: ProjectId; n: number }
// A provider out for the host (ProviderOut; project: the one it went out in, whose env the probe reads).
export type Out = ProviderOut & { project: ProjectId }
// Its row, kept once back (until null, back_at then): one out again soon backs off from its waits.
export type ProviderRow = Omit<Out, 'label' | 'until'> & {
  label: string | null
  until: number | null
  back_at: number | null
}
export type ProviderWas = Pick<ProviderRow, 'until' | 'waits' | 'back_at'>
export const outOf = ({ label, until, back_at: _, ...r }: ProviderRow): Out => ({
  ...r,
  ...(label && { label }),
  until: until!,
})
// factory_items' asking and dispute as written; dispute with the human's verdict on it (factory.dispute).
export type Asking = NonNullable<FactoryItem['asking']> & { by?: string }
export type Dispute = NonNullable<FactoryItem['dispute']> & { verdict?: 'keep' | 'drop'; note?: string; by?: string }
// ItemRow's JSON columns decoded, each from its text as stored (own data: no checks).
export const askingOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as Asking) : null)
export const alreadyOf = (r: Pick<ItemRow, 'already'>) =>
  r.already ? (JSON.parse(r.already) as { ref: string; evidence: string }) : null
export const askOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as NonNullable<FactoryItem['ask']>) : null)
// An item's why (why, merge_why, release_why: JSON); said: its columns, reason (the text) and why, as set writes them.
export const whyOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWhy) : null)
// A pr item's merge wait as the queue head's deadline reads it (mergeStepOf): at sha, its step's code since when (as
// the head), gh failures in a row, whether it heads the queue and is held, the step before it till at.
export type MergeStep = {
  sha: string
  code: string | null
  since: number
  fails: number
  head: boolean
  held: boolean
  was?: { code: string; since: number; fails: number; at: number }
}
export const stepOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as MergeStep) : null)
export const said = (w: FactoryWhy | null) => ({ reason: w && whyText(w), why: w && JSON.stringify(w) })
// A decision's verdict as its subject journals it (factory.gate's, factory.dispute's).
export const gateVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as Params<'factory.gate'>['verdict']
export const disputeVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as Params<'factory.dispute'>['verdict']
export const writesOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWrite[]) : null)
export const keysOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // blocked_by, gate_by
export const subtasksOf = (s: string | null | undefined) =>
  s ? (JSON.parse(s) as NonNullable<Params<'factory.plan'>['subtasks']>) : null
export const viewStates = (s: string | null | undefined) => JSON.parse(s ?? '[]') as ViewState[]
export const droppedOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // dropped_criteria
// The run's builder chain (ItemRow.chain): its first window alone till a loop diverged or the human queued it again.
export const chainOf = (r: Pick<ItemRow, 'chain'>): ChainStep[] => (r.chain ? JSON.parse(r.chain) : [{ round: 0 }])
// cs: the run's chat bindings (chatsOf): its builder's and its current seat's reviewer's go on the wire.
export const toItem = (
  r: ItemRow,
  cs: ChatRow[],
  verdict?: FactoryVerdict,
  result: string | null = null,
): Omit<FactoryItem, 'limits'> => {
  const b = cs.find((c) => c.role === 'builder'),
    v = cs.find((c) => c.role === 'reviewer' && c.seat === r.seat)
  return {
    project: r.project,
    key: r.key,
    state: r.state,
    kind: r.kind,
    ...(isDoc(r) && { doc: true as const }),
    result,
    prompt: r.prompt,
    url: r.url ?? null,
    writes: writesOf(r.writes),
    attempts: r.attempts,
    turns: r.turns,
    stall: r.stall,
    costUsd: r.cost_usd,
    workspace: r.workspace,
    session: b?.session ?? null,
    reviewer: v?.session ?? null,
    agent: r.builder_agent ?? r.pick_agent ?? null,
    reviewerAgent: v?.agent ?? null,
    fallback: v?.fallback ?? null,
    ...(verdict && { verdict }),
    reason: r.reason,
    why: whyOf(r.why) ?? (r.reason ? { code: 'other', args: { text: r.reason } } : null), // a row from before the codes: its text
    ...(notReady(whyOf(r.why)) && { notReady: true as const }),
    run: r.run,
    watch: r.watch ?? null,
    ask: askOf(r.ask),
    asking: askingOf(r.asking),
    dispute: r.dispute ? JSON.parse(r.dispute) : null,
    waitUntil: r.wait_until ?? null,
    heldUntil: r.held_until ?? null,
    sha: r.sha ?? null,
    signed: r.signed ?? null,
    mergeWhy: whyOf(r.merge_why),
    releaseWhy: whyOf(r.release_why),
    release: r.release ?? null,
    source: r.source,
    spawnedFrom: r.spawned_from ?? null,
    parent: r.parent ?? null,
    parentTitle: r.parent_title ?? null,
    blockedBy: keysOf(r.blocked_by),
    blocked: !!r.blocked,
    acceptor: r.acceptor,
    acceptedBy: r.accepted_by ?? null,
    report: !!r.report,
    maxUsd: r.max_usd ?? null,
    maxTurns: r.max_turns ?? null,
    class: r.class ?? null,
    classBy: r.class_by ?? null,
    rank: r.rank,
    ...(r.views && { views: viewStates(r.views) }),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export type Run = Pick<ItemRow, 'project' | 'key' | 'run'>

// What each store module of the factory gets from the facade (factory-store.ts).
export type StoreCtx = {
  raw: Database
  whereOf: (project: string | undefined) => readonly [string, readonly string[]]
  PENDING: string
  HOLDS: string
}
