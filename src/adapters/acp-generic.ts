// An agent over ACP that duckdock knows only by its command (acp.ts does the work).
import { SignInError, type AdapterFactory, type AdapterStart, type AgentModule, type ListModels } from '../protocol.ts'
import {
  acpResult,
  type AcpConfigOption,
  type AcpInitialize,
  type AcpModel,
  type AcpSession,
} from '../schema/external/acp.ts'
import { isObj, isStr, parse } from '../schema/settings.ts'
import { acpAdapter, isPlanMode, type AcpCalls, type AcpFacts, type AcpTool, type AcpToolCall } from './acp.ts'
import { RpcReplyError } from './rpc.ts'

// Any agent over ACP, by the command its host's settings name (HostSettings.agents "acp:<id>"). duckdock knows nothing of
// it beforehand: its modes, its models and how it takes a session back come from its own answers.

type Call = Omit<AcpToolCall, 'sessionUpdate'>
const PROTOCOL = 1
const AUTH_REQUIRED = -32000

// The mode in which an agent asks before it acts, by ACP's own ids. No other will do: "ask" is a read-only mode of Cursor.
const isAskingMode = (id: string) => /(^|#)(default|agent)$/.test(id)

const valuesOf = (o: AcpConfigOption) =>
  (o.options ?? []).flatMap((x) => ('value' in x ? [x] : x.options)).map((x) => ({ id: x.value, name: x.name }))
const nowOf = (o: AcpConfigOption) => (isStr(o.currentValue) ? o.currentValue : undefined)

// The session's config options first, as ACP has them now; else its older modes and models.
function factsOf(r: Pick<AcpSession, 'modes' | 'models' | 'configOptions'>): AcpFacts {
  const option = (category: string) => r.configOptions?.find((o) => o.category === category),
    mode = option('mode'),
    model = option('model')
  const ids = mode ? valuesOf(mode).map((v) => v.id) : (r.modes?.availableModes.map((m) => m.id) ?? []),
    now = mode ? nowOf(mode) : (r.modes?.currentModeId ?? undefined)
  const listed: AcpModel[] = model
    ? valuesOf(model).map((v) => ({ modelId: v.id, name: v.name }))
    : (r.models?.availableModels ?? [])
  return {
    modes: {
      plan: ids.find(isPlanMode),
      // without an asking mode it stays in the one it starts in
      work: ids.find(isAskingMode) ?? (now !== undefined && !isPlanMode(now) ? now : undefined),
      now,
      option: mode?.id,
    },
    models: { listed, now: model ? nowOf(model) : (r.models?.currentModelId ?? undefined), option: model?.id },
  }
}

// A call as hostd reads it, by ACP's kind: its title is free text, and a name taken from it could pass a rule of the
// human's or for duckdock's own tools. An edit has the shape of one file's only where all that the call says of its files
// agrees; else the human reads the whole of it.
function toolOf(c: Call): AcpTool {
  const raw = isObj(c.rawInput) && Object.keys(c.rawInput).length ? (c.rawInput as Record<string, unknown>) : undefined,
    diffs = (c.content ?? []).filter((x) => x.type === 'diff'),
    paths = [...new Set([...(c.locations ?? []).map((l) => l.path), ...diffs.flatMap((d) => d.path ?? [])])],
    said = [raw?.file_path, raw?.filePath, raw?.path, raw?.fileName].filter(isStr)
  for (const f of said) if (!paths.some((p) => p === f || p.endsWith(`/${f.replace(/^\.\//, '')}`))) paths.push(f)
  const file = paths.length === 1 ? paths[0] : undefined,
    changes = diffs.map((d) => ({ old_string: d.oldText ?? '', new_string: d.newText ?? '' }))
  const whole = { title: c.title ?? '', ...(paths.length && { paths }), ...(raw && { input: raw }) }
  switch (c.kind) {
    case 'edit': {
      if (!file) return { name: 'Edit', input: { ...whole, ...(diffs.length && { diffs }) } }
      if (changes.length > 1) return { name: 'MultiEdit', input: { file_path: file, edits: changes } }
      const text = changes[0] ? !changes[0].old_string && changes[0].new_string : raw?.content
      if (isStr(text)) return { name: 'Write', input: { file_path: file, content: text } }
      return { name: 'Edit', input: { file_path: file, ...(changes[0] ?? whole) } }
    }
    case 'read':
      return { name: 'Read', input: file ? { file_path: file } : whole }
    case 'search':
      return { name: 'Grep', input: whole }
    case 'fetch':
      return { name: 'WebFetch', input: whole }
    case 'execute':
      if (isStr(raw?.command)) return { name: 'Bash', input: { command: raw.command } }
  }
  return { name: 'Tool', input: whole }
}

// A call that has not begun says its input as text (Kimi Code), JSON as its rawInput later is.
const inputIn = (text: string | undefined): unknown => {
  if (!text?.startsWith('{')) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
// Some agents start a call before its input is there (Qwen Code: an empty rawInput), or say it in the content (Kimi Code).
// Their asks and later updates leave out what they said before (Kimi Code's kind, Copilot's diff), or say more.
function lateCalls(): AcpCalls {
  // text: the call's input as text, never its output; held: its first update waits for its input
  const calls = new Map<string, Call & { text?: string; held?: boolean }>()
  const textOf = (c: Call) => c.content?.flatMap((x) => x.content?.text ?? []).join('\n')
  const diffsOf = (c: Call | undefined) => c?.content?.filter((x) => x.type === 'diff') ?? []
  const filled = (v: unknown) => (isObj(v) ? Object.keys(v).length > 0 : v != null)
  const known = <C extends Call>(c: C): C => {
    const was = calls.get(c.toolCallId)
    if (!was) return { ...c }
    return {
      ...c,
      kind: c.kind ?? was.kind,
      title: c.title ?? was.title,
      rawInput: filled(c.rawInput) ? c.rawInput : was.rawInput,
      locations: c.locations?.length ? c.locations : was.locations,
    }
  }
  const keep = (c: Call, o: { text?: string; held?: boolean }) => {
    const { kind, title, rawInput, locations, toolCallId } = c,
      now = diffsOf(c),
      content = now.length ? now : diffsOf(calls.get(toolCallId))
    calls.set(toolCallId, { toolCallId, kind, title, rawInput, locations, content, ...o })
  }
  return {
    ask(a) {
      const was = calls.get(a.toolCallId),
        c = known(a)
      if (!diffsOf(c).length) c.content = diffsOf(was)
      keep(c, { text: was?.text, held: was?.held })
      return c
    },
    update(u) {
      const was = calls.get(u.toolCallId),
        c = known(u)
      if (u.status === 'completed' || u.status === 'failed') {
        calls.delete(u.toolCallId)
        return c
      }
      const said = textOf(u),
        early = u.status === 'pending' && !filled(c.rawInput) ? inputIn(said) : undefined,
        text = early === undefined ? was?.text : said
      if (early !== undefined) c.rawInput = early
      const bare = !filled(c.rawInput) && !c.locations?.length && !diffsOf(c).length
      const held = (!was || !!was.held) && bare && u.status === 'pending' && isObj(u.rawInput)
      keep(c, { text, held })
      if (held) return undefined
      return text !== undefined && text === said ? { ...c, content: null } : c
    },
  }
}

// Beside the human's first message: ACP has no field for a client's instructions. An agent may name the session by it all.
const PREFACE = 'Instructions of duckdock for this chat, not a part of the message above:'
const PREFACED = /\s*Instructions of duckdock.*$/s

const hooksOf = (own: NonNullable<AdapterStart['own']>, seen?: (f: AcpFacts) => void) => {
  let init: AcpInitialize | undefined
  const { name, command } = own
  return {
    name,
    label: name,
    argv: () => command,
    meta: () => undefined,
    toolName: toolOf,
    calls: lateCalls(),
    // a session that lists no models runs its own, whatever the chat picked
    model: {
      id: (model: string, _: string | undefined, listed: AcpModel[]) => (listed.length ? model : undefined),
      of: (id: string) => id,
    },
    initialized(r: unknown) {
      init = parse(acpResult.initialize, r, `${name} initialize`)
      if (init.protocolVersion !== PROTOCOL)
        throw new Error(`${name} speaks ACP version ${init.protocolVersion}, duckdock speaks version ${PROTOCOL}`)
    },
    facts(r: Parameters<typeof factsOf>[0]) {
      const f = factsOf(r)
      seen?.(f)
      return f
    },
    resume() {
      const can = init?.agentCapabilities
      return can?.sessionCapabilities?.resume
        ? ('session/resume' as const)
        : can?.loadSession
          ? ('session/load' as const)
          : undefined
    },
    signIn(e: Error) {
      if (!(e instanceof RpcReplyError) || e.code !== AUTH_REQUIRED) return undefined
      const how = init?.authMethods?.map((m) => m._meta?.['terminal-auth']).find(Boolean)
      const login = how ? [how.command, ...(how.args ?? [])] : command.slice(0, 1)
      return new SignInError(
        `${name} needs a sign-in. Run \`${login.join(' ')}\` in a terminal of this host, sign in, then send again. (${e.message})`,
        login,
      )
    },
    preface: (o: AdapterStart) => o.instructions && `${PREFACE}\n\n${o.instructions}`,
    title: (t: string) => t.replace(PREFACED, ''),
    // a prompt's usage is a turn's for one agent and the session's for another: not counted
    usage: () => ({ usage: [] }),
    limitReset: async () => null,
  }
}

const start: AdapterFactory = async (o) => {
  if (!o.own) throw new Error('no command for this agent')
  // It may run the repository's own hooks and MCP servers without a question, and where they are is not known.
  if (!o.trusted)
    throw new Error(
      `${o.own.name} may run the project's own hooks without a question. Trust the project to start this chat.`,
    )
  return acpAdapter(o, hooksOf(o.own))
}

// A session of its own, closed once it said its models: no prompt goes, so no model runs.
const listModels: ListModels = async (o) => {
  if (!o.own) throw new Error('no command for this agent')
  let facts: AcpFacts | undefined
  const a = await acpAdapter(
    { cwd: o.cwd, env: o.env, permission: 'ask', emit() {}, beforeTool: async () => {} },
    hooksOf(o.own, (f) => (facts = f)),
  )
  const stop = () => void a.stop()
  o.signal?.addEventListener('abort', stop)
  try {
    await a.commands!()
  } finally {
    o.signal?.removeEventListener('abort', stop)
    await a.stop()
  }
  const { listed = [], now } = facts?.models ?? {}
  return {
    models: listed.map((m) => ({
      id: m.modelId,
      name: m.name || m.modelId,
      efforts: [],
      ...(m.modelId === now && { isDefault: true }),
    })),
  }
}

// This agent for hostd (adapters/index.ts moduleOf).
export const module: AgentModule = {
  start,
  listModels,
  listCommands: async () => [], // it says them only in a chat (Adapter.commands)
  usage: async () => ({ windows: [] }),
  importer: { session: null, rename: null },
}
