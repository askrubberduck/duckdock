// One `opencode serve` (v2) per session, bound to loopback with a random Basic-auth password; JSON under /api + SSE.
import os from 'node:os'
import { join } from 'node:path'

import { words } from '../lib/shell-words.ts'
import { newer } from '../lib/versions.ts'
import { agentHome, exitOf, quiet, runFile } from '../node/proc.ts'
import {
  isV1,
  BOX_TOOLS,
  MCP_UNASKED,
  NEEDS_V2,
  type Adapter,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
  type AgentAuth,
  type AgentOption,
  type AgentProvider,
  type AgentUsage,
  type ApprovalDecision,
  type ListCommands,
  type ListModels,
  type ListProviders,
  type ListUsage,
  type McpServer,
  type ModelInfo,
  type PermissionMode,
  type Question,
  type SlashCommand,
  type AgentMcp,
  type AgentModule,
  type AgentImport,
  type Found,
} from '../protocol.ts'
import {
  oc as OC,
  ocPeek,
  type OcAgent,
  type OcCommand,
  type OcEvent,
  type OcFormField,
  type OcIntegration,
  type OcMessage,
  type OcModelInfo,
  type OpenrouterKey,
} from '../schema/external/opencode.ts'
import { parse } from '../schema/settings.ts'
import { heavyEnv, readConfig, stdioOf } from './agent-mcp.ts'
import {
  COMPACTION_LOOP,
  eventOf,
  mapped,
  newState,
  ocModelId,
  opencodeSteps,
  ours,
  OWN_ARGS,
  sessionOf,
  spent,
} from './opencode-events.ts'
import { fieldContent, fieldQuestion, type Field } from './questions.ts'
import { SUGGEST, suggestionOf } from './suggest.ts'
import { limitOrError } from './usage-limit.ts'

// Session rules come after the agent's own (build's) and the last match wins, so each set starts with `*`.
// Subagents run under their own agent's rules, so ask denies them. readOnly: what ask would ask is denied.
interface OpencodeRule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}
// What of opencode's own runs no command on the host.
const OWN_ACTIONS = [
  ...['read', 'edit', 'glob', 'grep', 'external_directory', 'webfetch', 'websearch'],
  ...['skill', 'question', 'todowrite', 'doom_loop'],
]
// What reads files: in a sandbox duckdock bounds each such call (hostd's sandbox-files.ts), and the human is not asked.
const READS = ['read', 'glob', 'grep']
// noShell: the names of the MCP servers that the chat keeps (AdapterStart.noShell). The rest is denied, as it may run a
// command on the host: the shell, a sub-agent (its own agent's rules hold for it), other servers' and plugins' tools.
// An edit of a git folder is denied here by its path, by hostd where a link leads there.
// denies: a bypass chat asks too, for duckdock to answer by the human's deny rules (AdapterStart.denied).
export function opencodeRules(p: PermissionMode, readOnly = false, noShell?: string[], denies = false): OpencodeRule[] {
  const r = (action: string, effect: OpencodeRule['effect']): OpencodeRule => ({ action, resource: '*', effect })
  const all = p === 'bypass' && !readOnly,
    other = all && !denies ? 'allow' : readOnly ? 'deny' : 'ask'
  const base = noShell
    ? [
        r('*', 'deny'),
        ...[...OWN_ACTIONS, ...['duckdock', ...noShell].map((n) => `${n}_*`)].map((x) => r(x, other)),
        ...['.git', '.git/*', '*/.git', '*/.git/*'].map((resource) => ({ ...r('edit', 'deny'), resource })),
      ]
    : [r('*', other)]
  if (all) return base
  // read-only without a shell: hostd bounds these for such a chat
  const box = readOnly && noShell ? BOX_TOOLS : []
  // duckdock_<tool>: how opencode names the duckdock MCP server's tools as permission actions (every MCP call asks).
  // question: the question tool's own form is the ask.
  return [
    ...base,
    ...READS.map((x) => r(x, noShell ? 'ask' : 'allow')),
    ...(noShell ? [r('external_directory', 'ask')] : []), // a skill's folder; an edit has its own rule
    ...['skill', 'question', ...[...MCP_UNASKED, ...box].map((t) => `duckdock_${t}`)].map((x) => r(x, 'allow')),
    r('subagent', 'deny'),
  ]
}
// A form (form.created; its question tool's, 2.2.5) as questions, its hidden fields left out; `when` conditions are not
// followed (every field is asked). formAnswer: the answers as its reply's answer, by field key; unanswered left out.
const shown = (f: { fields: OcFormField[] }) => f.fields.filter((x) => !x.hidden)
const YES_NO: NonNullable<OcFormField['options']> = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]
const fieldsOf = (f: { fields: OcFormField[] }) =>
  shown(f).map((x): Field => {
    const options = x.type === 'boolean' ? YES_NO : (x.options ?? [])
    return {
      key: x.key,
      title: x.title,
      description: x.description,
      options,
      multi: x.type === 'multiselect',
      custom: !!x.custom || !options.length,
      value: (s) =>
        x.type === 'boolean'
          ? s === 'Yes'
          : x.type === 'number' || x.type === 'integer'
            ? Number(s)
            : (x.options?.find((o) => o.label === s)?.value ?? s),
    }
  })
// form: opencode does not tell its question tool's from a server's.
const formQuestions = (f: { fields: OcFormField[] }): Question[] =>
  fieldsOf(f).map((x) => ({ ...fieldQuestion(x), form: true }))
