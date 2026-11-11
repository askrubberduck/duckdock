import { expect, test } from 'bun:test'

import { isAgent } from '../agents.ts'
import { loginCmd } from '../client/native.ts'
import { AGENTS, otherAgent } from '../protocol.ts'
import { importers } from './import.ts'

test('otherAgent and isAgent', () => {
  expect(AGENTS.map(otherAgent)).toEqual(['codex', 'claude', 'claude', 'claude'])
  expect([...AGENTS, 'gh', 'git', 'tmux', 'typesafe'].filter(isAgent)).toEqual([...AGENTS])
})

test('device login per agent', () => {
  expect(AGENTS.map((a) => loginCmd(a, undefined, true))).toEqual([
    ['claude', 'auth', 'login'],
    ['codex', 'login', '--device-auth'],
    ['opencode', 'auth', 'login', '--standalone'],
    ['agy'],
  ])
})

test('importers: what each agent can read, list and rename', async () => {
  const can = await Promise.all(
    AGENTS.map(async (a) => {
      const i = await importers[a]()
      return [a, !!i.session, !!i.list, !!i.rename]
    }),
  )
  expect(can).toEqual([
    ['claude', true, true, true],
    ['codex', true, true, true],
    ['opencode', true, false, true],
    ['antigravity', false, false, false],
  ])
})
