import { expect, jest, onTestFinished, test } from 'bun:test'

import { CODEX_PLAN, type Session, WAKE_MS } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { type Attention, watchAttention } from './attention.ts'
import { createMockClient } from './mock.ts'
import type { ClientUpdate } from './types.ts'

test("a chat's rows tell each thing once: a second approval in a turn, not the older one shown again; a subchat's or factory chat's turn end calls nobody; a snapshot is silent", () => {
  const h = createMockClient().hosts()[0]!
  const { approval: _, question: __, pending: ___, bg: ____, ...base } = h.sessions[0]!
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
  // a turn that ends while background work runs is silent; the drop of bg is the quiet
  expect(row({ status: 'working' })).toEqual([])
  expect(row({ status: 'idle', bg: 1 })).toEqual([])
  const later = () => (told.splice(0), jest.advanceTimersByTime(WAKE_MS), told.splice(0))
  jest.useFakeTimers()
  onTestFinished(() => void jest.useRealTimers())
  expect(row({ status: 'idle' })).toEqual([]) // the agent may wake on it
  expect(later()).toEqual(['turn'])
  row({ status: 'idle', bg: 1 })
  row({ status: 'idle' })
  row({ status: 'working' }) // it woke: the end of that turn alone
  expect(row({ status: 'idle' })).toEqual(['turn'])
  expect(later()).toEqual([])
  row({ status: 'released' })
  expect(row({ status: 'idle' })).toEqual([]) // taken back from its CLI
  expect(row({ status: 'working' })).toEqual([])
  expect(row({ status: 'error', bg: 2 })).toEqual([])
  row({ status: 'error' })
  expect(later()).toEqual(['error'])
  // a factory question to the human, on the human's own chat
  const asked = {
    kind: 'question' as const,
    by: 'human' as const,
    id: '1',
    since: 1,
    text: 'keep?',
    project: asProjectId('p1'),
    key: 'DD-1',
  }
  expect(row({ status: 'idle', asking: asked })).toEqual(['question'])
  expect(row({ status: 'idle', asking: asked })).toEqual([])
  // a subchat's turn end and error call nobody; its ask does. A factory chat is silent on ask and error too
  row({ parent: 'p' as never, status: 'working' })
  expect(row({ parent: 'p' as never, status: 'idle' })).toEqual([])
  expect(row({ parent: 'p' as never, status: 'needs-approval', approval: ask(8) })).toEqual(['approval'])
  expect(row({ parent: 'p' as never, status: 'error' })).toEqual([])
  row({ status: 'idle' })
  row({ kind: 'builder' as const, status: 'working' })
  expect(row({ kind: 'builder' as const, status: 'idle' })).toEqual([])
  expect(row({ kind: 'builder' as const, status: 'needs-approval', approval: ask(8) })).toEqual([])
  expect(row({ kind: 'builder' as const, status: 'error' })).toEqual([])
  row({ status: 'idle' })
  // A reconnect: what came meanwhile is where it starts.
  host = { ...h, sessions: [at({ status: 'needs-approval', approval: ask(9) })] }
  told.length = 0
  emit({ type: 'hosts', host: h.name })
  expect(told).toEqual([])
  expect(row({ status: 'needs-approval', approval: ask(9) })).toEqual([])
  expect(row({ id: 'new' as never, status: 'needs-approval', approval: ask(1) })).toEqual([]) // a new chat
})
