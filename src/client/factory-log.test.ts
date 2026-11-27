import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryEvent } from '../protocol.ts'
import { journal } from './factory-log.ts'
import { logRow } from './lane-fixture.ts'

const ev = (what: FactoryEvent['what'], text: string | null = null, by: string | null = null): FactoryEvent => ({
  project: asProjectId('p1'),
  ts: 5,
  what,
  text,
  by,
})
test('journal: rows and events by time, an event no key', () => {
  const late = logRow(1, 9, 'working', 'claimed'),
    early = logRow(1, 1, null, 'queued'),
    mid = { ...ev('halt'), ts: logRow(1, 5, null, 'queued').ts }
  expect(journal([late, early], [mid]).map((l) => [l.at, l.key])).toEqual([
    [early.ts, 'DD-29'],
    [mid.ts, ''],
    [late.ts, 'DD-29'],
  ])
})
