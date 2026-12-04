import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Socket } from 'bun'

import { adapterOf, loginOf, modules } from '../adapters/index.ts'
import { opencodeAuthOf } from '../adapters/opencode.ts'
import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { ttlCache } from '../cache.ts'
import { envOver } from '../env-over.ts'
import { claudeAuthStatus, claudePlugins } from '../external-schema.ts'
import { lifetime } from '../lifetime.ts'
import { PARAMS } from '../params-schema.ts'
import {
  isV1,
  NEEDS_V2,
  AGENTS,
  ALIVE,
  type AdapterEvent,
  type AdapterFactory,
  type AgentLogin,
  type AgentAuth,
  type AgentKind,
  type Account,
  type AgentProvider,
  type AgentUsage,
  type HostInfo,
  type HostSettings,
  type HostStatus,
  type LoginPolicy,
  type ListCommands,
  type ListModels,
  type ListUsage,
  type ReadLoginPolicy,
  type Method,
  type Notifications,
  type Params,
  type Result,
  type RpcRequest,
  type Session,
  type SessionEvent,
  type Tool,
  type ToolStatus,
  type UsageWindow,
  AGENT_METHODS,
  LOAD_EVERY_MS,
  agentOn,
  ONCE,
  settled,
  HostError,
  TYPESAFE_KEY,
  VERSION,
  withCharge,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
} from '../protocol.ts'
import { isObj, parse } from '../settings-schema.ts'
import type { TicketView } from '../tickets.ts'
import { resolveAccount } from './accounts.ts'
import { createArchive } from './archive.ts'
import { authProbe } from './auth-probe.ts'
import { createBlobs } from './blob.ts'
import { createOutbox } from './board-store.ts'
import { createCheckpoints } from './checkpoints.ts'
import { ensureHome, openDb } from './db.ts'
import { typesafeModels } from './decide.ts'
import { createFactory } from './factory.ts'
import { lockNow } from './flock.ts'
import { gitSigning } from './git.ts'
import { createHostOps } from './host-ops.ts'
import { createHubMember, dropHubKeys } from './hub-member.ts'
import { createHub } from './hub.ts'
import { createImages } from './images.ts'
import { createKitAgent } from './kit-agent.ts'
import { createKitLibrary } from './kit-library.ts'
import { createKitRun } from './kit-run.ts'
import { createKits } from './kits.ts'
import { eventBytes, fit, HEAVY, limits } from './limits.ts'
import { watchLoginLoss } from './login-loss.ts'
import { createMarketplaces } from './marketplaces.ts'
import { createMcpRelay } from './mcp-relay.ts'
import { createMcpRunner } from './mcp-run.ts'
import { createOnce, PRUNE_MS } from './once.ts'
import { startedByUs } from './peer.ts'
import { workspacePorts } from './ports.ts'
import { agentHome, pipeWrite, reloadPath, runFile, which } from './proc.ts'
import { createPrs } from './prs.ts'
import { capRedacted } from './redact.ts'
import { claudeHome, createRemote, homeOverride, type Remote } from './remote.ts'
import { createRestore, restoreTrees, takeRestore } from './restore.ts'
import { createReview } from './review.ts'
import { createScripts } from './scripts.ts'
import { BOARD_TOOLS } from './sessions-board.ts'
import { listDirs } from './sessions-workspaces.ts'
import { createSessions } from './sessions.ts'
import { type Broadcast, createSettings, usesSecret } from './settings.ts'
import { hostProcs, hostSystem, sampleHist } from './system.ts'
import { hostTerms, termKill, termProcess } from './terms.ts'
import { createTrackers } from './trackers.ts'
import { toolUpdates, viaOf } from './updates.ts'
import { createScanner } from './usage-scan.ts'
import { settlePending, spentOf, usageByBranch, usageReport } from './usage.ts'
import { createVault } from './vault.ts'
import { createViews } from './views.ts'

interface Conn {
  dec: TextDecoder
  buf: string
  out: Uint8Array[] // unsent messages, flushed on drain
  outBytes: number
  subs: Set<string>
  silence: Timer // ALIVE.deadMs without a byte from it: closed (a hung client); each chunk restarts it
  ours?: boolean // the client is a process this hostd started (peer.ts); asked on its first method past AGENT_METHODS
  load?: boolean // it asked for the load notification (host.load)
  forgot?: true // open when host.forget came: its vault.secrets is refused
  term?: ReturnType<typeof termProcess> // term.attach: its bytes are this process's, and no RPC
}
const TERM_OUT = 1 << 20 // a term.attach connection's queue past which its terminal waits
export { limits }
type Sock = Socket<Conn>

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
// fails or passes VERSION_MS is not kept: the next status asks again. refresh asks again whole.
const VERSION_MS = 3000
const LOGIN_MS = 15 * 60_000 // a device code's life
const versions = ttlCache<Promise<string | null>>(Infinity, 100)
async function toolVersion(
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
  let key: string
  try {
    const st = statSync(bin)
    key = `${tool}\0${bin}\0${st.mtimeMs}\0${st.size}`
  } catch {
    return probe()
  }
  const v = await versions.once(key, refresh, probe)
  if (v === null) versions.delete(key)
  return v
}

// Login state comes from the CLIs' own status commands; credential files are never opened. info: the
// details table, configFile: the agent's settings file (only its path: the user opens it in an editor).
// home: the agent's home-dir override (homeEnv), so a status reads the login its chats use.
async function claudeAuth(path: string | null, keySet: boolean, home: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'claude not found' }
  // Without the key, so the result shows the login itself; the key is reported as a warning.
  const r = await run([path, 'auth', 'status', '--json'], { ANTHROPIC_API_KEY: undefined, ...home })
  let j
  try {
    j = parse(claudeAuthStatus, JSON.parse(r!.out), 'claude auth status')
  } catch {
    return { auth: 'unknown', detail: firstLine(r?.out ?? '') || 'claude auth status failed' }
  }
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

// github.com only, as the app's login. --json never carries the token (only --show-token would); the jq keeps
// state, account and where the token lives.
async function ghAuth(path: string | null, env: Record<string, string>): Promise<AgentAuth> {
  if (!path) return { auth: 'unknown', detail: 'gh not found' }
  // It asks GitHub: bounded on its own, so a slow API doesn't hold host.status.
  const r = await run(
    [
      path,
      'auth',
      'status',
      '--active',
      '--hostname',
      'github.com',
      '--json',
      'hosts',
      '--jq',
      '.hosts["github.com"][]? | [.state, .login, .tokenSource] | @tsv',
    ],
    env,
    5000,
  )
  if (r && r.code === null) return { auth: 'unknown', detail: 'gh auth status timed out' }
  if (r?.code !== 0) return { auth: 'unknown', detail: 'gh auth status failed (needs a gh with --json)' } // most likely an old gh
  const [state, login = '', source = ''] = r.out.includes('\t') ? r.out.split('\n')[0]!.split('\t') : []
  if (state === 'success')
    return {
      auth: 'ok',
      detail: login,
      info: [
        ['account', login],
        ['credentials', source],
      ],
    }
  return {
    auth: 'missing',
    detail: state ? `${login || 'token'}: ${state}` : 'not logged in; run `gh auth login` on this host',
  }
}
const ghLast = ttlCache<Promise<AgentAuth>>(60_000, 1)
const FACTORY_FULL_MS = 30_000 // factorySeen's backstop: a full pass this often, its inputs still or not
const UPDATES_TTL_MS = 3600_000

// opencode 2.3's `auth list --standalone` takes 5–20 s. Its answer is kept a minute from when it came, per path,
// version and env (a key set through duckdock is another env); an unknown one is not kept. A plain status waits for a
// run at most OC_WAIT_MS, then shows the last answer, or "slow"; one run per key at a time. A refresh (a login's check,
// the Refresh button) runs it again and waits for it whole; only the newest run's answer is kept (one started before a
// login may end after the check's).
type AuthReading = { auth: AgentAuth; sample: number }
const ocDone = ttlCache<AuthReading>(60_000, 100)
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

// A status command, or the tests' one answer (auth-probe.ts).
const asked = (f: () => Promise<AgentAuth>) => (authProbe.fixed ? Promise.resolve(authProbe.fixed) : f())

const TOOLS: Tool[] = ['git', 'tmux', 'gh', 'codegraph', 'graphify', 'floorplan', ...AGENTS]

// The home-dir override as the agent's chats get it (remote.ts homeOverride), as an env.
const homeEnv = (s: HostSettings, a: AgentKind): Record<string, string> =>
  ((v) => (v ? { [AGENT_TRAITS[a].homeEnv]: v } : {}))(homeOverride(s, a))

// A Claude Code plugin as a tool: its install in the plugins file of the claude home its chats get.
async function claudePlugin(id: string, s: HostSettings): Promise<ToolStatus | null> {
  const home = claudeHome(s)
  const f = join(home, 'plugins', 'installed_plugins.json')
  try {
    const i = parse(claudePlugins, JSON.parse(await readFile(f, 'utf8')), f).plugins?.[id]?.[0]
    return i ? { path: i.installPath, version: i.version ?? null } : null
  } catch {
    return null // no file: no plugins
  }
}

