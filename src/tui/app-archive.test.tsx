import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createMockClient } from '../client/mock.ts'
import { fresh, PREFS_DIR } from './app-harness.tsx'

// /archive opens the hosts' archive; o turns it on (dock.json), enter on a host runs it now.
test('/archive: o turns it on, enter runs the host now', async () => {
  const h = await fresh()
  await h.type('/archive')
  await h.until('the command', (s) => /\/archive\s+Archive the hosts/.test(s))
  await h.keys('Enter')
  await h.until('the archive', (s) => s.includes('Archive · ') && s.includes('Archive off · enter turns it on'))
  await h.keys('o')
  await h.until(
    'on',
    (s) => !s.includes('Archive off') && /› local {2}\S.*\n(.*\n)*.* server-1 {2}\S/.test(s), // each host's status (archiveLook)
  )
  await h.keys('Down', 'Enter')
  expect(h.archived).toEqual(['server-1'])
})

// With a hub (local, of server-1), the archive on (the dock.json of the test above, or o): the Where row switches to the hub, and enter on the member asks the hub's archive.now.
test('/archive: to the hub, a member runs on the hub', async () => {
  const base = createMockClient()
  const client = {
    ...base,
    hosts: () => base.hosts().map((x) => (x.name === 'local' ? { ...x, hub: ['server-1'] } : x)),
  }
  const h = await fresh({ client })
  await h.type('/archive')
  await h.until('the command', (s) => /\/archive\s+Archive the hosts/.test(s))
  await h.keys('Enter')
  const s = await h.until(
    'the archive',
    (s) => s.includes('Where: This machine') && !s.includes('The hub: none set up'),
  )
  if (s.includes('Archive off')) (await h.keys('o'), await h.until('on', (s) => !s.includes('Archive off')))
  await h.keys('Down', 'Down', 'Enter')
  await h.until('to the hub', (s) => s.includes('Where: The hub (local)') && /server-1 {2}\S.* {2}on the hub/.test(s))
  await h.keys('Up', 'Enter')
  await h.until('asked', () => h.calls.some(([host, m]) => host === 'local' && m === 'archive.now'))
  expect(h.calls).toContainEqual(['local', 'archive.now', { host: 'server-1' }])
  expect(h.archived).toEqual([])
})

// r on a host restores it to another, which takes it out of duckdock: its hub lets it go and its shared secrets go.
test('/archive: Restore to another host removes the first as any removal does', async () => {
  const base = createMockClient()
  const m = (name: string) => ({ name, block: `Host ${name}`, known: `${name} ssh-ed25519 AAAA` })
  await base.call('local', 'hub.set', { members: [m('server-1'), m('gone')], epoch: 1 })
  writeFileSync(join(PREFS_DIR, 'dock.json'), '{"archive":{"on":true}}')
  const removed: string[] = []
  const client = {
    ...base,
    hosts: () =>
      base.hosts().map((x) => ({ ...x, home: '/home/me', ...(x.name === 'local' && { hub: ['server-1', 'gone'] }) })),
    removeHost: async (h: string) => void removed.push(h),
  }
  const h = await fresh({ client, archiveHome: '/home/me' })
  await h.type('/archive')
  await h.until('the command', (s) => /\/archive\s+Archive the hosts/.test(s))
  await h.keys('Enter')
  await h.until('the archive', (s) => /server-1 {2}\S/.test(s))
  await h.keys('Down', 'r')
  await h.until('the targets', (s) => s.includes('1 local'))
  h.later(1000)
  await h.keys('1')
  await h.until('its question', (s) => s.includes('is connected'))
  h.later(1000)
  await h.keys('y')
  await h.until('gone', () => removed.length > 0)
  expect(removed).toEqual(['server-1'])
  expect(h.calls.filter(([, m]) => m === 'hub.drop' || m === 'host.forget')).toEqual([
    ['local', 'hub.drop', { host: 'server-1' }],
    ['server-1', 'host.forget', {}],
  ])
})
