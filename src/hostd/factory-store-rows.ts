import type { Database } from 'bun:sqlite'

// The factory line's rows (factory-store.ts): their types and the decoders of their JSON columns.
import {
  type Advice,
  type RuledKind,
  type ItemChat,
  type AgentKind,
  type AskOption,
  type DecideQuestion,
  type FactoryAcceptor,
  type FactoryClassBy,
  type FactoryDecision,
  type FactoryItem,
  type FactoryKind,
  type FactoryLesson,
  type EndId,
  type Phase,
  type Place,
  placesWhere,
  type Standing,
  type StepId,
  type FactoryVerdict,
  type FactoryWhy,
  type FactoryWrite,
  type GateVerdict,
  isOwn,
  LINE,
  nameOf,
  type Params,
  type ProviderOut,
  type Question,
  type ViewState,
  type SessionId,
  standsFast,
  type WorkspaceId,
  type ProjectId,
  whyText,
  type FactoryLog,
  type FactoryLogCode,
} from '../protocol.ts'
import { prOfWhy, isDoc } from './factory-policy.ts'
import { sqlIn } from './schema.ts'

// A journal row's matter: its item's run, subject, ask and criterion (journalSince's decision).
export const MATTER = "key || ' ' || run || ' ' || subject || ' ' || at || ' ' || criterion"

// A row's place (protocol.ts placeOf) in SQL: an item's, t its alias; a run's, which no one parks. STANDING: its columns.
// A project's step reads as the built-in one that it shares its place with (baseOf).
export const baseSql = (c: string) => `substr(${c}, 1, instr(${c} || '/', '/') - 1)`
export const RUN_PLACE = `coalesce(${baseSql('step')}, end, phase)`
// standsFast in SQL: a project's step past the PR. One that waits for the human keeps its place.
export const fastSql = (c: string) =>
  `coalesce(instr(${c}, '/') > 0 AND ${baseSql(c)} IN (${sqlIn(LINE.map((s) => s.id).filter((id) => standsFast(`${id}/x`)))}), 0)`
export const placeSql = (t = '') =>
  `CASE WHEN ${t}hold = 1 AND NOT ${fastSql(`${t}step`)} THEN 'hold' ELSE coalesce(${baseSql(`${t}step`)}, ${t}end, ${t}phase) END`
export const STANDING = 'phase, step, end, hold'
export const inPlaces = (f: (p: Place) => boolean) => sqlIn(placesWhere(f))

// An item's columns to write but where it stands and its ver: only the machine's transition writes those (factory-machine.ts).
export type ItemPatch = Partial<
  Omit<ItemRow, 'project' | 'key' | keyof Standing | 'hold' | 'ver' | 'line' | 'rules' | 'step_at'>
