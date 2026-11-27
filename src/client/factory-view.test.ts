// The Factory's view of one item that a real hostd line walks from queued to merged: at each stop the client rules
// (lane, fmt, inspect, ticket-lane, motion) read the same factory.list and must agree on where it stands and on
// whether it needs the human.
import { afterEach, expect, test } from 'bun:test'

import { cleanup, fakeGh, line } from '../hostd/hostd-harness.ts'
import type { FactoryItem, Result } from '../protocol.ts'
import { fmt } from './fmt.ts'
import { inspectOf } from './inspect.ts'
import { laneOf, needOf, needsYou, nowOf, pathOf } from './lane.ts'
import { ageOf, noteMotion } from './motion.ts'
import { cardsOf } from './ticket-lane.ts'

afterEach(cleanup)

const { prIs } = fakeGh()

test('one item from queued to merged: lane, fmt, inspect, ticket lane and motion agree at each stop', async () => {
  const l = await line('commit', { protected: ['f*.txt'] }) // the builder's f1.txt: the human's to pass
  const host = `h-${crypto.randomUUID()}` // motion marks are module-global: this run's own
  let prev: Result<'factory.list'> | undefined
  // The views at a stop: the item's lane, its fmt cond, the host's YOU count, its need, its path's current station,
  // where it runs, its ticket lane's cards, its inspect sections; motion noted against the last stop's read.
  const stop = async (state: string) => {
    const it: FactoryItem = await l.reach('ENG-1', state)
    const r = await l.list()
    const i = r.items.find((x) => x.key === 'ENG-1')!
    noteMotion(host, prev, r)
    const moved = ageOf('step', `${host}/${i.project}/${i.key}`) < Infinity
    prev = r
    const f = fmt(i, { items: r.items, config: r.configured[i.project], decisions: r.decisions })
    const sections = inspectOf(i, { items: r.items, log: r.log, decisions: r.decisions, now: Date.now() })
    return {
      it,
      lane: laneOf(i),
      you: f.cond === 'YOU',
      needs: needsYou(r),
      need: needOf(i)?.k ?? null,
      at: pathOf(i, r.log).find((s) => s.mark === 'c' || s.mark === 'w')?.kind ?? null,
      now: nowOf(i, Date.now()) !== null, // a running step
      cards: cardsOf(i, r.log).map((c) => c.k),
      inspect: sections.length > 0,
      moved,
    }
  }

  await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
  const built = await stop('working')
  expect([built.at, built.lane, built.you, built.needs, built.need, built.now, built.moved]).toEqual([
    'run',
    'running',
    false,
    0,
    null,
    true,
    false, // the first read moves nothing (DD-130)
  ])

  // a protected path changed: the line parks it for the human. Every view says the human owes it, once.
  const parked = await stop('waiting-human')
  expect(parked.it.reason).toBe('protected paths changed: f1.txt')
  expect([parked.at, parked.lane, parked.you, parked.needs, parked.need !== null, parked.moved]).toEqual([
    'human',
    'needs',
    true,
    1,
    true,
    true,
  ])
  expect(parked.cards).toEqual(['parked']) // one card for the park, no failed reviewers beside it
  expect(parked.inspect).toBe(true)

  await l.c.call('factory.resolve', { project: l.p.id, key: 'ENG-1', to: 'pr' })
  const pr = await stop('pr')
  expect([pr.at, pr.lane, pr.you, pr.needs, pr.need, pr.now, pr.moved]).toEqual([
    'pr',
    'held',
    false,
    0,
    null,
    false,
    true,
  ])

  prIs({ state: 'MERGED', mergeCommit: { oid: 'a'.repeat(40) }, baseRefName: 'main' })
  const merged = await stop('merged')
  prIs(null)
  expect([merged.at, merged.lane, merged.you, merged.needs, merged.need, merged.moved]).toEqual([
    null,
    'held',
    false,
    0,
    null,
    true,
  ])
  expect(merged.cards).toEqual(['parked', 'pr', 'merged']) // a merged card keeps its run's PR
}, 30_000)
