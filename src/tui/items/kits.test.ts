import { expect, test } from 'bun:test'

import type { HostKit, LibraryKit } from '../../protocol.ts'
import { asGroupId, asMachineId } from '../../protocol/ids.ts'
import { kitsItems } from './kits.ts'
import type { Pop } from './pop.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000'),
  R = asGroupId('00000000-0000-4000-8000-000000000001')

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'abcd'.repeat(16),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 0, commands: 0, instructions: 0 },
  groups: [G],
}
const q = 'Reading package lists... Done\nDo you want to continue? [Y/n] '
const c = { path: '/h/a.md', reason: 'foreign' as const, disk: 'a'.repeat(64), kit: 'b'.repeat(64) }
const vps: HostKit = {
  ...kit,
  files: 1,
  conflicts: [c],
  shared: [],
  skipped: [],
  missingSecrets: [],
  instructions: false,
  at: 1,
  tools: [],
}

test('/kits: g turns a group on or off for a kit by its number; r picks a conflict, t takes the kit file with the sha256s shown; enter answers its question', async () => {
  const did: unknown[] = []
  let pop: Pop | null = null
  const items = kitsItems(
    {
      source: 'local',
      lib: { id: asMachineId('lib'), format: 1, dir: '/k', kits: [kit] },
      moves: { stuck: null, other: null },
      have: { vps: [{ ...vps, script: { state: 'asks', at: 1, step: 'codegraph', ask: { text: q, at: 2 } } }] },
      hosts: [{ name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }],
      groups: {
        main: G,
        groups: {
          [G]: { name: 'Main', env: {}, mcp: {}, at: 1 },
          [R]: { name: 'Review', env: {}, mcp: {}, at: 2 },
        },
      },
      group: { vps: G },
    },
    {
      assign: async (...x) => void did.push(['assign', ...x]),
      remove: async () => {},
      setDir: async (...x) => void did.push(['setDir', ...x]),
      resolve: async (...x) => void did.push(['resolve', ...x]),
      importFile: async () => [],
      exportFile: async () => '',
      capture: async () => {},
      agent: () => void did.push(['agent']),
      editShell: async () => false,
      edit: async () => {},
      note: () => {},
      review: async () => ({
        name: 'vk-base',
        from: null,
        to: {} as never,
        files: { added: [], removed: [], changed: [] },
      }),
      approve: async () => {},
      rerun: async () => {},
      log: async () => '',
      term: async () => {},
      answer: async (...x) => void did.push(['answer', ...x]),
      fresh: async () => {},
      stop: async () => {},
      clock: () => 0,
      run: (p) => p,
      setPop: (p) => void (pop = typeof p === 'function' ? p(pop) : p),
    },
  )
  const row = items.find((i) => i.left === 'vk-base')!
  const pick = (n: string) => (row.keys!.g!(), (pop as unknown as { opts: Record<string, () => void> }).opts[n]!())
  pick('2')
  pick('1')
  expect(did).toEqual([
    ['assign', 'vk-base', [G, R]],
    ['assign', 'vk-base', []],
  ])
  did.length = 0
  row.keys!.r!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts['1']!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts.t!()
  expect(did[0]).toEqual(['resolve', 'vps', 'vk-base', c, 'take'])
  // install.sh's codegraph step asks: its last line under the kit, enter a prompt with its choices, sent to its input
  expect(row.lines!.flat().some((x) => x[0].includes('Do you want to continue? [Y/n]'))).toBe(true)
  row.run!()
  const p = pop as unknown as { q: string; picks: string[]; save: (v: string) => Promise<unknown> }
  expect([p.q, p.picks]).toEqual(['Y', ['Y', 'n']])
  await p.save('n')
  expect(did[1]).toEqual(['answer', 'vps', 'vk-base', undefined, 2, 'n'])
  // The folder's row moved last, under Advanced: its f still moves the library.
  items.at(-1)!.keys!.f!()
  await (pop as unknown as { save: (v: string) => Promise<unknown> }).save(' /k2 ')
  expect(did[2]).toEqual(['setDir', '/k2'])
})
