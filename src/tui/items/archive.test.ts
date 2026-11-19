import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { type ArchiveActions, type ArchiveModel, archiveItems } from './archive.ts'
import type { Item, Pop } from './pop.ts'

const NOW = 100 * 60_000
function rows(m: Partial<ArchiveModel>) {
  const ran: string[] = [],
    patches: unknown[] = [],
    pops: Pop[] = []
  const a: ArchiveActions = {
    now: async (h) => void ran.push(h),
    hubNow: async (h) => void ran.push(`hub:${h}`),
    dock: async (p) => void patches.push(p),
    run: (p) => p,
    setPop: (p) => void pops.push(typeof p === 'function' ? p(null)! : p!),
  }
  const items = archiveItems(
    { s: undefined, hosts: [], status: {}, hub: undefined, onHub: undefined, now: NOW, ...m },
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

test('a host: enter runs it, space its own on, p its paths; error and stale shown', async () => {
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
  expect(a[0]).toContain(`a  ${t('tui.on')}`)
  expect(a[0]).toContain('2.0 MB')
  expect(a).toContain('  boom')
  expect(a).toContain(`  ${t('archive.stale', { n: 30 })}`)
  expect(a.at(-1)).toBe(`  ${t('archive.paths')}: ~/x`)
  expect(local[0]).toContain(`local  ${t('tui.off')}`) // local only by its own on
  expect(local[0]).toContain(t('archive.never'))
  expect(local.some((l) => l.includes(t('archive.stale', { n: 30 })))).toBe(false) // not archived: never stale
  items[0]!.run!()
  expect(ran).toEqual(['a'])
  items[0]!.keys!.space!()
  items[1]!.keys!.space!()
  items[0]!.keys!.p!()
  const p = pops[0]!
  expect(p).toMatchObject({ k: 'rename', text: t('tui.archive.pathPrompt'), q: '~/x' })
  if (p.k === 'rename') await p.save(' /var/log/x.log , ~/notes,')
  expect(patches).toEqual([
    { archive: { hosts: { a: { on: false } } } },
    { archive: { hosts: { local: { on: true } } } },
    { archive: { hosts: { a: { paths: ['/var/log/x.log', '~/notes'] } } } },
  ])
})

test('where: no hub, the hub is offered as none and enter keeps this machine', () => {
  const { items, patches } = rows({ s: { on: true }, hosts: [{ name: 'a', connected: true }] })
  const where = items.find((x) => x.left === t('archive.to'))!
  expect(text(where)[0]).toBe(`${t('archive.to')}: ${t('archive.toMac')}  ${t('archive.toHubNone')}`)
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
