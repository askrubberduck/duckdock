import { expect, test } from 'bun:test'

import { draftOf, type KitDraft, NO_PICKS, type Picks } from '../../client/kit-edit.ts'
import { t } from '../../i18n/index.ts'
import { asGroupId } from '../../ids.ts'
import type { LibraryKit, Marketplace } from '../../protocol.ts'
import { kitEditItems, kitPartsItems, kitPickItems } from './kit-edit.ts'
import { kitPlugItems, kitToolsItems } from './kit-sec.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'a'.repeat(64),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 1, commands: 0, instructions: 0 },
  groups: [G],
}
const show = {
  version: kit.version,
  files: ['agents/r.md', 'kit.toml', 'skills/x/SKILL.md'].map((path) => ({ path, size: 1 })),
  mcp: ['gh'],
  tools: [],
  manifest: {},
}
const deps = {
  hosts: () => ['local'],
  capturable: async () => ({}),
  markets: async () => [],
  market: async () => {
    throw new Error('none')
  },
  show: async () => show,
  file: async () => '',
  editor: async () => null,
  note: () => {},
  clock: () => 0,
  run: () => {},
  setPop: () => {},
}

test('the TUI kit editor: space removes a part and an MCP server, the edit is a draft till Save', () => {
  let d = draftOf(kit, show, 'local')
  const saved: KitDraft[] = []
  const set = (f: (d: KitDraft) => KitDraft) => void (d = f(d))
  const parts = () => kitPartsItems({ kit, show, d, lib: [kit] }, { ...deps, set, save: async () => {} })
  const row = (left: string) => parts().find((r) => r.left.endsWith(left))!
  row('· r').keys!.space!()
  expect(d.drop).toEqual(['agents/r.md'])
  expect(row('· r').right).toBe(t('kits.partGone'))
  row('· gh').keys!.d!()
  expect(d.dropMcp).toEqual(['gh'])
  row('· r').keys!.space!() // back
  expect(d.drop).toEqual([])
  expect(saved).toEqual([])
  const main = kitEditItems(
    { kit, show, d, lib: [kit] },
    { ...deps, set, sec: () => {}, save: async (m) => void saved.push(m.d) },
  )
  main.find((r) => r.left === t('kits.save'))!.run!()
  expect(saved).toEqual([{ ...draftOf(kit, show, 'local'), dropMcp: ['gh'] }])
})

// The sections' rows by case: a tool ticked pulls in its deps (locked, needed for it); a plugin ticked goes by
// reference and its skills come with it, locked; opencode takes a plugin's skills as files only; ←→ is the agent.
test('the TUI sections: Tools and Skills and plugins as the app shows them', () => {
  const mp: Marketplace = {
    name: 'claude-plugins-official',
    source: 'anthropics/claude-plugins-official',
    connected: true,
    plugins: [{ name: 'superpowers', skills: ['brainstorming'], installed: false }],
  }
  const duck: Marketplace = {
    name: 'askrubberduck',
    source: 'askrubberduck/skills',
    connected: true,
    plugins: [{ name: 'askrubberduck', skills: ['duck-run'], installed: false }],
  }
  let d: KitDraft = { ...draftOf(kit, show, 'local'), agents: ['claude', 'opencode'] }
  const set = (f: (d: KitDraft) => KitDraft) => void (d = f(d))
  const open = new Set([
    'claude/claude-plugins-official',
    'claude/claude-plugins-official/superpowers',
    'opencode/askrubberduck',
  ])
  const moved: number[] = []
  const opened: string[] = []
  const tools = () =>
    kitToolsItems({ d, open: new Set(), name: kit.name }, { set, fold: () => {}, cmds: (i) => void opened.push(i) })
  const plug = (ag: 'claude' | 'opencode') =>
    kitPlugItems(
      { d, ag, open, markets: [mp, duck], err: '', skills: [], dir: '' },
      { set, fold: () => {}, agent: (x) => void moved.push(x), host: () => {}, read: () => {}, addMarket: () => {} },
    )
  const at = (rows: ReturnType<typeof tools>, name: string) => rows.find((r) => r.left.trim().endsWith(` ${name}`))!
  at(tools(), 'gopls').keys!.space!()
  expect(d.items).toEqual(['gopls'])
  expect([at(tools(), 'go').left.trim(), at(tools(), 'go').right]).toEqual([
    '[x] go',
    `${t('prep.kit.for', { list: 'gopls' })}  ${t('prep.how.system')}  ${t('ke.t.opts')} ›`,
  ])
  at(tools(), 'go').keys!.space!() // needed for gopls: stays
  expect(d.items).toEqual(['gopls'])
  at(tools(), 'gopls').run!() // enter: its commands
  expect(opened).toEqual(['gopls'])
  at(plug('claude'), 'superpowers').keys!.space!()
  expect(d.plugins).toEqual([
    { agent: 'claude', name: 'superpowers', marketplace: mp.name, source: 'anthropics/claude-plugins-official' },
  ])
  const skill = at(plug('claude'), 'brainstorming')
  expect([skill.left.trim(), skill.right, skill.keys?.space]).toEqual([
    '[x] brainstorming',
    t('ke.inPlugin'),
    undefined,
  ])
  // opencode: askrubberduck's skills as files, no plugin to tick, no other marketplace
  expect(plug('opencode').some((r) => r.left.includes('[ ] askrubberduck') || r.left.includes('superpowers'))).toBe(
    false,
  )
  at(plug('opencode'), 'duck-run').keys!.space!()
  expect(d.market).toEqual([
    {
      agent: 'opencode',
      marketplace: duck.name,
      source: 'askrubberduck/skills',
      plugin: 'askrubberduck',
      skills: ['duck-run'],
    },
  ])
  plug('claude')[0]!.keys!.right!()
  expect(moved).toEqual([1])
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
