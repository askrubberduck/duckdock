import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryState, HostSystem } from '../protocol.ts'
import { factoryItem } from './lane-fixture.ts'
import { spark } from './lane.ts'
import { hot, notePulses, PULSE_MS, pulsing } from './system.ts'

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
  gpu: null,
})

test('hot: 1 min load over the cores, or memory over 90% taken', () => {
  expect(hot(sys(8, 90))).toBe(false)
  expect(hot(sys(8.01, 0))).toBe(true)
  expect(hot(sys(0, 91))).toBe(true)
})

test('a spark on a fixed 0–1 scale', () => {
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
