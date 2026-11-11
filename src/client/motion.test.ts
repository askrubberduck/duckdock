import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryItem } from '../protocol.ts'
import { factoryItem } from './lane-fixture.ts'
import { FLASH_MS, flashAge, noteMotion, stepAge } from './motion.ts'

const p = asProjectId('p1')
const list = (items: FactoryItem[], halted = {}) => ({ items, halted })
const verdict: FactoryItem['verdict'] = { run: 1, round: 1, sha: 'abc', pass: true, criteria: [], notes: '', ts: 0 }

test('a change of state moves its row, a still one or the first read nothing (DD-130)', () => {
  const at = 1_000_000
  const a = factoryItem(p, 'M-1', 'working', 0),
    b = factoryItem(p, 'M-2', 'working', 0)
  noteMotion('h', undefined, list([a, b]), at)
  expect(stepAge('h/p1/M-1', at)).toBe(Infinity)
  // M-1 goes to review with a verdict; M-2 stays as it was
  noteMotion('h', list([a, b]), list([{ ...a, state: 'reviewing', verdict }, b]), at)
  expect(stepAge('h/p1/M-1', at + 100)).toBe(100)
  expect(flashAge('h/p1/M-1', at + 100)).toBe(100)
  expect(stepAge('h/p1/M-2', at)).toBe(Infinity)
  expect(flashAge('h/p1/M-2', at)).toBe(Infinity)
  expect(flashAge('h/p1/M-1', at + FLASH_MS)).toBe(Infinity)
})

test('a row flashes on a question, an acceptance or a stop; a project as its line stops', () => {
  const at = 2_000_000,
    a = factoryItem(p, 'F-1', 'working', 0),
    b = factoryItem(p, 'F-2', 'pr', 0),
    c = factoryItem(p, 'F-3', 'working', 0)
  const asking = { to: 'human', question: 'which?', ts: 0 }
  noteMotion(
    'h',
    list([a, b, c]),
    list(
      [
        { ...a, asking },
        { ...b, acceptedBy: 'human' },
        { ...c, state: 'waiting-human' },
      ],
      { [p]: { at: 0, by: 'the human' } },
    ),
    at,
  )
  for (const k of ['h/p1/F-1', 'h/p1/F-2', 'h/p1/F-3', 'h/p1']) expect(flashAge(k, at)).toBe(0)
})
