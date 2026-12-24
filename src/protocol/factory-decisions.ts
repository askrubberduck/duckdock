// The factory's decisions: the decision providers and the journal. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../params-schema.ts'
import type { DecisionSettings, GateConfig, HostSettings } from '../settings-schema.ts'

// A gate's model (GateConfig): claude (one SDK turn, tools [], a call per question, its effort and fast) |
// a decision provider by name (providerOf: its protocol's API, all the questions in one call; its model over the
// provider's; its key a host secret; each call a usage row, agent typesafe). Never codex: codex exec runs
// an agent with shell and file tools, a read-only sandbox only limits what they write; a decision must have none.
// A gate's model as one word (claude:<model>, <provider>, <provider>:<model>).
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
// What a decision is on: a proposal at the gate, a builder's dispute or question, a project's step that asks.
type FactorySubject = 'gate' | 'dispute' | 'question' | 'step'
// What the human gives the gate.
export const GATE_VERDICTS = ['go', 'clarify', 'defer', 'kill', 'research'] as const
export type GateVerdict = (typeof GATE_VERDICTS)[number]
// One decision, journaled (factory.decisions). key, run: the item it is on; matter: what it was on (the proposal, the
// criterion and why, the question: agents' text, untrusted); verdict, reason, text (a question's answer, a step's
// outcome); by: human, rule <n>, or before 0.14.0 decide:<model> (outcome applied, shadow or unsure), before 0.12.0 opinion:<model> and the product (product:<role>), whose
// rows alone have a watch (the watch's answer on it) and the outcomes blocked, unsure (the watch's), confirm, confirmed,
// rejected, escalated (the human's) and void; revises: the one that it changed. watchUsd: its model's dollars.
// subject write: a line chat's tracker write a [[factory.writes]] rule applied (by rule <n>, outcome applied), on the item
// whose chat wrote; matter what it did.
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
  revises?: number
}
// The watchdog's thresholds (minutes and calls; past one an item gets a note).
export const FACTORY_WATCH = {
  silentMin: 15,
  turnMin: 60,
  repeats: 5,
}