const formAnswer = (f: { fields: OcFormField[] }, answers: string[][]) => fieldContent(fieldsOf(f), answers)
// duckdock's MCP server as a config layer (OPENCODE_CONFIG_CONTENT, merged over the user's config files), added to
// one the env already has; one that is not a JSON object is left alone, without it.
// asks: opencode answers none by an "always" saved for the project, so hostd sees each edit, one through a link too.
export function opencodeEnv(
  env: Record<string, string> | undefined,
  mcp: AdapterStart['mcp'],
  servers: AdapterStart['servers'] = {},
  asks = false,
  off: AgentMcp[] = [],
) {
  if (!mcp && !off.length) return env
  let cfg
  try {
    cfg = parse(
      OC.config,
      JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT ?? '{}'),
      'OPENCODE_CONFIG_CONTENT',
    )
  } catch {
    return env
  }
  const local = (x: NonNullable<AdapterStart['mcp']>) => ({
    type: 'local',
    command: [x.command, ...x.args],
    environment: x.env,
  })
  // a relayed server's name never starts with duckdock (mcpName): no allow rule of duckdock's own tools matches it
  const ours = Object.fromEntries(Object.entries(servers).map(([n, x]) => [n, local(x)]))
  const noSaved = { effect: 'deny', action: 'experimental.permission.save', resource: '*' }
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...cfg,
      mcp: {
        ...cfg.mcp,
        // opencode turns one off only by its whole definition (checked live, 2.7)
        ...Object.fromEntries(
          off.map((x) => [x.name, { type: 'local', command: [x.command, ...(x.args ?? [])], enabled: false }]),
        ),
        ...ours,
        ...(mcp && { duckdock: local(mcp) }),
      },
      ...(asks && {
        experimental: { ...cfg.experimental, policies: [...(cfg.experimental?.policies ?? []), noSaved] },
      }),
    }),
  }
}
// A prompt's images: data URIs (opencode v2's prompt takes files by URI).
export const opencodeFiles = (images?: AdapterImage[]) =>
  (images ?? []).map((i) => ({
    uri: `data:${i.mime};base64,${i.data}`,
    name: i.path.slice(i.path.lastIndexOf('/') + 1),
  }))
// "always" is never sent: opencode v2 would save it for the project for good, also for the user's own sessions.
// duckdock grants it to this session only (until its agent stops) and answers "once".
export const replyOf = (d: ApprovalDecision) => (d === 'deny' || d === 'never' ? 'reject' : 'once')
// opencode's own wildcard (util/wildcard.ts): * any run, ? one character, a trailing " *" also matches nothing after.
export function wildcard(pattern: string, s: string) {
  let re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  if (re.endsWith(' .*')) re = re.slice(0, -3) + '( .*)?'
  return new RegExp(`^${re}$`, 's').test(s)
}
// The command words a shell ask's saved prefix pattern names ("git push *"): "Always…"'s first cut. An exact pattern
// or one with another wildcard proposes nothing.
export const shellPrefix = (save: string[] | null | undefined) => {
  const p = save?.[0]?.endsWith(' *') ? save[0].slice(0, -2) : ''
  const ws = p && !/[*?]/.test(p) ? words(p) : null
  return ws?.length ? ws : undefined
}
// An MCP server's state as /api/mcp names it: needs_auth and needs_client_registration wait for a sign-in.
export const opencodeMcp = (d: { name: string; status: { status: string; error?: string | null } }[]): McpServer[] =>
  d.map(({ name, status: { status, error } }) => {
    const state = status.startsWith('needs_')
      ? 'auth'
      : status === 'failed'
        ? 'failed'
        : status === 'pending'
          ? 'starting'
          : 'ok'
    return { name, state, ...(state === 'failed' && error && { error }) }
  })
// An ask that "always" (or "never", deny) already answered: every resource it asks for matches a saved pattern of the
// same action, of that kind.
interface Grant {
  action: string
  pattern: string
  deny?: true
}
export const granted = (grants: Grant[], q: { action: string; resources?: string[] | null }, deny = false) =>
  !!q.resources?.length
  && q.resources.every((r) => grants.some((g) => !g.deny === !deny && g.action === q.action && wildcard(g.pattern, r)))

// `opencode auth list --format json`: its integrations, each with its connections (a stored credential, an env key).
export function opencodeAuthOf(out: string): AgentAuth {
  let list
  try {
    list = parse(OC.auth, JSON.parse(out), 'opencode auth list')
  } catch {
    return { auth: 'unknown', detail: out.trim().split('\n')[0] || 'opencode auth list failed' }
  }
  const conns = list.flatMap((i) => (i.connections ?? []).map((c) => ({ ...c, of: i.name })))
  const envs = conns.filter((c) => c.type === 'env').length
  const info: [string, string][] = [
    ['credentials', String(conns.length - envs)],
    ['envKeys', String(envs)],
  ]
  if (!conns.length)
    return {
      auth: 'missing',
      detail: 'no providers: add one in Settings › Agents › opencode, or run `opencode auth login` on this host',
      info,
    }
  const providers = [...new Set(conns.map((c) => c.of))].join(', ')
  return { auth: 'ok', detail: providers, info: [...info, ['provider', providers]] }
}

// GET /api/model (enabled models; settings can carry a provider's key: only these fields are kept), its default, and
// provider names from GET /api/provider. Efforts are the model's variants.
export const opencodeLimits = (models: OcModelInfo[]): Record<string, number> =>
  Object.fromEntries(models.flatMap((m) => (m.limit?.context ? [[ocModelId(m), m.limit.context]] : [])))
export function opencodeModels(
  models: OcModelInfo[],
  def: { providerID: string; id: string } | null | undefined,
  providers: { id: string; name: string }[],
): ModelInfo[] {
  const names = new Map(providers.map((p) => [p.id, p.name]))
  return models
    .filter((m) => m.enabled !== false)
    .map((m) => ({
      id: ocModelId(m),
      name: m.name,
      provider: names.get(m.providerID) ?? m.providerID,
      efforts: (m.variants ?? []).map((v) => v.id),
      ...(def && def.providerID === m.providerID && def.id === m.id && { isDefault: true }),
    }))
}
// GET /api/agent: the primary agents a session can run as (subagents and hidden internal ones dropped). opencode lists
// its default one (config default_agent, else build) first.
class OpenCodeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

function opencodeAgentOptions(agents: OcAgent[]): AgentOption[] {
  const values = agents
    .filter((a) => a.mode !== 'subagent' && !a.hidden)
    .map((a) => ({ id: a.id, name: a.name ?? a.id, ...(a.description && { description: a.description }) }))
  return values.length ? [{ id: 'agent', name: 'Agent', values, default: values[0]!.id }] : []
}

