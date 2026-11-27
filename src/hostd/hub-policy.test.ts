import { expect, test } from 'bun:test'

import { HANDLE_HELD_MS } from '../ducks.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import type { RoomProject } from '../protocol.ts'
import { claimFor, handleOf, holdsBack, place as placeIn, unknownRoom, type Room } from './hub-policy.ts'

const NOW = 1_000_000
const O = 'github.com/o/r'
const place = (rs: Room[], origin: string, key: string, now: number) => placeIn(rs, origin, key, now, new Set([O]))
const proj = (p: Partial<RoomProject> = {}): RoomProject => ({
  project: asProjectId('p1'),
  origin: O,
  factory: true,
  intake: 'Ready',
  wip: 2,
  held: 0,
  queued: 0,
  halted: false,
  keys: [],
  builder: { agent: 'claude', account: 'a@b' },
  ...p,
})
const room = (host: string, p: Partial<RoomProject> = {}, r: Partial<Room> = {}): Room => ({
  host,
  connected: true,
  at: NOW - 1000,
  mine: true,
  hub: { name: 'hub', epoch: 1 },
  wip: null,
  held: 0,
  queued: 0,
  out: [],
  projects: [proj(p)],
  ...r,
})

test('place picks the member with most room', () => {
  expect(place([room('a', { held: 1 }), room('b')], O, 'ENG-1', NOW)).toEqual({ host: 'b' })
  expect(place([room('a', {}, { wip: 1 }), room('b', { wip: 3, held: 1 })], O, 'ENG-1', NOW)).toEqual({ host: 'b' }) // the host's cap
  expect(place([room('b'), room('a')], O, 'ENG-1', NOW)).toEqual({ host: 'a' }) // a tie: the name
  expect(place([room('a', { queued: 1, wip: 3 }, { queued: 1 }), room('b')], O, 'ENG-1', NOW)).toEqual({ host: 'b' })
  expect(place([room('a', { held: 2 })], O, 'ENG-1', NOW)).toEqual({ why: 'no member has a free place for it' })
  expect(place([room('a', { origin: 'github.com/o/other' })], O, 'ENG-1', NOW)).toMatchObject({
    why: expect.any(String),
  })
})

test("a key on any member's line is not placed", () => {
  expect(place([room('a', { keys: ['ENG-1'], held: 2 }), room('b')], O, 'ENG-1', NOW)).toEqual({
    why: "on a's line",
  })
})

test('a stale room report is no candidate', () => {
  expect(place([room('a', {}, { at: NOW - 61_000 }), room('b', { held: 1 })], O, 'ENG-1', NOW)).toEqual({ host: 'b' })
  expect(place([room('a', {}, { connected: false }), room('b', { held: 1 })], O, 'ENG-1', NOW)).toEqual({ host: 'b' })
  expect(place([room('a', {}, { at: NOW - 61_000 })], O, 'ENG-1', NOW)).toEqual({
    why: 'no member has a free place for it',
  })
})

test('an origin not active in the epoch has no candidate', () => {
  expect(placeIn([room('a')], O, 'ENG-1', NOW, new Set())).toEqual({ why: `${O} is not active in this epoch yet` })
  // active once every member that may have it joined in the epoch: one off line holds back only its origins
  const off = room('a', {}, { mine: false, connected: false })
  expect([holdsBack([off, room('b')], O), holdsBack([off, room('b')], 'github.com/o/other')]).toEqual(['a', null])
  expect(holdsBack([unknownRoom('a'), room('b')], 'github.com/o/other')).toBe('a') // never reported: any origin's
})

test('a claim ask: held by its host alone, moving to its target alone, releasing and conflict to none', () => {
  const c = (state: 'held' | 'releasing' | 'moving' | 'conflict' | 'free') => ({
    state,
    host: state === 'held' ? 'a' : null,
    hosts: state === 'conflict' ? ['a', 'b'] : [],
    from: state === 'releasing' ? 'a' : null,
    to: state === 'releasing' || state === 'moving' ? 'b' : null,
  })
  expect(
    [null, c('free'), c('held'), c('releasing'), c('moving'), c('conflict')].map((x) => [
      claimFor(x, 'a'),
      claimFor(x, 'b'),
    ]),
  ).toEqual([
    [{ grant: true }, { grant: true }],
    [{ grant: true }, { grant: true }],
    [{ grant: true }, { holder: 'a' }],
    [{ holder: 'a' }, { holder: 'a' }],
    [{ holder: 'b' }, { grant: true }],
    [{ holder: 'a, b' }, { holder: 'a, b' }],
  ])
})

test('a halted project or a missing agent account is not a candidate', () => {
  const one = (p: Partial<RoomProject>, r: Partial<Room> = {}) =>
    place([room('a', p, r), room('b', { held: 1 })], O, 'ENG-1', NOW)
  expect(one({ halted: true })).toEqual({ host: 'b' })
  expect(one({ builder: { agent: 'claude', account: null } })).toEqual({ host: 'b' })
  expect(one({}, { out: [{ agent: 'claude', account: 'a@b' }] })).toEqual({ host: 'b' })
  expect(one({ factory: false })).toEqual({ host: 'b' })
  expect(one({}, { mine: false, hub: { name: 'other', epoch: 2 } })).toEqual({ host: 'b' }) // another hub took it
  expect(one({})).toEqual({ host: 'a' })
})

const A1 = asSessionId('a1'),
  B1 = asSessionId('b1')
test("handleOf: another host's chat holds its handle a week past its gone; a rename to it is refused, a start takes the next", () => {
  const now = 10 * HANDLE_HELD_MS
  const rows = [{ chat: B1, handle: 'mallard', aliases: ['teal'], gone: null }]
  expect(handleOf(rows, { chat: A1, key: 'mallard', ws: 'swift-mallard' }, now)).toBe('brave-mallard')
  expect(handleOf(rows, { chat: A1, key: 'teal', ws: 'x', fixed: true }, now)).toBeNull()
  expect(handleOf(rows, { chat: B1, key: 'mallard', ws: 'x' }, now)).toBe('mallard') // its own
  const gone = [{ ...rows[0]!, gone: now - HANDLE_HELD_MS }]
  expect(handleOf(gone, { chat: A1, key: 'mallard', ws: 'x', fixed: true }, now)).toBe('mallard')
})
