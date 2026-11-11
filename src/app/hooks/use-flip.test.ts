import { expect, test } from 'bun:test'

import { flipMoves, type Seen } from './use-flip.ts'

const row = (top: number, group: string): Seen => ({ top, group, left: 0, y: top })

test('rows move between reads as motion noted them, and not at all under reduced motion (DD-133)', () => {
  const last = new Map([
    ['h/p/A', row(0, 'queued')],
    ['h/p/B', row(40, 'running')],
    ['h/p/C', row(80, 'running')],
    ['h/p/D', row(120, 'held')],
  ])
  const next = new Map([
    ['h/p/A', row(40, 'running')], // moved lanes
    ['h/p/B', row(0, 'running')], // moved, its lane the same: still
    ['h/p/E', row(80, 'queued')], // on the line from its backlog row
    ['h/p/F', row(120, 'queued')], // on the line, no backlog row
    ['h/p/G', row(160, 'queued')], // there, not noted as new: the first read
  ])
  const chips = new Map([['p/E', { left: 10, y: 300 }]]),
    chipsNow = new Map([['p/C', { left: 10, y: 300 }]]) // C's ticket back in the backlog
  const noted = new Set(['arrive:h/p/E', 'arrive:h/p/F', 'step:h/p/C', 'step:h/p/D', 'drop:h/p/D'])
  const fresh = (m: string, k: string) => noted.has(`${m}:${k}`)
  expect(flipMoves(last, next, chips, chipsNow, false, fresh)).toEqual([
    { k: 'h/p/A', move: 'slide', dy: -40 },
    { k: 'h/p/E', move: 'grow', dx: 10, dy: 220 },
    { k: 'h/p/F', move: 'fade' },
    { k: 'h/p/C', move: 'leave', to: 'up' },
    { k: 'h/p/D', move: 'leave', to: 'down' },
  ])
  expect(flipMoves(last, next, chips, chipsNow, true, fresh)).toEqual([])
})
