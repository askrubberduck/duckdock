import { expect, test } from 'bun:test'

import { resolveAccount } from './accounts.ts'

// Catches: a broken login in grok's auth.json taken as the account, so its usage cannot be stored.
test("grok's account is the first whole login of its auth.json", async () => {
  const text = JSON.stringify({
    broken: { user_id: { bad: true } },
    'grok.com': { user_id: 'u', email: 'u@example.com' },
  })
  expect(await resolveAccount('grok', { HOME: '/none' }, { readFile: () => text })).toEqual({
    id: 'u',
    agent: 'grok',
    kind: 'subscription',
    email: 'u@example.com',
  })
})
