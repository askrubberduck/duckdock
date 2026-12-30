import { afterAll, expect, mock, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// A newer duckdock by brew, found at start (the app's modules import this mock: appHarness loads them after it); the
// real module back after, for the worker's next file.
const U = { latest: '99.0.0', brew: 'cask' as const }
const real = { ...(await import('../client/installs/self-update.ts')) }
void mock.module('../client/installs/self-update.ts', () => ({
  ...real,
  selfUpdate: async () => U,
  pollSelfUpdate: (_every: unknown, found: (u: typeof U) => void) => (found(U), async () => U),
}))
afterAll(() => void mock.module('../client/installs/self-update.ts', () => real))

test('the update box: chats at work offer the wait, which lists them; cancel calls it off; × hides it', async () => {
  const h = await appHarness({ speed: 0.001 }) // the mock holds still: the chats at work stay so
  const click = async (s: string, word: string) => {
    const rows = s.split('\n'),
      y = rows.findIndex((r) => r.includes(word))
    await h.mouse.click(rows[y]!.indexOf(word) + 1, y)
  }
  let s = await h.until(
    'the box, a chat at work',
    (s) => /duckdock 99\.0\.0/.test(s) && s.includes(' When they go quiet '),
  )
  expect(s).toMatch(/│ A new version is out\. \d chats are\s/)
  await click(s, ' When they go quiet ')
  s = await h.until('the wait', (s) => s.includes('updating to 99.0.0') && s.includes('● clean build dir'))
  expect(s).toContain('Waiting for the chats to go quiet:')
  await click(s, ' Cancel ')
  s = await h.until('the offer again', (s) => s.includes(' When they go quiet '))
  await click(s, ' × ')
  await h.until('no box', (s) => !s.includes('duckdock 99.0.0'))
})
