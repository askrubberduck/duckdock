import { expect, test } from 'bun:test'

import type { AgentUsage } from '../protocol.ts'
import { accountsOf } from './accounts.ts'

const u = (id: string | undefined, fetchedAt: number, pct = 0): AgentUsage => ({
  ...(id && { account: { id, kind: 'subscription' } }),
  windows: [{ label: '5h', usedPercent: pct, resetsAt: null }],
  fetchedAt,
})

test('one entry per account over hosts: the freshest reading, every host; no id stays its host', () => {
  const es = accountsOf([
    { host: 'a', agent: 'claude', u: u('me@x', 1, 10) },
    { host: 'b', agent: 'claude', u: u('me@x', 2, 20) },
    { host: 'b', agent: 'codex', u: u('me@x', 1) }, // same id, another agent: another account
    { host: 'a', agent: 'opencode', u: u(undefined, 1) },
    { host: 'b', agent: 'opencode', u: u(undefined, 1) },
  ])
  expect(es.map((e) => [e.key, e.hosts])).toEqual([
    ['claude:me@x', ['a', 'b']],
    ['codex:me@x', ['b']],
    ['a/opencode', ['a']],
    ['b/opencode', ['b']],
  ])
  expect(es[0]!.u!.windows[0]!.usedPercent).toBe(20)
})

test("a key's spend adds up over its hosts, the freshest reading does not replace it", () => {
  const key = (fetchedAt: number, day: number, month: number, unpriced = false): AgentUsage => ({
    account: { id: 'k', kind: 'apiKey' },
    windows: [],
    spent: { day, month, unpriced },
    fetchedAt,
  })
  const [e] = accountsOf([
    { host: 'a', agent: 'claude', u: key(1, 1, 10) },
    { host: 'b', agent: 'claude', u: key(2, 2, 20, true) },
  ])
  expect(e!.spent).toEqual({ day: 3, month: 30, unpriced: true })
})
