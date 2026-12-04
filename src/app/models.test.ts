import { expect, test } from 'bun:test'

import { unavailable } from '../client/models.ts'
import type { ClientUpdate } from '../client/types.ts'
import { asSessionId } from '../ids.ts'
import type { HostStatus, ModelInfo } from '../protocol.ts'
import {
  loadout,
  mergeModels,
  nextEffort,
  optionItems,
  setLoadout,
  switchBy,
  syncLoadout,
  type Slot,
} from './models.tsx'

test('unavailable: not installed, turned off, not signed in, not offered; unknown counts as available', () => {
  const st = (codex: boolean, auth: 'ok' | 'missing' = 'ok') =>
    ({
      tools: {
        git: null,
        tmux: null,
        gh: null,
        claude: { path: '/c', version: '1' },
        codex: codex ? { path: '/x', version: '1' } : null,
        opencode: null,
      },
      agents: {
        claude: { auth, detail: '' },
        codex: { auth: 'ok', detail: '' },
        opencode: { auth: 'unknown', detail: '' },
      },
    }) as HostStatus
  const list = { models: [{ id: 'opus', name: 'Opus', efforts: [] }], fetchedAt: 0 }
  expect(unavailable({ agent: 'codex', model: 'gpt' }, 'server-1', st(false), undefined)).toBe(
    'Codex not installed on server-1',
  )
  const off = st(true)
  off.agents.claude.off = true
  expect(unavailable({ agent: 'claude', model: 'opus' }, 'server-1', off, list)).toBe(
    'Claude Code is turned off on server-1',
  )
  expect(unavailable({ agent: 'claude', model: 'opus' }, 'server-1', st(true, 'missing'), list)).toBe(
    'Claude Code not signed in on server-1',
  )
  expect(unavailable({ agent: 'claude', model: 'sonnet' }, 'server-1', st(true), list)).toBe('not offered on server-1')
  expect(unavailable({ agent: 'claude', model: 'opus' }, 'server-1', st(true), list)).toBeNull()
  expect(unavailable({ agent: 'claude', model: 'sonnet' }, 'h', undefined, null)).toBeNull()
  expect(unavailable({ agent: 'claude', model: 'sonnet' }, 'h', st(true), { ...list, error: 'boom' })).toBeNull()
})

test("nextEffort cycles the model's levels, then back to the default", () => {
  expect(nextEffort(['low', 'high'], '')).toBe('low')
  expect(nextEffort(['low', 'high'], 'low')).toBe('high')
  expect(nextEffort(['low', 'high'], 'high')).toBe('')
  expect(nextEffort(['low', 'high'], 'gone')).toBe('')
})

test("switchBy: own agent's model in place; another agent only in a fork before its first message", () => {
  const c = { id: asSessionId('s1'), agent: 'claude' } as const
  const codex = { agent: 'codex', model: 'gpt' } as const
  expect(switchBy(c, { agent: 'claude', model: 'opus' })).toEqual({
    session: c.id,
    model: 'opus',
    effort: null,
    fast: null,
  })
  expect(switchBy(c, codex)).toBeNull()
  expect(switchBy({ ...c, agentOpen: true }, codex)).toEqual({
    session: c.id,
    agent: 'codex',
    model: 'gpt',
    effort: null,
    fast: null,
  })
})

test("syncLoadout: serve's file is the loadout; edits go to serve", () => {
  let emit = (_: ClientUpdate) => {}
  const saved: Slot[][] = []
  syncLoadout({
    on: (fn) => ((emit = fn), () => true),
    setLoadout: async (l) => void saved.push(l),
  })
  emit({ type: 'loadout' })
  expect(saved).toEqual([])
  expect(loadout()).toEqual([]) // none set: empty
  emit({ type: 'loadout', loadout: [{ agent: 'codex', model: 'gpt' }] }) // a TUI edit
  expect(loadout()).toEqual([{ agent: 'codex', model: 'gpt' }])
  setLoadout([{ agent: 'claude', model: 'fable' }])
  expect(saved.at(-1)).toEqual([{ agent: 'claude', model: 'fable' }])
})

test('optionItems: the default first (named where the agent says), then the values; a pick sets the id, the default null', () => {
  const got: (string | null)[] = []
  const o = {
    id: 'outputStyle',
    name: 'Output style',
    values: [
      { id: 'default', name: 'default' },
      { id: 'Learning', name: 'Learning', description: 'Teaches' },
    ],
    default: 'default',
  }
  const items = optionItems(o, 'Learning', (v) => void got.push(v))
  expect(items.map((x) => [x!.label, !!x!.checked, x!.title])).toEqual([
    ['default (default)', false, undefined],
    ['default', false, undefined],
    ['Learning', true, 'Teaches'],
  ])
  items[0]!.act!()
  items[2]!.act!()
  expect(got).toEqual([null, 'Learning'])
  expect(optionItems({ ...o, default: undefined }, '', () => {})[0]).toMatchObject({ label: 'default', checked: true })
})

test("mergeModels: one row a model with its hosts; a later host's models join their provider's group", () => {
  const m = (id: string, provider?: string): ModelInfo => ({ id, name: id, efforts: [], ...(provider && { provider }) })
  const got = mergeModels([
    { host: 'a', models: [m('x/1', 'x'), m('y/1', 'y')] },
    { host: 'b', models: [m('x/2', 'x'), m('y/1', 'y')] },
  ])
  expect(got.map((r) => [r.m.id, r.hosts])).toEqual([
    ['x/1', ['a']],
    ['x/2', ['b']],
    ['y/1', ['a', 'b']],
  ])
})
