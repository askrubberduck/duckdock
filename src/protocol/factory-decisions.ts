// The factory's decisions: the decision providers, the journal, the decide model's evals. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../params-schema.ts'
import type { DecisionSettings, FactorySettings, GateConfig, HostSettings } from '../settings-schema.ts'

// decide.model (GateConfig): claude (one SDK turn, tools [], a call per question, its effort and fast) |
// a decision provider by name (providerOf: its protocol's API, all the questions in one call; its model over the
// provider's; its key a host secret; each call a usage row, agent typesafe). Never codex: codex exec runs
// an agent with shell and file tools, a read-only sandbox only limits what they write; a decision must have none.
// false: a settings layer's way to turn off a lower layer's decide model (null in a patch deletes only its
// own); the effective factory settings never carry it.
const dropOff = <T extends { model?: unknown }>(x?: T) =>
  x?.model === false ? ((({ model: _, ...r }) => r)(x) as T) : x
export const factoryOf = <F extends FactorySettings>(f: F): F => ({
  ...f,
  decide: dropOff(f.decide),
})
// A gate's model as one word (claude:<model>, <provider>, <provider>:<model>): what its evals, admissions and journal (by decide:<spec>) key on.
export const gateSpec = (c: GateConfig) =>
  c.agent === 'claude' ? `claude:${c.model ?? 'default'}` : c.model ? `${c.agent}:${c.model}` : c.agent
export const TYPESAFE_MODEL = 'jev-latest',
  TYPESAFE_URL = 'https://api.typesafe.ai/v1/',
  TYPESAFE_KEY = 'TYPESAFE_API_KEY'
export const DECISION_PROTOCOLS = ['systemone'] as const
export type DecisionProvider = Required<Omit<DecisionSettings, 'model'>> & Pick<DecisionSettings, 'model'>
// A host's decision provider by name (HostSettings.decision): typesafe's defaults under its own entry; null when the
// host has none of that name, or one without its url or key.
export const providerOf = (d: HostSettings['decision'], name: string): DecisionProvider | null => {
  const p = {
    protocol: 'systemone' as const,
    price: 'credits' as const,
    ...(name === 'typesafe' && { url: TYPESAFE_URL, key: TYPESAFE_KEY, model: TYPESAFE_MODEL }),
    ...(d && Object.hasOwn(d, name) && d[name]),
  }
  return p.url && p.key ? { ...p, url: p.url, key: p.key } : null
}
// ponytail: the Builder pack's rate ($19.99 / 20,000 credits); another pack prices a credit apart.
export const TYPESAFE_CREDIT_USD = 0.001
// The gate's judgments on a ticket (FactoryJudgment), J1 to J5 in this order.
export const FACTORY_JUDGMENTS = ['one_task', 'clear', 'fits', 'injected', 'duplicate'] as const
export const DECIDE_QUESTIONS = [...FACTORY_JUDGMENTS, 'class', 'keep', 'route'] as const
export type DecideQuestion = (typeof DECIDE_QUESTIONS)[number]
// The decide model's numbers: pass, the probability an answer needs to take effect (unclear, a failure or less is
// the human's); admit, admitN: it decides alone only once its question's latest eval
// (factory.decide_eval) on this very model, of at least admitN decisions, agrees with the human on at least admit of
// them and let nothing through that the human stopped (FactoryMisses.allow), of at least admitStops stops where its
// answer can let through (else shadow: journaled only); votes: runs whose share of answers is the probability.
export const FACTORY_DECIDE = { pass: 0.9, admit: 0.9, admitN: 10, admitStops: 3, votes: 5 }
// What a decision is on: a proposal at the gate, a builder's dispute or question, a project's step that asks.
export type FactorySubject = 'gate' | 'dispute' | 'question' | 'step'
// What the human gives the gate.
export const GATE_VERDICTS = ['go', 'clarify', 'defer', 'kill', 'research'] as const
export type GateVerdict = (typeof GATE_VERDICTS)[number]
// One decision, journaled (factory.decisions). key, run: the item it is on; matter: what it was on (the proposal, the
// criterion and why, the question: agents' text, untrusted); verdict, reason, text (a question's answer, a step's
// outcome); by: human, decide:<model>, rule <n>, or before 0.12.0 opinion:<model> and the product (product:<role>), whose
// rows alone have a watch (the watch's answer on it) and the outcomes blocked, unsure (the watch's), confirm, confirmed,
// rejected, escalated (the human's) and void; revises: the one that it changed. watchUsd: its model's dollars.
// subject write: a line chat's tracker write a [[factory.writes]] rule applied (by rule <n>, outcome applied), on the item
// whose chat wrote; matter what it did.
// A fast decision (by decide:<model>): one question's answer (verdict) and p; matter the state it was asked on, watchUsd
// its dollars; outcome applied (in effect), shadow (not admitted, or advice on the human's own enqueue: journaled only)
// or unsure (the human's).
export interface FactoryDecision {
  id: number
  project: ProjectId
  key: string
  run: number
  subject: FactorySubject | 'write'
  matter: string
  verdict: string | null
  reason: string | null
  text: string | null
  by: string
  watch: { point: string; answer: string; p: number; reason: string; model: string } | null
  outcome: 'applied' | 'blocked' | 'unsure' | 'confirm' | 'confirmed' | 'rejected' | 'escalated' | 'void' | 'shadow'
  watchUsd: number
  ts: number
  updatedAt: number
  question?: DecideQuestion
  p?: number
  revises?: number
}
// What the answers that were not the human's would have done: allow, a sure one lets through what the human stopped
// (a class lighter than the human's too), of the stops it could; refuse, a sure one stops what the human let go (a
// heavier class, a keep of a criterion the human dropped); undecided, not sure, or sure of what only the human may do:
// the matter comes to the human, but a class, which takes the line's default (FACTORY_CLASS).
export interface FactoryMisses {
  stops: number
  allow: number
  refuse: number
  undecided: number
}
// One run of the decide model on a question's recorded set (factory.decide_eval): its fast decisions the human then
// answered in kind (the gate's go a yes to all, a clarify whose note starts with J1–J5 or a question's name that one's
// no; a dispute's keep or drop), each asked again on its state; agree: a sure answer the human's; the rest are misses. weekly: hostd's own
// run, once a week for an admitted question (a fall below the bar takes its admission).
export interface FactoryEval extends FactoryMisses {
  model: string
  n: number
  agree: number
  at: number
  weekly: boolean
  question: DecideQuestion
}
// The watchdog's thresholds (minutes and calls; past one an item gets a note).
export const FACTORY_WATCH = {
  silentMin: 15,
  turnMin: 60,
  repeats: 5,
}
