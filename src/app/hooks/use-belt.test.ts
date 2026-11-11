import { expect, test } from 'bun:test'

import { BELT_EASE_MS, beltSpeed } from './use-belt.ts'

test("the belt's speed eases to a stop over 420 ms as the line halts, and back on resume (cubic out)", () => {
  expect(BELT_EASE_MS).toBe(420)
  expect([beltSpeed(1, 0, 0), beltSpeed(1, 0, 420), beltSpeed(1, 0, 1000)]).toEqual([1, 0, 0])
  expect(beltSpeed(1, 0, 210)).toBeCloseTo(0.125) // half the time: an eighth of its speed left
  expect([beltSpeed(0, 1, 0), beltSpeed(0, 1, 420)]).toEqual([0, 1])
})
