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

// Catches: an empty CODEX_HOME read as a dir, or the OS home winning over $HOME, so codex's login is not found.
test("codex's auth.json is under $HOME/.codex when CODEX_HOME is empty", async () => {
  const read: string[] = []
  await resolveAccount('codex', { HOME: '/h', CODEX_HOME: '' }, { readFile: (p) => (read.push(p), null) })
  expect(read).toEqual(['/h/.codex/auth.json'])
})
