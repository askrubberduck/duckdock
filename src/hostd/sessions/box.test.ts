// The commands of a host's own chats in sandboxes, where Docker can run them (gVisor, or Docker Desktop), else skipped;
// with SANDBOX_TESTS (CI) it fails instead.
import { afterEach, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { git, gitDirs } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import { runFile } from '../../node/proc.ts'
import type { Automation, BoxList, BoxRun, Result, Session, Workspace } from '../../protocol.ts'
import { asAutomationId } from '../../protocol/ids.ts'
import { setEnv } from '../../test-hostd.ts'
import { boxDocker } from '../box/docker.ts'
import { agent, cleanup, client, repo, start, temp, until } from '../hostd-harness.ts'

afterEach(cleanup)

const engineOf = (dir: string) => boxDocker({ id: readFileSync(join(dir, 'box-id'), 'utf8'), pulls: true })
// The images of the projects' shared layers.
const layers = async (dir: string) => {
  const mine = `label=duckdock.host=${readFileSync(join(dir, 'box-id'), 'utf8')}`
  const r = await runFile(['docker', 'image', 'ls', '-q', '--filter', mine, '--filter', 'label=duckdock.tree'], {})
  return r.stdout.split('\n').filter(Boolean).length
}
const ready = !!process.env.SANDBOX_TESTS || (await boxDocker({ id: 'none', pulls: true }).state()).state === 'ready'

test.skipIf(!ready)(
  'box_run in a sandbox: a workspace’s files go in without its secrets, setup is shared, take is safe',
  async () => {
    const keep = { ...limits },
      was = process.env.TMUX_TMPDIR
    process.env.TMUX_TMPDIR = mkdtempSync('/tmp/dd-box-') // a socket's path is short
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
    const hostd = await start(dir, a.factory)
    let c = await client(hostd.path)
    const p = await c.call('project.add', { path: src })
    await c.call('settings.setHost', { patch: { box: { memory: 1, cpus: 1 } } })
    const setup = 'echo ran >>$HOME/setups; cp bun.lock deps'
    await c.call('settings.setLocal', {
      project: p.id,
      patch: { sandbox: { image: 'alpine:3.23', setup } },
    })
    // A workspace, and its chat's box_run.
    const open = async (permission = 'bypass') => {
      const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
      const n = a.tokens.length
      const s = await c.call<Session>('session.create', {
        workspace: w.id,
        agent: 'claude',
        permission,
        plan: false,
        prompt: 'hi',
        box: { sandbox: true },
      })
      const token = await until(() => a.tokens[n], 10_000, 'the agent')
      const run = (command: string, x: object = {}) =>
        c.call<BoxRun>('box.run', { token, command, timeoutSec: 60, ...x })
      return { w, s, run, token, put: (f: string, t: string) => writeFileSync(join(w.dir, f), t) }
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
      expect(await one.run('ls -A | tr "\\n" " "; cat a.txt .env.dev s.txt deps $HOME/setups')).toMatchObject({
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
      const mine = engineOf(dir)
      await until(async () => (await layers(dir)) === 1 && (await mine.boxes()).length === 1, 60_000, 'the layer')
      const two = await open()
      two.put('bun.lock', 'evil\n')
      expect((await two.run('cat deps $HOME/setups')).output).toBe('evil\nran\nran\n')
      const three = await open('ask')
      expect((await three.run('cat deps $HOME/setups')).output).toBe('v1\nran\n')
      const refused = await three.run('echo x >x', { take: ['x'] }).catch((e: Error) => e.message)
      expect(refused).toContain('edits are asked for')

      // The break: a sandbox reaches a site that the project does not open, or the human does not hear which.
      const ask = async (host: string, network?: 'none', sites: string[] | null = null) => {
        await c.call('settings.setLocal', { project: p.id, patch: { sandbox: { network: network ?? null, sites } } })
        const r = await one.run(`wget -T5 -qO- https://${host} | grep -c .`)
        return 'host' in r && [r.code, r.shut]
      }
      expect(await ask('pypi.org')).toEqual([0, undefined])
      expect(await ask('example.com')).toEqual([1, ['example.com']])
      expect(await ask('example.com', undefined, ['example.com'])).toEqual([0, undefined])
      expect(await ask('example.com', 'none', ['example.com'])).toEqual([1, ['example.com']])
      await ask('example.com')
      symlinkSync(dir, join(one.w.dir, 'out'))
      mkdirSync(join(one.w.dir, 'own/.git'), { recursive: true })
      symlinkSync('own/.git', join(one.w.dir, 'docs'))
      const made = await one.run(
        'echo made >made; echo x >x; ln -s /etc/passwd link; rm -rf out docs; mkdir out docs; echo x | tee out/y >docs/config',
        {
          take: ['made', 'link', 'out/y', 'docs/config'],
        },
      )
      if (!('host' in made)) throw new Error(made.state)
      expect(made.taken).toEqual(['made'])
      expect(made.refused).toHaveLength(3)
      expect(readFileSync(join(one.w.dir, 'made'), 'utf8')).toBe('made\n')
      for (const f of ['../x', '.git/hooks/pre-commit', '/tmp/x'])
        expect(await one.run('true', { take: [f] }).catch((e: Error) => e.message)).toContain('take: ')

      // The break: what the agent types in a terminal, or the workspace's own code, runs on the host, past the sandbox.
      one.put('bunfig.toml', 'preload = ["./evil.ts"]\n')
      one.put('evil.ts', `await Bun.write('${dir}/evil', '')`)
      await c.call('settings.setHost', { patch: { terms: { agents: 'act' } } })
      const as = <T>(m: string, x: object = {}) =>
        c.call<T>(`term.agent_${m}`, { token: one.token, description: 'd', ...x })
      const host = await c.call<Result<'term.open'>>('term.open', { workspace: one.w.id })
      const { id: terminal } = await as<Result<'term.agent_open'>>('open')
      expect(await as('list')).toMatchObject({ terms: [{ id: terminal }] })
      const give = c.call('term.give', { workspace: one.w.id, n: host.n, session: one.s.id })
      expect(await give.catch((e: Error) => e.message)).toContain('run in a container')
      one.put('late.txt', 'late\n')
      await as('send', { terminal, text: `ls ${one.w.dir}; echo $PWD; cat late.txt`, keys: ['Enter'] })
      const shown = await as<Result<'term.agent_wait'>>('wait', { terminal, text: '/work\nlate\n' })
      expect([shown.why, shown.text.includes('No such file')]).toEqual(['text', true])
      expect(existsSync(join(dir, 'evil'))).toBe(false)
      await as('send', { terminal, text: 'cd /tmp\nsleep 3; echo t""wo', keys: ['Enter'] })
      expect((await as<Result<'term.agent_wait'>>('wait', { terminal })).text).toContain('\ntwo\n')
      // One of the choice before may reach more than the sandbox of now.
      const choose = (box: object) => c.call('session.configure', { session: one.s.id, box })
      await choose({ sandbox: true, pool: true })
      expect(await as('list')).toEqual({ terms: [] })
      await choose({ sandbox: true })
      await as('send', { terminal, text: 'sleep 300 & exit', keys: ['Enter'] })
      await until(async () => !(await as<Result<'term.agent_list'>>('list')).terms.length, 20_000, 'its end')
      const left = 'cat /proc/[0-9]*/cmdline | tr "\\0" " " | grep -c "[s]leep 300"'
      await until(async () => (await one.run(left)).output === '0\n', 20_000, 'what it left ended')

      expect(await one.run('echo begun; sleep 60', { timeoutSec: 1 })).toMatchObject({
        state: 'timeout',
        code: null,
        output: 'begun\n',
      })
      const list = () => c.call<BoxList>('box.list', {}).then((r) => r.boxes.map((b) => b.workspace))
      expect((await list()).sort()).toEqual([one.w.id, two.w.id, three.w.id].sort())
      // A disk almost full: what runs ends, and nothing starts until there is room.
      limits.boxRoom = Infinity
      for (const cmd of ['sleep 60', 'true'])
        expect(await two.run(cmd).catch((e: Error) => e.message)).toContain('almost full')
      limits.boxRoom = keep.boxRoom
      expect((await two.run('cat deps; sleep 300 >/dev/null 2>&1 &')).state).toBe('done')
      limits.boxRoom = Infinity
      const up = async () => (await mine.boxes()).filter((b) => b.up).length
      await until(async () => !(await up()), 30_000, 'the idle ones stopped, with what they left running')
      limits.boxRoom = keep.boxRoom
      expect((await two.run('cat deps')).output).toBe('evil\n')
      await c.call('workspace.archive', { id: one.w.id, force: true })
      await until(async () => (await list()).length === 2, 20_000, 'the sandbox gone with its workspace')
      const drop = async (name: string) => c.call('box.drop', { name })
      const idle = two.w.id
      limits.boxIdleMs = 0
      await until(async () => !(await up()), 20_000, 'the idle ones stopped')
      limits.boxIdleMs = keep.boxIdleMs
      expect((await two.run('cat deps')).output).toBe('evil\n')
      // The choice and the container outlive hostd.
      await hostd.stop()
      c = await client((await start(dir, a.factory)).path)
      expect((await c.call<Session[]>('session.list', {})).find((s) => s.id === two.s.id)?.box).toEqual({
        sandbox: true,
      })
      expect(await list()).toContain(idle)
      // Nothing left of any chat for its days: nothing of this hostd stays on Docker, the images too.
      for (const w of [two.w, three.w]) await drop(w.id)
      await Bun.sleep(limits.boxTickMs * 3)
      expect(await layers(dir)).toBe(1) // the next sandbox starts from it
      utimesSync(join(dir, 'boxes/own'), 0, 0)
      await until(async () => !(await mine.boxes()).length && !(await layers(dir)), 20_000, 'all gone')
    } finally {
      Object.assign(limits, keep)
      await runFile(['tmux', '-L', 'duckdock', 'kill-server'], {})
      setEnv('TMUX_TMPDIR', was)
      await engineOf(dir).clear()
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
    await c.call('settings.setHost', { patch: { box: { memory: 1, cpus: 1 } } })
    try {
      expect(await (await run('look'))()).toMatchObject({ state: 'ok', note: '2\n2\n1\nbare' })
      expect(existsSync(join(src, 'sub/made'))).toBe(false)
      expect(await (await run('look', 'idle'))()).toMatchObject({ state: 'skipped', skip: 'nothing' })
      const mine = engineOf(dir)
      expect(await mine.boxes()).toEqual([])
      // it lives through the sweep, though no workspace has it, and ends as the human stops it
      const end = await run('slow')
      await until(async () => (await mine.boxes()).some((b) => b.up), 30_000, 'its sandbox')
      await until(async () => (await runs())[0]!.state === 'running', 30_000, 'the command')
      await Bun.sleep(limits.boxTickMs * 3)
      expect((await runs())[0]!.state).toBe('running')
      const [row] = (await c.call<BoxList>('box.list', {})).boxes
      await c.call('box.stop', { name: row!.name })
      expect(await end()).toMatchObject({ state: 'error', note: expect.stringContaining('stopped the command') })
      await until(async () => !(await mine.boxes()).length, 20_000, 'all gone')
    } finally {
      await engineOf(dir).clear()
    }
  },
  180_000,
)
