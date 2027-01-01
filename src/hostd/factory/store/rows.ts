// The factory line's rows (factory/store/store.ts): their types and the decoders of their JSON columns.
import type { Database } from 'bun:sqlite'

import {
  type Advice,
  type RuledKind,
  type AdvisedAct,
  type ForemanKind,
  type ItemChat,
  type AgentKind,
  type AskOption,
  type Disputed,
  type FactoryNote,
  type FactoryClassBy,
  type FactoryDecision,
  type FactoryItem,
  type FactoryKind,
  type FactoryCause,
  type EndId,
  type Phase,
  type Place,
  placesWhere,
  type Standing,
  type StepId,
  type FactoryVerdict,
  type FactoryWhy,
  type FactoryWrite,
  LINE,
  type ProviderOut,
  type Question,
  type SessionId,
  standsFast,
  type WorkspaceId,
  type ProjectId,
  whyText,
  type FactoryLog,
  type FactoryLogCode,
  type HelperId,
} from '../../../protocol.ts'
import { sqlIn } from '../../schema.ts'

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

// An item's columns to write but where it stands and its ver: only the machine's transition writes those (factory/machine.ts).
export type ItemPatch = Partial<Omit<ItemRow, 'project' | 'key' | keyof Standing | 'hold' | 'ver' | 'line' | 'step_at'>>
// The factory tables' rows (createFactoryStore's columns), JSON columns as text: decoded where read.
export type ItemRow = {
  ver: number
  ticket_tracker: import('../../../trackers/shared.ts').Tracker | null
  project: ProjectId
  key: string
  // where it stands (protocol.ts Standing); hold: 1 while it is parked at its step (placeOf: hold)
  phase: Phase
  step: StepId | null
  end: EndId | null
  hold: number
  line: string | null // StepRow[] as JSON: its line as its run started (stepsIn)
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
  closes: number | null
  watch: string | null
  ask: string | null
  wait_until: number | null
  waits: number
  spent: number
  pr_base: string | null
  merged_at: number | null
  source: FactoryItem['source']
  spawned_from: string | null
  bot: HelperId | null
  file: number
  kind: FactoryKind
  doc: number | null
  blocked_by: string | null
  blocked: number
  asking: string | null
  due: string | null
  asks: number
  asks_attempt: number
  dispute: string | null
  disputes: number
  dropped_criteria: string | null
  amended: string | null
  accepted_by: string | null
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
  writes: string | null
  rows: string | null
  class: string | null
  class_by: FactoryClassBy | null
  rank: number
  already: string | null
  chain: string | null
  risk: number
  labels: string | null
  priority: string | null
  diff: string | null
  went: string | null
  poll_at: number | null
  hold_why: string | null
}
// A chat binding (factory_chats): one chat of a run in one role. role: builder, or reviewer (one a
// seat). session: its chat (null: none yet, or let go). agent, fallback: a reviewer's
// (ItemChat's). sent: the messages the line sent a reviewer this round. judged: a builder's, the seq of the chat's last
// turn event the line judged (the human's engine v2 design, 2026-12-17, I4).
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
  judged: number
  created_at: number
}
// A step of a run's builder chain (ItemRow.chain): its builder's agent and model (none yet: whoever builds then); why: the
// summary of the failures that moved the run to it. One with no why is the human's queue or review again, after round
// (none: the run's start).
export type ChainStep = { round?: number; agent?: AgentKind; model?: string | null; why?: string }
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
  | 'kind'
  | 'accepted_by'
  | 'done'
  | 'builder_agent'
  | 'builder_model'
  | 'builder_asked'
  | 'ticket_at'
  | 'spec'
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
})
// Who decided a move (protocol.ts FactoryLog).
export type By = { by?: string | null }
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
  matter: string
  verdict: string | null
  reason: string | null
  text: string | null
  by: string
  ts: number
  criterion: string
}
export type SpecRow = {
  project: ProjectId
  key: string
  desc: string
  kind: string
  criteria: string // a JSON list
  why: string | null // with no criteria: why the ticket gives none, in the foreman's words
  usd: number
  ts: number
}
export type CauseRow = {
  id: number
  project: ProjectId
  name: string
  state: 'open' | 'proposed'
  form: FactoryCause['form'] | null
  question: string | null
  change: string | null
  task: string | null
  item: string | null
  was: FactoryCause['form'] | null
  landed: number | null
  since: number
  ts: number
  updated_at: number
}
export type OfferRow = {
  id: number
  project: ProjectId
  body: string
  state: 'open' | 'taken' | 'declined' | 'gone'
  usd: number
  ts: number
  updated_at: number
}
export type LineTalkRow = {
  id: number
  foreman: string
  chat: SessionId | null
  ask: string
  say: string
  state: 'asked' | 'ready' | 'failed'
  body: string | null
  ts: number
}
export type FailureRow = {
  cause: number
  project: ProjectId
  key: string
  run: number
  title: string
  what: string
  quote: string
  ts: number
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
// An act that hostd took by the human's level rule (RULED). about: the criterion's text that a dispute kept, a question's
// text. words: what the builder got. proof, stop: ForemanDid's, JSON. undone: when the human took it back.
// result: whether it helped, once its work was judged (done); none: what came next says nothing of it; failed: the act itself did, and
// spent nothing.
export type RuledRow = {
  id: number
  project: ProjectId
  key: string
  run: number
  kind: RuledKind
  about: string | null
  act: AdvisedAct
  words: string | null
  proof: string | null
  stop: string | null
  undone: number | null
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
  proof: string | null // Advice['proof'], JSON
  kind: ForemanKind | null // what the human decided on, set with did
  agreed: number | null // 1: they took the advice as it was
  opinions: string | null // Opinion[], JSON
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
  ...(a.usd && { usd: a.usd }),
  ...(a.proof && { proof: JSON.parse(a.proof) }),
  ...(a.opinions && { opinions: JSON.parse(a.opinions) }),
  at: a.ts,
})
export type SeqRow = { project: ProjectId; n: number }
// A provider out for the host (ProviderOut; project: the one it went out in, whose env the probe reads;
// reset_at: when the usage limit that a chat hit resets, null for another outage).
export type Out = ProviderOut & { project: ProjectId; reset_at: number | null }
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
// factory_items' asking and dispute as written.
export type Asking = {
  question: string
  options?: AskOption[]
  ts: number
}
export type Dispute = {
  criterion: string
  text: string
  why: string
  evidence: string
  ts: number
}
// A message that its builder is owed (ItemRow.due). reply: the human's answer to its question, its text alone; dispute:
// the verdict on its dispute. closes: the ts of that question or dispute, open till the chat has the message.
export type Due = { text: string; note: FactoryNote; reply?: string; dispute?: Disputed; closes?: number }
export const dueOf = (r: Pick<ItemRow, 'due'>) => JSON.parse(r.due ?? '[]') as Due[]
export const dueAdd = (r: Pick<ItemRow, 'due'>, m: Due) => JSON.stringify([...dueOf(r), m])
// The question or the dispute x has its answer, on its way.
export const closing = (r: Pick<ItemRow, 'due'>, x: { ts: number }) => dueOf(r).some((m) => m.closes === x.ts)
// ItemRow's JSON columns decoded, each from its text as stored (own data: no checks).
export const askingOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as Asking) : null)
export const disputeOf = (r: Pick<ItemRow, 'dispute'>) => (r.dispute ? (JSON.parse(r.dispute) as Dispute) : null)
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
export const said = (w: FactoryWhy | null) => ({ reason: w && whyText(w), why: w && JSON.stringify(w) })
export const writesOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWrite[]) : null)
export const diffOf = (s: string | null | undefined) =>
  s ? (JSON.parse(s) as { paths: string[]; lines: number }) : null
