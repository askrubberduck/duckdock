import { expect, test } from 'bun:test'

import { otherAgent, unavailable } from '../client/models.ts'
import type { ClientUpdate } from '../client/types.ts'
import type { HostStatus } from '../protocol.ts'
import { loadout, setLoadout, syncLoadout, type Slot } from './models.tsx'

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

test('another agent picked in a chat: a digest at rest, a wait while its work would be lost, a new chat if it keeps its agent', () => {
  const now = { switchAgent: true } as const,
    rest = { agentOpen: undefined, kind: 'chat', status: 'idle', bg: undefined, limit: undefined } as const
  expect(otherAgent(now, rest)).toBe('digest')
  expect(otherAgent(now, { ...rest, status: 'working' })).toBe('turn')
  expect(otherAgent(now, { ...rest, bg: 1 })).toBe('background')
  expect(otherAgent(now, { ...rest, kind: 'reviewer' })).toBe('newChat')
  expect(otherAgent({}, { ...rest, status: 'working' })).toBe('newChat') // a hostd before 0.14.0
  expect(otherAgent({}, { ...rest, agentOpen: true })).toBeUndefined()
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
