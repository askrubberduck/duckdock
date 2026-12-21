import { expect, test } from 'bun:test'

import { accountsItems } from './accounts.ts'

test('accounts popup: one row for an account on two hosts; an agent with no account id is listed too', () => {
  const r = {
    account: { id: 'a@x', kind: 'subscription' as const, plan: 'Ultra', email: 'a@x' },
    windows: [{ label: '5h', usedPercent: 40, resetsAt: null }],
    fetchedAt: 1,
  }
  const items = accountsItems(
    {
      usage: { 'h1/claude': r, 'h2/claude': { ...r, fetchedAt: 2 } },
      hosts: ['h1', 'h2'].map((name) => ({ name, connected: true }) as never),
      now: 0,
    },
    { call: (() => Promise.reject()) as never, run: () => {}, setPop: () => {} },
  ).map((i) => i.left)
  expect(items.filter((l) => l.startsWith('claude'))).toHaveLength(1)
  // an agent with windows and no account id still shows per host
  const noId = accountsItems(
    {
      usage: {
        'h1/antigravity': {
          account: { kind: 'subscription' },
          windows: [{ label: '5h:Gemini', usedPercent: 26, resetsAt: null }],
          fetchedAt: 1,
        },
      },
      hosts: [{ name: 'h1', connected: true } as never],
      now: 0,
    },
    { call: (() => Promise.reject()) as never, run: () => {}, setPop: () => {} },
  ).map((i) => i.left)
  expect(noId).toContain('antigravity')
  expect(noId.some((l) => l.includes('Gemini'))).toBe(true)
})
