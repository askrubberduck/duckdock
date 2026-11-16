import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { RoomProject } from '../protocol.ts'
import { place, unknownRoom, type Room } from './hub-policy.ts'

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
  hub: 'hub',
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

test('a member of the origin offline: nothing placed', () => {
  expect(place([room('a', {}, { at: NOW - 61_000 }), room('b')], O, 'ENG-1', NOW)).toEqual({
    why: 'waits for a, off line',
  })
  expect(place([room('a', {}, { connected: false }), room('b')], O, 'ENG-1', NOW)).toMatchObject({
    why: 'waits for a, off line',
  })
  expect(place([unknownRoom('a'), room('b')], O, 'ENG-1', NOW)).toEqual({ why: "waits for a's first report" }) // off line before its first report: any origin's
})

test('a halted project or a missing agent account is not a candidate', () => {
  const one = (p: Partial<RoomProject>, r: Partial<Room> = {}) =>
    place([room('a', p, r), room('b', { held: 1 })], O, 'ENG-1', NOW)
  expect(one({ halted: true })).toEqual({ host: 'b' })
  expect(one({ builder: { agent: 'claude', account: null } })).toEqual({ host: 'b' })
  expect(one({}, { out: [{ agent: 'claude', account: 'a@b' }] })).toEqual({ host: 'b' })
  expect(one({ factory: false })).toEqual({ host: 'b' })
  expect(one({}, { mine: false, hub: 'other' })).toEqual({ host: 'b' }) // another hub took it
  expect(one({})).toEqual({ host: 'a' })
})