// GET /api/command: its commands, skills and MCP prompts. Listed once the location has loaded (after a session).
const opencodeCommands = (cs: OcCommand[]): SlashCommand[] =>
  cs.map((c) => ({ name: c.name, description: c.description ?? '' }))
// A location lists nothing until it has loaded (then always its built-ins, init and review): asked again every
// stepMs for up to readyMs, then an error, never an empty answer to keep. Both the listing (agent.commands) and
// the chat's own (its slash menu and a slash command's dispatch) wait this way.
export const commandLimits = { readyMs: 5000, stepMs: 250 }
export const STILL_LOADING = 'opencode is still loading its commands; try again'
async function readyCommands(get: () => Promise<unknown>): Promise<SlashCommand[]> {
  for (const end = Date.now() + commandLimits.readyMs; ; await Bun.sleep(commandLimits.stepMs)) {
    const cs = opencodeCommands(parse(OC.commands, await get(), 'opencode commands').data)
    if (cs.length) return cs
    if (Date.now() >= end) throw new Error(STILL_LOADING)
  }
}

// A fresh serve lists no models at first, then the cloud's, then those of a local server (Ollama, LM Studio, vLLM), which
// it looks for in the background and never says when it is done. So the list is read until it stays the same for
// stillMs. None by readyMs is an answer: every provider may be off.
// ponytail: opencode asks a local server twice (/api/tags, /api/show), so one that takes over half of stillMs an answer
// can be missed; opencode itself waits 15 s for each.
export const modelLimits = { readyMs: 5000, stillMs: 750, stepMs: 150 }
async function settledModels(get: () => Promise<OcModelInfo[]>): Promise<OcModelInfo[]> {
  const end = Date.now() + modelLimits.readyMs
  for (let was = '', since = 0; ; await Bun.sleep(modelLimits.stepMs)) {
    const data = await get(),
      ids = data.map(ocModelId).sort().join('\n'),
      now = Date.now()
    if (ids !== was) ((was = ids), (since = now))
    if (now >= end || (ids && now - since >= modelLimits.stillMs)) return data
  }
}

// opencode has no account API. With an OpenRouter key in duckdock's env, the key's own credits are known;
// a key stored by `opencode auth login` is never read.
export function openrouterUsage(j: OpenrouterKey): Omit<AgentUsage, 'fetchedAt'> {
  const d = j.data
  return {
    windows: [],
    credits: {
      used: d.usage,
      limit: d.limit,
      ...(d.limit_remaining !== null && { balance: d.limit_remaining.toFixed(2) }),
      currency: 'USD',
      source: 'openrouter',
    },
  }
}
export const listUsage: ListUsage = async (o) => {
  const key = o.env?.OPENROUTER_API_KEY
  if (!key) return { windows: [], error: 'no usage API for opencode' }
  const r = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(o.signal ? [o.signal] : [])]),
  })
  if (!r.ok) throw new Error(`openrouter: ${r.status}`)
  return openrouterUsage(parse(OC.openrouter, await r.json(), 'openrouter key'))
}

async function listening(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const dec = new TextDecoder()
  let buf = ''
  const reader = stdout.getReader()
  const timer = setTimeout(() => reader.cancel(), 30000)
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error('opencode serve did not start')
      buf += dec.decode(value, { stream: true })
      const m = /listening on (http:\/\/\S+)/.exec(buf)
      if (m) return m[1]!
    }
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

// Serves starting at once can fail on opencode.db ("database is locked"); one serve per session makes that likely.
async function retryLocked<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (i === 3 || !/database is locked/i.test(String(e))) throw e
      await Bun.sleep(300 * i + Math.random() * 500)
    }
  }
}
export const opencode: AdapterFactory = (opts) => retryLocked(() => start(opts))

const splitModel = (m?: string) => {
  const x = m?.match(/^([^/]+)\/(.+)$/)
  if (m && !x) throw new Error(`opencode model must be provider/model, got ${m}`)
  return x ? { providerID: x[1]!, id: x[2]! } : undefined
}
const modelRef = (m: { providerID: string; id: string }, effort?: string) => ({
  ...m,
  ...(effort && { variant: effort }),
})

// The binary's version, when it says: a v1 one is refused before its serve starts. Async and capped: hostd's loop
// keeps running meanwhile.
async function versionOf(o: { binary?: string; env?: Record<string, string> }) {
  const r = await runFile([o.binary ?? 'opencode', '--version'], { env: o.env, timeoutMs: 10_000 }).catch(() => null)
  return r?.code === 0 ? r.stdout.trim() : '' // not found or silent: serve's own start says so
}

