// A host's status: host.status (tools, agents' login state, gh) and host.info, from the CLIs' own status commands.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { modules } from '../../adapters/index.ts'
import { opencodeAuthOf } from '../../adapters/opencode.ts'
import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { FORGE_PORTS } from '../../forges/forges.ts'
import { launches } from '../../install-cmd.ts'
import { sha256 } from '../../kits/kit.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { agentHome, configHome, dataHome, envOf, runFile, userHome, which } from '../../node/proc.ts'
import { viaOf } from '../../node/versions.ts'
import {
  type AcpId,
  AGENTS,
  agentOn,
  isAcpId,
  isV1,
  NEEDS_V2,
  VERSION,
  type AgentAuth,
  type AgentKind,
  type HostInfo,
  type HostSettings,
  type HostStatus,
  type LoginPolicy,
  type ReadLoginPolicy,
  type Tool,
  type ToolStatus,
  usesSecret,
  type ForgeAuth,
  type ForgeKind,
  FORGE_CLI,
  FORGE_CLIS,
  SCM_TOOLS,
} from '../../protocol.ts'
import { claudePlugins } from '../../schema/external/plugin.ts'
import { parse } from '../../schema/settings.ts'
import { toolPath } from '../tool-path.ts'
import { claudeAuthCheck } from './accounts.ts'
import { npmVersion, unpacked, uvTool } from './acp-registry.ts'
import { authProbe } from './auth-probe.ts'

// null when it can't be run. out: stdout, else stderr, trimmed. code null: killed after 15 s.
async function run(
  argv: string[],
  env?: Record<string, string | undefined>,
  timeoutMs = 15000,
): Promise<{ code: number | null; out: string } | null> {
  try {
    const { code, stdout, stderr } = await runFile(argv, { env, timeoutMs })
    return { code, out: stdout.trim() || stderr.trim() }
  } catch {
    return null
  }
}
const firstLine = (s: string) => s.split('\n')[0] ?? ''

// A tool's version, kept by its binary's path, mtime and size: an update moves the key, so no age is needed. A probe that
// fails or passes VERSION_MS, or a tool not on PATH, is kept MISS_MS (host.info polls each 5 s): an install or a PATH
// change moves its key. refresh asks again whole.
const VERSION_MS = 3000
const MISS_MS = Duration.Minute
const versions = ttlCache<Promise<string | null>>(Infinity, 100)
const misses = ttlCache<true>(MISS_MS, 100)
export async function toolVersion(
  tool: string,
  path = isAgent(tool) ? AGENT_TRAITS[tool].exe : tool,
  refresh = false,
): Promise<string | null> {
  // The binary the key names is the one run: a bare name resolves on the current login PATH (which), as findTools does.
  const bin = path.includes('/') ? path : (which(path) ?? path)
  const probe = () =>
    run([bin, tool === 'tmux' ? '-V' : '--version'], undefined, VERSION_MS).then((r) =>
      r?.code === 0 ? firstLine(r.out) || null : null,
    )
  let st: ReturnType<typeof statSync> | undefined
  try {
    st = statSync(bin)
  } catch {}
  const key = st ? `${tool}\0${bin}\0${st.mtimeMs}\0${st.size}` : `${tool}\0${bin}\0${process.env.PATH ?? ''}`
  if (!refresh && misses.get(key)) return null
  const v = st ? await versions.once(key, refresh, probe) : await probe()
  if (v === null) (versions.delete(key), misses.set(key, true))
  else misses.delete(key) // a refresh found it
  return v
}

// Login state comes from the CLIs' own status commands; credential files are never opened. info: the
// details table, configFile: the agent's settings file (only its path: the user opens it in an editor).
// home: the agent's home-dir override (homeEnv), so a status reads the login its chats use.
async function claudeAuth(path: string | null, keySet: boolean, home: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'claude not found' }
  // ANTHROPIC_API_KEY, if set, shows as a warning below, not as the login.
  const { status: j, out } = await claudeAuthCheck(path, home)
  if (!j) return { auth: 'unknown', detail: firstLine(out) || 'claude auth status failed' }
  // A key alone signs claude in: its chats get the key.
  if (!j.loggedIn && keySet) return { auth: 'ok', detail: 'API key', info: [['login', 'ANTHROPIC_API_KEY']] }
  if (j.loggedIn === false) return { auth: 'missing', detail: 'not logged in; run `claude auth login` on this host' }
  if (j.loggedIn !== true) return { auth: 'unknown', detail: 'claude auth status did not report a login state' }
  const sub = j.authMethod === 'claude.ai'
  const login = `${j.authMethod}${j.subscriptionType ? ` (${j.subscriptionType})` : ''}`
  const rows: [string, unknown][] = [
    ['provider', j.apiProvider],
    ['login', keySet ? 'ANTHROPIC_API_KEY' : login],
    ['org', j.orgName],
    ['email', j.email],
  ]
  return {
    auth: 'ok',
    detail: login,
    ...(sub
      && keySet && { warning: 'ANTHROPIC_API_KEY is set; claude will use the API key instead of the subscription' }),
    info: rows.filter((r): r is [string, string] => typeof r[1] === 'string' && !!r[1]),
    ...(j.configDirectory && { configFile: join(j.configDirectory, 'settings.json') }),
  }
}

