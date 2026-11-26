// DD-169: a turn's footer names the model only when it changes.
import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { agentHostLook, archiveLook, prevModels, signInLook, stepLook, turnFoot } from './look.ts'
import { ago } from './store.ts'

test('sign-in displays the method and identity reported by each CLI', () => {
  expect(
    signInLook('claude', {
      auth: 'ok',
      detail: '',
      info: [
        ['login', 'claude.ai (max)'],
        ['email', 'me@example.com'],
      ],
    }),
  ).toMatchObject({ method: 'Max', who: 'me@example.com' })
  expect(
    signInLook('claude', {
      auth: 'ok',
      detail: '',
      info: [
        ['login', 'console'],
        ['org', 'Example'],
      ],
    }),
  ).toMatchObject({ method: 'Console', who: 'Example' })
  expect(signInLook('claude', { auth: 'ok', detail: '', info: [['login', 'ANTHROPIC_API_KEY']] })).toMatchObject({
    method: t('agents.api'),
    who: 'ANTHROPIC_API_KEY',
  })
  expect(signInLook('claude', { auth: 'ok', detail: '', info: [['provider', 'bedrock']] }).method).toBe('Bedrock')
  expect(signInLook('codex', { auth: 'ok', detail: '', info: [['login', 'Logged in using ChatGPT']] }).method).toBe(
    'ChatGPT',
  )
  expect(signInLook('opencode', { auth: 'ok', detail: '', info: [['provider', 'Anthropic, OpenAI']] })).toMatchObject({
    method: t('agents.signIn.providers'),
    who: 'Anthropic, OpenAI',
  })
  expect(signInLook('antigravity', { auth: 'ok', detail: 'signed in' }).method).toBeUndefined()
  expect(signInLook('antigravity', { auth: 'ok', detail: 'signed in', info: [['login', 'Google']] }).method).toBe(
    'Google',
  )
  expect(signInLook('antigravity', { auth: 'ok', detail: '', info: [['login', 'GEMINI_API_KEY']] })).toMatchObject({
    method: t('agents.api'),
    who: 'GEMINI_API_KEY',
  })
})

test('a detected loss shows the old login method and the elapsed time', () => {
  const auth = { auth: 'missing' as const, detail: 'not logged in' }
  expect(signInLook('claude', auth).who).toBeUndefined()
  expect(
    signInLook('claude', { ...auth, lostLogin: { at: 1, info: [['login', 'claude.ai (pro)']] } }, 60_001),
  ).toMatchObject({ method: 'Pro', who: t('agents.signIn.lost', { ago: ago(60_000) }) })
  const lost = signInLook('opencode', { ...auth, lostLogin: { at: 1, info: [['provider', 'Anthropic']] } }, 60_001)
  expect(lost.tip.split('\n')).toEqual([
    t('agents.signIn.lost', { ago: ago(60_000) }),
    `${t('agents.info.provider')}: Anthropic`,
    'not logged in',
  ])
})

test("a host without the agent's CLI reads as not installed, not online", () => {
  const h = { name: 'box', connected: true, projects: [], workspaces: [], sessions: [] }
  const missing = { auth: 'missing' as const, detail: '' }
  expect(agentHostLook(h, undefined, 'absent', '')).toMatchObject({
    word: t('agents.status.notInstalled'),
    login: false,
  })
  expect(agentHostLook(h, missing, 'ok', '')).toMatchObject({ word: t('agents.needLogin'), login: true })
  expect(agentHostLook(h, missing, 'old', '').login).toBe(false)
})

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const models = (es: SessionEvent[]) => {
  const prev = prevModels(es)
  return es.flatMap((e) => (e.type === 'turn_end' ? [turnFoot(e, undefined, prev.get(e.seq)).model] : []))
}

test("a turn a stop cut (no turn_end) is no turn's previous", () => {
  const es = evs(
    { type: 'turn_start', turn: 1 },
    { type: 'turn_end', turn: 1, model: 'claude-opus-5-5' },
    { type: 'turn_start', turn: 2 }, // cut: no turn_end
    { type: 'turn_start', turn: 3 },
    { type: 'turn_end', turn: 3, model: 'claude-opus-5-5' },
    { type: 'turn_end', turn: 4, model: 'claude-sonnet-4-5' },
  )
  expect(prevModels(es)).toEqual(
    new Map([
      [5, 'claude-opus-5-5'],
      [6, 'claude-opus-5-5'],
    ]),
  )
  expect(models(es)).toEqual(['opus 5.5', undefined, 'sonnet 4.5'])
})

test('a [1m] or dated id of the same model is no change', () => {
  const es = evs(
    { type: 'turn_end', turn: 1, model: 'claude-opus-5-5' },
    { type: 'turn_end', turn: 2, model: 'claude-opus-5-5[1m]' },
    { type: 'turn_end', turn: 3, model: 'claude-opus-5-5-20261101' },
    { type: 'turn_end', turn: 4, model: 'claude-opus-5-6' },
  )
  expect(models(es)).toEqual(['opus 5.5', undefined, undefined, 'opus 5.6'])
})

// An archived host's row status, by precedence: off, restoring, running, failed, stale (only once read and connected),
// never, fresh.
test('archiveLook: off first, then the run in progress, the failure, a stale copy, never, fresh', () => {
  const now = 10 * 3_600_000
  const on = { on: true }
  const x = { connected: true, read: true, restoring: false }
  const look = (s: object | undefined, st: object | undefined, o = x) =>
    archiveLook(s as never, 'h', st as never, o, now)
  expect(look({ on: true, hosts: { h: { on: false } } }, { running: true }).state).toBe('off')
  expect(look(undefined, {}).state).toBe('off')
  expect(look(on, { running: true }, { ...x, restoring: true }).state).toBe('restoring')
  expect(look(on, { running: true, error: 'x' }).state).toBe('running')
  expect(look(on, { error: 'x', tried: now - 3 * 3_600_000 })).toMatchObject({ state: 'failed', role: 'err' })
  expect(look(on, { at: now - 3_600_000 })).toMatchObject({ state: 'stale', role: 'warn' })
  expect(look(on, { at: now - 3_600_000 }, { ...x, read: false }).state).toBe('fresh')
  expect(look(on, { at: now - 3_600_000 }, { ...x, connected: false }).state).toBe('fresh')
  expect(look(on, {}, { ...x, connected: false }).state).toBe('never')
  expect(look(on, { at: now - 60_000 })).toMatchObject({ state: 'fresh', role: 'ok' })
})

test("a step's mark: running and asking come first, a failure drops a duckdock act's glyph", () => {
  const duck = { kind: 'mcp', glyph: '⚡', isError: false, done: true } as const
  expect(stepLook(duck, false, false)).toEqual({ state: 'ok', kind: 'mcp', glyph: '⚡' })
  expect(stepLook(duck, true, false).state).toBe('run')
  expect(stepLook(duck, false, true).state).toBe('ask')
  expect(stepLook({ ...duck, isError: true }, false, false)).toEqual({ state: 'err', kind: 'mcp' })
  expect(stepLook(duck, false, false, true)).toEqual({ state: 'err', kind: 'mcp' }) // a refusal fails it too
  expect(stepLook({ ...duck, done: false }, false, false).state).toBe('cut') // no result, not running: an interrupt
})
