import type { AdapterEvent, AgentEvent, AgentKind } from '../protocol.ts'

// What an imported chat keeps: the newest this many events, from a turn's start. ponytail: a count, not bytes (each
// event is capped as it is stored, as live ones are, which no count bounds).
export const IMPORT_EVENTS = 5000

export type Step =
  | Extract<AgentEvent, { type: 'user' | 'assistant_text' | 'thinking' | 'tool_call' | 'tool_result' | 'todos' }>
  | { type: 'model'; model: string }
export const isStep = (e: AdapterEvent): e is Extract<AdapterEvent, Step> =>
  ['assistant_text', 'thinking', 'tool_call', 'tool_result', 'todos'].includes(e.type)
export type Found = { cwd: string; title?: string; steps: () => Promise<Step[]>; close?: () => void }
type Opts = { binary?: string; env?: Record<string, string> }

// An agent's own stored sessions, as its adapter module exports them (importer). session null: its conversations
// cannot be read; no list: it has none to list; rename null: there is no way to name one.
export interface AgentImport {
  session: ((id: string, o: Opts) => Promise<Found | null>) | null
  list?: (dir: string, o: Opts, limit: number) => Promise<{ id: string; title: string; at: number }[]>
  rename: ((id: string, title: string, o: Opts) => Promise<unknown>) | null
}
// Loaded lazily, as adapters/index.ts's: hostd only pulls in the SDK of the agent it imports from.
export const importers: Record<AgentKind, () => Promise<AgentImport>> = {
  claude: async () => (await import('./claude.ts')).importer,
  codex: async () => (await import('./codex.ts')).importer,
  opencode: async () => (await import('./opencode.ts')).importer,
  antigravity: async () => (await import('./antigravity.ts')).importer,
}

// The agent's own session through its own API: its cwd, its name for it, and (history) its conversation as a chat's
// events, laid out as a send's: each user message, then a turn that ends before the next one. null: the agent has no
// such session; an unreadable history is an Error in events. o: the agent's binary and env from the host layers.
export async function agentSession(agent: AgentKind, id: string, o: Opts, history = true) {
  const read = (await importers[agent]()).session
  if (!read) throw new Error(`${agent} conversations cannot be read`)
  const found = await read(id, o)
  if (!found) return null
  try {
    const steps = history ? await found.steps().catch((e: Error) => e) : []
    const events =
      steps instanceof Error
        ? steps
        : steps.length || !history
          ? layout(steps)
          : new Error('no message in it could be read')
    return { cwd: found.cwd, title: found.title, events }
  } finally {
    found.close?.()
  }
}

// The agent's stored sessions whose cwd is dir, newest first (at: ms); one without a list has none.
export async function agentSessions(agent: AgentKind, dir: string, o: Opts, limit = 100) {
  return (await (await importers[agent]()).list?.(dir, o, limit)) ?? []
}

// Names the agent's stored session as agentSession reads it; one without a rename stays as it is.
export async function renameAgentSession(agent: AgentKind, id: string, title: string, o: Opts) {
  await (await importers[agent]()).rename?.(id, title, o)
}

export function layout(steps: Step[]): AgentEvent[] {
  const out: AgentEvent[] = []
  let turn = 0,
    open = false,
    model: string | undefined
  const close = () => open && out.push({ type: 'turn_end', turn, ...(model && { model }) })
  for (const s of steps) {
    if (s.type === 'model') {
      model = s.model
      continue
    }
    if (s.type === 'user') (close(), (open = false), out.push(s))
    if (!open) (out.push({ type: 'turn_start', turn: ++turn }), (open = true))
    if (s.type !== 'user') out.push(s)
  }
  close()
  const kept = out.slice(-IMPORT_EVENTS)
  const at = kept.findIndex((e) => e.type === 'turn_start')
  const from = at > 0 && kept[at - 1]!.type === 'user' ? at - 1 : Math.max(at, 0)
  const first = at < 0 ? 0 : (kept[at] as { turn: number }).turn - 1
  // The latest task list, if cut off, leads what is kept: the chat's list stays the agent's.
  const list = out.findLast((e) => e.type === 'todos' || e.type === 'cleared'),
    rest = kept.slice(from)
  const lead = list?.type === 'todos' && !rest.includes(list) ? [list] : []
  // Renumbered from 1: the next live turn is the count of turn_starts plus one.
  return [
    ...lead,
    ...rest.map((e) => (e.type === 'turn_start' || e.type === 'turn_end' ? { ...e, turn: e.turn - first } : e)),
  ]
}
