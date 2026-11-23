import { expect, test } from 'bun:test'

import type { AgentAuth } from '../protocol.ts'
import { watchLoginLoss } from './login-loss.ts'

test('login loss tracks the first confirmed absence and ignores older reads', () => {
  const observe = watchLoginLoss()
  const ok: AgentAuth = {
    auth: 'ok',
    detail: 'claude.ai (max)',
    info: [
      ['login', 'claude.ai (max)'],
      ['email', 'previous@example.test'],
      ['org', 'Example'],
    ],
  }
  const missing: AgentAuth = { auth: 'missing', detail: 'not logged in' }
  const unknown: AgentAuth = { auth: 'unknown', detail: 'timed out' }
  const read = (check: number, auth: AgentAuth, home = 'first') => observe('claude', home, check, auth, check * 1000)
  expect(read(1, missing).lostLogin).toBeUndefined()
  expect(read(2, ok).lostLogin).toBeUndefined()
  expect(read(3, unknown).lostLogin).toBeUndefined()
  const lostLogin: AgentAuth['lostLogin'] = { at: 4000, info: [['login', 'claude.ai (max)']] }
  expect(read(4, missing).lostLogin).toEqual(lostLogin)
  expect(read(3, ok).lostLogin).toBeUndefined()
  expect(read(5, missing).lostLogin).toEqual(lostLogin)
  expect(read(6, ok).lostLogin).toBeUndefined()
  expect(read(7, missing).lostLogin?.at).toBe(7000)
  // a cached reading again keeps its loss; an older one of another home changes nothing
  expect(read(7, missing).lostLogin?.at).toBe(7000)
  expect(read(6, ok, 'other').lostLogin).toBeUndefined()
  expect(read(7, missing).lostLogin?.at).toBe(7000)
  expect(read(8, missing, 'other').lostLogin).toBeUndefined()
  expect(read(9, missing).lostLogin).toBeUndefined()
})
