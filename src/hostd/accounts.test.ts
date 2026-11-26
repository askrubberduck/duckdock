import { beforeEach, expect, test } from 'bun:test'

import { nextMonthly, withCharge } from '../protocol.ts'
import { keyId, resetAccounts, resolveAccount } from './accounts.ts'

beforeEach(resetAccounts)

const jwt = (o: object) => `x.${Buffer.from(JSON.stringify(o)).toString('base64url')}.y`

test('an API key becomes a hash, never the key', async () => {
  const a = await resolveAccount('claude', { ANTHROPIC_API_KEY: 'sk-ant-secret' })
  expect(a).toEqual({ id: keyId('sk-ant-secret'), agent: 'claude', kind: 'apiKey', label: 'anthropic' })
  expect(JSON.stringify(a)).not.toContain('secret')
  expect(keyId('sk-ant-secret')).toMatch(/^key:[0-9a-f]{8}$/)
})

test("claude subscription: the login's email; two config dirs, two accounts", async () => {
  const status = async (env: Record<string, string | undefined>) => ({
    loggedIn: true,
    authMethod: 'claude.ai',
    subscriptionType: 'max',
    email: env.CLAUDE_CONFIG_DIR === '/a' ? 'a@x' : 'b@x',
  })
  const a = await resolveAccount('claude', { CLAUDE_CONFIG_DIR: '/a' }, { claudeStatus: status })
  const b = await resolveAccount('claude', { CLAUDE_CONFIG_DIR: '/b' }, { claudeStatus: status })
  expect([a.id, b.id, a.kind, a.label]).toEqual(['a@x', 'b@x', 'subscription', 'max'])
})

test("the default config dir is the var unset (claude's keychain login), another one is passed", async () => {
  const seen: (string | undefined)[] = []
  const status = async (env: Record<string, string | undefined>) => (
    seen.push(env.CLAUDE_CONFIG_DIR),
    { loggedIn: true, authMethod: 'claude.ai', email: 'a@x' }
  )
  await resolveAccount('claude', { HOME: '/h', CLAUDE_CONFIG_DIR: '/h/projects/../.claude' }, { claudeStatus: status })
  await resolveAccount('claude', { HOME: '/h', CLAUDE_CONFIG_DIR: '/h/.claude-work' }, { claudeStatus: status })
  expect(seen).toEqual([undefined, '/h/.claude-work'])
})

test('claude console login is other; same env is resolved once', async () => {
  let n = 0
  const status = async () => (n++, { loggedIn: true, authMethod: 'console', orgName: 'Acme' })
  const a = await resolveAccount('claude', {}, { claudeStatus: status })
  await resolveAccount('claude', {}, { claudeStatus: status })
  expect(a).toEqual({ id: 'console:Acme', agent: 'claude', kind: 'other' })
  expect(n).toBe(1)
})

test('claude status is re-read after the TTL; unknown is never cached', async () => {
  let email = 'a@x'
  let t = 0
  const status = async () => ({ loggedIn: true, authMethod: 'claude.ai', email })
  const o = { claudeStatus: status, now: () => t }
  expect((await resolveAccount('claude', {}, o)).id).toBe('a@x')
  email = 'b@x'
  expect((await resolveAccount('claude', {}, o)).id).toBe('a@x')
  t = 61_000
  expect((await resolveAccount('claude', {}, o)).id).toBe('b@x')
  let ok = false
  const flaky = async () => (ok ? { loggedIn: true, authMethod: 'claude.ai', email: 'c@x' } : null)
  expect((await resolveAccount('claude', { X: '1' }, { claudeStatus: flaky })).id).toBe('unknown')
  ok = true
  expect((await resolveAccount('claude', { X: '1' }, { claudeStatus: flaky })).id).toBe('c@x')
})

test('codex: account_id from auth.json, email from its id_token', async () => {
  const file = JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: { account_id: 'acc-1', id_token: jwt({ email: 'me@x' }) },
  })
  const a = await resolveAccount(
    'codex',
    { CODEX_HOME: '/c' },
    { readFile: (p) => (p === '/c/auth.json' ? file : null) },
  )
  expect(a).toEqual({ id: 'acc-1', agent: 'codex', kind: 'subscription', email: 'me@x', label: 'chatgpt' })
})

