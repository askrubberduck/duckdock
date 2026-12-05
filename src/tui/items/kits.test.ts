import { expect, test } from 'bun:test'

import { asGroupId } from '../../ids.ts'
import type { HostKit, LibraryKit } from '../../protocol.ts'
import { kitsItems } from './kits.ts'
import type { Pop } from './pop.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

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

test('/kits: space takes a kit off every host; r picks a conflict, t takes the kit file with the sha256s shown; enter answers its question', async () => {
  const did: unknown[] = []
  let pop: Pop | null = null
  const items = kitsItems(
    {
      source: 'local',
      lib: { id: 'lib', dir: '/k', kits: [kit] },
      moves: { stuck: null, other: null },
      have: { vps: [{ ...vps, script: { state: 'asks', at: 1, step: 'codegraph', ask: { text: q, at: 2 } } }] },
      hosts: [{ name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }],
    },
    {
      assign: async (...x) => void did.push(['assign', ...x]),
      remove: async () => {},
      setDir: async () => {},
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
  row.keys!.space!()
  expect(did).toEqual([['assign', 'vk-base', false]])
  row.keys!.r!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts['1']!()
  ;(pop as unknown as { opts: Record<string, () => void> }).opts.t!()
  expect(did[1]).toEqual(['resolve', 'vps', 'vk-base', c, 'take'])
  // install.sh's codegraph step asks: its last line under the kit, enter a prompt with its choices, sent to its input
  expect(row.lines!.flat().some((x) => x[0].includes('Do you want to continue? [Y/n]'))).toBe(true)
  row.run!()
  const p = pop as unknown as { q: string; picks: string[]; save: (v: string) => Promise<unknown> }
  expect([p.q, p.picks]).toEqual(['Y', ['Y', 'n']])
  await p.save('n')
  expect(did[2]).toEqual(['answer', 'vps', 'vk-base', undefined, 2, 'n'])
})
