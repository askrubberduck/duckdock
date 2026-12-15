import { expect, test } from 'bun:test'

import { C } from '../views.tsx'
import { accountsItems } from './accounts.ts'

test('accounts popup: one account over two hosts with its plan and hosts, offline hosts named; no account id: per host', () => {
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
    { call: (() => Promise.reject()) as never, run: () => {}, setPop: () => {} },
  ).map((i) => i.left)
  expect(items.filter((l) => l.startsWith('claude'))).toEqual(['claude · a@x · Ultra'])
  expect(items).toContain('  Hosts: h1, h2')
  expect(items.some((l) => l.includes('h3'))).toBe(true)
  // an agent with windows and no account id still shows per host
  const noId = accountsItems(
    {
      usage: {
        'h1/antigravity': {
          account: { kind: 'subscription' },
          windows: [
            { label: '5h:Gemini', usedPercent: 26, resetsAt: null },
            { label: 'week:Gemini', usedPercent: 6, resetsAt: null },
          ],
          fetchedAt: 1,
        },
      },
      hosts: [{ name: 'h1', connected: true } as never],
      now: 0,
    },
    { call: (() => Promise.reject()) as never, run: () => {}, setPop: () => {} },
  ).map((i) => i.left)
  expect(noId).toContain('antigravity')
  expect(noId.some((l) => l.includes('5-hour · Gemini'))).toBe(true)
  expect(noId.some((l) => l.includes('Week · Gemini'))).toBe(true)
})

test('an estimated charge is one warn word on its line, and a hidden account still lists', () => {
  const items = accountsItems(
    {
      usage: {
        'h1/claude': {
          account: {
            id: 'a@x',
            kind: 'subscription',
            hidden: true,
            plan: 'Max',
            billing: { next: 1_800_000_000_000, estimated: true },
          },
          windows: [{ label: 'week', usedPercent: 4, resetsAt: null }],
          fetchedAt: 1,
        },
      },
      hosts: [{ name: 'h1', connected: true } as never],
      now: 0,
    },
    { call: (() => Promise.reject()) as never, run: () => {}, setPop: () => {} },
  )
  const bill = items.find((i) => i.left.includes('Next charge'))
  expect(bill?.lines?.[0]?.[1]).toEqual([' estimate', C.warn])
  expect(items.some((i) => i.left.startsWith('claude'))).toBe(true)
  expect(items.some((i) => i.left.includes('An estimate from'))).toBe(false)
  expect(items.some((i) => /\bHide\b/.test(i.left))).toBe(false)
})
