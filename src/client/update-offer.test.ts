import { afterEach, expect, test } from 'bun:test'

import { atWork, type Session } from '../protocol.ts'
import { workState } from './look.ts'
import type { HostState } from './types.ts'
import { busyChats, due, hide, offer, offerOf, unwait, wait } from './update-offer.ts'

afterEach(() => void Object.assign(offer, { hidden: null, waiting: null }))

const chat = (id: string, status: Session['status'], bg?: number, restartCuts?: true) =>
  ({ id, status, bg, restartCuts }) as Session
const host = (name: string, connected: boolean, sessions: Session[]) => ({ name, connected, sessions }) as HostState

test('a chat works mid-turn, with background work or a wait a restart would cut; only connected hosts count', () => {
  expect(
    [
      chat('a', 'working'),
      chat('b', 'needs-approval'), // waits on the human: its ask waits again after a restart
      chat('c', 'needs-approval', undefined, true),
      chat('d', 'idle', 1),
      chat('e', 'idle'),
    ].map(atWork),
  ).toEqual([true, false, true, true, false])
  const hosts = [host('h', true, [chat('a', 'working'), chat('b', 'idle')]), host('off', false, [chat('c', 'working')])]
  expect(busyChats(hosts).map((c) => `${c.host}/${c.session.id}`)).toEqual(['h/a'])
})

test("the wait lists each chat's state: its turn so far (at least a minute), a tool's wait, its background tasks", () => {
  const at = (s: Session, activeAt: number) => ({ ...s, activeAt, createdAt: 0 })
  expect(
    [
      at(chat('a', 'working', 2), 0),
      at(chat('b', 'working'), 590_000),
      chat('c', 'needs-approval', undefined, true),
      chat('d', 'idle', 2),
    ].map((s) => workState(s, 600_000)),
  ).toEqual(['turn 10m', 'turn 1m', 'waiting on a tool', '2 background tasks'])
})

test('the waited version is due once no chat works, once; unwait and hide call it off', () => {
  const working = [host('h', true, [chat('a', 'working')])],
    quiet = [host('h', true, [chat('a', 'idle')])]
  expect(due(quiet)).toBeNull() // nothing waited
  wait('9.9.9')
  expect(due(working)).toBeNull()
  expect(due([host('h', true, [chat('a', 'needs-approval', undefined, true)])])).toBeNull()
  expect(offer.waiting).toBe('9.9.9')
  expect(due([host('h', true, [chat('a', 'needs-approval')])])).toBe('9.9.9') // a question or plan to approve
  expect(offer).toEqual({ hidden: '9.9.9', waiting: null }) // taken: the offer is gone
  expect(due(quiet)).toBeNull()
  wait('9.9.10')
  unwait()
  expect(due(quiet)).toBeNull()
  wait('9.9.11')
  hide('9.9.11')
  expect(due(quiet)).toBeNull()
})

test("the offer: none, by hand (no brew, a paired device), the wait, chats at work, else now; a hidden version's none", () => {
  const u = { latest: '1.0.0', brew: 'cask' as const },
    working = [host('h', true, [chat('a', 'working')])],
    quiet = [host('h', true, [chat('a', 'idle')])]
  expect(offerOf(null, false, quiet)).toBeNull()
  expect(offerOf({ ...u, brew: null }, false, quiet)?.k).toBe('hand')
  expect(offerOf(u, true, quiet)?.k).toBe('hand')
  expect(offerOf(u, false, quiet)?.k).toBe('now')
  expect(offerOf(u, false, working)).toMatchObject({ k: 'busy', brew: 'cask', chats: [{ host: 'h' }] })
  wait('1.0.0')
  expect(offerOf(u, false, working)?.k).toBe('wait')
  hide('1.0.0')
  expect(offerOf(u, false, working)).toBeNull()
  expect(offerOf({ ...u, latest: '1.0.1' }, false, working)?.k).toBe('busy')
})
