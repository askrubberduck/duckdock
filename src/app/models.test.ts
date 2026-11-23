import { expect, test } from 'bun:test'

import type { ClientUpdate } from '../client/types.ts'
import { asSessionId } from '../ids.ts'
import type { HostStatus } from '../protocol.ts'
import {
  loadout,
  nextEffort,
  optionItems,
  outside,
  setLoadout,
  switchBy,
  syncLoadout,
  unavailable,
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
    'codex not installed on server-1',
  )
  const off = st(true)
  off.agents.claude.off = true
  expect(unavailable({ agent: 'claude', model: 'opus' }, 'server-1', off, list)).toBe(
    'claude is turned off on server-1',
  )
  expect(unavailable({ agent: 'claude', model: 'opus' }, 'server-1', st(true, 'missing'), list)).toBe(
    'claude not signed in on server-1',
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

test('outside: a slot dragged off the slots row; an edge pixel counts as left', () => {
  const r = { left: 10, right: 110, top: 20, bottom: 60 }
  expect(outside(r, 50, 40)).toBe(false)
  expect(outside(r, 10, 20)).toBe(false)
  expect(outside(r, 110, 40)).toBe(true)
  expect(outside(r, 50, 19)).toBe(true)
  expect(outside(r, 0, 0)).toBe(true)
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

test('loadStatus: a refresh asks hostd to look again and keeps the known status until it answers (no flicker)', async () => {
  const { loadStatus, peekStatus } = await import('./models.tsx')
  const asked: unknown[] = []
  let answer = (_: unknown) => {}
  const call = ((_h: string, _m: string, p: unknown) => (asked.push(p), new Promise((r) => (answer = r)))) as never
  loadStatus(call, 'stale-box')
  expect(peekStatus('stale-box')).toBeNull() // never loaded: unknown
  answer({ tools: {}, agents: {} }) // claude missing
  await Bun.sleep(0)
  loadStatus(call, 'stale-box', true) // reconnected, or the window came back
  expect(peekStatus('stale-box')).toEqual({ tools: {}, agents: {} } as never)
  answer({ tools: { claude: { path: '/bin/claude' } }, agents: {} })
  await Bun.sleep(0)
  expect(peekStatus('stale-box')?.tools.claude).toBeTruthy()
  expect(asked).toEqual([{}, { refresh: true }]) // re-reads the login PATH: a fresh install is found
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
