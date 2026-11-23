import { expect, test } from 'bun:test'

import { draftOf, type KitDraft, NO_PICKS, type Picks } from '../../client/kit-edit.ts'
import { t } from '../../i18n/index.ts'
import type { LibraryKit } from '../../protocol.ts'
import { kitEditItems, kitPickItems } from './kit-edit.ts'

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'a'.repeat(64),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 1, commands: 0, instructions: 0 },
  hosts: 'all',
}
const show = {
  version: kit.version,
  files: ['agents/r.md', 'kit.toml', 'skills/x/SKILL.md'].map((path) => ({ path, size: 1 })),
  mcp: ['gh'],
  tools: [],
}

test('the TUI kit editor: space removes a part and an MCP server, the edit is a draft till Save', () => {
  let d = draftOf(kit)
  const saved: KitDraft[] = []
  const rows = () =>
    kitEditItems(
      { kit, show, d, lib: [kit] },
      {
        set: (f) => void (d = f(d)),
        save: async (m) => void saved.push(m.d),
        hosts: () => ['local'],
        capturable: async () => ({}),
        show: async () => show,
        file: async () => '',
        editor: async () => null,
        note: () => {},
        clock: () => 0,
        run: () => {},
        setPop: () => {},
      },
    )
  const row = (left: string) => rows().find((r) => r.left.endsWith(left))!
  row('· r').keys!.space!()
  expect(d.drop).toEqual(['agents/r.md'])
  expect(row('· r').right).toBe(t('kits.partGone'))
  row('· gh').keys!.d!()
  expect(d.dropMcp).toEqual(['gh'])
  row('· r').keys!.space!() // back
  expect(d.drop).toEqual([])
  expect(saved).toEqual([])
  rows().find((r) => r.left === t('kits.save'))!.run!()
  expect(saved).toEqual([{ ...draftOf(kit), dropMcp: ['gh'] }])
})

test('a pick: a check a name, a group all or none; Add gives what is checked', () => {
  let sel: Picks = NO_PICKS
  const added: Picks[] = []
  const rows = () =>
    kitPickItems({ skills: ['a', 'b'], mcp: ['gh'] }, sel, { again: (p) => void (sel = p), add: (p) => added.push(p) })
  rows().find((r) => r.left.endsWith(' b'))!.keys!.space!()
  expect(sel.skills).toEqual(['b'])
  rows().find((r) => r.left.includes(t('kits.partMcp')))!.keys!.space!()
  expect(sel.mcp).toEqual(['gh'])
  rows().at(-1)!.run!()
  expect(added).toEqual([{ ...NO_PICKS, skills: ['b'], mcp: ['gh'] }])
})
