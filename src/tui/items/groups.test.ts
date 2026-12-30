import { expect, test } from 'bun:test'

import type { FolderMachine, FolderRow } from '../../client/folders.ts'
import { asGroupId, asMachineId } from '../../protocol/ids.ts'
import { groupsItems } from './groups.ts'
import type { Pop } from './pop.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')
const machine = (host: string, x: Partial<FolderMachine> = {}): FolderMachine => ({
  machine: asMachineId(`${host}-id`),
  host,
  out: false,
  away: false,
  own: '',
  allow: false,
  role: 'ok',
  word: 'in sync',
  pulse: false,
  hollow: false,
  notes: [],
  ...x,
})
const row = (x: Partial<FolderRow> = {}): FolderRow => ({
  name: 'notes',
  f: { path: '~/notes' },
  nOwn: 0,
  machines: [machine('vps'), machine('local', { out: true, allow: true, notes: ['why'] })],
  sum: { role: 'ok', word: '1 / 2 hosts' },
  note: '',
  conflicts: [],
  problems: [],
  me: null,
  copyOn: 'hub',
  ...x,
})

test('/groups: enter goes from a group to its folders, then to their machines; each key does its act on its row alone', async () => {
  const did: unknown[][] = []
  let pop: Pop | null = null
  const act =
    (name: string) =>
    async (...x: unknown[]) =>
      void did.push([name, ...x])
  const items = (at: { group?: typeof G; folder?: string }, r = row()) =>
    groupsItems(
      {
        groups: { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 } } },
        group: { vps: G },
        kits: [],
        entries: [],
        folders: { center: { role: 'ok', word: 'hub', pulse: false }, hub: true, joins: () => '', of: () => [r] },
        at,
      },
      {
        put: act('put'),
        remove: act('remove'),
        folders: {
          add: act('add'),
          save: act('save'),
          allow: act('allow'),
          join: act('join'),
          leave: act('leave'),
          drop: act('drop'),
          keep: act('keep'),
          versions: async () => [
            { size: 1, at: 0, text: 'a' },
            { size: 1, at: 0, text: 'b' },
          ],
        },
        clock: () => 0,
        run: async (p) => void (await p),
        setPop: (p) => void (pop = typeof p === 'function' ? p(pop) : p),
      },
    )
  const keysOf = (xs: ReturnType<typeof items>) =>
    xs.map((x) => [x.left.split(':')[0], Object.keys(x.keys ?? {}).join(''), !!x.run])
  const at = { group: G },
    open = { group: G, folder: 'notes' }
  // what a row's prompt saves as typed
  const typed = async (v: string) => {
    const p = pop
    if (p?.k !== 'rename') throw new Error(`no prompt: ${p?.k}`)
    await p.save(v)
  }

  void items({})[0]!.run!()
  expect(pop).toMatchObject({ k: 'menu', kind: 'groups', ...at })
  expect(keysOf(items(at)).slice(0, 3)).toEqual([
    ['notes', 'aed', true],
    ['Folder sync · beta', 'a', false],
    ['Hosts', 'a', false],
  ])
  void items(at)[0]!.run!()
  expect(pop).toMatchObject({ k: 'menu', kind: 'groups', ...open })
  expect(keysOf(items(open)).slice(0, 2)).toEqual([
    ['vps', 'edp', false],
    ['local', 'edpxy', false],
  ])

  const [vps, local] = items(open)
  local!.keys!.y!()
  local!.keys!.x!()
  vps!.keys!.p!()
  await typed('/data/notes')
  local!.keys!.p!()
  await typed(' ') // the common path again; out of the group, it stays in the folder
  vps!.keys!.e!()
  await typed('~/all')
  await typed('*.{log,tmp}, dist')
  items(open, row({ me: asMachineId('local-id') })).find((x) => x.run)!.run!()
  expect(did.splice(0)).toEqual([
    ['allow', G, 'notes'],
    ['leave', G, 'notes', 'local-id'],
    ['save', G, 'notes', { own: { 'vps-id': { path: '/data/notes' } } }],
    ['save', G, 'notes', { own: { 'local-id': {} } }],
    ['save', G, 'notes', { path: '~/all', ignore: ['*.{log,tmp}', ' dist'] }],
    ['join', G, 'notes'],
  ])
  // a file in conflict: both versions are read first, and only the other's host in reach lets one be kept
  const clash: FolderRow['conflicts'][number] = {
    id: 'x',
    path: 'a.md',
    versions: [
      { host: 'hub', sha: '1', up: true, goes: [] },
      { host: 'vps', sha: '2', up: true, goes: [{ host: 'hub', sha: '1', up: true }] },
    ],
  }
  void items(open, row({ conflicts: [clash] })).find((x) => x.id === 'x')!.run!()
  await Bun.sleep(0)
  const pick = pop as Pop | null
  if (pick?.k !== 'choose') throw new Error('no choice')
  expect(pick.doc).toContain('```diff\n+ b\n- a\n```')
  expect(Object.keys(pick.opts)).toEqual(['2'])
  pick.opts['2']!()
  expect(did.splice(0)).toEqual([['keep', G, 'notes', 'a.md', clash.versions[1]]])
  items(at)[0]!.keys!.d!()
  const ask = pop as Pop | null
  if (ask?.k !== 'choose') throw new Error('no question')
  expect(did).toEqual([]) // a delete asks first
  ask.opts.y!()
  expect(did).toEqual([['drop', G, 'notes']])
})
