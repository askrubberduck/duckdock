import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { type ArchiveActions, type ArchiveModel, archiveItems } from './archive.ts'
import type { Item, Pop } from './pop.ts'

const NOW = 100 * 60_000
type Host = ArchiveModel['hosts'][number]
function rows({ hosts = [], ...m }: Omit<Partial<ArchiveModel>, 'hosts'> & { hosts?: Partial<Host>[] }) {
  const ran: string[] = [],
    patches: unknown[] = [],
    pops: Pop[] = []
  const a: ArchiveActions = {
    now: async (h) => void ran.push(h),
    hubNow: async (h) => void ran.push(`hub:${h}`),
    dock: async (p) => void patches.push(p),
    restore: async (from, to) => void ran.push(`restore:${from}>${to}`),
    setHost: async (h, p) => void ran.push(`${h} ${JSON.stringify(p)}`),
    clock: () => NOW,
    run: (p) => p,
    setPop: (p) => void pops.push(typeof p === 'function' ? p(null)! : p!),
  }
  const items = archiveItems(
    {
      s: undefined,
      hosts: hosts.map((h) => ({ name: '', connected: true, sessions: [], projects: [], ...h })),
      status: {},
      hub: undefined,
      onHub: undefined,
      root: '/tmp/archive',
      now: NOW,
      restoring: undefined,
      app: undefined,
      own: {},
      ...m,
    },
    a,
  )
  return { items, ran, patches, pops }
}
const text = (it: Item) => (it.lines ?? []).map((l) => l.map((c) => (typeof c === 'string' ? '' : c[0])).join(''))

test('off: its line turns it on, o too; the secrets note always', () => {
  const { items, patches } = rows({ hosts: [{ name: 'a', connected: true }] })
  expect(items[0]!.left).toBe(t('tui.archive.off'))
  expect(items.at(-1)!.left).toBe(t('archive.secrets'))
  items[0]!.run!()
  items[1]!.keys!.o!()
  expect(patches).toEqual([{ archive: { on: true } }, { archive: { on: true } }])
})

// Behaviour change (the human, 2026-11-23): the row's status is the app's (look.ts archiveLook), x turns a host off.
test('a host: enter runs it, x its own on or off, p its paths; its status as the app shows it', async () => {
  const { items, ran, patches, pops } = rows({
    s: { on: true, every: 10, hosts: { a: { paths: ['~/x'] } } },
    hosts: [
      { name: 'a', connected: true },
      { name: 'local', connected: true },
    ],
    status: { a: { at: NOW - 31 * 60_000, size: 2 * 1048576, error: 'boom' }, local: {} },
  })
  expect(items.map((x) => x.left)).toEqual(['a', 'local', t('archive.to'), t('archive.secrets')])
  const [a, local] = [text(items[0]!), text(items[1]!)]
  expect(a[0]).toContain(`a  ${t('archive.failed', { ago: '31m' }).split(' · ')[0]}`)
  expect(a[0]).toContain('2.0 MB')
  expect(a).toContain('  boom')
  expect(a).toContain(`  ${t('archive.extra')}: ~/x`)
  // local as any other host: never run, so no copy for long
  expect(local[0]).toContain(`local  ${t('archive.never')} · ${t('archive.stale', { n: 30 })}`)
  items[0]!.run!()
  expect(ran).toEqual(['a'])
  items[0]!.keys!.x!()
  items[1]!.keys!.x!()
  items[0]!.keys!.p!()
  const p = pops[0]!
  expect(p).toMatchObject({ k: 'rename', text: t('tui.archive.pathPrompt'), q: '~/x' })
  if (p.k === 'rename') await p.save(' /var/log/x.log , ~/notes,')
  expect(patches).toEqual([
    { archive: { hosts: { a: { on: false } } } },
    { archive: { hosts: { local: { on: false } } } },
    { archive: { hosts: { a: { paths: ['/var/log/x.log', '~/notes'] } } } },
  ])
})

test('where: no hub, the hub is offered as none and enter keeps this machine', () => {
  const { items, patches } = rows({ s: { on: true }, hosts: [{ name: 'a', connected: true }] })
  const where = items.find((x) => x.left === t('archive.to'))!
  expect(text(where)[0]).toBe(`${t('archive.to')}: ${t('archive.toMac')}  ${t('archive.toHubNone')}`)
  expect(text(where)[1]).toBe(`  ${t('archive.dir')}: /tmp/archive`) // the title names Where, not the folder
  where.run!()
  expect(patches).toEqual([])
})

