// hostd's own update: a client replaces an outdated hostd when it is idle, and leaves a busy one or a newer one.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { createClient } from '../client/hosts/conn.ts'
import { connectHostd } from '../node/bridge.ts'
import { lockNow } from '../node/flock.ts'
import { isKind, type Project, type Session, type Workspace } from '../protocol.ts'
import { setEnv, stopHostd } from '../test-hostd.ts'
import { chat, cleanup, client, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

// A real hostd process from source, faking an older build.
async function oldHostd(home: string, build = 'dev-old', env: Record<string, string> = {}) {
  const p = Bun.spawn(['bun', join(import.meta.dir, '../main.ts'), 'hostd'], {
    env: { ...process.env, DUCKDOCK_HOME: home, DUCKDOCK_BUILD: build, ...env },
    stderr: 'ignore',
  })
  await until(() => existsSync(join(home, 'hostd.sock')), 10_000, 'the old hostd')
  return p
}

// createClient(["local"]) on home; stops it and the hostd it ends up on.
async function localClient(home: string, f: (c: ReturnType<typeof createClient>) => Promise<void>) {
  const saved = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home
  const c = createClient(['local'])
  try {
    await f(c)
  } finally {
    await c.removeHost('local')
    if (saved === undefined) delete process.env.DUCKDOCK_HOME
    else process.env.DUCKDOCK_HOME = saved
    await stopHostd(home) // the hostd it ended up on, over its socket (none if it never started)
  }
}

test('installed builds: a client leaves a newer hostd alone and replaces an older one', async () => {
  const saved = process.env.DUCKDOCK_HOME
  const home = await temp()
  const hostd = await oldHostd(home, '1800000000.b')
  // `serve` is the app's client; build ids as --define would bake them.
  const serve = (build: string) =>
    Bun.spawn(['bun', join(import.meta.dir, '../main.ts'), 'serve'], {
      // HOME too: serve reads no prefs of the human's.
      env: { ...process.env, HOME: home, DUCKDOCK_HOME: home, DUCKDOCK_BUILD: build },
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'ignore',
    })
  const older = serve('1700000000.a')
  let newer: ReturnType<typeof serve> | undefined
  try {
    await Bun.sleep(3000)
    expect(hostd.exitCode).toBeNull()
    older.kill()
    newer = serve('1900000000.c')
    await hostd.exited
    // hostd listens before it writes its pid
    const pid = await until(
      () =>
        existsSync(join(home, 'hostd.sock'))
        && existsSync(join(home, 'hostd.pid'))
        && Number(readFileSync(join(home, 'hostd.pid'), 'utf8')),
      5000,
      'the new hostd',
    )
    expect(pid).not.toBe(hostd.pid)
    // a hostd that still stops holds the lock with its socket gone: the start that lost to it is made again
    newer.kill()
    await newer.exited
    await stopHostd(home)
    const lock = openSync(join(home, 'hostd.lock'), 'a')
    await until(() => lockNow(lock), 5000, 'the lock')
    setTimeout(() => closeSync(lock), 1000)
    process.env.DUCKDOCK_HOME = home
    ;(await connectHostd()).destroy()
  } finally {
    setEnv('DUCKDOCK_HOME', saved)
    older.kill()
    newer?.kill()
    hostd.kill() // the replaced one: afterEach stops the one the pidfile names
  }
})

test('busy outdated hostd is left running and flagged; host.shutdown needs force, then replaces it', async () => {
  const home = await temp()
  const dir = await temp()
  mkdirSync(join(dir, '.duckdock'))
  writeFileSync(join(dir, '.duckdock/settings.toml'), '[scripts.run.srv]\ncommand = "sleep 60"\n')
  const old = await oldHostd(home)
  const raw = await client(join(home, 'hostd.sock'))
  await raw.call('settings.setHost', { patch: { shell: '/bin/sh' } })
  const p = await raw.call<Project>('project.add', { path: dir })
  await raw.call('project.setTrust', { project: p.id, mode: 'trusted' })
  const w = await raw.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await raw.call('script.run', { workspace: w.id, name: 'srv' })
  expect((await raw.call('host.info')).busy).toEqual({ sessions: 0, scripts: 1 })
  raw.close()

  await localClient(home, async (c) => {
    await until(() => c.hosts()[0]!.connected)
    expect(c.hosts()[0]!.outdated).toBe('hostd')
    // an older build's items had no waits: a screen that rendered them crashed the whole app
    const list = () => c.call('local', 'factory.list', {}).catch((e: unknown) => e)
    expect(isKind(await list(), 'refused')).toBe(true)
    await expect(c.call('local', 'host.shutdown', {})).rejects.toThrow('hostd is busy')
    expect(old.exitCode).toBeNull()
    await c.call('local', 'host.shutdown', { force: true })
    await old.exited
    await until(() => c.hosts()[0]!.connected && !c.hosts()[0]!.outdated)
    expect(c.hosts()[0]!.workspaces.map((x) => x.id)).toEqual([w.id]) // state lives in the DB
    expect(await list()).toMatchObject({ items: [] })
  })
})

// Real claude adapter on fixtures/fake-claude.ts: a turn that leaves a Monitor running, which claude reports only in
// background_tasks_changed.
test('an outdated hostd whose idle chat has background work is not replaced under it', async () => {
  const home = await temp(),
    bin = await temp(),
    dir = await repo()
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, '../adapters/fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(bin, 'claude'), 0o755)
  const old = await oldHostd(home, 'dev-old', {
    HOME: await temp(),
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_CLAUDE_TURN: 'claude-monitor.jsonl',
  })
  const raw = await client(join(home, 'hostd.sock'))
  const s = await chat(raw, dir, 'folder')
  await raw.call('session.send', { session: s.id, text: 'watch CI' })
  await waitStatus(raw, s.id, 'idle')
  raw.close()

  await localClient(home, async (c) => {
    await until(() => c.hosts()[0]!.connected)
    expect(c.hosts()[0]!.outdated).toBe('hostd')
    await Bun.sleep(500) // a replace would have stopped it by now
    expect(old.exitCode).toBeNull()
    await c.call('local', 'host.shutdown', { force: true })
    await old.exited
  })
})

test('a busy outdated hostd is replaced once it turns quiet: its working chat settles', async () => {
  const home = await temp(),
    bin = await temp(),
    dir = await repo(),
    fixtures = join(import.meta.dir, '../adapters/fixtures'),
    slow = join(await temp(), 'slow.jsonl')
  writeFileSync(slow, `{"sleep":2500}\n${readFileSync(join(fixtures, 'claude-turn.jsonl'), 'utf8')}`)
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec ${process.execPath} ${join(fixtures, 'fake-claude.ts')} "$@"\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  const old = await oldHostd(home, 'dev-old', {
    HOME: await temp(),
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_CLAUDE_TURN: relative(fixtures, slow),
  })
  const raw = await client(join(home, 'hostd.sock'))
  const s = await chat(raw, dir, 'folder')
  await raw.call('session.send', { session: s.id, text: 'take a while' })
  await waitStatus(raw, s.id, 'working')
  raw.close()

  await localClient(home, async (c) => {
    await until(() => c.hosts()[0]!.connected)
    expect(c.hosts()[0]!.outdated).toBe('hostd')
    expect(old.exitCode).toBeNull() // busy at connect: left running
    await old.exited
    await until(() => c.hosts()[0]!.connected && !c.hosts()[0]!.outdated)
  })
})

test('a chat waiting on the human keeps no hostd busy, unless a restart would cut its wait (a secret question)', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const plan = await chat(c, await repo(), 'worktree', { permission: 'ask' })
  await c.call('session.send', { session: plan.id, text: '!plan' })
  await waitStatus(c, plan.id, 'needs-approval')
  expect((await c.call('host.info')).busy).toEqual({ sessions: 0, scripts: 0 })
  const secret = await chat(c, await repo(), 'worktree')
  await c.call('session.send', { session: secret.id, text: '?' }) // its third question is secret
  await waitStatus(c, secret.id, 'needs-approval')
  const list = await c.call<Session[]>('session.list')
  expect(list.filter((s) => s.restartCuts).map((s) => s.id)).toEqual([secret.id])
  expect((await c.call('host.info')).busy).toEqual({ sessions: 1, scripts: 0 })
})
