import { expect, test } from 'bun:test'

import { accountsItems } from './accounts.ts'

test('accounts popup: one account over two hosts with its plan and hosts; offline hosts named', () => {
  const r = {
    account: { id: 'a@x', kind: 'subscription' as const, plan: 'Ultra', email: 'a@x' },
    windows: [{ label: '5h', usedPercent: 40, resetsAt: null }],
    fetchedAt: 1,
  }
  const items = accountsItems(
    {
      usage: { 'h1/claude': r, 'h2/claude': { ...r, fetchedAt: 2 } },
      hosts: (['h1', 'h2', 'h3'] as const).map((name, i) => ({ name, connected: i < 2 }) as never),
      now: 0,
    },
    { call: (() => Promise.reject()) as never, run: () => {}, setUsage: () => {}, setPop: () => {} },
  ).map((i) => i.left)
  expect(items.filter((l) => l.startsWith('claude'))).toEqual(['claude · a@x · Ultra'])
  expect(items).toContain('  Hosts: h1, h2')
  expect(items.some((l) => l.includes('h3'))).toBe(true)
})
