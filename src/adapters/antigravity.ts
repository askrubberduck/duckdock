import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { agyArtifactInput, agyResult, type AgyCreditsResult, type AgyUsageResult } from '../external-acp-schema.ts'
import type {
  AdapterFactory,
  AgentModule,
  AgentUsage,
  ListModels,
  ListUsage,
  ModelInfo,
  UsageWindow,
  AgentImport,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import {
  acpAdapter,
  mapAcpUpdate,
  outputOf,
  type AcpModel,
  type AcpModelIds,
  type AcpPlanNotes,
  type AcpState,
  type AcpToolCall,
} from './acp.ts'
import { limitReset } from './usage-limit.ts'

// Google Antigravity's CLI (agy) over ACP (`agy acp`, adapters/acp.ts): its tool names, plan artifacts, quota text,
// usage and the project prompt in session/new's and session/resume's _meta.

// agy names an MCP tool mcp_<server>_<tool>; ours go out as claude's mcp__<server>__<tool>, the name the clients and
// hostd read. The longest server that fits wins: a project server duckdock_ticket's get is never duckdock's
// ticket_get (asked unasked). Another server's (agy's own settings) keeps agy's name: its split is not known.
const toolName = (n: string, st: AcpState) => {
  const s = st.servers
    .filter((x) => n.startsWith(`mcp_${x}_`))
    .reduce<string | undefined>((a, x) => (a && a.length >= x.length ? a : x), undefined)
  return s ? `mcp__${s}__${n.slice(s.length + 5)}` : n
}
const nameOf = (c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState) => toolName(c.name ?? c.title ?? 'tool', st)

// One session/update's params as events (acp.ts mapAcpUpdate) with agy's tool names.
export const mapAgyUpdate = (params: unknown, st: AcpState, onDone?: (u: AcpToolCall) => void) =>
  mapAcpUpdate(params, st, 'agy', (c) => nameOf(c, st), onDone)

// Plan artifacts written with RequestFeedback: true in the current plan mode; proposal holds the latest for this turn.
function planNotes(): AcpPlanNotes {
  const paths = new Set<string>()
  const notes: AcpPlanNotes = {
    proposal: undefined,
    note(u) {
      const input = agyArtifactInput.safeParse(u.rawInput).data
      const diff = u.content?.find((x) => x.type === 'diff')
      const path = input?.Path ?? diff?.path
      const fb = input?.ArtifactMetadata?.RequestFeedback
      if (fb === true && path) paths.add(path)
      else if (fb === false && path) paths.delete(path)
      if (fb === true || (fb == null && !!path && paths.has(path))) {
        const text = diff?.newText ?? input?.Content ?? ''
        if (text.trim()) notes.proposal = { id: `plan:${u.toolCallId}`, text }
      }
    },
    reset() {
      paths.clear()
      notes.proposal = undefined
    },
  }
  return notes
}

// agy lists a model once for each thinking level, the level in its id and name: gemini-4-neon-high "Gemini 4 Neon
// (High)". One model takes their place, its levels as its efforts; agyModel gives agy the full id back. An id without a
// level (gemini-pro-orchestrator) stays as it is.
const LEVELS = ['low', 'medium', 'high', 'xhigh']
const LEVEL = new RegExp(`^(.+)-(${LEVELS.join('|')})$`)
const LEVEL_NAME = new RegExp(`^(.+) \\((?:${LEVELS.join('|')})\\)$`, 'i')
const split = (id: string) => {
  const m = LEVEL.exec(id)
  return m ? { model: m[1]!, effort: m[2] } : { model: id }
}
// The default level: medium (the human's decision); a model without it runs the middle of its levels, from the lowest up
// (the lower of two).
const middle = (levels: string[]) => {
  const up = LEVELS.filter((l) => levels.includes(l))
  return up.includes('medium') ? 'medium' : up[Math.floor((up.length - 1) / 2)]!
}
// Gemini Neon → Neon, Gemini 4 Argon → Argon 4. Orchestrator and Claude names stay.
const geminiName = (name: string) => {
  const m = /^Gemini (?:(\d+(?:\.\d+)*) )?(.+)$/.exec(name)
  return m ? (m[1] ? `${m[2]} ${m[1]}` : m[2]!) : name
}
const fold = (listed: { id: string; name?: string | null }[]): ModelInfo[] => {
  const models: ModelInfo[] = []
  for (const { id, name } of listed) {
    const s = split(id),
      n = LEVEL_NAME.exec(name ?? '')
    if (!s.effort || !n) {
      models.push({ id, name: geminiName(name || id), efforts: [] })
      continue
    }
    let m = models.find((x) => x.id === s.model)
    if (!m) models.push((m = { id: s.model, name: geminiName(n[1]!), efforts: [] }))
    m.efforts.push(s.effort)
  }
  for (const m of models) if (m.efforts.length) m.defaultEffort = middle(m.efforts)
  return models
}
// The folded models' levels, from the models session/new or session/resume lists.
const levelsOf = (listed: AcpModel[]) =>
  new Map(
    fold(listed.map((m) => ({ id: m.modelId, name: m.name })))
      .filter((m) => m.efforts.length)
      .map((m) => [m.id, m.efforts]),
  )
// duckdock's model and effort as agy's id, and back. A folded model runs `${model}-${effort}`, its default level when
// the effort is none of its levels. Any other id goes as it is: a model agy did not list, and a full id with no effort
// of its own (a chat, slot or setting from before 0.10.0, when each level was its own model).
const agyModel: AcpModelIds = {
  id(model, effort, listed) {
    if (!listed.length) return undefined // a session that lists no models: agy keeps its model, not a bare id it refuses
    const levels = levelsOf(listed).get(model)
    if (!levels) {
      const s = split(model),
        own = s.effort && levelsOf(listed).get(s.model)
      return own && effort && own.includes(effort) ? `${s.model}-${effort}` : model
    }
    return `${model}-${effort && levels.includes(effort) ? effort : middle(levels)}`
  },
  of(id, listed) {
    const s = split(id)
    return s.effort && levelsOf(listed).has(s.model) ? s.model : id
  },
}

// `agy models`: "id\tName" lines (after a "Fetching…" line on stderr).
const agyModels = (out: string): ModelInfo[] =>
  fold(
    out.split('\n').flatMap((l) => {
      const [id, name] = l.split('\t').map((x) => x.trim())
      return id && name ? [{ id, name }] : []
    }),
  )

export const listModels: ListModels = async (o) => {
  const [out, err, code] = await outputOf([o.binary ?? 'agy', 'models'], o)
  if (code !== 0) throw new Error(err.trim().split('\n').at(-1) || `agy models exited with ${code}`)
  return { models: agyModels(out) }
}

const agyWindow = (w: string | null | undefined, fallback: string) =>
  w === '5h' ? '5h' : w === 'weekly' ? 'week' : w || fallback
const windowRank = (w: string) => (w === '5h' ? 0 : w === 'week' ? 1 : 2)
const shortGroup = (name: string) => name.replace(/\s+models$/i, '').trim()
// agy's own models: their group is the plan's main limit, first and with bare labels ("5h", not "5h:Gemini").
const isMain = (name: string) => /^gemini\b/i.test(name)

// `agy -p /usage --output-format json` and `/credits` as AgentUsage. Remaining fractions invert to used percent;
// epoch 0 (untouched bucket's 1970-01-01T00:00:00Z) carries no reset time.
export function agyUsage(u: AgyUsageResult, c: AgyCreditsResult | null = null): Omit<AgentUsage, 'fetchedAt'> {
  const groups = (u.command?.data?.groups ?? [])
    .filter((g) => g.buckets.some((b) => !b.disabled))
    .sort((a, b) => Number(isMain(b.name)) - Number(isMain(a.name)))
  const scoped = groups.length > 1
  const windows: UsageWindow[] = groups.flatMap((g) => {
    const scope = scoped && !isMain(g.name) ? shortGroup(g.name) : ''
    return g.buckets
      .filter((b) => !b.disabled)
      .map((b) => {
        const base = agyWindow(b.window, b.id || b.name || 'limit')
        const usedPercent =
          b.remaining_fraction == null ? null : Math.round(Math.min(1, Math.max(0, 1 - b.remaining_fraction)) * 100)
        const at = b.reset_time ? Date.parse(b.reset_time) : NaN
        return {
          rank: windowRank(base),
          win: {
            label: scope ? `${base}:${scope}` : base,
            usedPercent,
            resetsAt: at > 0 ? at : null,
            ...(usedPercent !== null && usedPercent >= 100 && { status: 'rejected' as const }),
          },
        }
      })
      .sort((a, b) => a.rank - b.rank)
      .map((x) => x.win)
  })
  const bal = c?.command?.data?.remaining_credits
  return {
    account: { kind: 'subscription' },
    windows,
    ...(typeof bal === 'number' && { credits: { balance: String(bal), source: 'antigravity' as const } }),
  }
}

async function agyPrint(o: Parameters<ListUsage>[0], cmd: string) {
  const [out, err, code] = await outputOf([o.binary ?? 'agy', '-p', cmd, '--output-format', 'json'], o)
  if (code !== 0)
    throw new Error(err.trim().split('\n').at(-1) || out.trim().split('\n').at(-1) || `agy ${cmd} exited with ${code}`)
  return JSON.parse(out) as unknown
}

export const listUsage: ListUsage = async (o) => {
  if ({ ...process.env, ...o.env }.GEMINI_API_KEY) return { account: { kind: 'apiKey' }, windows: [] }
  const [usageRaw, creditsRaw] = await Promise.all([agyPrint(o, '/usage'), agyPrint(o, '/credits').catch(() => null)])
  const u = parse(agyResult.usage, usageRaw, 'agy /usage')
  let c: AgyCreditsResult | null = null
  if (creditsRaw !== null) {
    try {
      c = parse(agyResult.credits, creditsRaw, 'agy /credits')
    } catch {}
  }
  return agyUsage(u, c)
}

// A limit with no reset of its own: the reset of the model's group in agy's /usage; null: unknown (a key's, another
// model's).
async function agyLimitReset(o: Parameters<AdapterFactory>[0], model: string | undefined) {
  if ({ ...process.env, ...o.env }.GEMINI_API_KEY) return null
  const group = model?.startsWith('gemini-') ? 'gemini' : /^(?:claude|gpt)-/.test(model ?? '') ? 'claude and gpt' : null
  if (!group) return null
  const raw = await agyPrint({ ...o, signal: AbortSignal.timeout(5000) }, '/usage')
  const usage = parse(agyResult.usage, raw, 'agy /usage')
  const groups = usage.command?.data?.groups?.filter((g) => shortGroup(g.name).toLowerCase() === group)
  return limitReset(agyUsage({ command: { data: { groups } } }).windows)
}

// agy runs a repo's own commands at the first prompt, without a question: the hooks, MCP servers and plugins of these
// folders, in cwd and in each folder above it up to the repository's root (agy 1.6.4). `agy acp` has no switch for it.
// In a project that the human does not trust, that is the repo's command run as the human: no start there.
const AGY_DIRS = ['.agents', '.agent', '_agents', '_agent']
// A folder outside a repository: agy's docs name no end of the walk, so it goes up to the home folder. The home
// folder's own one is the human's, unless the chat runs there.
function agyRuns(cwd: string, home: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (dir === home && dir !== cwd) return
    const own = AGY_DIRS.find((x) => existsSync(join(dir, x)))
    if (own) return join(dir, own)
    if (existsSync(join(dir, '.git')) || dir === dirname(dir)) return
  }
}

