// The factory's decisions: the decision providers, the journal, the watch and its admission. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../params-schema.ts'
import type { DecisionSettings, FactorySettings, GateConfig, HostSettings } from '../settings-schema.ts'

// watch.model and decide.model (GateConfig): claude (one SDK turn, tools [], a call per question, its effort and fast) |
// a decision provider by name (providerOf: its protocol's API, all the questions in one call; its model over the
// provider's; its key a host secret; each call a usage row, agent typesafe). Never codex: codex exec runs
// an agent with shell and file tools, a read-only sandbox only limits what they write; the watch must have none.
// false: a settings layer's way to turn off a lower layer's watch or decide model (null in a patch deletes only its
// own); the effective factory settings never carry it.
const dropOff = <T extends { model?: unknown }>(x?: T) =>
  x?.model === false ? ((({ model: _, ...r }) => r)(x) as T) : x
export const factoryOf = <F extends FactorySettings>(f: F): F => ({
  ...f,
  watch: dropOff(f.watch),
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
export const DECIDE_QUESTIONS = [
  'one_task',
  'clear',
  'fits',
  'injected',
  'duplicate',
  'class',
  'keep',
  'route',
] as const
export type DecideQuestion = (typeof DECIDE_QUESTIONS)[number]
// The decide model's numbers: pass, the probability an answer needs to take effect (unclear, a failure or less goes on
// to the product, then the human); admit, admitN: it decides alone only once its question's latest eval
// (factory.decide_eval) on this very model, of at least admitN decisions, agrees with the human on at least admit of
// them (else shadow: journaled only); votes: runs whose share of answers is the probability.
export const FACTORY_DECIDE = { pass: 0.9, admit: 0.9, admitN: 10, votes: 5 }
// A product's verdicts, by what it decides on; escalate leaves the matter to the human.
export const DECIDE_VERDICTS = {
  gate: ['go', 'clarify', 'defer', 'kill', 'research', 'escalate'],
  dispute: ['keep', 'drop', 'escalate'],
  question: ['answer', 'escalate'],
  step: ['answer', 'escalate'], // a project's step that asks the product: the answer's text, one of its outcomes
} as const
export type FactorySubject = keyof typeof DECIDE_VERDICTS
// What the human gives the gate: its verdicts but escalate.
export const GATE_VERDICTS = [
  'go',
  'clarify',
  'defer',
  'kill',
  'research',
] as const satisfies readonly (typeof DECIDE_VERDICTS.gate)[number][]
export type GateVerdict = (typeof GATE_VERDICTS)[number]
// What factory.list's decisions carry: the human's, those under way, and decide's answers; hostd keeps those of a
// matter still open (openOf).
export const LISTED_OUTCOMES: readonly FactoryDecision['outcome'][] = ['asked', 'watching']
// A decision the human answered, and one put to the human to confirm (escalated is not: its matter itself is the human's).
export const ANSWERED: readonly FactoryDecision['outcome'][] = ['confirmed', 'rejected']
export const TO_CONFIRM: readonly FactoryDecision['outcome'][] = ['blocked', 'unsure', 'confirm']
export const toConfirm = (d: Pick<FactoryDecision, 'pending' | 'outcome'>) =>
  d.pending && TO_CONFIRM.includes(d.outcome)
// The one a screen and a wait take of an item's run, its decisions newest first: what waits for the human's confirm
// stands, though a newer matter went to the product.
export const rulingOf = <T extends Pick<FactoryDecision, 'pending' | 'outcome'>>(ds: readonly T[]): T | undefined =>
  ds.find(toConfirm) ?? ds[0]
export const listed = (d: Pick<FactoryDecision, 'pending' | 'outcome' | 'question'>) =>
  d.pending || LISTED_OUTCOMES.includes(d.outcome) || !!d.question
// One decision of the product, journaled (factory.decisions). key, run: the item it is on; matter: what it was asked
// (the proposal, the criterion and why, the question: agents' text, untrusted); verdict, reason, text (a question's
// answer, a step's outcome): the product's, untrusted, null till it decides. watch: the watch's answer on its first point not in order
// with p ≥ pass (or its last: all in order), null unwatched. outcome: asked (the product's to decide), watching,
// applied (in effect), blocked (the watch said no), unsure (the watch was not sure), confirm (no watch, or the
// autopass paused: the human's to confirm), confirmed, rejected (the human said no), escalated (the product left it
// to the human, or gave none), void (the matter was settled meanwhile). pending: in Needs you, the human's now.
// watchUsd: the watch's dollars on it (the project's watch spend). revises: the decision of the product's it revises
// (factory.revise; subject, key, run and matter are that one's), null for a decision on a matter put to it.
// subject write: a line chat's tracker write a [[factory.writes]] rule applied (by rule <n>, outcome applied), on the item
// whose chat wrote; matter what it did.
// A fast decision (by decide:<model>): one question's answer (verdict) and p; matter the state it was asked on, watchUsd
// its dollars; outcome applied (in effect), shadow (not admitted, or advice on the human's own enqueue: journaled only)
// or unsure (gone on to the product or human).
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
  outcome:
    | 'asked'
    | 'watching'
    | 'applied'
    | 'blocked'
    | 'unsure'
    | 'confirm'
    | 'confirmed'
    | 'rejected'
    | 'escalated'
    | 'void'
    | 'shadow'
  pending: boolean
  watchUsd: number
  ts: number
  updatedAt: number
  revises: number | null
  question?: DecideQuestion
  p?: number
}
// One run of the watch over the recorded set (factory.watch_eval): the product's decisions the human answered
// (confirmed, rejected, or blocked or doubted and then decided by the human), the latest 50, each asked as it was live
// with the journal as it stood then; agree: those where the watch was sure of the human's answer (four sure oks for an ok, a
// sure no for a no; a failure or a doubt agrees with nothing). weekly: hostd's own
// run, once a week for an admitted model (a fall below the bar takes its admission).
// question: a decide model's run on that question (factory.decide_eval): its fast decisions the human then answered
// in kind (the gate's go a yes to all, a clarify whose note starts with J1–J5 or a question's name that one's no; a
// dispute's keep or drop), each asked again on its state; agree: a sure answer the human's.
export interface FactoryWatchEval {
  model: string
  n: number
  agree: number
  at: number
  weekly: boolean
  question?: DecideQuestion
}
// A project's watch admission (factory.list), while it has watch.model: eval its latest; lost: a weekly run took it.
export interface FactoryAdmission {
  model: string
  eval: FactoryWatchEval | null
  admitted: boolean
  lost: boolean
}
// The watch's numbers: silentMin, turnMin, repeats, the watchdog's thresholds (minutes and calls; past one an item gets
// a note); pass: the probability an answer needs (all "ok": in effect; any "no": blocked, to the human); blocks: blocked
// decisions in a row that pause the project's autopass (factory.resume); votes: as FACTORY_DECIDE's; admit, admitN: the
// watch decides alone only once admitted (FactoryAdmission), as FACTORY_DECIDE's, by factory.watch_eval.
export const FACTORY_WATCH = {
  silentMin: 15,
  turnMin: 60,
  repeats: 5,
  pass: 0.9,
  blocks: 3,
  votes: 5,
  admit: 0.9,
  admitN: 10,
}
export const FACTORY_REVISE = { maxItems: 2, maxUsd: 5 }
