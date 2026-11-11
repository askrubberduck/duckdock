import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryState, HostSystem } from '../protocol.ts'
import { factoryItem } from './lane-fixture.ts'
import { spark } from './lane.ts'
import { hot, LOAD_HISTORY, notePulses, pollLoads, PULSE_MS, pulsing, seriesOf, trendOf, type Loads } from './system.ts'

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

test("a host's history as shares, its way and its spark: last against first, ±0.05; fixed 0–1 scale", () => {
  const h = [sys(4, 50), sys(6, 52), sys(8, 70)]
  expect(seriesOf(h)).toEqual({ cpu: [0.5, 0.75, 1], mem: [0.5, 0.52, 0.7] })
  expect(seriesOf(undefined)).toEqual({ cpu: [], mem: [] })
  expect(trendOf([0.5, 0.9, 0.56])).toBe('↑')
  expect(trendOf([0.5, 0.2, 0.44])).toBe('↓')
  expect(trendOf([0.5, 0.9, 0.54])).toBe('→')
  expect(trendOf([0.9])).toBe('→')
  expect(spark([0, 0.5, 1, 1.4], [0, 1])).toBe('▁▅██') // past the scale: clamped
  expect(spark([0.5, 0.5], [0, 1])).toBe('▅▅') // not min–max: a flat half stays half
})

test('a check started on a host pulses its cpu bar for PULSE_MS: an item newly claimed, never on the first read', () => {
  const p = asProjectId('p1'),
    at = (state: FactoryState) => [factoryItem(p, 'DD-1', state, 0)]
  notePulses('a', undefined, at('claimed'), 1000)
  expect(pulsing('a', 1000)).toBe(false)
  notePulses('a', at('claimed'), at('claimed'), 1000)
  expect(pulsing('a', 1000)).toBe(false)
  notePulses('a', at('working'), at('claimed'), 1000)
  expect(pulsing('a', 1000)).toBe(true)
  expect(pulsing('b', 1000)).toBe(false)
  expect(pulsing('a', 1000 + PULSE_MS)).toBe(false)
})
