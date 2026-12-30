// The chats that a chat starts: the bounds of its starts, the task matrix that picks a model for a task (a subchat's, the
// factory's builder's and reviewer's), and what hostd keeps of a subchat. Free of zod and node imports: the app bundles it.
import { AGENT_TRAITS, traitsOf } from '../agents.ts'
import type { AgentConfig, SpawnSettings, TaskRow } from '../schema/settings.ts'
import type { AgentId, AgentKind } from './base.ts'

// session.start's cap: chats one caller started that are still there.
export const MAX_STARTS = 5
// The bounds of a chat's starts (SpawnSettings), its project's layers folded: each of agents' lists must allow the pick.
export interface SpawnBounds {
  mode: 'off' | 'ask' | 'on'
  agents: AgentConfig[][]
  write: boolean
  max: number
  maxUsd?: number
  // the agent's own subagents: checked against these bounds too ('agent'), and routed by the task
  // matrix ('duckdock')
  native: 'as-is' | 'agent' | 'duckdock'
}
const SPAWN_MODES = ['off', 'ask', 'on'] as const
// own: the human's layers, the lowest first. file: the repo's own, a trust boundary: it only narrows them. Its native
// turns the check on (agent), or routing off (agent over the human's duckdock), never routing on: a classifier call
// is the human's dollars.
export function spawnBounds(own: (SpawnSettings | undefined)[], file?: SpawnSettings): SpawnBounds {
  const o: SpawnSettings = Object.assign({}, ...own)
  const usd = [o.maxUsd, file?.maxUsd].filter((x) => x !== undefined)
  return {
    mode: SPAWN_MODES[Math.min(...[o.mode ?? 'on', file?.mode ?? 'on'].map((m) => SPAWN_MODES.indexOf(m)))]!,
    agents: [o.agents, file?.agents].filter((x) => !!x?.length) as AgentConfig[][],
    write: !!o.write && file?.write !== false,
    max: Math.min(o.max ?? MAX_STARTS, file?.max ?? Infinity),
    ...(usd.length && { maxUsd: Math.min(...usd) }),
    native:
      o.native === 'duckdock' && file?.native !== 'agent'
        ? 'duckdock'
        : [o.native, file?.native].some((n) => n === 'agent' || n === 'duckdock')
          ? 'agent'
          : 'as-is',
  }
}
type ChatConfig = Omit<AgentConfig, 'agent'> & { agent: AgentId }
const allows = (e: AgentConfig, c: ChatConfig) =>
  e.agent === c.agent
  && (e.model === undefined || e.model === c.model)
  && (e.effort === undefined || e.effort === c.effort)
  && (e.fast || !c.fast)
// What a start asking for want runs: want itself, else want with what an allowed entry of its agent sets; null: outside
// the bounds.
export function spawnPick<C extends ChatConfig>(b: SpawnBounds, want: C): C | null {
  const fits = (c: C) => b.agents.every((l) => l.some((e) => allows(e, c)))
  const more = b.agents.flat().flatMap((e) => (e.agent === want.agent ? [{ ...e, ...want }] : []))
  return [want, ...more].find(fits) ?? null
}
// A subchat's start in the bounds, as a refusal and session_options say it.
export const spawnText = (b: SpawnBounds, on: readonly AgentKind[]) =>
  (b.agents.length
    ? b.agents[0]!.filter((e) => on.includes(e.agent) && spawnPick(b, e))
    : on.map((agent) => ({ agent }) as AgentConfig)
  )
    .map((e) => [e.agent, e.model, e.effort].filter(Boolean).join(' '))
    .join(', ')
// The matrix's own rows, no model in them: the layers' tasks (EffectiveSettings.tasks) go over them, key by key.
export const TASK_PRESETS: Record<string, TaskRow> = {
  search: { when: 'Find code, files or facts. The answer is a list or a short summary.', types: ['Explore'] },
  plan: { when: 'Design a change or weigh options before any code is written.', types: ['Plan'] },
  code: { when: 'Write or change code for a clear task.', write: true },
  routine: { when: 'Small mechanical work: renames, formatting, boilerplate, simple docs.', write: true },
  review: { when: 'Judge finished work against its task, with fresh eyes.', other: true },
  opinion: { when: 'A second opinion on a decision or a hard problem.', other: true },
}
export const taskRows = (own: Record<string, TaskRow> = {}): Record<string, TaskRow> =>
  Object.fromEntries(
    [...new Set([...Object.keys(TASK_PRESETS), ...Object.keys(own)])].map((k) => [
      k,
      { ...TASK_PRESETS[k], ...own[k] },
    ]),
  )
// Whether an agent's config runs Anthropic's models: claude, or a model that names them (an opencode anthropic/…, say).
export const anthropicRun = (agent: AgentId, model?: string) =>
  /claude|anthropic/i.test(model ?? '') || traitsOf(agent).anthropic
// What a task runs: its first model that is on, in the bounds, not out (not installed, signed out, out of usage) and, if it says so, of another family
// than the author's; else why there is none.
export function taskPick(
  row: TaskRow,
  x: {
    bounds: SpawnBounds
    on: readonly AgentKind[]
    out: ReadonlySet<AgentId>
    author: Pick<ChatConfig, 'agent' | 'model'>
  },
): { pick: AgentConfig } | { why: string } {
  const all: AgentConfig[] = row.models?.length ? row.models : x.on.map((agent) => ({ agent }))
  const on = all.filter((c) => x.on.includes(c.agent))
  if (!on.length) return { why: 'each of its agents is off' }
  const fit = on.flatMap((c) => spawnPick(x.bounds, c) ?? [])
  if (!fit.length) return { why: "none of its models is in the human's bounds" }
  const left = fit.filter((c) => !x.out.has(c.agent))
  if (!left.length) return { why: 'each of its agents is not installed, signed out or out of usage' }
  const anthropic = anthropicRun(x.author.agent, x.author.model)
  const pick = left.find(
    (c) =>
      !row.other
      // a default model of any provider: its family is not known
      || ((c.model || !AGENT_TRAITS[c.agent].providers) && anthropicRun(c.agent, c.model) !== anthropic),
  )
  return pick ? { pick } : { why: "none of its models is of another family than this chat's" }
}
// session.start's subchat of a chat (Session.child): it counts against the bounds, and its turns' ends return by themselves.
export interface Child {
  costUsd: number
  model?: string // as its last turn ran it, else as it was asked for
  from?: number // its last turn's start
  to?: number // and end, once it ended
  own?: true // the human wrote to it: its ends return no more by themselves
  history?: true // session.start history: its first message holds its parent's history
  as?: string // session.start as: it acts as this own agent of its parent's agent
  wait?: true // its parent's turn waits for it (session.wait); held in hostd's memory
}
