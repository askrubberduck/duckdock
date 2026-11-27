import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { createMockClient } from './mock.ts'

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
