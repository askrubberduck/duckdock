import { expect, test } from 'bun:test'

import { CODEX_PLAN, type Session } from '../protocol.ts'
import { type Attention, pushes, watchAttention } from './attention.ts'
import { createMockClient } from './mock.ts'
import type { ClientUpdate } from './types.ts'

test("a chat's rows tell each thing once: a second approval in a turn, not the older one shown again; a snapshot is silent", () => {
  const h = createMockClient().hosts()[0]!
  const { approval: _, question: __, pending: ___, ...base } = h.sessions[0]!
  let host = { ...h, sessions: [{ ...base, status: 'idle' } as Session] },
    emit = (_: ClientUpdate) => {}
  const told: Attention[] = []
  watchAttention({ hosts: () => [host], on: (fn) => ((emit = fn), () => {}) }, (_, _s, kind) => told.push(kind))
  const at = (patch: Partial<Session>) => ({ ...base, ...patch }) as Session
  const ask = (seq: number) => ({ type: 'approval_request', id: `a${seq}`, tool: 'Bash', seq }) as Session['approval']
  const row = (patch: Partial<Session>) => {
    told.length = 0
    emit({ type: 'hosts', host: h.name, change: { session: at(patch) } })
    return [...told]
  }
  expect(row({ status: 'working' })).toEqual([])
  expect(row({ status: 'working', approval: ask(5) })).toEqual(['approval']) // hostd's two rows of one ask
  expect(row({ status: 'needs-approval', approval: ask(5) })).toEqual([])
  expect(row({ status: 'needs-approval', approval: ask(6) })).toEqual(['approval'])
  expect(row({ status: 'needs-approval', approval: ask(5) })).toEqual([]) // the newer one answered
  expect(row({ status: 'needs-approval', question: { type: 'question', id: 'q', seq: 7 } as never })).toEqual([
    'question',
  ])
  expect(row({ status: 'idle' })).toEqual(['turn'])
  const plan = { ...ask(8)!, tool: CODEX_PLAN } as Session['approval']
  expect(row({ status: 'needs-approval', approval: plan })).toEqual(['approval'])
  expect(row({ status: 'idle' })).toEqual([]) // a dismissed plan: its turn ended before it
  expect(row({ status: 'idle', pending: 1 })).toEqual(['message'])
  expect(row({ status: 'error' })).toEqual(['error'])
  expect(row({ status: 'error' })).toEqual([])
  // A reconnect: what came meanwhile is where it starts.
  host = { ...h, sessions: [at({ status: 'needs-approval', approval: ask(9) })] }
  told.length = 0
  emit({ type: 'hosts', host: h.name })
  expect(told).toEqual([])
  expect(row({ status: 'needs-approval', approval: ask(9) })).toEqual([])
  expect(row({ id: 'new' as never, status: 'needs-approval', approval: ask(1) })).toEqual([]) // a new chat
})

test("a device is told of the human's own chats' turns, any chat's asks and errors, no waiting message", () => {
  const all: Attention[] = ['approval', 'question', 'turn', 'error', 'message']
  const of = (s: Parameters<typeof pushes>[0]) => all.filter((k) => pushes(s, k))
  expect(of({ kind: 'chat' })).toEqual(['approval', 'question', 'turn', 'error'])
  expect(of({ kind: 'chat', parent: 'p' as never })).toEqual(['approval', 'question', 'error'])
  expect(of({ kind: 'builder' })).toEqual(['approval', 'question', 'error'])
})