>
// The factory tables' rows (createFactoryStore's columns), JSON columns as text: decoded where read.
export type ItemRow = {
  ver: number
  ticket_tracker: import('../tickets-shared.ts').Tracker | null
  project: ProjectId
  key: string
  // where it stands (protocol.ts Standing); hold: 1 while it is parked at its step (placeOf: hold)
  phase: Phase
  step: StepId | null
  end: EndId | null
  hold: number
  line: string | null // StepRow[] as JSON: its line as its run started (stepsIn)
  rules: string | null // FactoryRule[] as JSON: its project's rules as its run started (rulesOn)
  step_at: number | null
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
  reviewers: number | null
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
  amended: string | null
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
  merge_step: string | null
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
  labels: string | null
  priority: string | null
  diff: string | null
  went: string | null
  poll_at: number | null
  hold_why: string | null
  asked: string | null
  outcome: string | null // StepOutcome, JSON
}
// What the agent of a project's step answered (factory_outcome), till its turn's end takes the item on.
export type StepOutcome = { outcome: string; note: string }
// A chat binding (factory_chats): one chat of a run in one role. role: builder, reviewer (one a seat), planner, or
// role:<name> (a role of [roles]). session: its chat (null: none yet, or let go). agent, fallback: a reviewer's
// (ItemChat's). sent, turns: the messages the line sent it for the matter open now, and its
// turns counted (fewer turns than messages: a turn a restart cut short). judged: a builder's, the seq of the chat's last
// turn event the line judged (the human's engine v2 design, 2026-12-17, I4); other roles' answers are counted instead.
export type ChatRole = ItemChat['role']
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
  | keyof Standing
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
  from_state: Place | null
  to_state: Place
  reason: string | null
  run: number
  by: string | null
  p: number | null
  code: FactoryLogCode | null
}
export const logOf = ({
  from_state: from,
  to_state: to,
  project,
  key,
  ts,
  reason,
  code,
  run,
  by,
  p,
}: LogRow): FactoryLog => ({
  project,
  key,
  ts,
  from,
  to,
  reason,
  code,
  run,
  by,
  p,
})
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
export type SpecRow = {
  project: ProjectId
  key: string
  desc: string
  kind: string
  criteria: string // a JSON list
  usd: number
  ts: number
}
export type EvalRow = {
  project: ProjectId
  model: string
  n: number
  agree: number
  at: number
  weekly: number
  watch_usd: number
  done: number
  question: DecideQuestion | ''
  stops: number | null
  allow: number | null
  refuse: number | null
  undecided: number | null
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
// A later commit (fix) that changed lines of a run's landed work: open for the human, a defect, or none; by: who said so
// (null: nobody yet), usd: the decide model's.
export type DefectRow = {
  project: ProjectId
  key: string
  run: number
  fix: string
  subject: string
  lines: number
  state: 'suspect' | 'defect' | 'no'
  by: string | null
  usd: number
  ts: number
  ruled_at: number | null
}
// An act that hostd took by the human's level rule (RULED). about: the criterion's text that a dispute kept.
// result: whether it helped, once its work was judged (done); none: what came next says nothing of it; failed: the act itself did, and
// spent nothing.
export type RuledRow = {
  id: number
  project: ProjectId
  key: string
  run: number
  kind: RuledKind
  about: string | null
  ts: number
  result: 'good' | 'bad' | 'none' | 'failed' | null
  done: number | null
}
// The foreman's advice on one wait of a run. quotes: Quote[], JSON; did: the act that the human took on that wait.
export type AdviceRow = {
  id: number
  project: ProjectId
  key: string
  run: number
  ts: number
  wait: string
  state: Advice['state']
  why: Advice['why'] | null
  act: Advice['act']
  reason: string | null
  missing: string | null
  note: string | null
  amend: string | null // Advice['amend'], JSON
  ask: string | null
  answer: string | null
  answered: number | null // when
  say: string | null // Advice['say'], JSON
  quotes: string | null
  usd: number
  did: string | null
}
export const adviceOf = (a: AdviceRow): Advice & { wait: string } => ({
  id: a.id,
  wait: a.wait,
  state: a.state,
  act: a.act,
  reason: a.reason ?? '',
  quotes: JSON.parse(a.quotes ?? '[]'),
  ...(a.why && { why: a.why }),
  ...(a.missing && { missing: a.missing }),
  ...(a.note && { note: a.note }),
  ...(a.amend && { amend: JSON.parse(a.amend) }),
  ...(a.ask && { ask: a.ask }),
  ...(a.answer && { answer: a.answer }),
  ...(a.say && { say: JSON.parse(a.say) }),
})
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
// factory_items' asking and dispute as written; dispute with the human's verdict on it (the acts keep, dropCriterion).
// asking's to: a role's name or 'human'; unanswered: the role that gave no answer.
export type Asking = {
  to: string
  question: string
  options?: AskOption[]
  ts: number
  unanswered?: string
  by?: string
}
export type Dispute = {
  criterion: string
  text: string
  why: string
  evidence: string
  ts: number
  verdict?: 'keep' | 'drop'
  note?: string
  by?: string
}
// ItemRow's JSON columns decoded, each from its text as stored (own data: no checks).
export const askingOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as Asking) : null)
export const alreadyOf = (r: Pick<ItemRow, 'already'>) =>
  r.already ? (JSON.parse(r.already) as { ref: string; evidence: string }) : null
