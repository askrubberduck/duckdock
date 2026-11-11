/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useRef } from 'react'

import { BELT_EASE_MS, beltSpeed, useBelt } from './use-belt.ts'

test("the belt's speed eases to a stop over 420 ms as the line halts, and back on resume (cubic out)", () => {
  expect(BELT_EASE_MS).toBe(420)
  expect([beltSpeed(1, 0, 0), beltSpeed(1, 0, 420), beltSpeed(1, 0, 1000)]).toEqual([1, 0, 0])
  expect(beltSpeed(1, 0, 210)).toBeCloseTo(0.125) // half the time: an eighth of its speed left
  expect([beltSpeed(0, 1, 0), beltSpeed(0, 1, 420)]).toEqual([0, 1])
})

// Its frame loop runs only while a belt is drawn, and not with reduced motion.
test('the belt asks no frame with no belt drawn, nor with reduced motion; one with a belt', async () => {
  const raf = globalThis.requestAnimationFrame,
    caf = globalThis.cancelAnimationFrame,
    mm = globalThis.matchMedia
  let asked = 0
  globalThis.requestAnimationFrame = (() => ++asked) as never
  globalThis.cancelAnimationFrame = (() => {}) as never
  const run = async (n: number, calm = false) => {
    globalThis.matchMedia = ((q: string) => ({ matches: calm && q.includes('reduce'), addEventListener() {} })) as never
    asked = 0
    function Probe() {
      useBelt(useRef(null), true, n)
      return <text>b</text>
    }
    const s = await act(() => testRender(<Probe />, { width: 4, height: 1 }))
    await act(async () => void (await Bun.sleep(5)))
    s.renderer.destroy()
    return asked
  }
  try {
    expect(await run(0)).toBe(0)
    expect(await run(2, true)).toBe(0)
    expect(await run(2)).toBe(1)
  } finally {
    ;((globalThis.requestAnimationFrame = raf), (globalThis.cancelAnimationFrame = caf), (globalThis.matchMedia = mm))
  }
})
