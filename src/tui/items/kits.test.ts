import { expect, test } from 'bun:test'

import type { HostKit, LibraryKit } from '../../protocol.ts'
import { kitsItems } from './kits.ts'
import type { Pop } from './pop.ts'

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'abcd'.repeat(16),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 0, commands: 0, instructions: 0 },
  hosts: 'all',
}
const c = { path: '/h/a.md', reason: 'foreign' as const, disk: 'a'.repeat(64), kit: 'b'.repeat(64) }
const vps: HostKit = {
  ...kit,
  files: 1,
  conflicts: [c],
  skipped: [],
  missingSecrets: [],
  instructions: false,
  at: 1,
  tools: [],
}

test('/kits: space takes a kit off every host; r picks a conflict, t takes the kit file with the sha256s shown', () => {
  const did: unknown[] = []
  let pop: Pop | null = null
  const items = kitsItems(
    {
      source: 'local',
      lib: { dir: '/k', kits: [kit] },
      have: { vps: [vps] },
      hosts: [{ name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }],
    },
    {
      assign: async (...x) => void did.push(['assign', ...x]),
      remove: async () => {},
      resolve: async (...x) => void did.push(['resolve', ...x]),
      importFile: async () => [],
      exportFile: async () => '',
      capture: async () => {},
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
      fresh: async () => {},
      clock: () => 0,
      run: (p) => p,
      setPop: (p) => void (pop = typeof p === 'function' ? p(pop) : p),
    },
  )
  const row = items.find((i) => i.left === 'vk-base')!
  row.keys!.space!()
  expect(did).toEqual([['assign', 'vk-base', null]])
  row.keys!.r!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts['1']!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts.t!()
  expect(did[1]).toEqual(['resolve', 'vps', 'vk-base', c, 'take'])
})