// keySet: the human chose an API key for codex here; its chats use it whatever the ChatGPT login says.
async function codexAuth(path: string | null, keySet: boolean, home: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'codex not found' }
  if (keySet) return { auth: 'ok', detail: 'API key', info: [['login', AGENT_TRAITS.codex.key.env]] }
  const r = await run([path, 'login', 'status'], home)
  if (!r) return { auth: 'unknown', detail: 'codex login status failed' }
  const detail = r.out.split('\n').findLast(Boolean) ?? '' // skips warnings printed before the status
  if (r.code === 0) return { auth: 'ok', detail, info: [['login', detail]] }
  return /^not logged in[.!]?$/i.test(detail.trim())
    ? { auth: 'missing', detail: `${detail}; run \`codex login\` on this host` }
    : { auth: 'unknown', detail }
}

// --standalone: a plain `opencode auth list` starts opencode's background server and leaves it running.
async function opencodeAuth(
  path: string | null,
  version: string | null | undefined,
  home: Record<string, string>,
): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'opencode not found' }
  if (isV1(version)) return { auth: 'unknown', detail: NEEDS_V2(version!) }
  const r = await run([path, 'auth', 'list', '--standalone', '--format', 'json'], home, 30_000) // 2.3: up to 20 s
  if (r?.code === null) return { auth: 'unknown', detail: 'opencode auth list timed out' }
  return r ? opencodeAuthOf(r.out) : { auth: 'unknown', detail: 'opencode auth list failed' }
}

// agy has no status command: listing the models (no model call) needs its login.
async function antigravityAuth(path: string | null, keySet: boolean, home: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'agy not found' }
  if (keySet) return { auth: 'ok', detail: 'API key', info: [['login', AGENT_TRAITS.antigravity.key.env]] }
  const r = await run([path, 'models'], home)
  if (!r) return { auth: 'unknown', detail: 'agy models failed' }
  return r.code === 0
    ? { auth: 'ok', detail: 'signed in', info: [['login', 'Google']] }
    : { auth: 'unknown', detail: r.out.split('\n').findLast(Boolean) ?? 'agy models failed' }
}

// `grok models` (no model call) says whether it is signed in, and exits 0 either way.
async function grokAuth(path: string | null, keySet: boolean, home: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'grok not found' }
  if (keySet) return { auth: 'ok', detail: 'API key', info: [['login', AGENT_TRAITS.grok.key.env]] }
  const out = (await run([path, 'models'], home))?.out ?? ''
  const login = /^You are logged in with (.+?)\.?\r?$/m.exec(out)?.[1]
  if (login) return { auth: 'ok', detail: 'signed in', info: [['login', login]] }
  return /^You are not authenticated/m.test(out)
    ? { auth: 'missing', detail: 'not signed in; run `grok login` on this host' }
    : { auth: 'unknown', detail: out.split('\n').findLast(Boolean) ?? 'grok models failed' }
}

// One answer per forge per 60 s: the login poll and every settings load would each wait on the forge otherwise.
const forgeLast = ttlCache<Promise<ForgeAuth>>(Duration.Minute, Infinity)

