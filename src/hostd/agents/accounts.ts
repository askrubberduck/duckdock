// Whose account an agent's login is, read from its files or its CLI.
import { readFileSync } from 'node:fs'
import { join, resolve as absolute } from 'node:path'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { sha256 } from '../../kits/kit.ts'
import { flights, ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { agentHome, claudeJson, runFile, userHome, vendorData, which } from '../../node/proc.ts'
import { nextMonthly, type Account, type AccountPlan, type AgentId, type AgentKind } from '../../protocol.ts'
import { grokResult } from '../../schema/external/acp.ts'
import {
  agyAuthFile,
  claudeAuthStatus,
  claudeConfig,
  codexAuthFile,
  jwtClaims,
  type ClaudeAuthStatus,
} from '../../schema/external/auth.ts'
import { parse } from '../../schema/settings.ts'

// The only form a key ever takes outside the env: a hash prefix, enough to tell keys apart.
export const keyId = (key: string) => 'key:' + sha256(key).slice(0, 8)

type Env = Record<string, string | undefined>
interface Opts {
  claudeStatus?: (env: Env) => Promise<ClaudeAuthStatus | null>
  claudeProfile?: typeof claudeProfile
  grokEmail?: typeof grokEmail
  binary?: string // the agent's configured executable, else the one on PATH
  readFile?: (p: string) => string | null
  now?: () => number
}

const cache = ttlCache<Promise<Account>>(Duration.Minute, 100)
export const resetAccounts = () => cache.clear()

// The one check of claude's login, `claude auth status --json`, for the account and the host status. Without the key,
// so the status shows the login itself. Concurrent checks of one exe and env share one run; nothing is kept after it.
// status: null when the output is not a status; out: stdout, else stderr, for the host status to show.
// An env as a key: sorted, an unset var kept, no secret held in the clear.
const envKey = (env: Env) => sha256(JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))))
const authRuns = flights<{ status: ClaudeAuthStatus | null; out: string }>()
export const claudeAuthCheck = (exe: string, env: Env) =>
  authRuns.run(`${exe}\0${envKey(env)}`, async () => {
    const r = await runFile([exe, 'auth', 'status', '--json'], {
      env: { ANTHROPIC_API_KEY: undefined, ...env },
      timeoutMs: 15_000,
    }).catch(() => null)
    const out = r ? r.stdout.trim() || r.stderr.trim() : ''
    try {
      return { status: parse(claudeAuthStatus, JSON.parse(out), 'claude auth status'), out }
    } catch {
      return { status: null, out }
    }
  })

async function claudeStatus(env: Env): Promise<ClaudeAuthStatus | null> {
  const exe = which(AGENT_TRAITS.claude.exe)
  return exe ? (await claudeAuthCheck(exe, env)).status : null
}
const readText = (p: string) => {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}
// The login's profile Claude Code caches in its global config: the plan's display name ("Ultra" where auth status
// says "max"), its tier and billing start. null: no file, or not of its shape.
function claudeProfile(env: Env) {
  const text = readText(claudeJson(env))
  try {
    return text ? (parse(claudeConfig, JSON.parse(text), '.claude.json').oauthAccount ?? null) : null
  } catch {
    return null
  }
}
// The email of Grok 2's login. Only for an auth.json that Grok 2 wrote: Grok 1 takes "whoami" for a prompt and runs a turn.
async function grokEmail(env: Env, binary?: string): Promise<string | null> {
  const exe = binary ?? which(AGENT_TRAITS.grok.exe)
  if (!exe) return null
  try {
    const r = await runFile([exe, 'whoami', '--format', 'json'], { env, timeoutMs: 15_000 })
    return parse(grokResult.whoami, JSON.parse(r.stdout), 'grok whoami').userInfo?.email ?? null
  } catch {
    return null
  }
}
// Stubbed in tests (src/test-setup.ts): no test runs the real claude or grok for its login, nor reads claude's config.
export const accountProbe = { claudeStatus, claudeProfile, grokEmail }

const ms = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN
  return Number.isNaN(t) ? undefined : t
}
// o without its empty fields; undefined when none is left.
function some<T extends object>(o: T): T | undefined {
  const e = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
  return e.length ? (Object.fromEntries(e) as T) : undefined
}

const apiKey = (agent: AgentKind, key: string, label: string): Account => ({
  id: keyId(key),
  agent,
  kind: 'apiKey',
  label,
})

// A login known by its email, the one id that its hosts share: a vendor's own user id differs by the way of sign-in.
const byEmail = (agent: AgentKind, email: string): Account => ({
  id: email.toLowerCase(),
  agent,
  kind: 'subscription',
  email,
})

// Each agent's login, from its env or files. cached: kept 60 s (claude's status and grok's whoami spawn a process; codex
// reads a file).
const RESOLVE: Record<
  AgentKind,
  { cached: boolean; resolve: (agent: AgentKind, env: Env, o: Opts, unknown: Account) => Promise<Account> }