export const antigravity: AdapterFactory = async (opts) => {
  const runs = opts.trusted ? undefined : agyRuns(opts.cwd, opts.env?.HOME ?? homedir())
  if (runs)
    throw new Error(
      `antigravity runs the hooks and MCP servers of ${runs} without a question. Trust the project to start this chat.`,
    )
  return acpAdapter(opts, {
    name: 'antigravity',
    label: 'agy',
    argv: (o) => [o.binary ?? 'agy', 'acp'],
    meta: (o) => (o.instructions ? { antigravity: { systemPrompt: { append: o.instructions } } } : undefined),
    toolName: nameOf,
    model: agyModel, // the effort is part of the model's id
    modes: { plan: 'plan', work: 'default' },
    planNotes,
    // agy ends a turn out of quota with its own text block: "⚠ Individual quota reached. … Resets in 18m4s."
    quota: /^\s*⚠\s*(.*\bquota reached\b[^]*?)\s*$/i,
    // agy loses a model's internal key and fails every later prompt: "⚠ failed to construct executor: unknown model key …"
    broken: /^\s*⚠\s*(failed to construct executor: unknown model key [^\n]*?)\s*$/i,
    limitReset: agyLimitReset,
  })
}

// agy's ACP lists and loads sessions, but duckdock imports none from it yet (import.ts): none to read, list or name.
const importer: AgentImport = { session: null, rename: null }

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: antigravity,
  listModels,
  listCommands: async () => [],
  usage: listUsage,
  importer,
}
