import { expect, test } from 'bun:test'

import { creditsText, typesafeOf } from './models.ts'

test('typesafeOf: the decision entry with its defaults, and a patch of it', () => {
  const now = typesafeOf({ decision: { typesafe: { key: 'TS_KEY' } } })
  expect([now.provider.model, now.provider.key, now.patch({ model: 'm' })]).toEqual([
    'jev-latest',
    'TS_KEY',
    { decision: { typesafe: { model: 'm' } } },
  ])
})

// codex's credits read as a balance: a gateway's spend with no cap must not.
test("creditsText: a codex gateway's month spend with no cap, in USD or in credits, not codex's balance", () => {
  expect(creditsText({ used: 50, limit: null, currency: 'USD', source: 'codex' })).toBe('$50.00 used · no limit')
  expect(creditsText({ used: 7, limit: null, source: 'codex' })).toBe('7 credits used · no limit')
  expect(creditsText({ balance: '3', unlimited: false, source: 'codex' })).toBe('Balance: 3')
})