// The outcomes of the project's steps that its run passed on its sha, by name: their words, and the facts that their commands
// wrote (redacted). sha: the commit that it was said of.
export const wentOf = (s: string | null | undefined) =>
  JSON.parse(s ?? '{}') as Record<string, { outcome: string; sha: string | null; facts?: Record<string, string> }>
// They hold at to as they did at from: a base update that left the patch as it was.
export const wentAt = (s: string, from: string | null, to: string) =>
  JSON.stringify(
    Object.fromEntries(Object.entries(wentOf(s)).map(([k, x]) => [k, x.sha && x.sha === from ? { ...x, sha: to } : x])),
  )
export const keysOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // blocked_by, gate_by
export const droppedOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // dropped_criteria
export const amendedOf = (s: string | null | undefined) =>
  JSON.parse(s ?? '[]') as { id: string; from: string; to: string }[] // amended
export const isDoc = (r: Pick<ItemRow, 'done'>) => r.done === 'document' // its kind's done, fixed as it was put on the line
// The PR its why names (FactoryItem.pr).
export const prOfWhy = (w: FactoryWhy | null): FactoryItem['pr'] =>
  w?.code === 'pr' ? { url: String(w.args.url), ...(Number(w.args.n) && { n: Number(w.args.n) }) } : undefined
// The run's builder chain (ItemRow.chain): its first step alone till another builder took it or the human queued it again.
export const chainOf = (r: Pick<ItemRow, 'chain'>): ChainStep[] => (r.chain ? JSON.parse(r.chain) : [{}])
// The round after which the human last queued the run or asked for its review.
export const askedAt = (r: Pick<ItemRow, 'chain'>) => chainOf(r).findLast((x) => x.why === undefined)?.round ?? 0
// chats: the run's as the wire has them (factory/shown.ts chatsShown).
export const toItem = (
  r: ItemRow,
  chats: ItemChat[],
  verdict?: FactoryVerdict,
  result: string | null = null,
): Omit<FactoryItem, 'limits' | 'waits' | 'steps' | 'heldUntil'> => {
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
    sha: r.sha ?? null,
    signed: r.signed ?? null,
    release: r.release ?? null,
    source: r.source,
    ...(r.bot && { bot: r.bot }),
    spawnedFrom: r.spawned_from ?? null,
    parent: r.parent ?? null,
    parentTitle: r.parent_title ?? null,
    blockedBy: keysOf(r.blocked_by),
    acceptedBy: r.accepted_by ?? null,
    class: r.class ?? null,
    classBy: r.class_by ?? null,
    rank: r.rank,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export type Run = Pick<ItemRow, 'project' | 'key' | 'run'>

// What each store module of the factory gets from the facade (factory/store/store.ts).
export type StoreCtx = {
  raw: Database
  whereOf: (project: string | undefined) => readonly [string, readonly string[]]
  PENDING: string
}