// opencode 2.3's `auth list --standalone` takes 5–20 s. Its answer is kept a minute from when it came, per path,
// version and env (a key set through duckdock is another env); an unknown one is not kept. A plain status waits for a
// run at most OC_WAIT_MS, then shows the last answer, or "slow"; one run per key at a time. A refresh (a login's check,
// the Refresh button) runs it again and waits for it whole; only the newest run's answer is kept (one started before a
// login may end after the check's).
type AuthReading = { auth: AgentAuth; sample: number }
const ocDone = ttlCache<AuthReading>(Duration.Minute, 100)
const ocRuns = new Map<string, Promise<AuthReading>>()
let ocSample = 0
const OC_WAIT_MS = 3000
const OC_SLOW: AuthReading = {
  auth: { auth: 'unknown', detail: 'opencode auth list is slow; it answers on the next status' },
  sample: 0,
}
function ocStatus(key: string, refresh: boolean, ask: () => Promise<AgentAuth>): Promise<AuthReading> {
  const hit = refresh ? undefined : ocDone.get(key)
  if (hit) return Promise.resolve(hit)
  let p = refresh ? undefined : ocRuns.get(key)
  if (!p) {
    const sample = ++ocSample
    const q: Promise<AuthReading> = ask().then((auth) => {
      const reading = { auth, sample }
      if (auth.auth !== 'unknown' && ocRuns.get(key) === q) ocDone.set(key, reading)
      return reading
    })
    void q.finally(() => ocRuns.get(key) === q && ocRuns.delete(key))
    ocRuns.set(key, (p = q))
  }
  if (refresh) return p
  return Promise.race([p, Bun.sleep(OC_WAIT_MS).then(() => ocDone.peek(key) ?? OC_SLOW)])
}

// A status command, or the tests' one answer (agents/auth-probe.ts).
const asked = (f: () => Promise<AgentAuth>) => (authProbe.fixed ? Promise.resolve(authProbe.fixed) : f())

const TOOLS: Tool[] = [...SCM_TOOLS, 'tmux', 'chrome', 'adb', 'codegraph', 'graphify', 'floorplan', ...AGENTS]

// The dirs the agent's chats get (its home-dir override; a ${secret:…} one is skipped), as an env: a status command reads
// the login and config they use. A dir that equals hostd's own stays out: the command inherits hostd's env as it is.
export const homeEnv = (s: HostSettings, a: AgentKind): Record<string, string> => {
  const e = envOf(s, a),
    v = e[AGENT_TRAITS[a].homeEnv],
    out: Record<string, string> = {}
  for (const [k, f] of [
    ['HOME', userHome],
    ['XDG_CONFIG_HOME', configHome],
    ['XDG_DATA_HOME', dataHome],
  ] as const)
    if (f(e) !== f()) out[k] = f(e)
  return { ...out, ...(v && !usesSecret(v) && { [AGENT_TRAITS[a].homeEnv]: v }) }
}

// A Claude Code plugin as a tool: its install in the plugins file of the claude home its chats get.
async function claudePlugin(id: string, s: HostSettings): Promise<ToolStatus | null> {
  const f = join(agentHome('claude', envOf(s, 'claude')), 'plugins', 'installed_plugins.json')
  try {
    const i = parse(claudePlugins, JSON.parse(await readFile(f, 'utf8')), f).plugins?.[id]?.[0]
    return i ? { path: i.installPath, version: i.version ?? null } : null
  } catch {
    return null // no file: no plugins
  }
}

// Paths only: neither file is read. env: the host env layers over hostd's (secret refs left as they are);
// a file whose dir rests on a ${secret:…} value is unknown here (agentHome would give its fallback).
export function configFiles(env: Record<string, string | undefined>): Record<AgentKind, string | undefined> {
  // The var the agent's dir rests on, as agentHome picks it.
  const rests = (a: AgentKind) => {
    const k = AGENT_TRAITS[a].homeEnv
    return env[k] ? k : AGENT_TRAITS[a].homeDir || !env.XDG_CONFIG_HOME ? 'HOME' : 'XDG_CONFIG_HOME'
  }
  const at = (a: AgentKind, f: string) => (usesSecret(env[rests(a)] ?? '') ? undefined : join(agentHome(a, env), f))
  const oc = at('opencode', 'opencode')
  return {
    claude: undefined,
    codex: at('codex', 'config.toml'),
    opencode: oc && (existsSync(`${oc}.jsonc`) ? `${oc}.jsonc` : `${oc}.json`),
    antigravity: undefined,
    grok: at('grok', 'config.toml'),
  }
}

export async function findTools(s: HostSettings, refresh = false): Promise<HostStatus['tools']> {
  const found = await Promise.all(
    TOOLS.map(async (name) => {
      if (name === 'floorplan') return claudePlugin('floorplan@floorplan', s)
      const path = (isAgent(name) ? s.agents?.[name]?.binary : undefined) ?? toolPath(name)
      if (!path) return null
      const via = viaOf(path)
      return { path, version: await toolVersion(name, path, refresh), ...(via && { via }) }
    }),
  )
  return Object.fromEntries(TOOLS.map((t, i) => [t, found[i]!])) as HostStatus['tools']
}

