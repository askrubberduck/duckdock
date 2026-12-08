import { readFileSync } from 'node:fs'
import { join, resolve as absolute } from 'node:path'

import { AGENT_TRAITS } from '../agents.ts'
import { flights, ttlCache } from '../cache.ts'
import { grokResult } from '../external-acp-schema.ts'
import {
  claudeAuthStatus,
  claudeConfig,
  codexAuthFile,
  jwtClaims,
  type ClaudeAuthStatus,
} from '../external-auth-schema.ts'
import { sha256 } from '../kit.ts'
import { nextMonthly, type Account, type AccountPlan, type AgentKind } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { agentHome, runFile, userHome, which } from './proc.ts'

// The only form a key ever takes outside the env: a hash prefix, enough to tell keys apart.
export const keyId = (key: string) => 'key:' + sha256(key).slice(0, 8)

type Env = Record<string, string | undefined>
interface Opts {
  claudeStatus?: (env: Env) => Promise<ClaudeAuthStatus | null>
  claudeProfile?: typeof claudeProfile
  readFile?: (p: string) => string | null
  now?: () => number
}

const cache = ttlCache<Promise<Account>>(60_000, 100)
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
  const text = readText(join(env.CLAUDE_CONFIG_DIR || userHome(env), '.claude.json'))
  try {
    return text ? (parse(claudeConfig, JSON.parse(text), '.claude.json').oauthAccount ?? null) : null
  } catch {
    return null
  }
}
// Stubbed in tests (src/test-setup.ts): no test runs the real claude for its login, nor reads its config.
export const accountProbe = { claudeStatus, claudeProfile }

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

// Each agent's login, from its env or files. cached: kept 60 s (claude's status spawns a process; codex reads a file).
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
    resolve: async (agent, env, _o, unknown) =>
      env.GEMINI_API_KEY ? apiKey(agent, env.GEMINI_API_KEY, 'gemini') : unknown,
  },
  grok: {
    cached: false,
    async resolve(agent, env, o, unknown) {
      if (env.XAI_API_KEY) return apiKey(agent, env.XAI_API_KEY, 'xai')
      const text = (o.readFile ?? readText)(join(agentHome('grok', env), 'auth.json'))
      try {
        // its own data, not parse's value as it came: a bad login is null there
        const j = (text && grokResult.auth.safeParse(JSON.parse(text)).data) || {}
        const login = Object.values(j).find((x) => x?.user_id)
        if (!login?.user_id) return unknown
        return { id: login.user_id, agent, kind: 'subscription', ...(login.email && { email: login.email }) }
      } catch {
        return unknown
      }
    },
  },
}
const resolve = (agent: AgentKind, env: Env, o: Opts) =>
  RESOLVE[agent].resolve(agent, env, o, { id: 'unknown', agent, kind: 'other' })

// Only a cached agent's account (RESOLVE) is kept, 60 s. A failure (unknown) is never kept, so a transient error doesn't pin the account; a re-login shows within the TTL.
export function resolveAccount(agent: AgentKind, env: Env, o: Opts = {}): Promise<Account> {
  // The agent's default home is the var unset: claude keys its keychain login on whether CLAUDE_CONFIG_DIR is set,
  // so set to ~/.claude it reports no login.
  const v = AGENT_TRAITS[agent].homeEnv,
    dir = env[v],
    def = AGENT_TRAITS[agent].homeDir
  if (dir && def && absolute(dir) === join(userHome(env), def)) env = { ...env, [v]: undefined }
  if (!RESOLVE[agent].cached) return resolve(agent, env, o)
  const k = envKey(env)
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
