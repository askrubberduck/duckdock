import { expect, test } from 'bun:test'

import { ttlCache } from './cache.ts'

test('once drops a rejected promise, not the one that replaced it', async () => {
  const c = ttlCache<Promise<number>>(100, 10, () => 0)
  const bad = c.once('k', false, () => Promise.reject(new Error('no')))
  await bad.catch(() => {})
  expect(c.peek('k')).toBeUndefined()
  let fail!: (e: Error) => void
  const old = c.once('k', false, () => new Promise<number>((_, r) => (fail = r)))
  c.delete('k')
  const fresh = c.once('k', false, () => Promise.resolve(1))
  fail(new Error('late'))
  await old.catch(() => {})
  expect(c.peek('k')).toBe(fresh)
})

// A run longer than ms, or a refresh while it runs, starts no second run of the same key.
test('once: a pending run is joined, past ms and by refresh too', async () => {
  let t = 0,
    n = 0,
    end!: (v: number) => void
  const c = ttlCache<Promise<number>>(100, 10, () => t)
  const p = c.once('k', false, () => new Promise<number>((r) => ((n += 1), (end = r))))
  t = 500
  expect(c.once('k', false, () => Promise.resolve(-1))).toBe(p)
  expect(c.once('k', true, () => Promise.resolve(-1))).toBe(p)
  end(1)
  await p
  expect(n).toBe(1)
  expect(c.get('k')).toBe(p) // stamped at its end: live ms from then
  t = 599
  expect(c.get('k')).toBe(p)
  t = 600
  expect(c.get('k')).toBeUndefined()
})

// A clear while a run is under way: its late result does not fill the key again.
test('once: a cleared key is not refilled by its late result', async () => {
  let end!: (v: number) => void
  const c = ttlCache<Promise<number>>(100, 10, () => 0)
  const p = c.once('k', false, () => new Promise<number>((r) => (end = r)))
  c.clear()
  end(1)
  await p
  expect(c.peek('k')).toBeUndefined()
})

// Neither max nor the sweep drops a pending run: a second once() of its key joins it, no second run starts.
test('max and sweep keep a pending run', () => {
  let t = 0,
    n = 0
  for (const sweep of [false, true]) {
    const c = ttlCache<Promise<number>>(100, 1, () => t, sweep)
    const run = () => new Promise<number>(() => void (n += 1))
    const p = c.once('k', false, run)
    t += 500
    c.set('other', Promise.resolve(0))
    expect(c.once('k', false, run)).toBe(p)
  }
  expect(n).toBe(2)
})