// An agent over ACP, found by its settings' command. Null: not there.
export async function findAcp(home: string, s: HostSettings, a: AcpId, refresh = false): Promise<ToolStatus | null> {
  const exe = s.agents?.[a]?.command?.[0],
    path = exe && which(exe)
  if (!path) return null
  let real = path
  try {
    real = realpathSync(path)
  } catch {}
  const own = unpacked(home, a, path)
  if (own) return { path, version: own, via: { by: 'archive' } }
  if (launches(path) || launches(real)) return { path, version: null }
  const uv = uvTool(real)
  if (uv) return { path, version: uv.version, via: { by: 'uv', pkg: uv.pkg } }
  // npm's own global folder alone: the update of a copy that bun, pnpm or a project has would install a second one
  const via = viaOf(path)
  if (via?.by === 'npm' && real.includes(`/lib/node_modules/${via.pkg}/`))
    return { path, version: npmVersion(real, via.pkg), via }
  return { path, version: await toolVersion(a, path, refresh), ...(via?.by === 'brew' && { via }) }
}
export const findAllAcp = async (
  home: string,
  s: HostSettings,
  refresh = false,
): Promise<NonNullable<HostStatus['acp']>> =>
  Object.fromEntries(
    await Promise.all(
      Object.keys(s.agents ?? {})
        .filter(isAcpId)
        .map(async (a) => [a, await findAcp(home, s, a, refresh)] as const),
    ),
  )

// An agent's LoginPolicy (its module's loginPolicy), kept a minute per binary and env, as its chats get them; a failed
// read (a missing secret, an old CLI) is none, asked again next time. Not asked in tests (authProbe).
const policies = ttlCache<Promise<LoginPolicy | null>>(Duration.Minute, 100)
const POLICY_MS = 10_000
function policyOf(a: AgentKind, binary: string | undefined, env: () => Record<string, string>, refresh: boolean) {
  if (!AGENT_TRAITS[a].loginPolicy || !binary || authProbe.fixed) return Promise.resolve(null)
  const read: ReadLoginPolicy = async (o) => (await (await modules[a]()).loginPolicy?.(o)) ?? null
  try {
    const e = env()
    const key = sha256(JSON.stringify([a, binary, e]))
    // its own deadline too: a codex that stalls past the abort (SIGTERM ignored) never holds host.status
    return policies
      .once(key, refresh, () =>
        Promise.race([
          read({ binary, env: e, cwd: homedir(), signal: AbortSignal.timeout(POLICY_MS) }),
          Bun.sleep(POLICY_MS + 1000).then(() => Promise.reject(new Error(`${a} login policy read timed out`))),
        ]),
      )
      .catch(() => null)
  } catch {
    return Promise.resolve(null)
  }
}

// An agent's login state (host.status), as its chats would sign in: its binary, its home dir (homeEnv) and its chats'
// env (env: secrets resolved; a key set there signs it in). read: a reading kept by scope (opencode's).
type AuthIn = {
  tool: ToolStatus | null
  home: Record<string, string>
  env: () => Record<string, string>
  shared: Record<string, string> // dock.env as it runs here, secrets not resolved
}
type AuthOut = { auth: AgentAuth; read?: { scope: string; sample: number } }
// Whether an agent's chats have its API key: their env's, a "" there unsets hostd's; a missing secret leaves hostd's.
function keySet(name: string, env: () => Record<string, string>) {
  try {
    return !!(env()[name] ?? process.env[name])
  } catch {
    return !!process.env[name]
  }
}
const AUTHS: Record<AgentKind, (o: AuthIn, s: HostSettings, refresh: boolean) => Promise<AuthOut>> = {
  claude: async ({ tool, home, shared }, s) => {
    const keySet = 'ANTHROPIC_API_KEY' in envOf(s, 'claude', shared)
    return { auth: await asked(() => claudeAuth(tool?.path ?? null, keySet, home)) }
  },
  codex: async ({ tool, home, env }) => {
    let keySet = false // the key codex's chats read, there (a missing secret: none, and its chats fail to start)
    try {
      keySet = !!env()[AGENT_TRAITS.codex.key.env]
    } catch {}
    return { auth: await asked(() => codexAuth(tool?.path ?? null, keySet, home)) }
  },
  opencode: async ({ tool, home, env }, _, refresh) => {
    let own: Record<string, string> = {}
    try {
      own = env() // opencode reads provider keys from it; a missing secret: opencode's own store alone
    } catch {}
    const ocHome = { ...home, ...own }
    const scope = sha256(JSON.stringify([tool?.path, tool?.version, ocHome]))
    const r = await ocStatus(scope, refresh, () => asked(() => opencodeAuth(tool?.path ?? null, tool?.version, ocHome)))
    return { auth: r.auth, read: { scope, sample: r.sample } }
  },
  antigravity: async ({ tool, home, env }) => {
    return {
      auth: await asked(() => antigravityAuth(tool?.path ?? null, keySet(AGENT_TRAITS.antigravity.key.env, env), home)),
    }
  },
  grok: async ({ tool, home, env }) => {
    return { auth: await asked(() => grokAuth(tool?.path ?? null, keySet(AGENT_TRAITS.grok.key.env, env), home)) }
  },
}

