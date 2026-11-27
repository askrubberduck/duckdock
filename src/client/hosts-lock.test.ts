import { expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { hostsHarness } from './hosts-harness.ts'
import { blocks } from './hosts.ts'

const { inBun, inBunAsync, stub } = hostsHarness()

test("saves from several processes (the app's serve, the CLI) one at a time under the lock: all land", async () => {
  const s = stub('', 0.3)
  await Promise.all(
    ['a', 'b', 'c'].map((a) => inBunAsync(`await d.setSshHost("${a}", "Host ${a}\\n  HostName 1.1.1.1")`, s.env)),
  )
  const cfg = join(s.d, 'duckdock', 'ssh_config')
  expect([...blocks(readFileSync(cfg, 'utf8')).keys()].sort()).toEqual(['a', 'b', 'c'])
})

test('two processes adding hosts at once keep both entries', async () => {
  const s = stub('')
  // each adds 20 of its own: a read-modify-write of hosts outside the lock would lose some of the other's
  await Promise.all(
    ['a', 'b'].map((p) => inBunAsync(`for (let i = 0; i < 20; i++) await h.addAlias("${p}" + i)`, s.env)),
  )
  const want = ['a', 'b'].flatMap((p) => Array.from({ length: 20 }, (_, i) => p + i))
  expect(inBun(`console.log(JSON.stringify(h.readHosts()))`, s.env).sort()).toEqual(want.sort())
})

test("the lock: 16 processes at once never overlap, a leftover lock file included; a killed owner's lock is free", async () => {
  const s = stub('')
  Bun.spawnSync(['mkdir', '-p', join(s.d, 'duckdock')])
  const lock = join(s.d, 'duckdock', 'ssh_config.lock'),
    inside = join(s.d, 'inside')
  writeFileSync(lock, '4242\n') // a dead editor's file: no lock without its flock
  // each one in the lock: inside must not exist (wx), then it is held a moment
  const body = `await h.editOwn(async () => { require("node:fs").writeFileSync(${JSON.stringify(inside)}, "", { flag: "wx" }); await Bun.sleep(20); require("node:fs").rmSync(${JSON.stringify(inside)}); })`
  await Promise.all(Array.from({ length: 16 }, () => inBunAsync(body, s.env)))
  expect(existsSync(inside)).toBe(false)
  // an owner killed inside: the kernel drops its lock, the next save goes ahead
  const held = Bun.spawn(
    [
      'bun',
      '-e',
      `const h = await import(${JSON.stringify(join(import.meta.dir, 'hosts.ts'))}); await h.editOwn(async () => { console.log("in"); await Bun.sleep(60_000); })`,
    ],
    { env: { ...process.env, ...s.env }, stdout: 'pipe' },
  )
  const r = held.stdout.getReader()
  await r.read()
  expect(() => inBun(`h.lockLimits.waitMs = 200; await d.setSshHost("b", "Host b"); console.log("[]")`, s.env)).toThrow(
    'is being edited by another duckdock',
  )
  held.kill('SIGKILL')
  await held.exited
  inBun(`h.lockLimits.waitMs = 2000; await d.setSshHost("b", "Host b"); console.log("[]")`, s.env)
  expect(inBun(`console.log(JSON.stringify([...h.readOwn().keys()]))`, s.env)).toEqual(['b'])
})
