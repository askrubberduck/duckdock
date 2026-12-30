import { expect, test } from 'bun:test'

import { vendorData } from '../../node/proc.ts'
import { resetAccounts, resolveAccount } from './accounts.ts'

// Catches: one subscription shown once per host, as its sign-ins have different user ids; a broken login taken as the
// account; Grok 1 asked `whoami`, which it runs as a paid turn; claude's cached account given to grok.
test("grok's and agy's account is the login's email, whatever the way of sign-in", async () => {
  const xai = { broken: { user_id: { bad: true } }, 'https://auth.x.ai::c': { user_id: 'u', email: 'U@example.com' } }
  const cursor = { 'cursor::session': { user_id: 'google-oauth2|1' }, ...xai }
  let asked = 0
  const id = async (agent: 'grok' | 'antigravity', file: object) => {
    resetAccounts()
    const o = {
      readFile: () => JSON.stringify(file),
      grokEmail: async () => (asked++, 'u@example.com'),
      claudeStatus: async () => ({ loggedIn: true, authMethod: 'claude.ai', email: 'c@example.com' }),
    }
    await resolveAccount('claude', { HOME: '/none' }, o)
    return (await resolveAccount(agent, { HOME: '/none' }, o)).id
  }
  expect(await id('grok', xai)).toBe('u@example.com')
  expect(asked).toBe(0)
  expect(await id('grok', cursor)).toBe('u@example.com')
  expect(asked).toBe(1)
  expect(await id('grok', { x: { user_id: 'u' } })).toBe('u')
  const logins = vendorData.agyLogins
  vendorData.agyLogins = () => ['/login']
  try {
    expect(await id('antigravity', { token: { access_token: 's' }, id_token_email: 'U@example.com' })).toBe(
      'u@example.com',
    )
    expect(await id('antigravity', {})).toBe('unknown')
  } finally {
    vendorData.agyLogins = logins
    resetAccounts()
  }
})

// Catches: an empty CODEX_HOME read as a dir, or the OS home winning over $HOME, so codex's login is not found.
test("codex's auth.json is under $HOME/.codex when CODEX_HOME is empty", async () => {
  const read: string[] = []
  await resolveAccount('codex', { HOME: '/h', CODEX_HOME: '' }, { readFile: (p) => (read.push(p), null) })
  expect(read).toEqual(['/h/.codex/auth.json'])
})