// Paths only: neither file is read. env: the host env layers over hostd's (secret refs left as they are);
// a path built from a ${secret:…} value is no path.
export function configFiles(env: Record<string, string | undefined>): Record<AgentKind, string | undefined> {
  const home = env.HOME || homedir()
  const oc = env.OPENCODE_CONFIG_DIR
    ? join(env.OPENCODE_CONFIG_DIR, 'opencode')
    : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode', 'opencode')
  const ok = (p: string) => (usesSecret(p) ? undefined : p)
  return {
    claude: undefined,
    codex: ok(join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')),
    opencode: ok(existsSync(`${oc}.jsonc`) ? `${oc}.jsonc` : `${oc}.json`),
    antigravity: undefined,
    grok: ok(join(agentHome('grok', env), 'config.toml')),
  }
}

async function findTools(s: HostSettings, refresh = false): Promise<HostStatus['tools']> {
  const found = await Promise.all(
    TOOLS.map(async (name) => {
      if (name === 'floorplan') return claudePlugin('floorplan@floorplan', s)
      const path =
        (isAgent(name) ? s.agents?.[name]?.binary : undefined) ?? which(isAgent(name) ? AGENT_TRAITS[name].exe : name)
      if (!path) return null
      const via = viaOf(path)
      return { path, version: await toolVersion(name, path, refresh), ...(via && { via }) }
    }),
  )
  return Object.fromEntries(TOOLS.map((t, i) => [t, found[i]!])) as HostStatus['tools']
}

// An agent's LoginPolicy (its module's loginPolicy), kept a minute per binary and env, as its chats get them; a failed
// read (a missing secret, an old CLI) is none, asked again next time. Not asked in tests (authProbe).
const policies = ttlCache<Promise<LoginPolicy | null>>(60_000, 100)
const POLICY_MS = 10_000
function policyOf(a: AgentKind, binary: string | undefined, env: () => Record<string, string>, refresh: boolean) {
  if (!AGENT_TRAITS[a].loginPolicy || !binary || authProbe.fixed) return Promise.resolve(null)
  const read: ReadLoginPolicy = async (o) => (await (await modules[a]()).loginPolicy?.(o)) ?? null
  try {
    const e = env()
    const key = createHash('sha256')
      .update(JSON.stringify([a, binary, e]))
      .digest('hex')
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
    const keySet = 'ANTHROPIC_API_KEY' in envOver({ process: process.env, shared, host: s, agent: 'claude' })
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
    const scope = createHash('sha256')
      .update(JSON.stringify([tool?.path, tool?.version, ocHome]))
      .digest('hex')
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
async function hostStatus(
  s: HostSettings,
  env: () => Record<string, string>,
  agentEnv: (a: AgentKind) => Record<string, string>,
  shared: Record<string, string>,
  refresh = false,
): Promise<HostStatus & { loginReads: Partial<Record<AgentKind, { scope: string; sample: number }>> }> {
  let ghEnv: Record<string, string> = {}
  try {
    ghEnv = env() // GH_TOKEN may be a secret, as for pr.list
  } catch {}
  const tools = await findTools(s, refresh)
  // One gh answer per 60 s: the login poll and every settings load would each wait on GitHub otherwise.
  let ghP = refresh ? undefined : ghLast.get('gh')
  if (!ghP) ghLast.set('gh', (ghP = asked(() => ghAuth(tools.gh?.path ?? null, ghEnv))))
  const policyP = Promise.all(
    AGENTS.map((a) => policyOf(a, tools[a]?.path, () => ({ ...homeEnv(s, a), ...agentEnv(a) }), refresh)),
  )
  const reads = await Promise.all(
    AGENTS.map((a) => AUTHS[a]({ tool: tools[a], home: homeEnv(s, a), env: () => agentEnv(a), shared }, s, refresh)),
  )
  const gh = await ghP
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
      const configFile = x.configFile ?? configFiles(envOver({ process: process.env, shared, host: s, agent: a }))[a]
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
    gh: {
      ...gh,
      info: [...(tools.gh?.version ? [['version', tools.gh.version] as [string, string]] : []), ...(gh.info ?? [])],
    },
  }
}

async function hostInfo(busy: HostInfo['busy']): Promise<HostInfo> {
  // floorplan is a plugin, no binary: host.status reads its install.
  const v = await Promise.all(TOOLS.map(async (t) => (t === 'floorplan' ? null : toolVersion(t))))
  return {
    version: VERSION,
    platform: `${process.platform}-${process.arch}`,
    tools: Object.fromEntries(TOOLS.map((t, i) => [t, v[i] ?? null])) as HostInfo['tools'],
    pid: process.pid,
    busy,
    home: process.env.HOME || homedir(),
    ...(process.getuid?.() === 0 && { root: true as const }),
  }
}

// An idle chat whose events a prune may drop: settled, no background task running (bg: Session.bg, held in memory),
// no message waiting or undelivered (Session.pending: a hold start's too) or queued, and none the factory line needs (named).
export const prunable = (s: Pick<Session, 'status' | 'pending'>, bg: number, named: boolean, queued = false) =>
  settled(s.status) && !s.pending && !queued && !bg && !named
// Starts hostd on <home>/hostd.sock. Returns null when another hostd holds <home>/hostd.lock: it runs, or starts.
// onShutdown runs after host.shutdown stopped the server (hostd main exits the process).
export async function startServer(
  home: string,
  factory: (a: AgentKind) => AdapterFactory = adapterOf,
  onShutdown = () => {},
  lister: (a: AgentKind) => ListModels = (a) => async (o) => (await modules[a]()).listModels(o),
  usager: (a: AgentKind) => ListUsage = (a) => async (o) => (await modules[a]()).usage(o),
  commander: (a: AgentKind) => ListCommands = (a) => async (o) => (await modules[a]()).listCommands(o),
  ours: (fd: number) => boolean = startedByUs, // a test whose own process is hostd spawns its clients as children
  loginer: (a: AgentKind) => AgentLogin | undefined = loginOf,
) {
  ensureHome(home)
  // First, before any side effect: two hostds started at once (two bridges) would each clean tmp and reap scripts.
  const lock = openSync(join(home, 'hostd.lock'), 'a', 0o600)
  if (!lockNow(lock)) return (closeSync(lock), null)
  const path = join(home, 'hostd.sock')
  if (existsSync(path)) unlinkSync(path) // a dead hostd's: a live one holds the lock
  const tmp = join(home, 'tmp') // git snapshot indexes; whatever is here was left by a killed hostd
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { mode: 0o700 })

  const conns = new Set<Sock>()
  const flush = (s: Sock) => {
    const d = s.data
    while (d.out.length) {
      const c = d.out[0]!
      const n = Math.max(s.write(c), 0)
      d.outBytes -= n
      if (n < c.length) return void (d.out[0] = c.subarray(n))
      d.out.shift()
    }
  }
  const send = (s: Sock, msg: unknown) => {
    if (!conns.has(s)) return
    let line = new TextEncoder().encode(JSON.stringify(msg) + '\n')
    // One message over the cap would cut the connection again on every retry: an answer becomes an error saying
    // so, a notification is dropped (never an event: those come fitted, see fit).
    if (line.length > limits.outBytes) {
      const id = (msg as { id?: unknown }).id
      if (id === undefined)
        return console.warn(
          `duckdock hostd: dropped a ${line.length >> 20} MB ${(msg as { method?: string }).method} notification`,
        )
      line = new TextEncoder().encode(
        JSON.stringify({
          id,
          error: {
            code: -32000,
            message: `answer too large (${line.length >> 20} MB); ask for less (session.events takes limit)`,
          },
        }) + '\n',
      )
    }
    s.data.out.push(line)
    s.data.outBytes += line.length
    flush(s)
    if (s.data.outBytes > limits.outBytes) drop(s)
  }
  // A connection gone, or closed by hostd: its offers and asks end now, not at Bun's close after terminate().
  const gone = (s: Sock) => {
    clearTimeout(s.data.silence)
    conns.delete(s)
    trackers.closed(s)
    relay.closed(s)
    member.closed(s)
  }
  const drop = (s: Sock) => (gone(s), s.terminate())
  // Once the answer is written: s is term's, and takes no RPC, ping or broadcast. A client that does not keep up is not
  // read for, so tmux pauses the terminal.
  const termPipe = (s: Sock, term: ReturnType<typeof termProcess>) => {
    s.data.term = term
    queueMicrotask(async () => {
      gone(s)
      const err = new Response(term.stderr).text()
      const put = (b: Uint8Array) => {
        s.data.out.push(b)
        s.data.outBytes += b.length
        flush(s)
      }
      for await (const b of term.stdout) {
        put(b)
        while (s.data.outBytes > TERM_OUT && s.readyState > 0) await Bun.sleep(20)
        if (s.readyState <= 0) break
      }
      // why it died: a line of no block, which term-control.ts keeps
      const why = (await Promise.race([err, Bun.sleep(500).then(() => '')])).trim()
      if (why) put(new TextEncoder().encode(`\n${why.split('\n').at(-1)}\n`))
      while (s.data.outBytes && s.readyState > 0) await Bun.sleep(20)
      s.end()
    })
  }

  const restored = takeRestore(home) // before the DB opens: a restore's state.db in place
  let trees: Promise<void> | undefined // a restored start's restoreTrees, while it runs
  const db = openDb(home)
  if (restored) (db.setSettings('hold', { on: true }), db.setSettings('trees', { on: true }))
  let remote: Remote | undefined // made once sessions are: it sends through them, they report to it
  let line: ReturnType<typeof createFactory> | undefined // the factory, as remote
  let viewsAt: ReturnType<typeof createViews> | undefined // views, as remote
  let review: ReturnType<typeof createReview> | undefined // as remote
  // Workspace.views: its dir's builds, while not archived.
  const withViews = (w: Workspace): Workspace => {
    const v = w.archivedAt ? [] : (viewsAt?.inDir(w.dir) ?? [])
    return v.length ? { ...w, views: v } : w
  }
  const broadcast: Broadcast = (method, params, clients) => {
    if (method === 'workspace') params = withViews(params as Workspace) as typeof params
    if (method === 'output' || method === 'pending' || method === 'live')
      return conns.forEach(
        (s) => s.data.subs.has((params as Notifications['output']).session) && send(s, { method, params }),
      )
    conns.forEach((s) => send(s, { method, params }))
    if (clients) return
    if (method === 'removed') {
      remote?.drop((params as Notifications['removed']).session)
      line?.onRemoved((params as Notifications['removed']).session)
      review?.onRemoved((params as Notifications['removed']).session)
    }
    if (method === 'workspace' && (params as Workspace).archivedAt) remote?.archived((params as Workspace).id)
    // a view's build and serve in a workspace archived (a folder one's dir stays) or removed: stopped with it
    if (method === 'workspace' && (params as Workspace).archivedAt) viewsAt?.stop((params as Workspace).dir)
    if (method === 'workspaceRemoved') viewsAt?.stopGone()
    if (method === 'session') line?.onSession(params as Session)
  }
  const settings = createSettings(db, home, broadcast)
  // What the host keeps: a ONCE row and an idle chat's events, the host's retentionDays after their end (off: for good),
  // read at each prune, after createSettings swept a saved value the schema refuses. Pruned at the start and every
  // PRUNE_MS (below).
  const keepMs = () => {
    const d = settings.retentionDays()
    return d === 'off' ? Infinity : d * 86_400_000
  }
  const once = createOnce(db.raw, Date.now, keepMs)
  // ponytail: script output goes to every client; subscribe per workspace if it gets chatty.
  const scripts = createScripts(db, settings, broadcast)
  const event = (e: SessionEvent) => {
    const fitted = fit(e)
    conns.forEach((s) => s.data.subs.has(e.session) && send(s, { method: 'event', params: fitted }))
    remote?.event(e)
    line?.onEvent(e)
    review?.onEvent(e)
    if (e.type === 'turn_end') (trackers.settled(e.session), void trackers.todos(e.session))
  }
  const blobs = createBlobs(tmp)
  const trackers = createTrackers<Sock>({
    home,
    settings,
    session: (id) => db.get(id),
    origin: (pid) => {
      const p = db.project(pid)
      return p && settings.approvedOrigin(p)
    },
    ask: (s, p) => send(s, { method: 'tracker.ask', params: p }),
    hub: (s) => member.joined(s),
    note: (ws) => db.ticketTodos(ws),
    setNote: (ws, v) => db.setTicketTodos(ws, v),
    factory: (id) => !!line?.holds(id),
    write: (id, op, args) => line!.write(id, op, args),
    verdict: (id) => db.sessionOpts(id).reviewer === true || !!db.sessionOpts(id).reviewOf, // a review's reviewer answers as the factory's
    reviewer: (id) => !!db.sessionOpts(id).reviewOf,

    builder: (id) => db.sessionOpts(id).factory === true && !db.sessionOpts(id).reviewer && !db.sessionOpts(id).role,
    doc: (id) => !!line?.documents(id),
    role: (id) => db.sessionOpts(id).factory === true && !!db.sessionOpts(id).role && !db.sessionOpts(id).product,
    product: (id) => db.sessionOpts(id).factory === true && db.sessionOpts(id).product === true,
    once,
  })
  const runner = createMcpRunner(
    () => {
      const { all, missing } = settings.mcp()
      return Object.fromEntries(Object.entries(all).filter(([n]) => !missing[n]))
    },
    settings.mcpEnv,
    home,
    settings.redact,
  )
  const relay = createMcpRelay<Sock>({
    run: runner,
    who: (t) => trackers.who(t),
    origin: (id) => {
      const s = db.get(id),
        p = s && db.project(s.workspace.projectId)
      return p && settings.approvedOrigin(p)
    },
    allowed: (id) => !db.sessionOpts(id).role && !db.sessionOpts(id).reviewOf && !db.sessionOpts(id).readOnly, // read-only chats: none
    skipped: () => {
      const { all, missing } = settings.mcp()
      return Object.entries(missing).map(([name, m]) => ({ name, repos: all[name]!.repos, missing: m }))
    },
    note: (id, text) => {
      const s = db.get(id)
      if (s) broadcast('notice', { workspace: s.workspace.id, text })
    },
    ask: (s, p) => send(s, { method: 'mcp.ask', params: p }),
  })
  // sshd reads this user's own file; another hostd of theirs (a test's, a second home) leaves it alone.
  const hubKeys = (drop: (key: string) => boolean) => {
    const user = process.env.HOME || homedir()
    if (home === join(user, '.duckdock'))
      dropHubKeys(join(user, '.ssh'), drop, (s) => console.error(`duckdock hostd: ${s}`))
  }
  const member = createHubMember<Sock>({
    get: () => db.settings('host').hub,
    set: (h) => {
      settings.setHost({ patch: { hub: h } })
      broadcast('member', { hub: db.settings('host').hub ?? null })
    },
    send: (s, p) => send(s, { method: 'hub.ask', params: p }),
    post: (s, p) => send(s, { method: 'hub.post', params: p }),
    outbox: createOutbox(db.raw),
    joined: () => sessions.handlesAgain(),
    keys: hubKeys,
  })
  // A blob's bytes for a kit, the blob gone.
  const takeBlob = (token: string) => {
    const b = readFileSync(blobs.path(token))
    blobs.remove(token)
    return b
  }
  const kitsChanged = () => (
    commandCache.clear(),
    mcpChanged(undefined),
    broadcast('kits', { library: false }),
    hub.kitsChanged(false)
  )
  // The host's one queue: tool installs and updates, the kits' calls and runs (host-ops.ts).
  const ops = createHostOps({
    changed: (l) => broadcast('hostOps', { ops: l }),
    lines: () => settings.secretLines(),
    env: (t) => (t === 'floorplan' ? homeEnv(settings.get({}).host, 'claude') : {}),
    status: async (t) => (await findTools(settings.get({}).host, true))[t],
    reload: () => reloadPath(console.error),
    updated: async () => updates({ refresh: true }),
  })
  const markets = createMarketplaces({
    home,
    host: () => db.settings('host'),
    env: () => settings.hostEnv().env,
    redact: (s) => settings.redact(s),
  })
  const kits = createKits({
    home,
    ops,
    pluginSkills: markets.pluginSkills,
    raw: db.raw,
    host: () => db.settings('host'),
    hasSecret: (n) => Object.hasOwn(settings.secretValues(), n),
    take: takeBlob,
    hold: (b) => blobs.info(blobs.hold(b)),
    secrets: () => [...settings.secretAll(), ...Object.values(vault.values()), ...vault.fileLines()],
    run: createKitRun({
      home,
      raw: db.raw,
      // the host env and the kit's secrets this host has, resolved: a missing one is left out, its run says so
      env: (names) =>
        settings.mcpEnv(
          Object.fromEntries(
            names.filter((n) => Object.hasOwn(settings.secretValues(), n)).map((n) => [n, `\${secret:${n}}`]),
          ),
        ),
      lines: settings.secretLines,
      redact: settings.redactStored,
      changed: () => (broadcast('kits', { library: false }), hub.kitsChanged(false)),
      plugins: markets,
      on: (a) => agentOn(db.settings('host'), a),
    }),
    changed: kitsChanged,
  })
  settings.kits.instructions = kits.instructions
  settings.kits.mcp = kits.mcp
  const vault = createVault({
    home,
    raw: db.raw,
    host: settings.secrets,
    // a vault secret moved: factory.list's text is redacted with it too
    changed: () => (broadcast('kits', { library: true }), hub.kitsChanged(true), factorySeen(true)),
    notPending: () => library.notPending(),
  })
  settings.vault.values = vault.values
  settings.vault.strays = vault.strays
  const kitsDir = (s: HostSettings) => s.kits?.dir ?? join(home, 'kits')
  const library = createKitLibrary({
    marks: join(home, 'library.json'),
    replaced: join(home, 'replaced'),
    vault: vault.dir,
    vaultFiles: () => vault.snapshot(),
    path: (t) => blobs.path(t),
    secrets: () => [...settings.secretAll(), ...Object.values(vault.values()), ...vault.fileLines()],
    dir: () => kitsDir(db.settings('host')),
    take: takeBlob,
    hold: blobs.hold,
    info: blobs.info,
    changed: () => (broadcast('kits', { library: true }), hub.kitsChanged(true)),
  })

  // Transcript roots: the agent's home dir (CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME) as hostd's env, the host settings and
  // each project's local settings and each chat's own session settings (live or archived) set it; unset, the default
  // under $HOME. A ${secret:…} one is no path.
  const chatEnvs = db.raw.query(`
    SELECT json_extract(opts, '$.env') AS env FROM sessions
    WHERE json_extract(opts, '$.env') IS NOT NULL
  `)
  const agentHomes = (a: 'claude' | 'codex' | 'grok') => {
    const h = db.settings('host')
    const chats = (chatEnvs.all() as { env: string }[]).map((r) => JSON.parse(r.env) as Record<string, string>)
    const set = [
      process.env,
      h.env,
      h.agents?.[a]?.env,
      ...db.projects().map((p) => db.settings(`local:${p.id}`).env),
      ...settings.repoLayers().map((r) => r.env),
      ...chats,
    ]
      .map((e) => e?.[AGENT_TRAITS[a].homeEnv])
      .filter((v): v is string => !!v && !usesSecret(v))
    return process.env[AGENT_TRAITS[a].homeEnv]
      ? set
      : [...set, join(process.env.HOME || homedir(), AGENT_TRAITS[a].homeDir)]
  }
  // As an agent of the host layers would run (a key in host settings is its account), in that config dir.
  const hostAccount = (a: AgentKind, dir?: string) => {
    let env: Record<string, string> = {}
    try {
      env = settings.listEnv(a).env
    } catch {} // a missing secret: hostd's own env
    return resolveAccount(a, {
      ...(process.env as Record<string, string>),
      ...env,
      ...(dir && { [AGENT_TRAITS[a].homeEnv]: dir }),
    })
  }
  const roots = () => ({
    claude: agentHomes('claude').map((d) => join(d, 'projects')),
    codex: agentHomes('codex').map((d) => join(d, 'sessions')),
    grok: agentHomes('grok').map((d) => join(d, 'sessions')),
  })
  const archive = createArchive({ home, db: db.raw, roots, hidden: () => vault.hidden() })
  const restore = createRestore({ home, roots })
  const scanner = createScanner({
    db: db.raw,
    dbApi: db,
    home,
    roots,
    account: hostAccount,
    running: (id) => sessions.turnStarted(id),
  })
  // Live rows a hostd stopped before their account resolved: the host's account now.
  void settlePending(db.raw, hostAccount)
  // host.shutdown's hold: this start, once, starts no chat by itself and halts the factory lines.
  const held = !!db.settings('hold').on
  const sessions = createSessions(
    db,
    home,
    factory,
    event,
    broadcast,
    settings,
    scripts,
    blobs,
    (agent, e) => liveUsage(agent, e),
    { ...trackers, servers: relay.specs },
    once.done,
    held,
  )
  remote = createRemote(db, { ...sessions, configure: (p) => sessions.configure(p, checkModel) }, settings.sharedEnv)
  remote.resume()
  const views = (viewsAt = createViews(settings, factory, home, {
    changed: (dir) => {
      for (const w of db.workspaces()) if (w.dir === dir && !w.archivedAt) broadcast('workspace', scripts.withRuns(w))
    },
    ended: (n) => broadcast('view', n),
  }))
  line = createFactory(
    db,
    sessions,
    settings,
    trackers.move,
    trackers.create,
    trackers.comment,
    trackers.get,
    trackers.release,
    trackers.list,
    views,
    trackers.write,
    // An out provider's probe: its usage read now with the project's env (uncached: agent.usage's is the host's), as
    // it comes; factory-policy's probed judges it.
    async (agent, project) => {
      const { env, binary, secrets } = settings.listEnv(agent, project)
      return timed(agent, (signal) => usager(agent)({ binary, env, cwd: home, signal })).catch((e) => ({
        windows: [],
        error: failure(e, secrets),
      }))
    },
    member,
    held,
  )
  if (held) db.deleteSettings('hold') // taken once both started held: a start that throws before keeps it
  // A workspace's view: in its dir, stage manual; port its last.
  const wsView = (id: WorkspaceId) => {
    const w = db.workspace(id),
      main = w && db.project(w.projectId)?.path
    if (!w || !main || w.archivedAt) throw new Error(`no workspace ${id}`)
    return {
      w,
      main,
      // its end told once, by the call that started it (one joined is the starter's to tell)
      build: (name: string) => {
        let started = false
        return views
          .run(w.projectId, main, w.dir, name, { ticket: '', range: '', stage: 'manual' }, () => (started = true))
          .then((v) => (started && views.ended({ at: { workspace: w.id }, v, ws: w.id }), v))
      },
    }
  }
  review = createReview(db, sessions, settings, () => signedOut())
  void scanner.run()

  // Runs f, aborting it when it takes longer than modelsTimeout.
  const timed = <T>(agent: AgentKind, f: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const ac = new AbortController()
    let timer: Timer | undefined
    const timeout = new Promise<never>((_, fail) => {
      timer = setTimeout(() => {
        ac.abort()
        fail(new Error(`no answer from ${agent} within ${limits.modelsTimeout / 1000} s`))
      }, limits.modelsTimeout)
    })
    return Promise.race([f(ac.signal), timeout]).finally(() => clearTimeout(timer))
  }
  const redact = settings.redact
  const failure = (e: unknown, secrets: Record<string, string>) =>
    capRedacted(String((e as Error)?.message ?? e), (x) => redact(x, secrets), 2000, 'head', '').trim()

  // agent.models: by agent + binary + cwd + env (hashed: it holds secrets). One listing per key at a time.
  type Models = Result<'agent.models'>
  // Its ttl is the listing's fetchedAt against limits.modelsTtl, read at each call; the cache bounds the keys.
  const modelCache = ttlCache<Models>(Infinity, 200)
  const modelRuns = new Map<string, Promise<Models>>()
  // A trust change stops the project's idle agents, to restart with it (sessions.trustChanged).
  const trusted = <T>(project: ProjectId, r: T) => (sessions.trustChanged(project), r)
  const listing = (agent: AgentKind, project?: ProjectId) => {
    // Not the user's home: an agent started there may look into its Music, Documents… (macOS consent prompts).
    const path = project === undefined ? home : db.project(project)?.path
    if (!path) throw new Error(`no project ${project}`)
    const { env, binary, secrets, trusted } = settings.listEnv(agent, project)
    const cwd = trusted ? path : home
    const key = createHash('sha256')
      .update(JSON.stringify([agent, binary, cwd, trusted, Object.entries(env).sort()]))
      .digest('hex')
    return { env, binary, secrets, cwd, untrusted: !trusted, key }
  }
  // An effort (or fast mode) the cached listing says the model lacks is refused; an unlisted model is the CLI's to judge.
  // So is an option id or value the listing lacks; options are always checked, listing first when nothing is cached.
  async function checkModel(
    agent: AgentKind,
    project: ProjectId,
    model?: string,
    effort?: string,
    fast?: boolean,
    options?: Record<string, string>,
  ) {
    let cached = modelCache.peek(listing(agent, project).key)
    if (!cached && options && Object.keys(options).length) {
      const r = await agentModels({ agent, project })
      if (r.error) throw new Error(`cannot check ${agent}'s options: ${r.error}`)
      cached = r
    }
    for (const [id, v] of Object.entries(options ?? {})) {
      const o = cached!.options?.find((x) => x.id === id)
      if (!o) throw new Error(`${agent} has no option ${id}`)
      if (!o.values.some((x) => x.id === v))
        throw new Error(`${o.name} has no value ${v}; one of ${o.values.map((x) => x.id).join(', ')}`)
    }
    const m = cached?.models.find((x) => (model === undefined ? x.isDefault : x.id === model))
    if (effort !== undefined && m && !m.efforts.includes(effort)) {
      throw new Error(`${m.id} takes no effort ${effort}${m.efforts.length ? `; one of ${m.efforts.join(', ')}` : ''}`)
    }
    if (fast && m && !m.fast) throw new Error(`${m.id} has no fast mode`)
  }
  function agentModels(p: Params<'agent.models'>): Models | Promise<Models> {
    const { env, binary, secrets, cwd, untrusted, key } = listing(p.agent, p.project)
    const hit = modelCache.peek(key) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.modelsTtl) return hit
    let run = modelRuns.get(key)
    if (!run) {
      run = timed(p.agent, (signal) => lister(p.agent)({ binary, env, cwd, signal, untrusted }))
        .then(
          (l) => {
            const r = { ...l, fetchedAt: Date.now() }
            modelCache.set(key, r)
            return r
          },
          (e) => ({ models: [], error: failure(e, secrets), fetchedAt: Date.now() }),
        )
        .finally(() => modelRuns.delete(key))
      modelRuns.set(key, run)
    }
    return run
  }

  // agent.commands: as agent.models, same key and lifetime.
  type Commands = Result<'agent.commands'>
  const commandCache = ttlCache<Commands>(Infinity, 200)
  const commandRuns = new Map<string, Promise<Commands>>()
  function agentCommands(p: Params<'agent.commands'>): Commands | Promise<Commands> {
    const { env, binary, secrets, cwd, untrusted, key } = listing(p.agent, p.project)
    const hit = commandCache.peek(key) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.modelsTtl) return hit
    let run = commandRuns.get(key)
    if (!run) {
      run = timed(p.agent, (signal) => commander(p.agent)({ binary, env, cwd, signal, untrusted }))
        .then(
          (commands) => {
            const r = { commands, fetchedAt: Date.now() }
            commandCache.set(key, r)
            return r
          },
          (e) => ({ commands: [], error: failure(e, secrets), fetchedAt: Date.now() }),
        )
        .finally(() => commandRuns.delete(key))
      commandRuns.set(key, run)
    }
    return run
  }

  // agent.providers: an agent's provider catalog with this host's connections, from the user's home with the env its
  // chats get; kept as agent.models is, refresh after a key changes. One without providers of its own (AGENT_TRAITS)
  // lists none, its module unloaded.
  const providerCache = ttlCache<Promise<AgentProvider[]>>(limits.modelsTtl, 100)
  const agentProviders = (p: Params<'agent.providers'>) =>
    providerCache.once(p.agent, p.refresh, () => {
      const { env, binary, secrets } = settings.listEnv(p.agent)
      const list = async (signal: AbortSignal) =>
        AGENT_TRAITS[p.agent].providers
          ? ((await (await modules[p.agent]()).providers?.({ binary, env, cwd: home, signal })) ?? [])
          : []
      return timed(p.agent, list).catch((e) => {
        throw new Error(failure(e, secrets))
      })
    })

  // agent.usage: per agent (the host's account), from the user's home with the host layers' env.
  const usageCache = ttlCache<AgentUsage>(Infinity, 50) // by agent; a stale one still carries a live update (peek)
  const usageRuns = new Map<AgentKind, Promise<AgentUsage>>()
  // Credits with nothing to show: no balance, nothing used, no limit. A reading carries none then.
  const blank = (c: NonNullable<AgentUsage['credits']>) =>
    !c.unlimited && !Number(c.balance ?? 0) && !c.used && !c.limit
  const shown = (u: AgentUsage): AgentUsage => {
    if (!u.credits || !blank(u.credits)) return u
    const { credits: _, ...rest } = u
    return rest
  }
  // An API key's spend, read fresh each time: never in usageCache.
  const withSpent = (agent: AgentKind, u: AgentUsage): AgentUsage =>
    u.account?.kind === 'apiKey' && u.account.id ? { ...u, spent: spentOf(db.raw, agent, u.account.id, Date.now()) } : u
  function agentUsage(p: Params<'agent.usage'>): AgentUsage | Promise<AgentUsage> {
    const hit = usageCache.peek(p.agent) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.usageTtl) return withSpent(p.agent, hit)
    let run = usageRuns.get(p.agent)
    if (!run) {
      const { env, binary, secrets } = settings.listEnv(p.agent)
      const who = hostAccount(p.agent).catch(() => null)
      run = timed(p.agent, (signal) => usager(p.agent)({ binary, env, cwd: home, signal }))
        .then(
          (u) => redact(u, secrets),
          (e) => ({ windows: [], error: failure(e, secrets) }),
        )
        .then(async (u: Omit<AgentUsage, 'fetchedAt'>) => withAccount(u, await who))
        .then((u) => {
          const r = shown({ ...u, fetchedAt: Date.now() })
          usageCache.set(p.agent, r)
          return r
        })
        .finally(() => usageRuns.delete(p.agent))
      usageRuns.set(p.agent, run)
    }
    return run.then((u) => withSpent(p.agent, u))
  }
  // agent.login: a sign-in this host runs, with the host layers' env (the home its chats use). Its end goes to every
  // client; a good one reads the agent's usage again. Given up after LOGIN_MS; a stop ends those still open.
  const signins = new Map<string, () => void>()
  async function agentLogin(p: Params<'agent.login'>) {
    const f = loginer(p.agent)
    if (!f) throw new HostError('refused', `${p.agent} signs in through its CLI`)
    const { env, binary, secrets } = settings.listEnv(p.agent)
    const l = await f({ binary, env, cwd: home }, p.how).catch((e) => {
      throw new Error(failure(e, secrets))
    })
    const id = crypto.randomUUID()
    const late = setTimeout(l.cancel, LOGIN_MS)
    signins.set(id, () => (clearTimeout(late), l.cancel()))
    void l.done.then((r) => {
      clearTimeout(late)
      signins.delete(id)
      broadcast('login', { id, ...redact(r, secrets) })
      if (r.ok)
        void Promise.resolve(agentUsage({ agent: p.agent, refresh: true })).then((usage) =>
          broadcast('usage', { agent: p.agent, usage }),
        )
    })
    return { id, url: l.url, ...(l.code && { code: l.code }) }
  }
  // The login's id, name and plan facts onto the adapter's reading: the login's plan name wins over the adapter's
  // (claude's SDK says "max" for Ultra). Only a subscription's label is a plan; a key's is its provider.
  function withAccount(u: Omit<AgentUsage, 'fetchedAt'>, a: Account | null): Omit<AgentUsage, 'fetchedAt'> {
    if (!a || a.id === 'unknown') return u
    const { id, kind, label, email, tier, org, role } = a
    const own = settings.get({}).host.accounts?.[`${a.agent}:${id}`],
      name = own?.name
    const billing = withCharge(a.billing, own?.charge, Date.now())
    const plan = kind === 'subscription' ? (label ?? u.account?.plan) : u.account?.plan
    return {
      ...u,
      account: {
        kind: u.account?.kind ?? kind,
        ...u.account,
        id,
        ...(plan && { plan }),
        ...((email ?? u.account?.email) && { email: email ?? u.account?.email }),
        ...(name && { name }),
        ...(tier && { tier }),
        ...(org && { org }),
        ...(role && { role }),
        ...(billing && { billing }),
      },
    }
  }
  // A running chat's update: windows replace theirs by label, credits replace; everyone is told.
  // A live update often has no percentage (claude's rate_limit_event while allowed): the last known one stays, and
  // with none read yet (hostd just started) the full reading is fetched, else its fresh cache would hide it.
  function liveUsage(agent: AgentKind, e: Extract<AdapterEvent, { type: 'usage' }>) {
    const cached = usageCache.peek(agent),
      old = cached ?? { windows: [], fetchedAt: 0 }
    if (!cached && !usageRuns.has(agent))
      void Promise.resolve(agentUsage({ agent, refresh: true })).then((usage) => broadcast('usage', { agent, usage }))
    const known = (x: UsageWindow) => x.usedPercent ?? old.windows.find((w) => w.label === x.label)?.usedPercent ?? null
    const windows = [
      ...old.windows.filter((w) => !e.windows.some((x) => x.label === w.label)),
      ...e.windows.map((x) => ({ ...x, usedPercent: known(x) })),
    ]
    const { error: _, ...rest } = old
    const usage = shown({
      ...rest,
      windows,
      ...(e.credits && { credits: e.credits }), // blank ones replace the old too, then go
      fetchedAt: Date.now(),
      live: true,
    })
    usageCache.set(agent, usage)
    broadcast('usage', { agent, usage: withSpent(agent, usage) })
  }

  const prs = createPrs({ db, settings, sessions, failure })
  const life = lifetime()
  const hub = createHub(
    home,
    (s) => console.error(`duckdock hostd: hub: ${s}`),
    (strict) => settings.trackers(strict),
    db.raw,
    (l) => broadcast('hub.lines', l),
    () => db.settings('dock'),
    runner,
    // the kit and blob methods it calls read no connection: none is theirs
    (m, p) => Promise.resolve(handlers[m](p, null as never)),
    (p) => sessions.boardRelay(p),
    settings.copy,
  )
  const kitAgent = createKitAgent({
    library,
    chat: (t) => db.get(sessions.chatCaller(t))!,
    opts: (s) => db.sessionOpts(s.id),
    at: (s, path) => sessions.fileIn(s.workspace, path).real,
    hubbed: () => member.hubbed(),
  })
  // This host's feed posts: to its members if it is a hub, else to its hub (hub-member.ts outbox), else nowhere.
  sessions.boardRelayTo((p) => void (hub.post(p) || member.post(p)))
  // Its chats' handles: from its line if it is a hub, else from its hub (DD-237), else this host's alone.
  sessions.handlesVia((q) => hub.handle(q) ?? member.handle(q))
  life.add(hub.stop)
  life.add(() => signins.forEach((cancel) => cancel()))
  // The host env layer for git's network calls; a missing secret leaves hostd's own env, as gh's callers do.
  const netEnv = () => {
    try {
      return settings.hostEnv()
    } catch {
      return { env: {}, secrets: {} }
    }
  }
  const checkpoints = createCheckpoints({
    db,
    settings: settings.checkpoints,
    home,
    hostEnv: netEnv,
    log: (s) => console.error(`duckdock hostd: ${s}`),
    paused: () => trees !== undefined,
  })
  life.add(checkpoints.stop)
  life.every(
    limits.checkpointTickMs,
    () => checkpoints.tick().catch((e: Error) => console.error(`duckdock hostd: checkpoints: ${e.message}`)),
    { unref: true },
  )
  life.every(
    limits.prPollMs,
    () => hub.tick().catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`)),
    {
      unref: true,
    },
  )
  life.add(runner.stop)
  // autoArchiveOnMerge with no client listing PRs (prs.ts poll).
  life.every(limits.prPollMs, prs.poll, { unref: true })

  // factory {project} when a project's part of factory.list changed: whatever wrote it (a call, the line's own tick, a
  // settings file), the list says so. Compared only while a client is connected, and built only when what it reads
  // moved: another connection's commit (data_version), the factory tables' own writes (rev), a project's settings rows,
  // file or git config (settings.stamp), an item going to PR (memory); a chat's events and rows move none of them.
  // Every FACTORY_FULL_MS a full pass anyway, for an item's usageLimit, which moves none of these: its chat's limit row,
  // written in sessions, and canSchedule, false once resetAt passes with no write (sessions-limits.ts limitOf).
  const factoryMarks = new Map<string, number | bigint>()
  let factoryGate = '',
    factoryAt = 0
  // all: after a factory call, whose write this pass's gate may predate.
  const factorySeen = (all = false) => {
    if (!conns.size || !line) return
    const ps = db.projects()
    const g = [line.rev(), line.goingToPr(), ...ps.map((p) => settings.stamp(p.id))].join(',')
    if (!all && g === factoryGate && Date.now() - factoryAt < FACTORY_FULL_MS) return
    factoryGate = g
    factoryAt = Date.now()
    const l = line.list({}),
      by = <T extends { project: string }>(xs: T[]) => Map.groupBy(xs, (x): string => x.project),
      [items, log, decisions, lessons] = [by(l.items), by(l.log), by(l.decisions), by(l.lessons)]
    for (const { id } of ps) {
      const m = Bun.hash(
        JSON.stringify([
          items.get(id) ?? [],
          log.get(id) ?? [],
          decisions.get(id) ?? [],
          lessons.get(id) ?? [],
          l.configured[id],
          l.settingsError?.[id],
          l.admission[id],
          l.signoff?.[id],
          l.releases[id],
          l.halted[id],
          l.paused.includes(id),
          l.providers,
        ]),
      )
      if (factoryMarks.get(id) !== m) broadcast('factory', { project: id })
      factoryMarks.set(id, m)
    }
  }
  life.every(2000, () => factorySeen(), { unref: true })
  life.every(PRUNE_MS, prune, { unref: true }) // as at the start, on an idle host too
  // The load, sampled and sent while a connection asked for it (host.load): an agent's MCP or a hub's link does not.
  const loadTick = async () => {
    const to = [...conns].filter((s) => s.data.load),
      load = await sampleHist(to.length > 0)
    if (load) for (const s of to) if (conns.has(s)) send(s, { method: 'load', params: { load } })
  }
  life.every(LOAD_EVERY_MS, () => void loadTick().catch(() => {}), { unref: true })

  // ALIVE: a ping to each connection; one silent for deadMs (its silence timer) is closed, its tracker and MCP offers
  // with it.
  let pings = 0
  life.every(
    ALIVE.pingMs,
    () => {
      const n = ++pings
      for (const s of conns) send(s, { method: 'ping', params: { n } })
    },
    { unref: true },
  )

  // tool.updates: one check at a time; an ask while one runs (the app's, as an update's refresh is under way) gets it.
  type Updates = Result<'tool.updates'>
  let updCache: Updates | undefined, updRun: Promise<Updates> | undefined
  function updates(p: Params<'tool.updates'>): Updates | Promise<Updates> {
    if (updRun) return updRun
    if (updCache && !p.refresh && Date.now() - updCache.fetchedAt < UPDATES_TTL_MS) return updCache
    return (updRun = findTools(settings.get({}).host)
      .then((tools) => toolUpdates(tools))
      .then((r) => {
        const x = { ...r, fetchedAt: Date.now() }
        updCache = r.error ? undefined : x // a failure is asked again next time, and drops an older cache
        return x
      })
      .finally(() => (updRun = undefined)))
  }

  const busy = () => ({ sessions: sessions.busy(), scripts: scripts.running() })
  // The MCP servers changed (a layer, a secret): a server changed or gone stops; the members get the new list.
  // Only when they did: the servers, what they miss, the env they resolve over, or a secret one of them names (a
  // rotated value). Each client's connect sets secrets: a re-offer for each would re-sync every hub member.
  const mcpNow = () => JSON.stringify([settings.mcp(), settings.baseEnv()])
  let mcpWas = mcpNow()
  const mcpChanged = <T>(r: T, ...secrets: string[]) => {
    const now = mcpNow()
    if (now === mcpWas && !secrets.some((n) => now.includes(`\${secret:${n}}`))) return r
    mcpWas = now
    relay.forget()
    runner.prune()
    void hub.trackersChanged()?.catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`))
    return r
  }
  const observeLogin = watchLoginLoss()
  let loginCheck = 0
  // The agents whose login or program is gone (host.status), kept a minute or till a login's check: a task's pick leaves them out.
  const outLast = ttlCache<Promise<AgentKind[]>>(60_000, 1)
  const signedOut = () =>
    outLast.once('', false, async () => {
      const { agents, tools } = await handlers['host.status']({}, null as never)
      return AGENTS.filter(
        (a) => agents[a].auth === 'missing' || (!tools[a]?.version && agents[a].auth === 'unknown' && !authProbe.fixed),
      )
    })
  const handlers: { [M in Method]: (p: Params<M>, s: Sock) => Result<M> | Promise<Result<M>> } = {
    'host.info': async () => {
      const members = hub.members()
      const joined = db.settings('host').hub
      return {
        ...(await hostInfo(busy())),
        ...(members.length && { hub: members, hubSince: hub.since() }),
        ...(joined && { member: joined }),
        ...(restored && { restored }),
        ...(db.settings('trees').on && { trees: true as const }),
      }
    },
    'host.shutdown': (p) => {
      const b = busy()
      if (!p.force && b.sessions + b.scripts)
        throw new Error(
          `hostd is busy: ${b.sessions} chats working or with background tasks, ${b.scripts} running scripts`,
        )
      if (p.hold) db.setSettings('hold', { on: true })
      // after the reply is written. A stop that fails leaves this hostd running: no hold for a later start.
      setTimeout(
        () =>
          void server.stop().then(onShutdown, (e: Error) => {
            if (p.hold) db.deleteSettings('hold')
            console.error(`duckdock hostd: shutdown: ${e.message}`)
          }),
      )
      return {}
    },
    'project.add': sessions.projectAdd,
    'project.match': sessions.projectMatch,
    'project.clone': sessions.projectClone,
    'project.create': sessions.projectCreate,
    'fs.mkdir': sessions.fsMkdir,
    'gh.repos': sessions.ghRepos,
    'project.list': sessions.projectList,
    'fs.list': listDirs,
    'project.remove': sessions.projectRemove,
    'project.rename': sessions.projectRename,
    'project.order': sessions.projectOrder,
    'project.setTrust': (p: Params<'project.setTrust'>) => trusted(p.project, settings.setTrust(p)),
    'project.branches': sessions.projectBranches,
    'project.setRemote': (p: Params<'project.setRemote'>) => settings.setRemote(p),
    'workspace.create': sessions.workspaceCreate,
    'workspace.list': async (p) => (await sessions.workspaceList(p)).map(withViews),
    'workspace.rename': sessions.workspaceRename,
    'workspace.remove': sessions.workspaceRemove,
    'workspace.archive': sessions.workspaceArchive,
    'workspace.restore': sessions.workspaceRestore,
    'workspace.switch': sessions.workspaceSwitch,
    'workspace.export': sessions.workspaceExport,
    'workspace.import': (p) => sessions.workspaceImport(p, checkModel),
    'workspace.diff': sessions.workspaceDiff,
    'workspace.revert': sessions.workspaceRevert,
    'workspace.files': sessions.workspaceFiles,
    'workspace.read': sessions.workspaceRead,
    'workspace.blob': sessions.workspaceBlob,
    'workspace.artifacts': sessions.workspaceArtifacts,
    'artifact.threads': sessions.artifactThreads,
    'artifact.comment': sessions.artifactComment,
    'artifact.resolve': sessions.artifactResolve,
    'workspace.status': sessions.workspaceStatus,
    'workspace.review': (p) => review!.start(p),
    'workspace.review_dismiss': (p) => review!.dismiss(p),
    'workspace.git': sessions.workspaceGit,
    'workspace.history': sessions.workspaceHistory,
    'session.create': (p) => sessions.create(p, checkModel),
    'session.configure': (p) => sessions.configure(p, checkModel),
    'session.rename': sessions.rename,
    'session.rewind': sessions.rewind,
    'session.fork': (p) => sessions.fork(p, checkModel),
    'session.return': sessions.return,
    'session.import': sessions.import,
    'session.list': sessions.list,
    // never a relay; the human's own send
    'session.send': (p) => (sessions.boardHuman(p.session), sessions.send(p, { queue: true })),
    'session.queue': sessions.queue,
    'session.image': sessions.image,
    'session.file': sessions.file,
    'session.shell': sessions.shell,
    'session.interrupt': sessions.interrupt,
    'session.resumeLimit': sessions.resumeLimit,
    'session.scheduleLimit': sessions.scheduleLimit,
    'session.approve': sessions.approve,
    'session.answer': sessions.answer,
    'session.deliver': sessions.deliver,
    'session.compact': sessions.compact,
    'session.commands': sessions.commands,
    'session.taskOutput': sessions.taskOutput,
    'session.stopTask': sessions.stopTask,
    'session.mcpRestart': sessions.mcpRestart,
    'session.search': sessions.search,
    'session.events': (p, s) => {
      // The newest that fit, as they go out (redacted, fitted): redaction can make stored events larger.
      const evs = sessions.events(p, eventBytes()).map(fit)
      let i = evs.length,
        n = 0
      while (i > 0 && (n += Buffer.byteLength(JSON.stringify(evs[i - 1])) + 1) <= eventBytes()) i--
      const backlog = evs.slice(Math.min(i, Math.max(evs.length - 1, 0)))
      // same tick as the read: no gap, no duplicate; a new subscriber gets the chat's open live blocks whole (liveAgain),
      // not a catch-up read again
      if (p.before === undefined && !s.data.subs.has(p.session))
        (s.data.subs.add(p.session), sessions.liveAgain(p.session))
      return backlog
    },
    'session.dump': (p) => {
      const e = sessions.events({ session: p.session, since: p.seq - 1, before: p.seq + 1 })[0] as
        | Record<string, unknown>
        | undefined
      if (!e) throw new Error(`no event ${p.seq} in session ${p.session}`)
      const path = join(tmp, `event-${p.session}-${p.seq}.txt`)
      const text = (HEAVY[e.type as SessionEvent['type']] ?? [])
        .filter((k) => e[k] != null)
        .map((k) => `── ${k} ──\n${typeof e[k] === 'string' ? e[k] : JSON.stringify(e[k], null, 2)}\n`)
      writeFileSync(path, text.join('\n'), { mode: 0o600 })
      return { path }
    },
    'session.release': sessions.release,
    'session.reclaim': sessions.reclaim,
    'session.remove': sessions.remove,
    async 'session.archive'(p) {
      const s = db.get(p.session)
      if (s && line?.onLine(s.id)) throw new Error(`chat ${s.title} works for a factory item; resolve the item first`)
      await sessions.archive(p) // its subchats too
      for (const c of db.list()) if (c.parent === p.session) await remote.set({ session: c.id, on: false })
      return remote.set({ session: p.session, on: false }) // Remote Control goes off with the agent
    },
    'session.restore': sessions.restore,
    'session.remote': remote.set,
    // refresh (after a login or an install): the login shell's PATH again too, so a tool just installed is found.
    'host.status': async (p) => {
      const check = ++loginCheck
      if (p?.refresh) await reloadPath(console.error)
      if (p?.refresh) outLast.clear()
      const host = settings.get({}).host
      const { loginReads, ...st } = await hostStatus(
        host,
        () => settings.hostEnv().env,
        (a) => settings.listEnv(a).env,
        settings.sharedEnv(),
        !!p?.refresh,
      )
      // opencode's auth list ran with the agent's resolved secrets: its output may echo one
      const agents = { ...st.agents, opencode: settings.redact(st.agents.opencode) }
      for (const a of AGENTS) {
        const read = loginReads[a]
        agents[a] = observeLogin(a, read?.scope ?? homeOverride(host, a), read?.sample ?? check, agents[a], Date.now())
      }
      // secrets.json does not read: no agent starts (spawn's kind settings), each says why
      const bad = settings.secrets.error()
      if (bad)
        for (const a of AGENTS)
          agents[a] = { ...agents[a], warning: [agents[a].warning, bad].filter(Boolean).join('; ') }
      return { ...st, agents }
    },
    'tool.updates': updates,
    'host.system': hostSystem,
    'host.procs': () => hostProcs(sessions.agentPids(), scripts.pids()),
    'host.ports': async () => ({
      ports: await workspacePorts({
        workspaces: db.workspaces().filter((w) => !w.archivedAt),
        agents: sessions.agentPids(),
        scripts: scripts.pids(),
      }),
    }),
    'host.terms': () =>
      hostTerms(
        new Set(
          db
            .workspaces()
            .filter((w) => !w.archivedAt)
            .map((w) => w.id),
        ),
      ),
    'term.attach': (p, s) => {
      if (p.session !== undefined) {
        // no await up to the spawn: a chat taken back meanwhile starts no agent here
        termPipe(s, termProcess(p, p.open ? sessions.native(p.session) : undefined))
        return {}
      }
      const w = db.workspaces().find((x) => x.id === p.workspace && !x.archivedAt)
      // one that runs is attached whatever became of its workspace, and tmux says if it is gone
      if (p.open && !w) throw new Error(`no workspace ${p.workspace}`)
      termPipe(s, termProcess(p, w))
      return {}
    },
    'term.kill': (p) => {
      if (!db.workspaces().some((w) => w.id === p.workspace)) throw new Error(`no workspace ${p.workspace}`)
      return termKill(p)
    },
    'host.load': (p, s) => ((s.data.load = p.on), {}),
    'git.signing': () => gitSigning(),
    'agent.models': agentModels,
    'agent.commands': agentCommands,
    'agent.usage': agentUsage,
    'agent.login': agentLogin,
    'agent.loginCancel': (p) => (signins.get(p.id)?.(), {}),
    'agent.providers': agentProviders,
    // its error redacted as the listings' (the key, a URL's user:pass)
    'typesafe.models': () =>
      (async () => typesafeModels(settings.get({}).host.typesafe, settings.secretValue(TYPESAFE_KEY)))().then(
        (models) => ({ models }),
        (e) => ({ models: [], error: failure(e, {}) }),
      ),
    // A scan first (what changed since the last), waited for up to 2 s; past that the report says it is still running.
    'usage.report': async (p) => {
      await Promise.race([scanner.run(), Bun.sleep(2000)])
      return {
        ...usageReport(db.raw, p, home, settings.get({}).host.accounts),
        missing: scanner.missing(),
        scanning: scanner.running(),
      }
    },
    'usage.byBranch': (p) => usageByBranch(db.raw, p),
    'pr.list': prs.list,
    'pr.view': prs.view,
    'pr.ready': prs.ready,
    'pr.merge': prs.merge,
    'pr.edit': prs.edit,
    'pr.comment': prs.comment,
    'pr.noteEdit': prs.noteEdit,
    'pr.noteDelete': prs.noteDelete,
    'pr.reply': prs.reply,
    'pr.resolve': prs.resolve,
    'pr.updateBranch': prs.updateBranch,
    'pr.close': prs.close,
    'pr.checkLog': prs.checkLog,
    'pr.rerun': prs.rerun,
    'settings.get': settings.get,
    // an agent on or off, an agent's dir moved: the kits' redo (kit-sync reads kit.status again)
    'settings.setHost': (p) => {
      const r = mcpChanged(settings.setHost(p, (v) => library.move(kitsDir(v))))
      sessions.limitsChanged()
      factorySeen(true)
      const moved = isObj(p.patch) && 'kits' in p.patch // kits.dir moved the library
      broadcast('kits', { library: moved })
      hub.kitsChanged(moved)
      return r
    },
    'mcp.offer': relay.offer,
    'mcp.relay': relay.relay,
    'mcp.answer': relay.answer,
    'settings.dock': (p) => {
      const r = mcpChanged(settings.setDock(p))
      sessions.limitsChanged()
      factorySeen(true)
      hub.copyChanged()
      return r
    },
    'settings.labs': (p) => {
      const r = settings.setLabs(p)
      hub.copyChanged()
      return r
    },
    'settings.setLocal': settings.setLocal,
    'settings.trust': (p: Params<'settings.trust'>) => trusted(p.project, settings.trust(p)),
    'settings.untrust': (p: Params<'settings.untrust'>) => trusted(p.project, settings.untrust(p)),
    'settings.useRepo': settings.useRepo,
    'settings.approveOrigin': settings.approveOrigin,
    // a server's secret: it runs now, or no longer; factory.list's text is redacted with it
    'secret.set': (p) => ((r) => (factorySeen(true), r))(mcpChanged(settings.secretSet(p), p.name)),
    'secret.delete': (p) =>
      ((r) => (factorySeen(true), r))(mcpChanged(settings.secretDelete(p, member.down()), p.name)),
    'secret.list': settings.secretList,
    'hub.set': async (p) => {
      const first = !hub.members().length // a hub already: the lines here may be the next hub's
      const r = await hub.set(p)
      if (first && p.members.length) {
        // it joins nobody: no other hub logs in here, nor is it the hub of this one, off line as it may be
        hubKeys(() => true)
        const h = db.settings('host').hub
        if (h?.name && p.epoch > h.epoch) member.leave({ hub: h.name, epoch: p.epoch, key: '' })
      }
      broadcast('hub', { members: hub.members().map((m) => m.name) })
      return r
    },
    'hub.drop': async (p) => {
      const r = await hub.drop(p)
      broadcast('hub', { members: hub.members().map((m) => m.name) })
      return r
    },
    'host.forget': () => {
      // a push of the shared secrets already under way, from any connection, comes after the erase
      for (const c of conns) c.data.forgot = true
      const gone = settings.secretUnshare()
      if (gone.length) (mcpChanged({}, ...gone), factorySeen(true))
      const hub = db.settings('host').hub?.name
      const s = member.forget()
      // as a hub.leave of a removed host, which may be lost: what it had not started is the other members'
      if (hub) line.letGo(hub)
      if (s) queueMicrotask(() => drop(s))
      return {}
    },
    'hub.join': member.join,
    'hub.leave': (p) => {
      // removed from duckdock: its keys are the other members' now
      const was = member.hubbed()
      const r = member.leave(p)
      if (p.removed && was && !member.hubbed()) line.letGo(p.hub)
      return r
    },
    'hub.answer': member.answer,
    'board.relay': (p, s) => (member.check(p, s), sessions.boardRelay(p)),
    'hub.enqueue': hub.enqueue,
    'hub.move': hub.move,
    'hub.resolve': hub.resolve,
    'hub.lines': hub.lines,
    'tracker.offer': trackers.offer,
    'tracker.sync': (p) => {
      settings.syncTrackers(p)
      void hub.trackersChanged()?.catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`))
      return {}
    },
    'tracker.answer': trackers.answer,
    'tracker.call': trackers.call,
    pong: () => ({}), // its bytes already restarted its silence timer
    'session.peers': sessions.peers,
    'board.post': sessions.boardPost,
    'board.say': sessions.boardSay,
    'channel.create': sessions.channelCreate,
    'channel.invite': sessions.channelInvite,
    'channel.leave': sessions.channelLeave,
    'channel.list': sessions.channelList,
    'channel.join': sessions.channelJoin,
    'channel.close': sessions.channelClose,
    'board.read': sessions.boardRead,
    'board.list': sessions.boardList,
    'board.remote': sessions.boardRemoteChats,
    'board.hide': sessions.boardHide,
    'board.mute': sessions.boardMute,
    'board.off': sessions.boardOff,
    'board.workspaceOff': sessions.boardWorkspaceOff,
    'board.seen': sessions.boardSeen,
    'session.start': (p) =>
      sessions.start(
        p,
        (key) => trackers.call({ token: p.token, op: 'get', args: { key } }) as Promise<TicketView | null>,
        signedOut,
        checkModel,
      ),
    'session.tell': sessions.tell,
    'session.close': async (p, s) => {
      await handlers['session.archive']({ session: sessions.closable(p) }, s)
      return {}
    },
    'session.options': (p) =>
      sessions.options(
        p,
        async (agent, project) => (await agentModels({ agent, project })).models.map((m) => m.id),
        signedOut,
      ),
    'session.read': sessions.read,
    'session.review': async (p) => {
      const id = sessions.chatCaller(p.token),
        s = db.get(id)!
      const t = (db.events(id, 0) as SessionEvent[]).findLast((e) => e.type === 'turn_start')
      const r = await review!.start(
        {
          id: s.workspace.id,
          session: id,
          ...(t?.type === 'turn_start' && { turn: t.turn }),
        },
        'agent',
      )
      return { reviewer: r.id, round: review!.get(id)!.rounds.at(-1)!.round }
    },
    'session.review_read': (p) => review!.get(sessions.chatCaller(p.token)),
    'artifact.publish': sessions.artifactPublish,
    'artifact.threads_of': sessions.artifactThreadsOf,
    'artifact.reply': sessions.artifactReply,
    'kit.agent_list': kitAgent.list,
    'kit.agent_read': kitAgent.read,
    'kit.agent_save': kitAgent.save,
    'factory.submit': line.submit,
    'factory.enqueue': line.enqueue,
    'factory.list': line.list,
    'factory.counts': line.counts,
    'factory.ready': line.ready,
    'factory.room': line.room,
    'factory.intake': line.intake,
    'factory.release': line.release,
    'factory.halt': line.halt,
    'factory.resolve': line.resolve,
    'factory.stop': line.stopItem,
    'factory.escape': line.escape,
    'factory.release_signoff': line.release_signoff,
    'factory.settle': line.settle,
    'factory.reviews': line.reviews,
    'factory.metrics': line.metrics,
    'factory.route': line.route,
    'factory.verdict': (p) => {
      const id = sessions.caller(p.token)
      return db.sessionOpts(id).reviewOf ? review!.verdict(id, p) : line!.verdict(p)
    },
    'factory.propose': line.propose,
    'factory.gate': line.gate,
    'factory.class': line.setClass,
    'factory.rank': line.rank,
    'factory.result': line.result,
    'factory.accept': line.accept,
    'factory.ask': line.ask,
    'factory.already': line.already,
    'factory.role_answer': line.roleAnswer,
    'factory.answer': line.answer,
    'factory.dispute_open': line.disputeOpen,
    'factory.dispute': line.dispute,
    'factory.accept_verdict': line.acceptVerdict,
    'factory.decide': line.decide,
    'factory.confirm': line.confirm,
    'factory.decisions': line.decisions,
    'factory.resume': line.resume,
    'factory.providerResume': line.providerResume,
    'factory.revise': line.revise,
    'factory.watch_eval': line.watchEval,
    'factory.decide_eval': line.decideEval,
    'factory.lessons': line.lessons,
    'factory.lesson': line.lesson,
    'view.run': (p) =>
      p.workspace
        ? wsView(p.workspace).build(p.name)
        : line!.viewRun({ project: p.project!, key: p.key!, name: p.name }),
    'view.open': async (p) => {
      if (!p.workspace) return line!.viewOpen({ project: p.project!, key: p.key!, name: p.name })
      const { w, build } = wsView(p.workspace)
      if (views.state(w.dir, p.name)?.state !== 'ready') {
        const s = await build(p.name)
        if (s.state === 'failed') throw new Error(`${p.name} failed: ${s.log ?? ''}`)
      }
      return { port: await views.serve(w.projectId, w.dir, p.name, w.port !== undefined ? w.port + 9 : undefined) }
    },
    'script.run': sessions.runScript,
    'script.stop': scripts.stop,
    'script.list': scripts.list,
    'script.log': scripts.log,
    'blob.read': blobs.read,
    'blob.write': blobs.write,
    'archive.list': archive.list,
    'archive.read': archive.read,
    'archive.status': () => hub.archiveStatus(),
    'archive.now': (p) => hub.archiveNow(p),
    'archive.restoreTo': (p) => hub.archiveRestore(p),
    'archive.write': restore.write,
    'archive.clean': archive.clean,
    'archive.restore': (p) => {
      restore.commit(p.stamp)
      db.setSettings('hold', { on: true })
      setTimeout(() => void server.stop().then(onShutdown)) // after the reply; the next start takes it
      return {}
    },
    'kit.list': library.list,
    'kit.get': library.get,
    'kit.put': library.put,
    'kit.assign': library.assign,
    'kit.remove': library.remove,
    'kit.pending': library.pending,
    'library.state': library.state,
    'library.export': library.export,
    'library.import': library.import,
    'library.wipe': library.wipe,
    'library.wiped': library.wiped,
    'kit.apply': kits.apply,
    'kit.drop': kits.drop,
    'kit.status': kits.status,
    'kit.resolve': kits.resolve,
    'kit.rerun': kits.rerun,
    'kit.answer': kits.answer,
    'kit.capturable': kits.capturable,
    'kit.capture': kits.capture,
    'kit.marketplaces': markets['kit.marketplaces'],
    'kit.marketplace': markets['kit.marketplace'],
    'vault.list': () => (library.notWiped(), vault.list()),
    'vault.set': vault.set,
    'vault.delete': vault.delete,
    'vault.get': vault.get,
    'vault.put': vault.put,
    'vault.secrets': (p) => {
      const moved = settings.secretShare(p)
      // kits: a client waits for the host's copy (env-list.ts saveKey)
      if (moved.length) (mcpChanged({}, ...moved), factorySeen(true), broadcast('kits', { library: false }))
      return {}
    },
    'vault.take': (p) => hub.put(p.host, vault.fileFor(p)),
    'vault.drop': vault.drop,
    'vault.state': vault.state,
    'vault.keep': vault.keep,
    'kit.log': kits.log,
    'tool.install': ops['tool.install'],
    'tool.terminal': ops['tool.terminal'],
    'tool.terminalDone': ops['tool.terminalDone'],
    'host.ops': ops['host.ops'],
    'host.opLog': ops['host.opLog'],
    'host.opDrop': ops['host.opDrop'],
    'kit.review': library.review,
    'kit.show': library.show,
    'kit.file': library.file,
    'kit.edit': library.edit,
    'kit.approve': library.approve,
  }

  // A hub's member takes kits, the vault and the shared settings from its hub alone: another client's would fight it.
  const fromHub = (_: unknown, s: Sock) => {
    if (member.hubbed() && !member.joined(s))
      throw new HostError(
        'hub',
        "this host's kits, secrets and shared settings come from its hub; refused from another connection",
      )
  }
  // A ONCE method's check before its rid is looked up: the hub's factory.enqueue and factory.release from its joined
  // connection in its epoch (hub-member.ts), so an old hub's retry is refused too.
  const before: Partial<Record<Method, (p: never, s: Sock) => void>> = {
    'factory.enqueue': (p: Params<'factory.enqueue'>, s: Sock) => void (p.hub !== undefined && member.check(p, s)),
    'factory.release': member.check,
    'kit.apply': fromHub,
    'kit.drop': fromHub,
    'vault.put': fromHub,
    'vault.drop': fromHub,
    'vault.secrets': (p: unknown, s: Sock) => {
      fromHub(p, s)
      if (s.data.forgot) throw new HostError('hub', 'this host was removed; connect again to send it secrets')
    },
    'settings.dock': fromHub,
    'settings.labs': fromHub,
  }

  function handle(s: Sock, line: string) {
    let req: RpcRequest
    try {
      req = JSON.parse(line)
    } catch {
      return send(s, { id: 0, error: { code: -32700, message: 'parse error' } })
    }
    // Every stored secret redacted: a message may quote the caller's params or a tool's output.
    const fail = (e: unknown) =>
      send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: redact((e as Error)?.message ?? String(e)).trim(),
          ...(e instanceof HostError && { kind: e.kind, ...(e.host && { host: e.host }) }),
        },
      })
    const h = (
      typeof req.method === 'string' && Object.hasOwn(handlers, req.method) ? handlers[req.method as Method] : undefined
    ) as ((p: unknown, s: Sock) => unknown) | undefined
    if (!h)
      return send(s, {
        id: req.id,
        error: { code: -32601, message: redact(`unknown method ${req.method}`), kind: 'unknown_method' },
      })
    // pong: anyone's, an agent's MCP server too; it does nothing.
    if (
      req.method !== 'pong'
      && !AGENT_METHODS.includes(req.method as Method)
      && (s.data.ours ??= ours((s as unknown as { fd: number }).fd))
    ) {
      return send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: `${req.method} is the human's: refused to a process this hostd started (an agent, its shell or a script) or one it could not tell`,
        },
      })
    }
    try {
      const p = parse(PARAMS[req.method as Method], req.params ?? {}, ''),
        rid = 'rid' in p && ONCE.includes(req.method as Method) ? p.rid : undefined
      ;(before[req.method as Method] as ((p: unknown, s: Sock) => void) | undefined)?.(p, s)
      const r = rid ? once(req.method, rid, () => h(p, s)) : h(p, s)
      const seen0 =
        req.method.startsWith('factory.') && req.method !== 'factory.list' && req.method !== 'factory.counts'
          ? () => factorySeen(true)
          : () => {}
      // A line chat's factory_* call, once it succeeded, goes on its project's board too.
      const tool = BOARD_TOOLS.has(req.method as Method) && 'token' in p ? p : null
      const seen = tool ? () => (seen0(), sessions.boardTool(tool.token, req.method, tool)) : seen0
      // Results are not redacted wholesale: what holds agent output was redacted where it was stored, and file
      // contents and diffs (workspace.read…) are the user's own files on their own host, open to the shell anyway.
      // Sync results go out immediately so no notification can overtake the response.
      if (r instanceof Promise) r.then((result) => (send(s, { id: req.id, result }), seen()), fail)
      else (send(s, { id: req.id, result: r }), seen())
    } catch (e) {
      fail(e)
    }
  }

  const listener = Bun.listen<Conn>({
    unix: path,
    socket: {
      open(s) {
        const silence = setTimeout(() => drop(s), ALIVE.deadMs)
        silence.unref()
        s.data = { dec: new TextDecoder(), buf: '', out: [], outBytes: 0, subs: new Set(), silence }
        conns.add(s)
      },
      data(s, chunk) {
        if (s.data.term) return pipeWrite(s.data.term, chunk)
        s.data.silence.refresh()
        const str = s.data.dec.decode(chunk, { stream: true })
        if (s.data.buf.length + str.length > limits.inBytes && !str.includes('\n')) {
          // No request is this long: the connection is broken (or hostile); it reconnects.
          send(s, { id: 0, error: { code: -32600, message: `request over ${limits.inBytes >> 20} MB` } })
          gone(s)
          return void s.end()
        }
        if (!str.includes('\n')) return void (s.data.buf += str) // a big line (images) comes in many chunks: split once
        const lines = (s.data.buf + str).split('\n')
        s.data.buf = lines.pop()!
        for (const [i, l] of lines.entries()) {
          if (l.trim()) handle(s, l)
          // a terminal's connection now: nothing may follow its request before the answer
          if (s.data.term) return void ((i < lines.length - 1 || s.data.buf) && drop(s))
        }
      },
      drain: flush,
      close: (s) => (gone(s), s.data.term?.kill()),
    },
  })

  // One ordered add, last: these stop in this order, before the two polls (all at once, nothing runs between).
  life.add(() => {
    line!.stop()
    review!.stop()
    views.stop()
    listener.stop(true)
    // Now, not after stopAll: no client connects to a hostd that winds down (a successor starts once the lock is free).
    if (existsSync(path)) unlinkSync(path)
    for (const s of conns) clearTimeout(s.data.silence)
    conns.clear()
  })

  // An idle chat's events past retentionDays, and its images: only a prunable one. One chat a step, yielding between, so
  // a big DB never blocks the loop; one run at a time, chained. Stop ends it at its next step and waits for that before
  // the DB closes. The first runs once hostd serves.
  const images = createImages(home)
  let pruning = Promise.resolve()
  const pruneChats = async () => {
    const k = keepMs()
    if (k === Infinity) return
    const before = Date.now() - k
    for (const id of db.idleChats(before)) {
      if (stopped) break
      const s = db.get(id)
      if (
        s
        && prunable(s, sessions.bgOf(id), !line || line.named(id), db.queued(id).length > 0)
        && db.dropEvents(id, before)
      )
        images.drop(id)
      await Bun.sleep(0)
    }
  }
  function prune() {
    once.prune()
    pruning = pruning.then(pruneChats).catch((e: Error) => console.error(`duckdock hostd: prune: ${e.message}`))
  }
  let stopped: Promise<void> | undefined
  const server = {
    path,
    // Idempotent: host.shutdown and a signal may both stop it.
    stop: () =>
      (stopped ??= (async () => {
        life.stop()
        await pruning
        // An agent that will not stop must not keep this hostd (and its DB) alive beside a successor.
        const done = Promise.all([sessions.stopAll(), scripts.stopAll(), remote.stopAll()]).then(() => true)
        if (!(await Promise.race([done, Bun.sleep(limits.stopMs).then(() => false)])))
          console.warn(`duckdock hostd: stop took over ${limits.stopMs / 1000} s; exiting anyway`)
        await scanner.stop() // it stops at its next file
        db.close()
        // Last: a successor started meanwhile exits at once instead of reaping this one's scripts, which may still run.
        closeSync(lock)
      })()),
  }
  // A restored start, and each start after till all are back: the projects and worktrees its archive had, from their
  // origins, while it already serves. One that failed (a clone, a fetch, a worktree add) is tried again next start.
  const say = (m: string) => console.error(`duckdock hostd: ${m}`)
  if (db.settings('trees').on)
    trees = Promise.resolve()
      .then(() => restoreTrees(db, say, netEnv().env))
      .then((left) => void (left || (db.setSettings('trees', {}), broadcast('trees', { pending: false }))))
      .catch((e: Error) => say(`restore: ${e.message}`))
      .finally(() => (trees = undefined))
  prune()
  return server
}
