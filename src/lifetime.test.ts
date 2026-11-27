import { expect, test } from 'bun:test'

import { lifetime, type Clock } from './lifetime.ts'

// A fake clock: timers fire only when advance() passes them.
function fakeClock() {
  let now = 0,
    next = 0
  const timers = new Map<number, { at: number; every?: number; f: () => void }>()
  const clock: Clock = {
    setInterval: (f, ms) => (timers.set(++next, { at: now + ms, every: ms, f }), next),
    setTimeout: (f, ms) => (timers.set(++next, { at: now + ms, f }), next),
    clearInterval: (h) => void timers.delete(h as number),
    clearTimeout: (h) => void timers.delete(h as number),
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at)[0]
      if (!due) break
      const [h, t] = due
      now = t.at
      if (t.every) t.at += t.every
      else timers.delete(h)
      t.f()
    }
    now = end
  }
  return { clock, advance, live: () => timers.size }
}

test('stop disposes in reverse registration order, once', () => {
  const { clock } = fakeClock()
  const life = lifetime(clock),
    seen: string[] = []
  life.add(() => seen.push('a'))
  life.add(() => seen.push('b'))
  life.add(() => seen.push('c'))
  life.stop()
  life.stop()
  expect(seen).toEqual(['c', 'b', 'a'])
})

test('a disposer that throws skips none of the older ones; the first thrown is rethrown', () => {
  const { clock, live } = fakeClock()
  const life = lifetime(clock),
    seen: string[] = []
  life.every(10, () => {})
  life.add(() => seen.push('oldest'))
  life.add(() => {
    throw new Error('first')
  })
  life.add(() => {
    throw new Error('newest')
  })
  expect(() => life.stop()).toThrow('newest')
  expect(seen).toEqual(['oldest'])
  expect(live()).toBe(0)
})
