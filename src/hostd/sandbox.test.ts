// A host's sandboxes. The Docker part runs where its engine is ready (gVisor, or Docker Desktop), else it is skipped;
// with SANDBOX_TESTS (CI) it fails instead.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asAutomationId, asWorkspaceId } from '../ids.ts'
import type { Automation, Result, Session, Workspace } from '../protocol.ts'
import { egress } from './egress.ts'
import { git, gitDirs } from './git.ts'
import { agent, cleanup, client, repo, start, temp, until } from './hostd-harness.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'
import { dockerEngine } from './sandbox-docker.ts'

const home = mkdtempSync(join(tmpdir(), 'duckdock-sandbox-'))
afterEach(cleanup)
afterAll(() => rmSync(home, { recursive: true, force: true }))

// The break: code in a sandbox reaches the host, its private network or a cloud's metadata.
test('a sandbox’s way out refuses every address that is not public', async () => {
  const target = createServer((_, res) => res.end('secret')).listen(0, '127.0.0.1')
  await once(target, 'listening')
  const own = '8.8.4.4' // a public address of the engine's own host
  const denyFile = join(home, 'deny')
  writeFileSync(denyFile, `${own}\n`)
  const proxy = egress(denyFile, 0)
  await once(proxy, 'listening')
  const { port } = proxy.address() as AddressInfo
  const to = (target.address() as AddressInfo).port
  const ask = async (method: string, path: string) => {
    const req = request({ host: '127.0.0.1', port, method, path }).end()
    const status = await new Promise((done, fail) => {
      req.on('response', (r) => (r.resume(), done(r.statusCode)))
      req.on('connect', (r, s) => (s.destroy(), done(r.statusCode)))
      req.on('error', fail)
    })
    return `${method} ${path} ${String(status)}`
  }
  const hosts = [
    ...['127.0.0.1', 'localhost', '0.0.0.0', '10.0.0.1', '172.17.0.1', '192.168.1.1', '100.100.100.100'],
    ...['169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', '[fe80::1]', '[2002:7f00:1::]', own],
    ...['2130706433', '0x7f.1'], // 127.0.0.1 in other clothes
  ]
  try {
    for (const h of hosts) {
      expect(await ask('CONNECT', `${h}:${to}`)).toBe(`CONNECT ${h}:${to} 403`)
      expect(await ask('GET', `http://${h}:${to}/`)).toBe(`GET http://${h}:${to}/ 403`)
    }
  } finally {
    proxy.close()
    target.close()
  }
})

// The images of a hostd's shared layers.
const layers = async (host: string) => {
  const r = await runFile(['docker', 'image', 'ls', '-q', '--filter', `label=duckdock.host=${host}`], {})
  return r.stdout.split('\n').filter(Boolean).length
}
const id = `test-${process.pid}`
const engine = dockerEngine({ id, engine: '', home })
const ready = !!process.env.SANDBOX_TESTS || (await engine.state()).state === 'ready'

test.skipIf(!ready)(
  'a sandbox holds its code, and a timeout ends all of it',
  async () => {
    const other = dockerEngine({ id: `${id}-other`, engine: '', home })
    const limits = { memory: 1, cpus: 1, max: 3, network: true }
    const [name, theirs] = [`duckdock-${id}-a`, `duckdock-${id}-b`]
    const sh = (cmd: string, env = {}, ms = 30_000) => engine.exec(name, ['sh', '-c', cmd], { env, ms })
    try {
      await Promise.all([
        engine.create(name, 'alpine:3.23', asWorkspaceId('w1'), limits),
        other.create(theirs, 'alpine:3.23', asWorkspaceId('w1'), limits),
      ])
      const env = await engine.up(name, limits)
      const inside = await sh(
        'id -u; grep CapEff /proc/self/status; touch /etc/x || echo shut; ls /var/run/docker.sock',
        env,
      )
      expect(inside.output).toMatch(/^1000\nCapEff:\s+0+\n/)
      expect(inside.output).toContain('shut')
      expect(inside.output).toContain('No such file')
      // Past the proxy there is no network at all: neither the internet nor the other sandbox.
      expect((await sh('wget -T3 -O- http://1.1.1.1')).code).not.toBe(0)
      expect((await sh('wget -T9 -O- http://host.docker.internal', env)).output).toContain('403')

      const late = await sh('echo kept >f; (setsid sleep 777 &); sleep 60', env, 2000)
      expect(late).toMatchObject({ code: null, timedOut: true })
      await engine.up(name, limits)
      expect((await sh('cat f; ps -o args | grep -c "[s]leep 777"')).output).toBe('kept\n0\n')

      expect((await engine.boxes()).map((b) => b.name)).toEqual([name])
      await engine.remove(name)
      expect(await engine.boxes()).toEqual([])
      expect((await other.boxes()).map((b) => b.name)).toEqual([theirs])
    } finally {
      await engine.remove(name)
      await engine.remove(`duckdock-egress-${id}`)
      await other.remove(theirs)
    }
  },
  120_000,
)

