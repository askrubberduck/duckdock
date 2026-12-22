import { expect, test } from 'bun:test'

import type { RemoteStatus } from '../../serve/remote-cli.ts'
import { devicesItems } from './devices.ts'
import type { Pop } from './pop.ts'

// /devices by access state: on but not serving shows its cause and its act as a row, and no Add row (a pairing
// that no device can reach); the act's row copies its path.
test('/devices popup: the cause and its act while not serving, Add only while serving', () => {
  const base: RemoteStatus = { on: true, running: true, port: 7787, own: {}, ways: [{ way: 'rtc', on: true }] }
  const cases: [string, RemoteStatus, { add: boolean; act?: string }][] = [
    ['off', { ...base, on: false }, { add: false }],
    ['serving', base, { add: true }],
    [
      'stopped',
      { ...base, running: false, cause: { kind: 'stopped', log: '/x/remote.log' } },
      { add: false, act: '/x/remote.log' },
    ],
    [
      'one way of two fails',
      {
        ...base,
        ways: [
          { way: 'proxy', on: true, cause: { kind: 'stopped', log: '/x/remote.log' } },
          { way: 'rtc', on: true },
        ],
      },
      { add: true, act: '/x/remote.log' },
    ],
    [
      'the ways that are on fail',
      {
        ...base,
        ways: [
          { way: 'proxy', on: false },
          { way: 'rtc', on: true, cause: { kind: 'udp', port: 7787 } },
        ],
      },
      { add: false },
    ],
    ['no way on', { ...base, ways: [{ way: 'rtc', on: false }] }, { add: false }],
  ]
  for (const [name, st, want] of cases) {
    const did: string[] = []
    const items = build(st, [], { copyOut: (s) => did.push(s) })
    expect([name, items[0]!.head]).toEqual([name, undefined]) // the cursor opens on the access row
    expect([name, items.some((i) => i.left.includes('Add a device'))]).toEqual([name, want.add])
    if (want.act) {
      const row = items.find((i) => i.left.includes(want.act!) && i.run)!
      row.run!()
      expect([name, did]).toEqual([name, [want.act]])
    }
  }
})

// Runs on with ten connected hosts and the panel on the last: the picker lists every place, the current one marked
// (a 1-9 number picker dropped the tenth and its check).
test('/devices popup: Runs on lists every place, the current one marked', () => {
  const hosts = Array.from({ length: 10 }, (_, i) => `h${i + 1}`)
  const pops: (Pop | null)[] = []
  const items = build({ on: false, running: false, port: 7787, own: {}, ways: [], at: 'h10' }, hosts, {
    setPop: (p) => void pops.push(typeof p === 'function' ? p(null) : p),
  })
  items.find((i) => i.left === 'Runs on')!.run!()
  const pop = pops[0]
  const rows = pop?.k === 'menu' ? (pop.rows ?? []) : []
  expect(rows.map((r) => [r.left, r.right])).toEqual([
    ['This Mac', ''],
    ...hosts.map((h) => [h, h === 'h10' ? '✓' : '']),
  ])
})

function build(st: RemoteStatus, hosts: string[], over: Partial<Parameters<typeof devicesItems>[1]>) {
  return devicesItems(
    { devList: [], access: st, moving: null, remotePanel: {} as never, now: 0 },
    {
      clock: () => 0,
      setPop: () => {},
      setAccess: () => {},
      setMoving: () => {},
      stale: () => {},
      refreshDevices: () => Promise.resolve(),
      connectedHosts: () => hosts,
      copyOut: () => {},
      ...over,
    },
  )
}