> = {
  claude: {
    cached: true,
    async resolve(agent, env, o, unknown) {
      if (env.ANTHROPIC_API_KEY) return apiKey(agent, env.ANTHROPIC_API_KEY, 'anthropic')
      const j = await (o.claudeStatus ?? accountProbe.claudeStatus)(env)
      if (!j?.loggedIn) return unknown
      if (j.authMethod === 'claude.ai' && j.email) {
        const p = (o.claudeProfile ?? accountProbe.claudeProfile)(env),
          since = ms(p?.subscriptionCreatedAt)
        const plan: AccountPlan =
          some({
            tier: p?.organizationRateLimitTier ?? undefined,
            // a personal login's org is "<email>'s Organization": no news
            org: [j.orgName ?? p?.organizationName].find((x) => x && !x.includes(j.email!)) ?? undefined,
            role: p?.organizationRole ?? undefined,
            billing: some({
              type: p?.billingType ?? undefined,
              since,
              ...(since !== undefined && { next: nextMonthly(since, (o.now ?? Date.now)()), estimated: true }),
            }),
          }) ?? {}
        const label = p?.planDisplayName || j.subscriptionType
        return { id: j.email, agent, kind: 'subscription', ...(label && { label }), email: j.email, ...plan }
      }
      const who = j.email ?? j.orgName
      return who ? { id: 'console:' + who, agent, kind: 'other' } : unknown
    },
  },
  codex: {
    cached: false,
    async resolve(agent, env, o, unknown) {
      if (env.CODEX_API_KEY) return apiKey(agent, env.CODEX_API_KEY, 'openai') // the human's key (codexConfig)
      const text = (o.readFile ?? readText)(join(agentHome('codex', env), 'auth.json'))
      let j
      try {
        j = text ? parse(codexAuthFile, JSON.parse(text), 'codex auth.json') : null
      } catch {
        return unknown
      }
      if (j?.OPENAI_API_KEY) return apiKey(agent, j.OPENAI_API_KEY, 'openai')
      const t = j?.tokens
      if (!t?.account_id) return unknown
      let c
      try {
        c = parse(
          jwtClaims,
          JSON.parse(Buffer.from(String(t.id_token).split('.')[1] ?? '', 'base64url').toString()),
          'codex id_token',
        )
      } catch {}
      const email = c?.email,
        g = c?.['https://api.openai.com/auth'],
        label = g?.chatgpt_plan_type || j?.auth_mode
      const billing = some({
        since: ms(g?.chatgpt_subscription_active_start),
        until: ms(g?.chatgpt_subscription_active_until),
      })
      return {
        id: t.account_id,
        agent,
        kind: 'subscription',
        ...(email && { email }),
        ...(label && { label }),
        ...(billing && { billing }),
      }
    },
  },
  opencode: {
    cached: false,
    resolve: async (agent, env, _o, unknown) =>
      env.OPENROUTER_API_KEY ? apiKey(agent, env.OPENROUTER_API_KEY, 'openrouter') : unknown,
  },
  antigravity: {
    cached: false,
    async resolve(agent, env, o, unknown) {
      if (env.GEMINI_API_KEY) return apiKey(agent, env.GEMINI_API_KEY, 'gemini')
      for (const p of vendorData.agyLogins(env)) {
        try {
          const text = (o.readFile ?? readText)(p)
          const email = text && parse(agyAuthFile, JSON.parse(text), 'agy login').id_token_email
          if (email) return byEmail(agent, email)
        } catch {}
      }
      return unknown
    },
  },
  grok: {
    cached: true,
    async resolve(agent, env, o, unknown) {
      if (env.XAI_API_KEY) return apiKey(agent, env.XAI_API_KEY, 'xai')
      const text = (o.readFile ?? readText)(join(agentHome('grok', env), 'auth.json'))
      try {
        // its own data, not parse's value as it came: a bad login is null there
        const j = (text && grokResult.auth.safeParse(JSON.parse(text)).data) || {}
        // Grok 2's sign-in through Cursor: its user_id is Cursor's, and the file has no email
        if (j['cursor::session']) {
          const email = await (o.grokEmail ?? accountProbe.grokEmail)(env, o.binary)
          return email ? byEmail(agent, email) : unknown
        }
        const login = Object.values(j).find((x) => x?.user_id)
        if (!login?.user_id) return unknown
        return login.email ? byEmail(agent, login.email) : { id: login.user_id, agent, kind: 'subscription' }
      } catch {
        return unknown
      }
    },
  },
}
const resolve = (agent: AgentKind, env: Env, o: Opts) =>
  RESOLVE[agent].resolve(agent, env, o, { id: 'unknown', agent, kind: 'other' })

// Only a cached agent's account (RESOLVE) is kept, 60 s. A failure (unknown) is never kept, so a transient error doesn't pin the account; a re-login shows within the TTL.
export function resolveAccount(agent: AgentId, env: Env, o: Opts = {}): Promise<Account> {
  // The agent's default home is the var unset: claude keys its keychain login on whether CLAUDE_CONFIG_DIR is set,
  // so set to ~/.claude it reports no login.
  if (!isAgent(agent)) return Promise.resolve({ id: 'unknown', agent, kind: 'other' }) // nothing says who it is
  const v = AGENT_TRAITS[agent].homeEnv,
    dir = env[v],
    def = AGENT_TRAITS[agent].homeDir
  if (dir && def && absolute(dir) === join(userHome(env), def)) env = { ...env, [v]: undefined }
  if (!RESOLVE[agent].cached) return resolve(agent, env, o)
  const k = `${agent}\0${o.binary ?? ''}\0${envKey(env)}`
  const run = () => {
    const p = resolve(agent, env, o)
    void p.then(
      (a) => a.id === 'unknown' && cache.peek(k) === p && cache.delete(k),
      () => {},
    )
    return p
  }
  return cache.once(k, false, run, (o.now ?? Date.now)())
}
