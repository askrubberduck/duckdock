import { expect, test } from 'bun:test'

import {
  BEGUN,
  DEAD,
  ENDS,
  type FactoryState,
  HELD,
  LIVE,
  OFF_LINE,
  RUNNING,
  STATES,
  STATIONS,
  SYNCED,
} from './factory-stages.ts'

// The human's rule (2026-12-17): one table, each state at exactly one station of the line; merged at release (D4).
test('each factory state stands at exactly one station of the line', () => {
  const states = Object.keys(STATES) as FactoryState[]
  expect(new Set(states).size).toBe(states.length)
  for (const s of states) expect(STATIONS).toContain(STATES[s].station)
  expect(STATES.merged.station).toBe('release')
  // a run's end is off the line; a dead run is an end
  expect(ENDS.every((s) => OFF_LINE.includes(s))).toBe(true)
  expect(DEAD.every((s) => ENDS.includes(s))).toBe(true)
})

// The sets are filters over STATES in its key order, and hostd puts them into SQL (sqlIn): their order is SQL text.
test("the state sets keep the order that hostd's SQL reads", () => {
  expect({ OFF_LINE, ENDS, LIVE, RUNNING, BEGUN, HELD, SYNCED }).toEqual({
    OFF_LINE: ['merged', 'kept', 'escaped', 'closed', 'dropped', 'accepted', 'applied', 'already'],
    ENDS: ['kept', 'escaped', 'closed', 'dropped', 'accepted', 'applied', 'already'],
    LIVE: ['planning', 'working', 'claimed', 'reviewing', 'pr', 'waiting-human'],
    RUNNING: ['planning', 'working', 'claimed', 'reviewing'],
    BEGUN: ['planning', 'working'],
    HELD: ['merged', 'accepted'],
    SYNCED: ['proposed', 'deferred', 'queued'],
  })
})
