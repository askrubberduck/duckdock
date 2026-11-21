import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { until } from '../test-hostd.ts'
import { bridge } from './hostd-harness.ts'

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

// A hostd with no test pid to watch (a client a test spawned started it) still exits once its home is gone: its
// socket went with it, and nothing can reach it.
test('hostd exits when its socket is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-orphan-'))
  const b = bridge(dir, { DUCKDOCK_TEST_PID: undefined })
  try {
    await b.ask('host.status')
    const pid = Number(readFileSync(join(dir, 'home', 'hostd.pid'), 'utf8'))
    expect(alive(pid)).toBe(true)
    rmSync(join(dir, 'home'), { recursive: true, force: true })
    await until(() => !alive(pid), 12_000, 'hostd to exit')
  } finally {
    await b.stop()
  }
}, 30_000)