export const askOf = (s: string | null | undefined) =>
  s ? (JSON.parse(s) as { id: string; questions: Question[]; ts: number }) : null
// An item's why (why, merge_why, release_why: JSON); said: its columns, reason (the text) and why, as set writes them.
export const whyOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWhy) : null)
// Its text; null: none.
export const whyTextOf = (s: string | null | undefined) => {
  const w = whyOf(s)
  return w && whyText(w)
}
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
// A decision's verdict as its subject journals it (gateBy's, disputeBy's).
export const gateVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as GateVerdict
export const disputeVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as 'keep' | 'drop'
export const writesOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWrite[]) : null)
export const diffOf = (s: string | null | undefined) =>
  s ? (JSON.parse(s) as { paths: string[]; lines: number }) : null
// The outcomes of the project's steps that its run passed on its sha, by name: their words, and the facts that their commands
// wrote (redacted). sha: the commit that it was said of, absent in a row from before it was kept.
export const wentOf = (s: string | null | undefined) =>
  JSON.parse(s ?? '{}') as Record<string, { outcome: string; sha?: string | null; facts?: Record<string, string> }>
// They hold at to as they did at from: a base update that left the patch as it was.
export const wentAt = (s: string, from: string | null, to: string) =>
  JSON.stringify(
    Object.fromEntries(Object.entries(wentOf(s)).map(([k, x]) => [k, x.sha && x.sha === from ? { ...x, sha: to } : x])),
  )
// The outcome of the project's step that the item stands at, while the item has yet to move on from it.
export const answeredAs = (r: { step: StepId | null; went?: string | null }) =>
  r.step && isOwn(r.step) ? wentOf(r.went)[nameOf(r.step)]?.outcome : undefined
export const keysOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // blocked_by, gate_by
export const subtasksOf = (s: string | null | undefined) =>
  s ? (JSON.parse(s) as NonNullable<Params<'factory.plan'>['subtasks']>) : null
export const viewStates = (s: string | null | undefined) => JSON.parse(s ?? '[]') as ViewState[]
export const droppedOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // dropped_criteria
export const amendedOf = (s: string | null | undefined) =>
  JSON.parse(s ?? '[]') as { id: string; from: string; to: string }[] // amended
// The run's builder chain (ItemRow.chain): its first window alone till a loop diverged or the human queued it again.
export const chainOf = (r: Pick<ItemRow, 'chain'>): ChainStep[] => (r.chain ? JSON.parse(r.chain) : [{ round: 0 }])
// The round after which the human last queued the run or asked for its review: a step with no why (a divergence has one).
export const askedAt = (r: Pick<ItemRow, 'chain'>) => chainOf(r).findLast((x) => x.why === undefined)?.round ?? 0
// chats: the run's as the wire has them (factory-views.ts chatsShown).
export const toItem = (
  r: ItemRow,
  chats: ItemChat[],
  verdict?: FactoryVerdict,
  result: string | null = null,
): Omit<FactoryItem, 'limits' | 'waits' | 'steps'> => {
  const why = whyOf(r.why),
    pr = prOfWhy(why)
  return {
    project: r.project,
    key: r.key,
    phase: r.phase,
    step: r.step,
    end: r.end,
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
    chats,
    ...(r.pick_agent && { pick: r.pick_agent }),
    ...(verdict && { verdict }),
    why,
    ...(pr && { pr }),
    run: r.run,
    heldUntil: r.held_until ?? null,
    sha: r.sha ?? null,
    signed: r.signed ?? null,
    release: r.release ?? null,
    source: r.source,
    spawnedFrom: r.spawned_from ?? null,
    parent: r.parent ?? null,
    parentTitle: r.parent_title ?? null,
    blockedBy: keysOf(r.blocked_by),
    acceptor: r.acceptor,
    acceptedBy: r.accepted_by ?? null,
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
