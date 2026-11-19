import { expect, test } from 'bun:test'

import { fresh } from './app-harness.tsx'

// /archive opens the hosts' archive; o turns it on (dock.json), enter on a host runs it now (local is off by its rule).
test('/archive: o turns it on, enter runs the host now', async () => {
  const h = await fresh()
  await h.type('/archive')
  await h.until('the command', (s) => /\/archive\s+Archive the hosts/.test(s))
  await h.keys('Enter')
  await h.until('the archive', (s) => s.includes('Archive · ') && s.includes('Archive off · enter turns it on'))
  await h.keys('o')
  await h.until(
    'on',
    (s) => !s.includes('Archive off') && /› local {2}off .*\n.*\n.* server-1 {2}on {2}Last run/.test(s),
  )
  await h.keys('Down', 'Enter')
  expect(h.archived).toEqual(['server-1'])
})
