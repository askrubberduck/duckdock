import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { until } from '../test-hostd.ts'
import { exitOf, killRunning, loginPath, procLimits, procStats, runFile, running, settle } from './proc.ts'

const saved = { ...procLimits }
const temps: string[] = []
const temp = () => temps[temps.push(mkdtempSync(join(tmpdir(), 'dd-proc-'))) - 1]!
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
  Object.assign(procLimits, saved)
})

test('settle: a lost exit event is caught by the poll and counted; no code after exit or past the cap is null', async () => {
  procLimits.pollMs = 20
  const rc = join(temp(), 'rc')
  const lost = new Promise(() => {}) // the exit event that never comes
  const before = procStats.polled
  setTimeout(() => writeFileSync(rc, '3\n'), 50)
  expect(await settle(rc, lost, () => {})).toBe(3)
  expect(procStats.polled).toBe(before + 1)

  writeFileSync(rc, '1') // partial write: not done yet
  expect(await settle(rc, Promise.resolve(), () => {})).toBeNull() // sh died before finishing it

  procLimits.capMs = 0
  let killed = 0
  expect(await settle(join(rc, '../none'), lost, () => killed++)).toBeNull()
  expect(killed).toBe(1)
})

test('runFile: output, stdin and exit code; the cap kills the whole process group', async () => {
  const cwd = temp()
  expect(await runFile(['sh', '-c', 'cat; echo err >&2; pwd -P; exit 4'], { cwd, stdin: 'in\0put\n' })).toEqual({
    code: 4,
    stdout: `in\0put\n${realpathSync(cwd)}\n`,
    stderr: 'err\n',
  })
  expect((await runFile(['sh', '-c', 'echo $X'], { cwd, env: { X: '1' } })).stdout).toBe('1\n')

  procLimits.pollMs = 20
  procLimits.capMs = 200
  const pidFile = join(cwd, 'pid')
  expect((await runFile(['sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`], { cwd })).code).toBeNull()
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const alive = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  await until(() => !alive(), 5000, 'the capped group to die')
})

// A process that exited mid-command left its duckdock-run- dir: 10,000 of them in the temp dir (2026-12-02).
test('runFile: a process that exits mid-command leaves no temp dir', async () => {
  const dir = temp()
  const script = `const { runFile } = await import(${JSON.stringify(join(import.meta.dir, 'proc.ts'))})
    void runFile(['sh', '-c', 'echo up > ${dir}/up; sleep 1'], {})
    for (const end = Date.now() + 10_000; !require('node:fs').existsSync('${dir}/up') && Date.now() < end;) await Bun.sleep(20)
    console.log(require('node:fs').readdirSync('${dir}').filter((f) => f.startsWith('duckdock-run-')).length)
    process.exit(0)`
  const p = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, TMPDIR: dir }, stdout: 'pipe' })
  expect((await new Response(p.stdout).text()).trim()).toBe('1')
  await p.exited
  expect(readdirSync(dir)).toEqual(['up'])
})

test('killRunning: every runFile group in flight dies', async () => {
  procLimits.pollMs = 20
  procLimits.watchMs = 20
  const before = new Set(running)
  const r = runFile(['sh', '-c', 'sleep 30'], {})
  const pid = await until(() => [...running].find((p) => !before.has(p)), 5000, 'runFile to spawn')
  killRunning()
  expect((await r).code).toBeNull()
  expect(running.has(pid)).toBe(false)
  // The group's end by exitOf's rule: kill(-pid, 0) still finds a zombie, and under load Bun loses sh's exit event
  // and leaves it unreaped.
  expect(await exitOf({ pid, exited: new Promise(() => {}) }, true)).toBeNull()
})

test('exitOf: the exit code, or null once a poll finds the child (a zombie too, or its whole group) gone without its event', async () => {
  procLimits.pollMs = 20
  procLimits.watchMs = 20
  const lost = new Promise<number>(() => {})
  expect(await exitOf(Bun.spawn(['sh', '-c', 'exit 3']))).toBe(3)

  const p = Bun.spawn(['sleep', '30'])
  const w = exitOf({ pid: p.pid, exited: lost })
  p.kill()
  expect(await w).toBeNull()

  // `sleep 30` never reaps its child: a zombie, which kill(pid, 0) still finds.
  const parent = Bun.spawn(['sh', '-c', 'sleep 0.2 & echo $!; exec sleep 30'], { stdout: 'pipe' })
  try {
    const zombie = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value))
    expect(await exitOf({ pid: zombie, exited: lost })).toBeNull()
    expect(process.kill(zombie, 0)).toBe(true)
  } finally {
    parent.kill()
  }

  const leader = Bun.spawn(['sh', '-c', 'sleep 0.3 & exit 0'], { detached: true })
  const t = Date.now()
  expect(await exitOf({ pid: leader.pid, exited: lost }, true)).toBeNull()
  expect(Date.now() - t).toBeGreaterThanOrEqual(250) // waited for the group's sleep, not just sh
})

test('exitOf: one watch per child, and watching spawns nothing', async () => {
  procLimits.pollMs = 20
  procLimits.watchMs = 20
  const lost = new Promise<number>(() => {})
  const kids = [1, 2, 3].map(() => Bun.spawn(['sleep', '30']))
  const group = Bun.spawn(['sh', '-c', 'sleep 30'], { detached: true })
  const spawn = Bun.spawn
  let spawned = 0
  Bun.spawn = ((...a: Parameters<typeof spawn>) => (spawned++, spawn(...a))) as typeof spawn
  try {
    const p = { pid: kids[0]!.pid, exited: lost }
    const ws = [
      exitOf(p),
      ...kids.slice(1).map((k) => exitOf({ pid: k.pid, exited: lost })),
      exitOf({ pid: group.pid, exited: lost }, true),
    ]
    expect(exitOf(p)).toBe(ws[0]!)
    await Bun.sleep(100)
    expect(await Promise.race([Promise.any(ws), Bun.sleep(1).then(() => 'pending')])).toBe('pending') // all running
    kids.forEach((k) => k.kill())
    process.kill(-group.pid) // dash forks the sleep rather than exec it
    expect(await Promise.all(ws)).toEqual([null, null, null, null])
    expect(spawned).toBe(0)
  } finally {
    Bun.spawn = spawn
    kids.forEach((k) => k.kill())
    try {
      process.kill(-group.pid)
    } catch {}
  }
})

test("loginPath: the login shell's PATH first, the current one's other entries after; the current one on failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-shell-'))
  const shell = join(dir, 'fakesh')
  writeFileSync(shell, `#!/bin/sh\necho banner\nPATH=/opt/agent/bin:/usr/bin; eval "$2"\n`, { mode: 0o755 })
  expect(await loginPath(shell, '/usr/bin:/bin')).toBe('/opt/agent/bin:/usr/bin:/bin')
  writeFileSync(shell, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  expect(await loginPath(shell, '/usr/bin')).toBe('/usr/bin')
  expect(await loginPath('', '/usr/bin')).toBe('/usr/bin') // no SHELL
  rmSync(dir, { recursive: true })
})