test.skipIf(!ready)(
  'sandbox_run: a workspace’s files go in without its secrets, setup is shared, take is safe',
  async () => {
    const keep = { ...limits }
    const src = await repo({
      'a.txt': '1\n',
      'gone.txt': 'x\n',
      'bun.lock': 'v1\n',
      '.gitignore': 'ignored\n',
      '.env.dev': 'shown\n',
      '.gitattributes': 's.txt filter=crypt\n',
    })
    // git-crypt's way: the repository has the cipher, the worktree the text.
    await git(src, ['config', 'filter.crypt.clean', 'sed s/text/cipher/'])
    await git(src, ['config', 'filter.crypt.smudge', 'sed s/cipher/text/'])
    const a = agent('held'),
      dir = await temp()
    const c = await client((await start(dir, a.factory)).path)
    const p = await c.call('project.add', { path: src })
    await c.call('settings.setHost', { patch: { sandbox: { on: true, memory: 1, cpus: 1 } } })
    const setup = 'echo ran >>$HOME/setups; cp bun.lock deps'
    await c.call('settings.setLocal', {
      project: p.id,
      patch: { sandbox: { image: 'alpine:3.23', setup } },
    })
    // A workspace, and its chat's sandbox_run.
    const open = async (permission = 'bypass') => {
      const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
      const n = a.tokens.length
      await c.call<Session>('session.create', {
        workspace: w.id,
        agent: 'claude',
        permission,
        plan: false,
        prompt: 'hi',
      })
      const token = await until(() => a.tokens[n], 10_000, 'the agent')
      const run = (command: string, x: object = {}) =>
        c.call<Result<'sandbox.run'>>('sandbox.run', { token, command, timeoutSec: 60, ...x })
      return { w, run, put: (f: string, t: string) => writeFileSync(join(w.dir, f), t) }
    }
    try {
      const one = await open()
      one.put('a.txt', '2\n')
      one.put('new.txt', 'n\n')
      one.put('.env', 'KEY=1\n')
      one.put('ignored', 'KEY=1\n')
      one.put('.env.dev', 'KEY=1\n')
      one.put('s.txt', 'text\n')
      rmSync(join(one.w.dir, 'gone.txt'))
      const index = () => readFileSync(join(gitDirs(one.w.dir)!.own, 'index'), 'hex')
      const was = index()
      expect(await one.run('ls -A | tr "\\n" " "; cat a.txt .env.dev s.txt deps $HOME/setups')).toEqual({
        held: ['.env', '.env.dev'],
        state: 'done',
        code: 0,
        output:
          '.env.dev .gitattributes .gitignore README.md a.txt bun.lock deps new.txt s.txt 2\nshown\ncipher\nv1\nran\n',
      })
      expect(index()).toBe(was)
      one.put('a.txt', '3\n')
      rmSync(join(one.w.dir, 'new.txt'))
      expect((await one.run('cat a.txt; ls new.txt deps; exit 3')).output).toMatch(/^3\n.*new\.txt.*\ndeps\n$/)

      // The branch's own lock file: setup again in its sandbox, and the project's layer stays as it was.
      const id = readFileSync(join(dir, 'sandbox/id'), 'utf8')
      const mine = dockerEngine({ id, engine: '', home })
      await until(async () => (await layers(id)) === 1 && (await mine.boxes()).length === 1, 60_000, 'the layer')
      const two = await open()
      two.put('bun.lock', 'evil\n')
      expect((await two.run('cat deps $HOME/setups')).output).toBe('evil\nran\nran\n')
      const three = await open('ask')
      expect((await three.run('cat deps $HOME/setups')).output).toBe('v1\nran\n')
      const refused = await three.run('echo x >x', { take: ['x'] }).catch((e: Error) => e.message)
      expect(refused).toContain('edits are asked for')

      symlinkSync(dir, join(one.w.dir, 'out'))
      mkdirSync(join(one.w.dir, 'own/.git'), { recursive: true })
      symlinkSync('own/.git', join(one.w.dir, 'docs'))
      const made = await one.run(
        'echo made >made; echo x >x; ln -s /etc/passwd link; rm -rf out docs; mkdir out docs; echo x | tee out/y >docs/config',
        {
          take: ['made', 'link', 'out/y', 'docs/config'],
        },
      )
      expect(made.taken).toEqual(['made'])
      expect(made.refused).toHaveLength(3)
      expect(readFileSync(join(one.w.dir, 'made'), 'utf8')).toBe('made\n')
      for (const f of ['../x', '.git/hooks/pre-commit', '/tmp/x'])
        expect(await one.run('true', { take: [f] }).catch((e: Error) => e.message)).toContain('take: ')

      expect(await one.run('echo begun; sleep 60', { timeoutSec: 1 })).toMatchObject({
        state: 'timeout',
        code: null,
        output: 'begun\n',
      })
      const list = () => c.call<Result<'sandbox.list'>>('sandbox.list', {}).then((r) => r.boxes.map((b) => b.workspace))
      expect((await list()).sort()).toEqual([one.w.id, two.w.id, three.w.id].sort())
      // A disk almost full: what runs ends, and nothing starts until there is room.
      limits.sandboxRoom = Infinity
      for (const cmd of ['sleep 60', 'true'])
        expect(await two.run(cmd).catch((e: Error) => e.message)).toContain('almost full')
      limits.sandboxRoom = keep.sandboxRoom
      expect((await two.run('cat deps; sleep 300 >/dev/null 2>&1 &')).state).toBe('done')
      limits.sandboxRoom = Infinity
      const up = async () => (await mine.boxes()).filter((b) => b.up).length
      await until(async () => !(await up()), 30_000, 'the idle ones stopped, with what they left running')
      limits.sandboxRoom = keep.sandboxRoom
      expect((await two.run('cat deps')).output).toBe('evil\n')
      await c.call('workspace.archive', { id: one.w.id, force: true })
      await until(async () => (await list()).length === 2, 20_000, 'the sandbox gone with its workspace')
      limits.sandboxKeepMs = 0
      await until(async () => !(await list()).length, 20_000, 'the idle ones gone')
      limits.sandboxKeepMs = keep.sandboxKeepMs
      expect((await two.run('cat deps')).output).toBe('evil\n')
      // Off: nothing of this hostd stays on the engine.
      await c.call('settings.setHost', { patch: { sandbox: { on: false } } })
      await until(async () => !(await mine.boxes()).length && !(await layers(id)), 20_000, 'all gone')
    } finally {
      Object.assign(limits, keep)
      await dockerEngine({ id: readFileSync(join(dir, 'sandbox/id'), 'utf8'), engine: '', home }).clear()
    }
  },
  180_000,
)

