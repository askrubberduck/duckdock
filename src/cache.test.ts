import { expect, test } from 'bun:test'

import { ttlCache } from './cache.ts'

test('an entry lives ms from its insert; peek sees it stale', () => {
  let t = 0
  const c = ttlCache<string>(100, 10, () => t)
  c.set('a', 'x')
  t = 99
  expect(c.get('a')).toBe('x')
  t = 100
  expect(c.get('a')).toBeUndefined()
  expect(c.peek('a')).toBe('x')
  expect(c.age('a')).toBeUndefined()
  c.set('b', 'y')
  t = 130
  expect(c.age('b')).toBe(30)
})

test('once: one run per key while live, refresh runs again', async () => {
  let t = 0,
    n = 0
  const c = ttlCache<Promise<number>>(100, 10, () => t)
  const run = () => Promise.resolve(++n)
  const p = c.once('k', false, run)
  expect(c.once('k', false, run)).toBe(p)
  expect(await p).toBe(1)
  expect(await c.once('k', true, run)).toBe(2)
  t = 100
  expect(await c.once('k', false, run)).toBe(3)
})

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

// No key space is unbounded: an insert past max drops the oldest insert.
test('max: an insert past it drops the oldest', () => {
  const c = ttlCache<number>(100, 2, () => 0)
  c.set('a', 1)
  c.set('b', 2)
  c.set('a', 3) // a re-insert is the newest
  c.set('c', 4)
  expect([...c.keys()]).toEqual(['a', 'c'])
})

test('clear by key predicate', () => {
  const c = ttlCache<number>(100, 10, () => 0)
  c.set('v:a', 1)
  c.set('v:b', 2)
  c.set('l:a', 3)
  c.clear((k) => k.startsWith('v:') && k.endsWith(':a'))
  expect([...c.keys()]).toEqual(['v:b', 'l:a'])
  c.clear()
  expect([...c.keys()]).toEqual([])
})

test("once with the caller's clock: that time both checks and stamps the entry", () => {
  const c = ttlCache<Promise<number>>(100, 10, () => 0)
  const p = c.once('k', false, () => Promise.resolve(1), 50)
  expect(c.get('k', 149)).toBe(p)
  expect(c.get('k', 150)).toBeUndefined()
})

// A swept cache keeps only the window: keys that never repeat (tracker ask ids) do not pile up for the process's life.
test('sweep: an insert drops the entries past ms, a live one stays', () => {
  let t = 0
  const c = ttlCache<number>(100, 10, () => t, true)
  c.set('a', 1)
  t = 10
  c.set('b', 2)
  t = 50
  c.set('a', 3) // a re-insert restamps a, now the newest
  t = 130
  c.once('c', false, () => 4)
  expect([...c.keys()]).toEqual(['a', 'c'])
  expect(c.get('a')).toBe(3)
  t = 200
  c.set('d', 5)
  expect([...c.keys()]).toEqual(['c', 'd'])
  expect(c.peek('a')).toBeUndefined()
})

// The sweep stops at the first live entry, so the map must run in time order: a swept insert takes now(), not the t
// a caller gives, and an entry get still returns is never swept.
test("sweep: an insert ignores the caller's t", () => {
  let t = 150
  const c = ttlCache<number>(100, 10, () => t, true)
  c.set('a', 1, 0)
  c.once('b', false, () => 2, 500)
  t = 240
  c.set('c', 3)
  expect([c.get('a'), c.get('b'), [...c.keys()]]).toEqual([1, 2, ['a', 'b', 'c']])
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
