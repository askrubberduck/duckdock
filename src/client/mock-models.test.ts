import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { createMockClient } from './mock.ts'
import { handOff } from './models.ts'

// The mock follows hostd's agent.models and session.configure.
test('the mock client lists models and configures sessions', async () => {
  const c = createMockClient()
  const oc = await c.call('local', 'agent.models', { agent: 'opencode' })
  expect(oc.models.every((m) => m.provider === 'OpenCode')).toBe(true)
  expect(oc.models.filter((m) => m.isDefault)).toHaveLength(1)
  expect((await c.call('server-1', 'agent.models', { agent: 'codex' })).error).toContain('not found')
  const s = await c.call('local', 'session.configure', {
    session: asSessionId('b004'),
    model: 'gpt-6-luna',
    effort: 'low',
  })
  expect(s).toMatchObject({ model: 'gpt-6-luna', effort: 'low' })
  expect(
    (await c.call('local', 'session.configure', { session: asSessionId('b004'), model: null })).model,
  ).toBeUndefined()
})

// Another agent's model for a started chat, mid-turn too: a new chat on that agent with the whole conversation; the
// source keeps its agent and gets a handoff event.
test('handOff opens a new chat on the other agent with the whole conversation', async () => {
  const c = createMockClient(),
    src = (await c.call('local', 'session.list', {})).find((s) => s.id === 'a3f9')!
  expect(src).toMatchObject({ agent: 'claude', status: 'working' })
  const before = await c.call('local', 'session.events', { session: src.id, since: 0 })
  const n = await handOff(c.call, 'local', src, { agent: 'codex', model: 'gpt-6-luna', effort: 'low' })
  expect(n).toMatchObject({ agent: 'codex', model: 'gpt-6-luna', effort: 'low', handoffFrom: src.id })
  const copied = await c.call('local', 'session.events', { session: n!.id, since: 0 })
  expect(copied.map((e) => e.seq)).toEqual(expect.arrayContaining(before.map((e) => e.seq)))
  const after = await c.call('local', 'session.events', { session: src.id, since: 0 })
  expect(after.at(-1)).toMatchObject({ type: 'handoff', to: n!.id })
  expect((await c.call('local', 'session.list', {})).find((s) => s.id === src.id)!.agent).toBe('claude')
})