// `opencode serve` on loopback with a random password: a private server, not the user's background service. url is
// set once it listens. spawned: its own process group, recorded so a hostd crash does not leave it running (it reads
// no stdin to notice). untrusted: OPENCODE_DISABLE_PROJECT_CONFIG skips the repo's opencode.json(c), .opencode,
// .claude and .agents and its AGENTS.md (checked in 2.0.32's source and against a real serve); the user's own config
// still loads.
async function serve(o: {
  binary?: string
  cwd: string
  env?: Record<string, string>
  heavy?: AdapterStart['heavy']
  signal?: AbortSignal
  spawned?: (pid: number) => () => void
  untrusted?: boolean
  noShell?: boolean
}) {
  const version = await versionOf(o)
  if (isV1(version)) throw new Error(NEEDS_V2(version))
  // the first that knows opencodeEnv's policy; an older one skips it
  if (o.noShell && newer('2.4.4', version))
    throw new Error(`A chat in a sandbox needs opencode 2.4.4 or newer. This host has ${version}. Update opencode.`)
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex')
  const p = Bun.spawn([o.binary ?? 'opencode', 'serve', '--port', '0', '--hostname', '127.0.0.1'], {
    cwd: o.cwd,
    env: heavyEnv(o.heavy, {
      ...process.env,
      ...o.env,
      OPENCODE_SERVER_PASSWORD: password,
      ...(o.untrusted && { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }),
    }),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
    detached: !!o.spawned,
  })
  const gone = o.spawned?.(p.pid)
  if (gone) void exitOf(p).then(gone)
  const s = {
    p,
    url: '',
    stderr: [] as string[], // the last lines, for start errors
    auth: { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    loc: `location%5Bdirectory%5D=${encodeURIComponent(o.cwd)}`, // for the location-scoped GETs
    api: async (method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> => {
      const r = await fetch(`${s.url}${path}`, {
        method,
        headers: { ...s.auth, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
      if (!r.ok) throw new OpenCodeHttpError(`${method} ${path.split('?')[0]}: ${r.status} ${await r.text()}`, r.status) // whole: hostd cuts it once redacted
      const t = await r.text()
      return t ? JSON.parse(t) : null
    },
    // Kills serve; the error gains stderr's tail.
    async failed(e: unknown): Promise<never> {
      p.kill()
      await Promise.race([drained, Bun.sleep(1000)])
      const tail = s.stderr.join('\n')
      throw Object.assign(
        new Error(`${(e as Error).message}${tail ? `\n${tail}` : ''}`),
        (e as { resume?: true }).resume && { resume: true },
      )
    },
  }
  const drained = (async () => {
    const dec = new TextDecoder()
    // The last 5 non-blank lines, whole and untrimmed: hostd redacts them, and a cut or trim could split a secret.
    // ponytail: a line over 64 KB is dropped whole, to its newline, rather than cut.
    let part = '',
      skip = false
    const keep = (ls: string[]) => (s.stderr = [...s.stderr, ...ls.filter((l) => l.trim())].slice(-5))
    for await (const c of p.stderr) {
      const ls = (part + dec.decode(c, { stream: true })).split('\n')
      part = ls.pop()!
      if (skip && ls.length) ((skip = false), ls.shift()) // the dropped line's end
      if (skip || part.length > 64 << 10) ((part = ''), (skip = true))
      keep(ls)
    }
    keep([part])
  })()
  return s
}

// f with a short-lived serve, once it listens; killed once f settles, a failure with stderr's tail.
async function withServe<T>(o: Parameters<typeof serve>[0], f: (s: Awaited<ReturnType<typeof serve>>) => Promise<T>) {
  const s = await serve(o)
  try {
    s.url = await listening(s.p.stdout)
    return await f(s)
  } catch (e) {
    return s.failed(e)
  } finally {
    s.p.kill()
  }
}

export const listCommands: ListCommands = (o) =>
  retryLocked(() => withServe(o, (s) => readyCommands(() => s.api('GET', `/api/command?${s.loc}`))))

// GET /api/integration's providers: the env a key goes in, whether it has a login of its own (oauth, external), and
// what this env and opencode's own store connect.
export const opencodeProviders = (xs: OcIntegration[]): AgentProvider[] =>
  xs.map((x) => {
    const via = x.connections?.find((c) => c.type === 'env')?.name
    return {
      id: x.id,
      name: x.name,
      env: x.methods.flatMap((m) => (m.type === 'env' ? (m.names ?? []) : [])),
      login: x.methods.some((m) => m.type === 'oauth' || m.type === 'external'),
      ...(via && { via }),
      ...(x.connections?.some((c) => c.type !== 'env') && { saved: true }),
    }
  })
const listProviders: ListProviders = (o) =>
  retryLocked(() =>
    withServe(o, async (s) =>
      opencodeProviders(
        parse(OC.integrations, await s.api('GET', `/api/integration?${s.loc}`), 'opencode integrations').data,
      ),
    ),
  )

const modelsOf = async (s: Awaited<ReturnType<typeof serve>>) =>
  parse(OC.models, await s.api('GET', `/api/model?${s.loc}`), 'opencode models').data

export const listModels: ListModels = (o) =>
  retryLocked(() =>
    withServe(o, async (s) => {
      const models = await settledModels(() => modelsOf(s))
      const [def, providers, agents] = await Promise.all([
        s.api('GET', `/api/model/default?${s.loc}`).then((j) => parse(OC.default, j, 'opencode default model')),
        s.api('GET', `/api/provider?${s.loc}`).then((j) => parse(OC.providers, j, 'opencode providers')),
        s
          .api('GET', `/api/agent?${s.loc}`)
          .then((j) => parse(OC.agents, j, 'opencode agents'))
          .catch(() => ({ data: [] })), // an agent list missing lists the models still
      ])
      return {
        models: opencodeModels(models, def.data, providers.data),
        options: opencodeAgentOptions(agents.data ?? []),
      }
    }),
  )

async function start(from: AdapterStart): Promise<Adapter> {
  const opts = { ...from } // configure changes its permission
  let model = splitModel(opts.model)
  let effort = opts.effort
  let agent = opts.options?.agent
  const off = opts.mcpOff?.length
    ? (await mcpServers({ env: { ...process.env, ...opts.env }, projects: opts.trusted ? [opts.cwd] : [] })).filter(
        (x) => opts.mcpOff!.includes(x.name),
      )
    : []
  const srv = await serve({
    ...opts,
    env: opencodeEnv(opts.env, opts.mcp, opts.servers, opts.noShell, off),
    untrusted: !opts.trusted,
  })
  const { p, auth, api } = srv
  let stopped = false
  const st = newState()
  const pending = new Map<string, Extract<OcEvent, { type: 'permission.asked' }>['data']>() // permission id -> the permission request
  const kept = opts.noShell ? Object.keys(opts.servers ?? {}) : undefined
  const rules = (p = opts.permission) => opencodeRules(p, opts.readOnly, kept, !!opts.denied)
  // "always" and "never" answers, never sent to opencode (it would store them in the session's rules, kept past a stop
  // and seen by a native resume): this adapter answers matching asks "once" or "reject" itself, until it stops.
  const grants: Grant[] = []
  // A session keeps the model it was last given, so "default" is sent as the model it stands for now.
  const setModel = async () => {
    const m =
      model ?? parse(OC.default, await api('GET', `/api/model/default?${srv.loc}`), 'opencode default model').data
    if (m)
      await api('POST', `/api/session/${st.sid}/model`, {
        model: modelRef({ providerID: m.providerID, id: m.id }, effort),
      })
  }
  const fail = (e: Error) => opts.emit({ type: 'error', message: `opencode: ${e.message}` })
  // back to the default: the one opencode lists first
  const defaultAgent = async () =>
    opencodeAgentOptions(parse(OC.agents, await api('GET', `/api/agent?${srv.loc}`), 'opencode agents').data ?? [])[0]
      ?.default ?? 'build'
  // an ask or a form goes back to its session: the chat's, or a sub-agent's
  // why: the agent reads it and goes on; a reject without it ends the turn.
  const reply = (q: { id: string; sessionID?: string | null }, decision: 'once' | 'reject', why?: string) =>
    api('POST', `/api/session/${q.sessionID ?? st.sid}/permission/${q.id}/reply`, {
      decision,
      ...(why && { message: why }),
    }).catch((e: Error) => {
      // gone: a reject closed the other asks of its message too
      if (!(e instanceof OpenCodeHttpError && e.status === 404)) fail(e)
    })
  // A reject closes the asks still open of its message too: with a reason, after its parallel calls got their yes.
  const answer = (q: Parameters<typeof reply>[0], decision: 'once' | 'reject', why?: string) =>
    why ? setTimeout(() => void reply(q, decision, why), 100) : reply(q, decision)
  type Form = { fields: OcFormField[]; sessionID?: string | null }
  const forms = new Map<string, Form>() // asked forms by id
  const formAt = (id: string, f?: Form) => `/api/session/${f?.sessionID ?? st.sid}/form/${id}`
  const cancelForm = (id: string, f?: Form) => api('DELETE', formAt(id, f)).catch(fail)

  // Its MCP servers, read whole at the start and at each change serve announces. A failed read says nothing: the state
  // is a hint, not the chat's work.
  const mcpNow = () =>
    api('GET', `/api/mcp?${srv.loc}`)
      .then((j) => !stopped && opts.emit({ type: 'mcp', servers: opencodeMcp(parse(OC.mcp, j, 'opencode mcp').data) }))
      .catch(() => {})
  // The models' context sizes, in place (a sub-agent's state shares them): at the start, and as models come later
  // (settledModels). Without them no context is reported.
  const readModels = async () => {
    const data = await modelsOf(srv)
    Object.assign(st.limits, opencodeLimits(data))
    return data
  }
  const limitsNow = () =>
    readModels().then(
      () => {},
      () => {},
    )
  let ready: Promise<void> = Promise.resolve() // modelReady's: each prompt waits for it
  // Until serve knows the chat's model: opencode fails a turn on one it does not know yet. Without a model, until the
  // list settles: the default is a cloud model before a local one that the human's config names comes. Past readyMs the
  // prompt goes, and opencode says what is wrong.
  const modelReady = async () => {
    if (!model) return void (await settledModels(readModels))
    const id = ocModelId(model)
    for (const end = Date.now() + modelLimits.readyMs; !(await readModels()).some((m) => ocModelId(m) === id);) {
      if (Date.now() >= end) return
      await Bun.sleep(modelLimits.stepMs)
    }
  }
  function onEvent(ev: OcEvent) {
    if (ev.type === 'mcp.status.changed') return void mcpNow()
    if (ev.type === 'model.updated') return void limitsNow()
    // Asked in bypass too: no permission prompt. A field duckdock cannot show (external: a url to open) cancels it.
    if (ev.type === 'form.created') {
      const f = ev.data.form
      if (!f.sessionID || !ours(st, f.sessionID)) return
      if (f.fields.some((x) => x.type === 'external')) return void cancelForm(f.id, f)
      forms.set(f.id, f)
      return opts.emit({ type: 'question', id: f.id, questions: formQuestions(f) })
    }
    // One duckdock did not answer (it forgets its own first) is closed: opencode's allow (its TUI's, a rule an
    // "always" added) as allowed, else unanswered.
    if (ev.type === 'permission.replied' || ev.type === 'form.replied' || ev.type === 'form.cancelled') {
      const id = ev.type === 'permission.replied' ? ev.data.requestID : ev.data.id
      if (!pending.delete(id) && !forms.delete(id)) return
      const allowed = ev.type === 'permission.replied' && ev.data.reply !== 'reject'
      return opts.emit({ type: 'ask_closed', id, ...(allowed && { allowed }) })
    }
    if (ev.type === 'permission.asked') {
      const q = ev.data
      if (!q.sessionID || !ours(st, q.sessionID)) return
      if (granted(grants, q, true)) return void reply(q, 'reject')
      const asker = st.subs?.get(q.sessionID)?.st ?? st,
        args = OWN_ARGS.test(q.action) ? asker.inputs?.get(q.source?.id ?? '') : undefined
      // a shell ask's resources are its commands: as command, what the permission rules and the clients read
      const input = args ?? {
        ...(q.action === 'shell' && q.resources?.length && { command: q.resources.join('\n') }),
        patterns: q.resources,
        metadata: q.metadata,
      }
      const reads = opts.noShell && (READS.includes(q.action) || q.action === 'external_directory')
      if (opts.permission === 'bypass' || reads || granted(grants, q)) {
        const why = opts.denied?.check({ id: q.id, tool: q.action, input })
        return void answer(q, why ? 'reject' : 'once', why)
      }
      // Its own id: one tool call can ask more than once (shell checks external_directory, then shell).
      pending.set(q.id, q)
      const save = q.save?.length ? q.save : (q.resources ?? [])
      const always = save.length ? `${q.action} matching ${save.join(', ')} until this chat's agent stops` : undefined
      const prefix = q.action === 'shell' ? shellPrefix(q.save) : undefined
      return opts.emit({
        type: 'approval_request',
        id: q.id,
        tool: q.action,
        input,
        ...(always && { always }),
        ...(prefix && { prefix }),
      }) // whole: hostd fits it (fitAsk)
    }
    if (ev.type === 'session.tool.progress') {
      const shell = ev.data.metadata?.shellID
      if (typeof shell === 'string' && st.shells?.has(shell)) void tail(shell, ev.data.id)
    }
    let ended = false
    for (const e of mapped(ev, st)) {
      opts.emit(e)
      if (e.type === 'turn_started') unsample() // a turn no send began (a background shell's end woke the agent)
      if (e.type === 'turn_complete') ended = true
      if (e.type === 'error' && e.message === COMPACTION_LOOP)
        api('POST', `/api/session/${st.sid}/interrupt`).catch(fail)
    }
    // the chat's own turn (a sub-agent's ends as a task), none begun since: a queued send's starts as it ends
    if (ended && ev.type === 'session.execution.succeeded' && !st.busy) suggest()
  }

  // The next-message suggestion (opts.suggest): one /generate after a completed turn, on the session's context and its
  // provider's cache; opencode runs no tool there. A turn that begins drops it (opencode has no cancel for it but the
  // request's). Its tokens go on the next turn's usage. ponytail: a dropped one's tokens, and those of a chat stopped
  // before its next turn, are lost.
  let sampling: AbortController | undefined
  const unsample = () => (sampling?.abort(), (sampling = undefined))
  function suggest() {
    if (opts.readOnly || agent === 'plan' || !opts.suggest?.()) return
    const mine = (sampling = new AbortController())
    api('POST', `/api/session/${st.sid}/generate`, { prompt: SUGGEST }, mine.signal).then(
      (r) => {
        const d = parse(OC.generate, r, 'opencode generate').data
        spent(st, d)
        if (sampling !== mine) return
        sampling = undefined
        const text = suggestionOf(d.text)
        if (text && !st.busy) opts.emit({ type: 'suggestion', text })
      },
      () => void (sampling === mine && (sampling = undefined)),
    )
  }

  // A shell's output as it writes it, read from serve while the shell runs (no event carries it), as its call's output;
  // a background one's too, after its call's result. ponytail: one read a second a shell; a push, if serve gains one.
  // A failed read is tried again, 5 in a row end the tail; a shell serve no longer has (404) was removed: its task
  // stops (a foreground one's result says the rest).
  const tailing = new Set<string>()
  async function tail(shell: string, call: string) {
    if (tailing.has(shell)) return
    tailing.add(shell)
    let cursor = 0,
      failed = 0
    try {
      while (!stopped && !gone && st.shells?.has(shell) && failed < 5) {
        await Bun.sleep(1000)
        try {
          const o = parse(
            OC.shellOutput,
            await api('GET', `/api/shell/${shell}/output?${srv.loc}&cursor=${cursor}`),
            'opencode shell output',
          ).data
          if (o.output && st.shells?.has(shell)) opts.emit({ type: 'output', id: call, chunk: o.output })
          cursor = o.cursor
          failed = 0
        } catch (e) {
          if (/: 404 /.test((e as Error).message)) return shellStopped(shell)
          failed++
        }
      }
    } finally {
      tailing.delete(shell)
    }
  }
  // A shell removed (stopTask's, or gone from serve): its task ends as stopped; its exit after is no one's.
  function shellStopped(shell: string) {
    const task = st.shells?.get(shell)?.task
    st.shells?.delete(shell)
    if (task) opts.emit({ type: 'task', task: { ...task, status: 'stopped', endedAt: Date.now() } })
  }

  let gone = false
  const exit = (message: string) => {
    if (gone || stopped || !st.sid) return // before that, start fails instead
    gone = true
    p.kill()
    opts.emit({ type: 'exit', message })
  }
  // One cause, one message: serve's death also ends the event stream, so a stream end waits a second for serve's exit.
  const served = exitOf(p).then(() => 'opencode serve exited')
  void served.then(exit)

  try {
    const url = (srv.url = await listening(p.stdout))
    void (async () => {
      for await (const _ of p.stdout); // drain
    })()
    const events = await fetch(`${url}/api/event`, { headers: auth })
    if (!events.ok || !events.body) throw new Error(`GET /api/event: ${events.status}`)
    ;(async () => {
      const dec = new TextDecoder()
      let buf = ''
      for await (const chunk of events.body!) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const data = buf
            .slice(0, i)
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5))
            .join('\n')
          buf = buf.slice(i + 2)
          if (!data) continue // heartbeat comments
          let raw: unknown
          try {
            raw = JSON.parse(data)
            const ev = eventOf(raw, st)
            if (ev) onEvent(ev)
          } catch (e) {
            fail(e as Error) // one bad event must not end the stream
            // An ask not of its shape is still answered, refused, so opencode never waits on it.
            const p = ocPeek.safeParse(raw).data
            if (p?.type === 'permission.asked' && typeof p.data?.id === 'string')
              void reply({ id: p.data.id, sessionID: sessionOf(p) as string | undefined }, 'reject')
            if (p?.type === 'form.created' && typeof p.data?.form?.id === 'string')
              void cancelForm(p.data.form.id, { fields: [], sessionID: sessionOf(p) as string | undefined })
          }
        }
      }
    })()
      .catch(() => {})
      .finally(async () =>
        exit(await Promise.race([served, Bun.sleep(1000).then(() => 'opencode event stream ended')])),
      )
    void mcpNow() // the stream is open: a change after this read comes as its event
    ready = modelReady().catch(() => {})
    if (opts.resume) {
      // Our rules replace the session's stored ones (and any grants opencode itself saved, e.g. from its own TUI).
      await api('PATCH', `/api/session/${opts.resume}`, { permissions: rules() }).catch((e: Error) =>
        Promise.reject(Object.assign(e, { resume: true })),
      )
      st.sid = opts.resume
      if (!model) await ready // the default it reads is final only then
      await setModel()
      // the session keeps its last agent: set (or cleared) while the adapter was stopped, it is sent again
      await api('POST', `/api/session/${st.sid}/agent`, { agent: agent ?? (await defaultAgent()) }).catch(fail)
    } else {
      const s = await api('POST', '/api/session', {
        location: { directory: opts.cwd },
        permissions: rules(),
        ...(model && { model: modelRef(model, effort) }),
        ...(agent && { agent }),
      })
      st.sid = parse(OC.created, s, 'opencode session').data.id
      // duckdock's instructions: a synthetic message at the session's start, not run on its own (resume: false).
      if (opts.instructions)
        await api('POST', `/api/session/${st.sid}/synthetic`, {
          text: opts.instructions,
          description: 'duckdock instructions',
          resume: false,
        })
    }
  } catch (e) {
    stopped = true
    return srv.failed(e)
  }

  let chain: Promise<unknown> = Promise.resolve() // keeps prompts in order behind the checkpoint
  let listed: Promise<SlashCommand[]> | undefined
  // Waits for the location to load (readyCommands); a failure is not kept. Never tied to a send, so a cancel can't spoil it.
  const commands = () =>
    (listed = readyCommands(() => api('GET', `/api/command?${srv.loc}`)).catch(
      (e) => ((listed = undefined), Promise.reject(e)),
    ))
  // Sends in flight, their command-list wait included: interrupt and stop cancel them.
  let cancel = new AbortController()
  // What p gives, or none once signal aborts; the send listens only while it waits.
  const unlessCancelled = async <T>(p: Promise<T>, none: T, signal: AbortSignal): Promise<T> => {
    if (signal.aborted) return none
    let end!: () => void
    const ended = new Promise<T>((res) => (end = () => res(none)))
    signal.addEventListener('abort', end)
    try {
      return await Promise.race([p, ended])
    } finally {
      signal.removeEventListener('abort', end)
    }
  }
  // Nothing was sent: the turn it opened ends.
  const cancelled = () => {
    if (st.busy && !stopped) ((st.busy = false), opts.emit({ type: 'turn_complete' }))
    return CANCELLED
  }
  // A "/name" message waits for the list (a first one would otherwise beat the location's loading) and only a name
  // listed goes to /command. No list (no endpoint, an error, still loading past the bound): a plain prompt, as
  // before. Cancelled meanwhile: nothing is sent, and the turn it opened ends.
  const prompt = async (text: string, images: AdapterImage[] | undefined, signal: AbortSignal) => {
    const c = /^\/(\S+)\s*([\s\S]*)$/.exec(text)
    const cs = c
      ? await unlessCancelled(
          (listed ?? commands()).catch((): SlashCommand[] => []),
          [],
          signal,
        )
      : []
    await unlessCancelled(ready, undefined, signal)
    if (signal.aborted) return cancelled()
    if (c && cs.some((x) => x.name === c[1])) {
      return api('POST', `/api/session/${st.sid}/command`, { name: c[1], text: c[2], files: opencodeFiles(images) })
    }
    // Mid-turn, the prompt steers the running turn at its next step (opencode's default delivery).
    return api('POST', `/api/session/${st.sid}/prompt`, { text, files: opencodeFiles(images) })
  }
  const closeOnError = (e: Error) => {
    opts.emit(limitOrError(`opencode: ${e.message}`, { confirmed: e instanceof OpenCodeHttpError && e.status === 429 }))
    if (st.busy) ((st.busy = false), opts.emit({ type: 'turn_complete' }))
  }

  return {
    get agentSessionId() {
      return st.sid
    },
    send(text, images) {
      unsample()
      const signal = cancel.signal
      // took: the prompt posted; an interrupt before it sends nothing
      const took = (p: Promise<unknown>) =>
        quiet(
          p.then((r) => {
            if (r === CANCELLED) throw new Error('opencode: interrupted before the prompt was sent')
          }),
        )
      if (st.busy) {
        const p = chain.then(() => prompt(text, images, signal))
        chain = p.catch(fail)
        return took(p)
      }
      st.busy = true
      // No pre-tool hook in bypass, so the start checkpoint precedes the whole turn.
      const p = chain.then(() => opts.beforeTool()).then(() => prompt(text, images, signal))
      chain = p.catch(closeOnError)
      return took(p)
    },
    // The chat's turn; a sub-agent runs on in the background, as claude's do (stopTask stops one).
    async interrupt() {
      cancel.abort()
      cancel = new AbortController()
      const own = [...forms].filter(([, f]) => (f.sessionID ?? st.sid) === st.sid)
      await Promise.all(
        own.map(([id, f]) => (forms.delete(id), opts.emit({ type: 'ask_closed', id }), cancelForm(id, f))),
      )
      if (st.busy) await api('POST', `/api/session/${st.sid}/interrupt`)
    },
    // A sub-agent's background task (its session): its interrupted run ends the task as stopped.
    // A background shell: serve kills and removes it (its output file too), and its task ends as stopped.
    async mcpRestart(name) {
      await api('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/connect?${srv.loc}`)
      await mcpNow()
    },
    async stopTask(id) {
      if (st.shells?.get(id)?.task) return (await api('DELETE', `/api/shell/${id}?${srv.loc}`), shellStopped(id))
      const sub = st.subs?.get(id)
      if (!sub) throw new Error(`opencode: no sub-agent ${id}`)
      if (sub.task.status === 'running') await api('POST', `/api/session/${id}/interrupt`)
    },
    answer(id, answers) {
      const f = forms.get(id)
      forms.delete(id)
      if (f)
        void (answers
          ? api('POST', `${formAt(id, f)}/reply`, { answer: formAnswer(f, answers) }).catch(fail)
          : cancelForm(id, f))
    },
    approve(id, decision, message) {
      const q = pending.get(id)
      pending.delete(id)
      if (!q) return
      if (decision === 'always' || decision === 'never')
        grants.push(
          ...(q.save?.length ? q.save : (q.resources ?? [])).map((pattern: string) => ({
            action: q.action,
            pattern,
            ...(decision === 'never' && { deny: true as const }),
          })),
        )
      const to = replyOf(decision)
      void answer(q, to, to === 'reject' ? message : undefined)
    },
    // A manual compaction runs as its own execution; its events end the turn.
    compact() {
      st.busy = true
      const { signal } = cancel
      chain = chain
        .then(() => unlessCancelled(ready, undefined, signal))
        .then(() => (signal.aborted ? cancelled() : api('POST', `/api/session/${st.sid}/compact`, {})))
        .catch(closeOnError)
    },
    commands,
    // The session's model and variant for the next turns.
    async configure(c) {
      model = splitModel(c.model)
      effort = c.effort
      await setModel()
      const next = c.options?.agent
      if (next !== agent) {
        await api('POST', `/api/session/${st.sid}/agent`, { agent: next ?? (await defaultAgent()) })
      }
      agent = next
      if (!c.permission || c.permission === opts.permission) return
      await api('PATCH', `/api/session/${st.sid}`, { permissions: rules(c.permission) })
      opts.permission = c.permission
    },
    async rename(title) {
      await api('PATCH', `/api/session/${st.sid}`, { title })
    },
    async stop() {
      stopped = true
      cancel.abort()
      unsample()
      // SIGTERM alone orphans a running shell tool (own process group); an interrupt ends it.
      if (st.busy) await api('POST', `/api/session/${st.sid}/interrupt`).catch(() => {})
      p.kill()
      await exitOf(p)
    },
  }
}

const PAGE = 200 // the most the endpoint gives at once
// A session's messages, oldest first, a page at a time.
async function* messagePages(s: Awaited<ReturnType<typeof serve>>, path: string) {
  for (let cursor = ''; ;) {
    const r = parse(
      OC.messages,
      await s.api(
        'GET',
        `${path}/message?limit=${PAGE}&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=asc'}`,
      ),
      'opencode messages',
    )
    yield r.data
    if (r.data.length < PAGE || !r.cursor?.next) return
    cursor = r.cursor.next
  }
}

// opencode's serve, as the adapter runs it: the session (404: none) and its messages, oldest first, a page at a time.
// Shell runs, synthetic and system messages are skipped.
const CANCELLED = Symbol('cancelled') // prompt's: an interrupt came first, nothing was sent
async function opencodeSession(
  id: string,
  o: { binary?: string; env?: Record<string, string> },
): Promise<Found | null> {
  const s = await serve({ ...o, cwd: os.homedir(), untrusted: true })
  const path = `/api/session/${encodeURIComponent(id)}`
  let info
  try {
    s.url = await listening(s.p.stdout)
    info = await s.api('GET', path).then(
      (j) => parse(OC.session, j, 'opencode session'),
      (e: Error) => (/: 40[04] /.test(e.message) ? null : Promise.reject(e)),
    )
  } catch (e) {
    return s.failed(e)
  }
  const cwd = info?.data?.location?.directory
  if (!cwd) return (s.p.kill(), null)
  const steps = async () => {
    const all: OcMessage[] = []
    for await (const page of messagePages(s, path)) all.push(...page)
    return all.flatMap(opencodeSteps)
  }
  return { cwd, title: info?.data?.title || undefined, steps, close: () => s.p.kill() }
}

// opencode's fork copies the messages before its `before`: the first user message after at (none: all of them).
// o.signal (in o) kills its serve.
const fork: NonNullable<AdapterFactory['fork']> = (src, o) =>
  withServe({ ...o, untrusted: true }, async (s) => {
    const path = `/api/session/${encodeURIComponent(src.resume)}`
    let before: string | null = null,
      seen = false
    for await (const page of messagePages(s, path)) {
      for (const m of page) {
        if (seen && m.type === 'user' && m.id) before ??= m.id
        if (m.id === src.at) seen = true
      }
      if (before) break
    }
    if (!seen) throw new Error(`opencode session ${src.resume} has no message ${src.at}`)
    const id = parse(OC.created, await s.api('POST', `${path}/fork`, { before }), 'opencode fork').data.id
    // the fork stays in its source's directory; a move takes it to cwd from its next turn (a new workspace's)
    await s.api('POST', `/api/session/${encodeURIComponent(id)}/move`, { directory: o.cwd })
    return { resume: id }
  })

// opencode's stored sessions (import.ts): none to list; a rename is a session update through a short-lived server.
const importer: AgentImport = {
  session: opencodeSession,
  rename: (id, title, o) =>
    withServe({ ...o, cwd: os.homedir(), untrusted: true }, (s) =>
      s.api('PATCH', `/api/session/${encodeURIComponent(id)}`, { title }),
    ),
}

// Its MCP servers: opencode.json(c)'s, the user's and each project's (its .opencode too). One turned off there is none.
const mcpServers: NonNullable<AgentModule['mcpServers']> = async (o) => {
  const dirs = [agentHome('opencode', o.env), ...o.projects.flatMap((p) => [p, join(p, '.opencode')])]
  const files = dirs.flatMap((d) => ['opencode.json', 'opencode.jsonc'].map((f) => join(d, f)))
  const each = await Promise.all(
    files.map(async (f) => {
      const mcp = (await readConfig(f, Bun.JSONC.parse, OC.mcpFile))?.mcp ?? {}
      const on = Object.entries({ ...(mcp.servers as object | undefined), ...mcp }).flatMap(([n, x]) => {
        const d = OC.mcpLocal.safeParse(x).data
        if (!d || d.enabled === false || d.disabled) return []
        const [command, ...args] = d.command
        return [[n, { command, args, env: d.environment }] as const]
      })
      return stdioOf(f, Object.fromEntries(on))
    }),
  )
  return each.flat()
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: opencode,
  mcpServers,
  nativeMcp: (mcp, servers) => {
    // a base of its own: hostd's env (provider keys in it) never goes into the TUI's argv
    const c = opencodeEnv({ OPENCODE_CONFIG_CONTENT: '{}' }, mcp, servers)?.OPENCODE_CONFIG_CONTENT
    return c ? { env: { OPENCODE_CONFIG_CONTENT: c } } : {}
  },
  fork,
  listModels,
  listCommands,
  usage: listUsage,
  providers: listProviders,
  importer,
}
