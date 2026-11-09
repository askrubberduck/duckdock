import { expect, test } from 'bun:test'

import type { HostSystem } from '../protocol.ts'
import { hot, LOAD_HISTORY, pollLoads, type Loads } from './system.ts'

const sys = (load1: number, usedPct: number): HostSystem => ({
  hostname: 'h',
  os: 'os',
  kernel: 'k',
  arch: 'arm64',
  cpus: 8,
  cpuModel: 'cpu',
  load: [load1, 0, 0],
  memTotal: 100,
  memAvailable: 100 - usedPct,
  uptimeS: 1,
  ips: [],
  hostd: { version: 'v', pid: 1, startedAt: 0 },
})

test('hot: 1 min load over the cores, or memory over 90% taken', () => {
  expect(hot(sys(8, 90))).toBe(false)
  expect(hot(sys(8.01, 0))).toBe(true)
  expect(hot(sys(0, 91))).toBe(true)
})

test('pollLoads: one call per host at a time, the last 30 answers, nothing after stop', async () => {
  const calls: string[] = []
  let n = 0,
    held: (() => void) | undefined
  const call = (h: string): Promise<HostSystem> => {
    calls.push(h)
    if (h === 'slow') return new Promise((r) => (held = () => r(sys(0, 0))))
    return Promise.resolve(sys(n++, 0))
  }
  let last: Loads = {}
  const stop = pollLoads(
    call,
    () => ['fast', 'slow'],
    (l) => (last = l),
    1,
  )
  while (n < LOAD_HISTORY + 5) await Bun.sleep(2)
  await Bun.sleep(2)
  expect(calls.filter((h) => h === 'slow')).toHaveLength(1)
  expect(last.fast).toHaveLength(LOAD_HISTORY)
  const got = last.fast!.map((x) => x.load[0]) // the newest answers, in order: a run of 30 past the first 5
  expect(got[0]).toBeGreaterThanOrEqual(5)
  expect(got).toEqual(Array.from({ length: LOAD_HISTORY }, (_, i) => got[0]! + i))
  held!()
  await Bun.sleep(5)
  expect(last.slow).toHaveLength(1)
  stop()
  const k = calls.length
  await Bun.sleep(10)
  expect(calls).toHaveLength(k)
})