test('codex: a key in auth.json is hashed', async () => {
  const a = await resolveAccount(
    'codex',
    { CODEX_HOME: '/c' },
    { readFile: () => JSON.stringify({ OPENAI_API_KEY: 'sk-codex-secret' }) },
  )
  expect(a).toEqual({ id: keyId('sk-codex-secret'), agent: 'codex', kind: 'apiKey', label: 'openai' })
})

test('opencode: an OpenRouter key is hashed', async () => {
  const a = await resolveAccount('opencode', { OPENROUTER_API_KEY: 'or-secret' })
  expect(a).toEqual({ id: keyId('or-secret'), agent: 'opencode', kind: 'apiKey', label: 'openrouter' })
})

test('antigravity: a Gemini API key is hashed', async () => {
  const a = await resolveAccount('antigravity', { GEMINI_API_KEY: 'gm-secret' })
  expect(a).toEqual({ id: keyId('gm-secret'), agent: 'antigravity', kind: 'apiKey', label: 'gemini' })
})

test('nothing readable: unknown', async () => {
  expect((await resolveAccount('antigravity', {})).id).toBe('unknown')
  expect((await resolveAccount('codex', {}, { readFile: () => null })).id).toBe('unknown')
})

test("claude: the plan's display name, tier and an estimated next charge from the cached profile", async () => {
  const status = async () => ({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'a@x' })
  const profile = () => ({
    planDisplayName: 'Ultra',
    organizationRateLimitTier: 'default_claude_max_20x',
    organizationRole: 'admin',
    billingType: 'stripe_subscription',
    subscriptionCreatedAt: '2026-01-25T14:11:11Z',
  })
  const now = Date.parse('2026-11-20T00:00:00Z')
  const a = await resolveAccount('claude', {}, { claudeStatus: status, claudeProfile: profile, now: () => now })
  expect(a).toEqual({
    id: 'a@x',
    agent: 'claude',
    kind: 'subscription',
    label: 'Ultra',
    email: 'a@x',
    tier: 'default_claude_max_20x',
    role: 'admin',
    billing: {
      type: 'stripe_subscription',
      since: Date.parse('2026-01-25T14:11:11Z'),
      next: Date.parse('2026-11-25T14:11:11Z'),
      estimated: true,
    },
  })
})

test('next monthly charge: after now, a day past the month end on its last day', () => {
  const at = (s: string) => Date.parse(s)
  expect(nextMonthly(at('2026-01-31T10:00:00Z'), at('2026-02-01T00:00:00Z'))).toBe(at('2026-02-28T10:00:00Z'))
  expect(nextMonthly(at('2026-01-31T10:00:00Z'), at('2026-03-01T00:00:00Z'))).toBe(at('2026-03-31T10:00:00Z'))
  expect(nextMonthly(at('2025-12-15T00:00:00Z'), at('2026-12-15T00:00:00Z'))).toBe(at('2027-01-15T00:00:00Z'))
})

test("codex: the ChatGPT plan and its paid-until date from the id_token's claims", async () => {
  const file = JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: 'acc-1',
      id_token: jwt({
        email: 'me@x',
        'https://api.openai.com/auth': {
          chatgpt_plan_type: 'team',
          chatgpt_subscription_active_until: '2026-12-27T03:19:17+00:00',
        },
      }),
    },
  })
  const a = await resolveAccount('codex', { CODEX_HOME: '/c' }, { readFile: () => file })
  expect(a).toEqual({
    id: 'acc-1',
    agent: 'codex',
    kind: 'subscription',
    email: 'me@x',
    label: 'team',
    billing: { until: Date.parse('2026-12-27T03:19:17+00:00') },
  })
})

test("the human's charge day beats an estimate, never a date the login tells; monthly from it", () => {
  const now = Date.parse('2026-11-20T00:00:00Z'),
    est = { since: 1, next: Date.parse('2026-11-25T00:00:00Z'), estimated: true }
  expect(withCharge(est, '2026-12-11', now)).toEqual({
    since: 1,
    next: Date.parse('2026-12-11T12:00:00Z'),
    estimated: false,
  })
  expect(withCharge(est, '2026-10-11', now)?.next).toBe(Date.parse('2026-12-11T12:00:00Z'))
  expect(withCharge({ next: 5 }, '2026-12-11', now)).toEqual({ next: 5 })
  expect(withCharge(est, undefined, now)).toBe(est)
})