// agentEnv: an agent's env as its chats get it, secrets resolved.
export async function hostStatus(
  home: string,
  s: HostSettings,
  env: () => Record<string, string>,
  agentEnv: (a: AgentKind) => Record<string, string>,
  shared: Record<string, string>,
  refresh = false,
): Promise<HostStatus & { loginReads: Partial<Record<AgentKind, { scope: string; sample: number }>> }> {
  let forgeEnv: Record<string, string> = {}
  try {
    forgeEnv = env() // GH_TOKEN or GITLAB_TOKEN may be a secret, as for pr.list
  } catch {}
  const acpP = findAllAcp(home, s, refresh)
  const tools = await findTools(s, refresh)
  // Each forge CLI whose port hostd has: its login, its version among the facts.
  const forgesP = Promise.all(
    FORGE_CLIS.flatMap((bin) => {
      const f = FORGE_PORTS[FORGE_CLI[bin].forge]
      if (!f.auth) return []
      let p = refresh ? undefined : forgeLast.get(f.kind)
      if (!p)
        forgeLast.set(
          f.kind,
          (p = asked(() => f.auth!(tools[bin]?.path ?? null, forgeEnv)).then((a) => ({ logins: [], ...a }))),
        )
      const v = tools[bin]?.version
      return [
        p.then((a): [ForgeKind, ForgeAuth] => [
          f.kind,
          { ...a, info: [...(v ? [['version', v] as [string, string]] : []), ...(a.info ?? [])] },
        ]),
      ]
    }),
  ).then((x) => {
    const out: Partial<Record<ForgeKind, ForgeAuth>> = {}
    for (const [k, a] of x) out[k] = a
    return out
  })
  const policyP = Promise.all(
    AGENTS.map((a) => policyOf(a, tools[a]?.path, () => ({ ...homeEnv(s, a), ...agentEnv(a) }), refresh)),
  )
  const reads = await Promise.all(
    AGENTS.map((a) => AUTHS[a]({ tool: tools[a], home: homeEnv(s, a), env: () => agentEnv(a), shared }, s, refresh)),
  )
  const forges = await forgesP
  // The other agents' checks can outlast a refresh of a kept reading.
  const current = reads.map((r) => {
    const { read } = r,
      cached = read && ocDone.peek(read.scope)
    return read && cached && cached.sample > read.sample
      ? { auth: cached.auth, read: { ...read, sample: cached.sample } }
      : r
  })
  const policy = await policyP
  const agents = Object.fromEntries(
    AGENTS.map((a, i) => {
      const x = current[i]!.auth
      const v = tools[a]?.version
      const configFile = x.configFile ?? configFiles(envOf(s, a, shared))[a]
      return [
        a,
        {
          ...x,
          info: [...(v ? [['version', v] as [string, string]] : []), ...(x.info ?? [])],
          ...(configFile && { configFile }),
          ...(!agentOn(s, a) && { off: true as const }),
          ...(policy[i] && { policy: policy[i] }),
        },
      ]
    }),
  ) as HostStatus['agents']
  return {
    loginReads: Object.fromEntries(AGENTS.flatMap((a, i) => (current[i]!.read ? [[a, current[i]!.read]] : []))),
    tools,
    agents,
    acp: await acpP,
    forges,
  }
}

export async function hostInfo(busy: HostInfo['busy']): Promise<HostInfo> {
  // floorplan is a plugin, no binary: host.status reads its install.
  const v = await Promise.all(
    TOOLS.map(async (t) => (t === 'floorplan' ? null : toolVersion(t, toolPath(t) ?? undefined))),
  )
  return {
    version: VERSION,
    platform: `${process.platform}-${process.arch}`,
    tools: Object.fromEntries(TOOLS.map((t, i) => [t, v[i] ?? null])) as HostInfo['tools'],
    pid: process.pid,
    busy,
    home: userHome(),
    ...(process.getuid?.() === 0 && { root: true as const }),
  }
}
