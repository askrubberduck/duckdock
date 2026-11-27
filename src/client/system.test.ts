import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryState, HostSystem } from '../protocol.ts'
import { factoryItem } from './lane-fixture.ts'
import { spark } from './lane.ts'
import { hotCause, loadCells, loadHistory, loadRows, notePulses, PULSE_MS, pulsing, systemFacts } from './system.ts'

const G = 2 ** 30,
  M = 2 ** 20
const sys = (cpuUsage: number, usedPct: number, ownCpu = 0.06, ownMem = 1.15 * G): HostSystem => ({
  hostname: 'h',
  os: 'os',
  kernel: 'k',
  arch: 'arm64',
  cpus: 8,
  cpuModel: 'Apple M1',
  cpuSpeed: 2400,
  cpuUsage,
  ownCpu,
  memTotal: 24 * G,
  memAvailable: Math.round((24 * (100 - usedPct) * G) / 100),
  ownMem,
  uptimeS: 1,
  ips: [],
  hostd: { version: 'v', pid: 1, startedAt: 0 },
  gpu: null,
})

test('hotCause: <50% ok, 50-79% warn, >=80% err (hot) for cpu and memory', () => {
  expect(hotCause(sys(0.79, 79, 0.05, 100 * M))).toBeUndefined()
  expect(hotCause(sys(0.8, 10, 0.05, 100 * M), 'DD-1')).toBe('cpu · check DD-1')
  expect(hotCause(sys(0.1, 80, 0.05, 100 * M))).toBe('mem')
  expect(hotCause(sys(0.9, 85, 0.05, 100 * M), 'DD-2')).toBe('cpu · mem · check DD-2')
  expect(
    hotCause({ ...sys(0.2, 20, 0.05, 100 * M), gpu: { model: 'T4', util: 0.85, memUsed: 8 * G, memTotal: 16 * G } }),
  ).toBe('gpu')
})

test('loadRows, loadHistory, loadCells and systemFacts: unified rows, compact mem, series and single IP block', () => {
  const a = sys(0.24, 25, 0.05, 640 * M)
  const b: HostSystem = {
    ...sys(0.98, 76.7, 0.06, 1.15 * G),
    gpu: { model: 'T4', util: 0.4, memUsed: 3 * G, memTotal: 16 * G },
  }
  expect(loadRows(b).map((r) => [r.key, r.ownText, r.allText, r.level, r.spec])).toEqual([
    ['cpu', '6%', '98%', 'err', 'Apple M1 · 2.4 GHz · 8 cores'],
    ['mem', '1.15G', '18.4G', 'warn', '24G'],
    ['gpu', null, '40%', 'ok', 'T4 · 3.0/16G'],
  ])
  expect(loadRows({ ...a, cpus: 1, cpuSpeed: 0 })[0]!.spec).toBe('Apple M1 · 1 core')
  expect(loadRows({ ...a, memTotal: 256 * G, memAvailable: 128 * G, ownMem: 640 * M })[1]).toMatchObject({
    ownText: '640M',
    allText: '128G',
    spec: '256G',
  })
  // Overall stays what the host measured when duckdock's own reads higher (ps's averaged cpu, rss's shared pages);
  // the bar keeps own's slice inside overall.
  const above = loadRows(sys(0.02, 1, 0.9, 12 * G))
  expect(above.map((r) => [r.allText, r.level])).toEqual([
    ['2%', 'ok'],
    ['246M', 'ok'],
  ])
  expect(loadCells(above[0]!.ownShare, above[0]!.allShare, 10).filter((c) => c !== 'off')).toEqual(['own'])

  const hist = loadHistory([a, b])
  expect(hist[0]!.allSeries).toEqual([0.24, 0.98])
  expect(hist[0]!.ownSeries).toEqual([0.05, 0.06])
  expect(hist[2]!.ownSeries).toBeNull()

  const cells = loadCells(0.06, 0.98, 10)
  expect(cells[0]).toBe('own')
  expect(cells.filter((c) => c === 'off')).toHaveLength(0)

  expect(systemFacts(b).map((f) => f.key)).toEqual(['host', 'os', 'uptime', 'hostd'])
  const withIps = systemFacts({
    ...a,
    ips: [
      { iface: 'en0', address: '192.168.1.42' },
      { iface: 'utun4', address: '100.64.0.12' },
    ],
  })
  expect(withIps.filter((f) => f.key === 'ip')).toEqual([
    {
      key: 'ip',
      label: 'IP',
      value: 'en0 192.168.1.42 · utun4 100.64.0.12',
      lines: ['en0 · 192.168.1.42', 'utun4 · 100.64.0.12'],
    },
  ])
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