test('to hub: a member reads the hub status and runs there; the hub itself stays here; enter goes back to mac', () => {
  const { items, ran, patches } = rows({
    s: { on: true, to: 'hub' },
    hosts: [
      { name: 'h', connected: true, hub: ['m'] },
      { name: 'm', connected: false },
    ],
    hub: 'h',
    onHub: { hosts: { m: { at: NOW - 60_000, size: 1048576 } }, root: '/home/h/.duckdock/archive' },
    status: { h: { at: NOW - 120_000 } },
  })
  const [h, m] = [text(items[0]!), text(items[1]!)]
  expect(m[0]).toContain(t('archive.onHub'))
  expect(m[0]).toContain('1.0 MB')
  expect(h[0]).not.toContain(t('archive.onHub'))
  items[0]!.run!()
  items[1]!.run!()
  expect(ran).toEqual(['h', 'hub:m'])
  const where = items.find((x) => x.left === t('archive.to'))!
  expect(text(where)).toContain(`  ${t('archive.dir')}: /home/h/.duckdock/archive`)
  where.run!()
  expect(patches).toEqual([{ archive: { to: 'mac' } }])
})

test('r: restore to a host of the same home, by number, then y; another home listed, not offered', () => {
  const { items, ran, pops } = rows({
    s: { on: true },
    hosts: [
      { name: 'a', home: '/home/u' },
      { name: 'b', home: '/home/u', sessions: [{}, {}] as never },
      { name: 'c', home: '/root' },
      { name: 'd', home: '/home/u', connected: false },
    ],
    status: { a: { at: NOW - 60_000, home: '/home/u' } },
  })
  items[1]!.keys!.r!() // b: no archive, no restore
  expect(pops).toEqual([])
  items[0]!.keys!.r!()
  const pick = pops[0]!
  if (pick.k !== 'choose') throw new Error(pick.k)
  expect(pick.text).toBe(
    `${t('archive.restoreTo', { from: 'a' })}: 1 b\n${t('archive.restoreHome', { host: 'c', home: '/root' })}`,
  )
  expect(Object.keys(pick.opts)).toEqual(['1'])
  pick.opts['1']!()
  const ask = pops[1]!
  if (ask.k !== 'choose') throw new Error(ask.k)
  expect(ask.text).toContain(t('archive.restoreAsk', { from: 'a', to: 'b' }))
  expect(ask.text).toContain(t('archive.restoreLoses', { to: 'b', chats: 2, projects: 0 }))
  expect(ran).toEqual([]) // nothing without the y
  ask.opts.y!()
  expect(ran).toEqual(['restore:a>b'])
})

test('restoring: the host says so, and r opens nothing', () => {
  const { items, pops } = rows({
    s: { on: true },
    hosts: [
      { name: 'a', home: '/home/u' },
      { name: 'b', home: '/home/u' },
    ],
    status: { a: { at: NOW - 60_000, home: '/home/u' } },
    restoring: 'a',
  })
  expect(text(items[0]!)[0]).toContain(t('archive.restoring'))
  items[0]!.keys!.r!()
  expect(pops).toEqual([])
})

// A host's own over every host's (the human, 2026-11-28): h sets every host's history; on a host, own values say so,
// c turns its own checkpoints off as on: false (null would fall back to every host's on), u drops all three.
test('h every host’s history; a host’s own marked, c its checkpoints off as on: false, u as on all hosts', async () => {
  const { items, ran, patches, pops } = rows({
    s: { on: true, hosts: { a: { clean: 'off' } } },
    hosts: [
      { name: 'a', connected: true },
      { name: 'e', connected: true },
    ],
    app: { checkpoints: { on: true, every: 5 } },
    own: { a: { retentionDays: 60 } }, // e: not read yet
  })
  const own = (x: string) => `${x} (${t('tui.archive.own')})`
  expect(text(items[0]!).at(-1)).toBe(
    `  ${[
      own(t('archive.chipClean', { v: t('archive.neverBox') })),
      own(t('archive.chipHistory', { v: t('archive.days', { n: 60 }) })),
      t('archive.chipCp', { v: t('archive.cpEvery', { n: 5 }) }),
    ].join(' · ')}`,
  )
  items[0]!.keys!.h!()
  const p = pops[0]!
  if (p.k !== 'rename') throw new Error(p.k)
  await p.save(' 90 ')
  await p.save('never')
  items[0]!.keys!.c!()
  items[1]!.keys!.c!() // not read: nothing
  items[0]!.keys!.u!()
  await Promise.resolve()
  expect(patches).toEqual([
    { retentionDays: 90 },
    { retentionDays: 'off' },
    { archive: { hosts: { a: { clean: null } } } },
  ])
  expect(ran).toEqual([
    `a ${JSON.stringify({ checkpoints: { on: false, every: 5 } })}`,
    `a ${JSON.stringify({ retentionDays: null, checkpoints: null })}`,
  ])
})
