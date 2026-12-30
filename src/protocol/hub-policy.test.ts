import { expect, test } from 'bun:test'

import { HANDLE_HELD_MS } from '../lib/ducks.ts'
import type { RoomProject } from '../protocol.ts'
import { claimFor, handleOf, holdsBack, place as placeIn, unknownRoom, type Room } from './hub-policy.ts'
import { asProjectId, asSessionId } from './ids.ts'

const NOW = 1_000_000
const O = 'github.com/o/r'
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

const ACTIVE = new Set([O]),
  b1 = room('b', { held: 1 }) // b: room for one
// place: the member a key goes to, or why none. Rooms by host; the origins active in the epoch.
test.each<[string, Room[], Set<string>, ReturnType<typeof placeIn>]>([
  ['the member with most room', [room('a', { held: 1 }), room('b')], ACTIVE, { host: 'b' }],
  ["the host's cap", [room('a', {}, { wip: 1 }), room('b', { wip: 3, held: 1 })], ACTIVE, { host: 'b' }],
  ['a tie: the name', [room('b'), room('a')], ACTIVE, { host: 'a' }],
  ['queued counts', [room('a', { queued: 1, wip: 3 }, { queued: 1 }), room('b')], ACTIVE, { host: 'b' }],
  ['no free place', [room('a', { held: 2 })], ACTIVE, { why: 'no member has a free place for it' }],
  ['another origin', [room('a', { origin: 'github.com/o/other' })], ACTIVE, { why: expect.any(String) }],
  ["a key on any member's line", [room('a', { keys: ['ENG-1'], held: 2 }), room('b')], ACTIVE, { why: "on a's line" }],
  ['a stale room report', [room('a', {}, { at: NOW - 61_000 }), b1], ACTIVE, { host: 'b' }],
  ['a member off line', [room('a', {}, { connected: false }), b1], ACTIVE, { host: 'b' }],
  ['a stale report alone', [room('a', {}, { at: NOW - 61_000 })], ACTIVE, { why: 'no member has a free place for it' }],
  ['an origin not active in the epoch', [room('a')], new Set(), { why: `${O} is not active in this epoch yet` }],
  ['a halted project', [room('a', { halted: true }), b1], ACTIVE, { host: 'b' }],
  [
    "a builder's agent with no account",
    [room('a', { builder: { agent: 'claude', account: null } }), b1],
    ACTIVE,
    { host: 'b' },
  ],
  [
    "the builder's provider out",
    [room('a', {}, { out: [{ agent: 'claude', account: 'a@b' }] }), b1],
    ACTIVE,
    { host: 'b' },
  ],
  ['a project without the factory', [room('a', { factory: false }), b1], ACTIVE, { host: 'b' }],
  [
    'a member another hub took',
    [room('a', {}, { mine: false, hub: { name: 'other', epoch: 2 } }), b1],
    ACTIVE,
    { host: 'b' },
  ],
  ['a free member with room', [room('a'), b1], ACTIVE, { host: 'a' }],
])('place: %s', (_, rooms, active, want) => expect(placeIn(rooms, O, 'ENG-1', NOW, active)).toEqual(want))

test('an origin is active once every member that may have it joined: one off line holds back only its origins', () => {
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
