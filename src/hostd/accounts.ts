import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve as absolute } from 'node:path'

import { AGENT_TRAITS } from '../agents.ts'
import { claudeAuthStatus, codexAuthFile, jwtClaims, type ClaudeAuthStatus } from '../external-schema.ts'
import { AGENT_EXE, AGENT_HOME, type Account, type AgentKind } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { runFile, which } from './proc.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
// The only form a key ever takes outside the env: a hash prefix, enough to tell keys apart.
export const keyId = (key: string) => 'key:' + sha(key).slice(0, 8)

type Env = Record<string, string | undefined>
interface Opts {
  claudeStatus?: (env: Env) => Promise<ClaudeAuthStatus | null>
  readFile?: (p: string) => string | null
  now?: () => number
}

const TTL = 60_000
const cache = new Map<string, { at: number; p: Promise<Account> }>()
export const resetAccounts = () => cache.clear()

async function claudeStatus(env: Env): Promise<ClaudeAuthStatus | null> {
  const exe = which(AGENT_EXE.claude)
  if (!exe) return null
  // Without the key, so the status shows the login itself.
  try {
    const r = await runFile([exe, 'auth', 'status', '--json'], {
      env: { ANTHROPIC_API_KEY: undefined, ...env },
      timeoutMs: 5000,
    })
    return parse(claudeAuthStatus, JSON.parse(r.stdout.trim()), 'claude auth status')
  } catch {
    return null
  }
}
// Stubbed in tests (src/test-setup.ts): no test runs the real claude for its login.
export const accountProbe = { claudeStatus }

const readText = (p: string) => {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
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
        return {
          id: j.email,
          agent,
          kind: 'subscription',
          ...(j.subscriptionType && { label: j.subscriptionType }),
          email: j.email,
        }
      }
      const who = j.email ?? j.orgName
      return who ? { id: 'console:' + who, agent, kind: 'other' } : unknown
    },
  },
  codex: {
    cached: false,
    async resolve(agent, env, o, unknown) {
      if (env.OPENAI_API_KEY) return apiKey(agent, env.OPENAI_API_KEY, 'openai')
      const text = (o.readFile ?? readText)(join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'))
      let j
      try {
        j = text ? parse(codexAuthFile, JSON.parse(text), 'codex auth.json') : null
      } catch {
        return unknown
      }
      if (j?.OPENAI_API_KEY) return apiKey(agent, j.OPENAI_API_KEY, 'openai')
      const t = j?.tokens
      if (!t?.account_id) return unknown
      let email
      try {
        email = parse(
          jwtClaims,
          JSON.parse(Buffer.from(String(t.id_token).split('.')[1] ?? '', 'base64url').toString()),
          'codex id_token',
        ).email
      } catch {}
      return {
        id: t.account_id,
        agent,
        kind: 'subscription',
        ...(email && { email }),
        ...(j?.auth_mode && { label: j.auth_mode }),
      }
    },
  },
  opencode: {
    cached: false,
    resolve: async (agent, env, _o, unknown) =>
      env.OPENROUTER_API_KEY ? apiKey(agent, env.OPENROUTER_API_KEY, 'openrouter') : unknown,
  },
  antigravity: { cached: false, resolve: async (_agent, _env, _o, unknown) => unknown },
}
const resolve = (agent: AgentKind, env: Env, o: Opts) =>
  RESOLVE[agent].resolve(agent, env, o, { id: 'unknown', agent, kind: 'other' })

// Only a cached agent's account (RESOLVE) is kept, 60 s. A failure (unknown) is never kept, so a transient error doesn't pin the account; a re-login shows within the TTL.
export function resolveAccount(agent: AgentKind, env: Env, o: Opts = {}): Promise<Account> {
  // The agent's default home is the var unset: claude keys its keychain login on whether CLAUDE_CONFIG_DIR is set,
  // so set to ~/.claude it reports no login.
  const v = AGENT_HOME[agent],
    dir = env[v],
    def = AGENT_TRAITS[agent].home
  if (dir && def && absolute(dir) === join(env.HOME || homedir(), def)) env = { ...env, [v]: undefined }
  if (!RESOLVE[agent].cached) return resolve(agent, env, o)
  const k = sha(JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))))
  const now = (o.now ?? Date.now)()
  const hit = cache.get(k)
  if (hit && now - hit.at < TTL) return hit.p
  const p = resolve(agent, env, o)
  const e = { at: now, p }
  cache.set(k, e)
  void p.then(
    (a) => a.id === 'unknown' && cache.get(k) === e && cache.delete(k),
    () => cache.delete(k),
  )
  return p
}
