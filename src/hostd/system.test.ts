import { expect, test } from 'bun:test'

import { VERSION } from '../protocol.ts'
import { hostSystem, parseNvidiaSmi } from './system.ts'

test('host.system: the machine and this hostd', async () => {
  const s = await hostSystem()
  expect(s.os).not.toBe('')
  expect(s.cpus).toBeGreaterThan(0)
  expect(s.cpuSpeed).toBeGreaterThanOrEqual(0)
  expect(s.cpuUsage).toBeGreaterThanOrEqual(0)
  expect(s.cpuUsage).toBeLessThanOrEqual(1)
  expect(s.ownCpu).toBeGreaterThanOrEqual(0)
  expect(s.ownCpu).toBeLessThanOrEqual(1)
  expect(s.memAvailable).toBeGreaterThan(0)
  expect(s.memAvailable).toBeLessThanOrEqual(s.memTotal)
  expect(s.ownMem).toBeGreaterThan(0)
  expect(s.hostd).toMatchObject({ version: VERSION, pid: process.pid })
})

test('nvidia-smi: one GPU, several as one, none or unreadable is null', () => {
  const G = 2 ** 20
  expect(parseNvidiaSmi('NVIDIA GeForce RTX 4090, 37, 8192, 24564\n')).toEqual({
    model: 'NVIDIA GeForce RTX 4090',
    util: 0.37,
    memUsed: 8192 * G,
    memTotal: 24564 * G,
  })
  expect(parseNvidiaSmi('NVIDIA A100-SXM4-80GB, 100, 40000, 81920\nNVIDIA A100-SXM4-80GB, 50, 0, 81920\n')).toEqual({
    model: '2 × NVIDIA A100-SXM4-80GB',
    util: 0.75,
    memUsed: 40000 * G,
    memTotal: 2 * 81920 * G,
  })
  expect(parseNvidiaSmi('')).toBeNull()
  expect(parseNvidiaSmi('NVIDIA T4, [N/A], 100, 15360\n')).toBeNull()
})
