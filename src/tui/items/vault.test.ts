import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { Pop } from './pop.ts'
import { envItems } from './vault.ts'

test("/env: a host's variables first (e edits, d removes, a adds), the vault after, tagged experimental", async () => {
  const set: unknown[][] = []
  const at: { pop: Pop | null } = { pop: null } // set by the rows' keys
  const rows = envItems(
    {
      source: 'local',
      v: { entries: [] },
      st: {},
      hosts: [{ name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }],
      env: { vps: { B: '2', A: '1' } },
      lab: true,
    },
    {
      setEnv: async (...x) => void set.push(x),
      addSecret: async () => {},
      addFile: async () => {},
      assign: async () => {},
      remove: async () => {},
      take: async () => {},
      keep: async () => {},
      clock: () => 0,
      run: (p) => p,
      setPop: (p) => void (at.pop = typeof p === 'function' ? p(at.pop) : p),
    },
  )
  const rename = () => {
    const p = at.pop
    if (p?.k !== 'rename') throw new Error('no prompt')
    return p
  }
  const choose = () => {
    const p = at.pop
    if (p?.k !== 'choose') throw new Error('no question')
    return p
  }
  expect(rows.map((r) => r.left).slice(0, 4)).toEqual([
    t('tui.env.host', { host: 'vps', n: 2 }),
    '  A = 1',
    '  B = 2',
    `${t('settings.page.vault')} · ${t('settings.experimental')}`,
  ])
  rows[1]!.keys!.e!()
  await rename().save('9')
  rows[0]!.keys!.a!()
  await rename().save('C=x=y')
  rows[2]!.keys!.d!()
  choose().opts.y!()
  expect(set).toEqual([
    ['vps', 'A', '9'],
    ['vps', 'C', 'x=y'],
    ['vps', 'B', null],
  ])
})

test('/env: no vault rows without the vault lab', () => {
  const h = { name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }
  const rows = envItems(
    { source: 'local', v: { entries: [] }, st: {}, hosts: [h], env: { vps: { A: '1' } }, lab: false },
    {} as Parameters<typeof envItems>[1],
  )
  expect(rows.map((r) => r.left)).toEqual([t('tui.env.host', { host: 'vps', n: 1 }), '  A = 1'])
})