// The break: a command that the human put in a sandbox runs on the host, sees its secrets or files, or leaves changes.
test.skipIf(!ready)(
  'an automation’s command in a sandbox never reaches the host',
  async () => {
    const src = await repo({ 'a.txt': '1\n', 'sub/b.txt': 'b\n' }),
      dir = await temp()
    await git(src, ['remote', 'add', 'origin', 'https://example.com/team/app.git'])
    writeFileSync(join(src, 'a.txt'), '2\n')
    writeFileSync(join(src, '.env'), 'KEY=1\n')
    const c = await client((await start(dir)).path)
    const p = await c.call('project.add', { path: src })
    await c.call('settings.labs', { board: true, artifacts: true, automations: true })
    const command = `echo x >made; cat ../a.txt; ls ../.env ${src} 2>&1 | grep -c "No such"; grep -c manual "$DUCKDOCK_EVENT"; test "$PASS" || echo bare`
    await c.call('settings.setLocal', {
      project: p.id,
      patch: {
        env: { PASS: 'shown' },
        sandbox: { image: 'alpine:3.23' },
        scripts: {
          run: { look: { command, cwd: 'sub' }, slow: { command: 'sleep 60' }, idle: { command: 'exit 75' } },
        },
      },
    })
    const id = asAutomationId(crypto.randomUUID())
    const run = async (script: string, check?: string) => {
      const n = (await runs()).length
      const a: Automation = {
        id,
        name: 'n',
        on: true,
        sources: [],
        hosts: { kind: 'all' },
        places: [{ kind: 'repo', origin: 'git@example.com:team/app.git' }],
        ...(check && { check: { scripts: [check] } }),
        action: { kind: 'run', exec: { scripts: [script] }, sandbox: true },
      }
      await c.call('automation.sync', { automations: [a] })
      await c.call('automation.run', { id })
      return () => until(async () => (await runs()).slice(0, -n || undefined).find((r) => r.endedAt), 60_000, script)
    }
    const runs = async () => (await c.call<Result<'automation.runs'>>('automation.runs', { id })).runs
    const off = await (await run('look'))()
    expect([off.state, off.note]).toEqual(['error', 'sandboxes are off on this host: turn them on in its settings'])
    const sandbox = (on: boolean) => c.call('settings.setHost', { patch: { sandbox: { on, memory: 1, cpus: 1 } } })
    await sandbox(true)
    try {
      expect(await (await run('look'))()).toMatchObject({ state: 'ok', note: '2\n2\n1\nbare' })
      expect(existsSync(join(src, 'sub/made'))).toBe(false)
      expect(await (await run('look', 'idle'))()).toMatchObject({ state: 'skipped', skip: 'nothing' })
      const mine = dockerEngine({ id: readFileSync(join(dir, 'sandbox/id'), 'utf8'), engine: '', home })
      expect(await mine.boxes()).toEqual([])
      // it lives through the sweep, though no workspace has it, and ends as the human turns the sandboxes off
      const end = await run('slow')
      await until(async () => (await mine.boxes()).some((b) => b.up), 30_000, 'its sandbox')
      await Bun.sleep(limits.sandboxTickMs * 3)
      expect((await runs())[0]!.state).toBe('running')
      await sandbox(false)
      expect(await end()).toMatchObject({ state: 'error', note: expect.stringContaining('the sandbox stopped') })
      await until(async () => !(await mine.boxes()).length, 20_000, 'all gone')
    } finally {
      await dockerEngine({ id: readFileSync(join(dir, 'sandbox/id'), 'utf8'), engine: '', home }).clear()
    }
  },
  180_000,
)
