import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { nativeEnded } from '../client/agents/native.ts'
import { hostdWire, openTerm } from '../client/terms.ts'
import { nativeName, SHELL, termName, tmuxAttach, tmuxHas, tmuxNew, tmuxOpen, tmuxSaid } from '../lib/tmux.ts'
import { PROGRAM_REPLY } from '../protocol.ts'
import type { Project, Result, Session, SessionEvent, Workspace, HostTerm } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { agent, cleanup, client, repo, start, temp, until, waitStatus } from './hostd-harness.ts'
import { inAgentTerm } from './peer.ts'
import { startServer } from './server/server.ts'

// Two words: tmux gives a single one to the login shell, which may stay in front of it (dash).
const SHELL_CMD = ['sh', '-i']
const was = process.env.TMUX_TMPDIR,
  config = process.env.CLAUDE_CONFIG_DIR
let tmp = '' // each test's own dir and tmux server; a socket path is short
beforeEach(() => void (process.env.TMUX_TMPDIR = tmp = mkdtempSync('/tmp/dd-terms-')))
const run = (argv: string[]) =>
  Bun.spawnSync(argv, { env: { ...process.env, TMUX: undefined, TERM: 'xterm-256color' } })
const open = (name: string, dir: string, cmd: string[]) => expect(run(tmuxOpen(name, dir, cmd)).exitCode).toBe(0)
afterEach(async () => {
  if (Bun.which('tmux')) run(['tmux', '-L', 'duckdock', 'kill-server'])
  rmSync(tmp, { recursive: true, force: true })
  await cleanup()
  setEnv('CLAUDE_CONFIG_DIR', config)
  if (was === undefined) delete process.env.TMUX_TMPDIR
  else process.env.TMUX_TMPDIR = was
})

// Real tmux, in a socket dir of its own. A terminal is the host's: any client's start shows, and term.kill ends that one
// alone (tmux takes a name's prefix: 1 gone, its name would mean 10).
test.skipIf(!Bun.which('tmux'))(
  'host.terms lists what runs in duckdock tmux; term.kill ends one, again without an error',
  async () => {
    const dir = await repo()
    const { call } = await client((await start(dir)).path)
    const p = await call<Project>('project.add', { path: dir })
    const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
    const list = async () => (await call<{ terms: HostTerm[] }>('host.terms', {})).terms
    const shown = async () => (await list()).map((x) => x.busy && x.name?.replace(SHELL, 'sh')).join()
    expect(await list()).toEqual([]) // no server yet
    open(termName(ws.id, 1), '/', SHELL_CMD)
    open(termName(ws.id, 10), '/', ['sleep', '60'])
    open(`dd-${ws.id}-native`, '/', ['sleep', '60'])
    open('dd-gone-1', '/', SHELL_CMD)
    const want = [
      { workspace: ws.id, n: 1, busy: false },
      { workspace: ws.id, n: 10, name: 'sleep 60', busy: true },
    ]
    await until(async () => (await shown()) === 'false,sleep 60', 10_000, 'both run')
    expect(await list()).toMatchObject(want)
    for (const x of await list()) expect(Math.abs(Date.now() - x.at)).toBeLessThan(2 * 60_000)
    await expect(call('term.kill', { workspace: ws.id, n: 10 })).rejects.toMatchObject({ kind: 'busy' })
    await call('term.kill', { workspace: ws.id, n: 1 })
    await call('term.kill', { workspace: ws.id, n: 1 })
    expect(await list()).toMatchObject(want.slice(1))
    expect(run(tmuxHas(termName(ws.id, 1))).exitCode).toBe(1)
    // Only the first argument shows, as a plain word. cat waits on a FIFO of any name, so its name is the argument.
    const shows: [args: string, name: string][] = [
      ['key=hunter2', 'cat'],
      ['-u hunter2', 'cat'],
      ['https://x/hunter2', 'cat'],
    ]
    mkdirSync(join(tmp, 'https:/x'), { recursive: true })
    const fifos = ['key=hunter2', 'hunter2', 'https:/x/hunter2'].map((f) => join(tmp, f))
    expect(run(['mkfifo', ...fifos]).exitCode).toBe(0)
    shows.forEach(([args], i) => open(termName(ws.id, 20 + i), '/', ['sh', '-c', `cd ${tmp}; exec cat ${args}`]))
    // in a shell: a group whose leader is gone keeps tmux's own name, the shell's
    open(termName(ws.id, 40), '/', SHELL_CMD)
    const keys = ['send-keys', '-t', `=${termName(ws.id, 40)}:`, 'true | sleep 60', 'Enter']
    expect(run(['tmux', '-L', 'duckdock', ...keys]).exitCode).toBe(0)
    const all = ['sleep 60', ...shows.map(([, name]) => name), 'sh'].join()
    await until(async () => (await shown()) === all, 10_000, 'all run by their names')
    expect(JSON.stringify(await list())).not.toContain('hunter2')
  },
  60_000,
)

// An archive or a remove left the chat's own TUI running, its workspace gone: for days it wrote its files into the dir
// again.
test.skipIf(!Bun.which('tmux'))(
  "archive and remove refuse a chat open in its agent's terminal; force ends it, and the workspace's terminals",
  async () => {
    const runs = (name: string) => run(tmuxHas(name)).exitCode === 0
    const { call } = await client((await start(await temp())).path)
    const p = await call<Project>('project.add', { path: await repo() })
    const released = async (workspace: string) => {
      const s = await call<Session>('session.create', { workspace, agent: 'claude', permission: 'ask' })
      await call('session.release', { session: s.id })
      return s
    }
    // as an agent does on its hangup: its last files, then its end
    const tui = (s: Session) => {
      const dir = s.workspace.dir
      open(nativeName(s.id), dir, [
        'sh',
        '-c',
        `trap 'sleep 0.3; mkdir -p ${dir}/.omc; exit' HUP; touch ${dir}/up; while :; do sleep 0.05; done`,
      ])
    }
    const up = (w: Workspace) => until(() => existsSync(join(w.dir, 'up')), 5000, 'the TUI runs')
    const make = () => call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })

    const status = async (s: Session) => (await call<Session[]>('session.list')).find((x) => x.id === s.id)?.status
    const w = await make()
    for (const method of ['session.archive', 'session.remove'] as const) {
      const s = await released(w.id)
      tui(s)
      await up(w)
      await expect(call(method, { session: s.id })).rejects.toMatchObject({ kind: 'busy' })
      expect(runs(nativeName(s.id))).toBe(true)
      await call(method, { session: s.id, force: true })
      expect(runs(nativeName(s.id))).toBe(false)
      if (method === 'session.archive') {
        expect(await status(s)).toBe('idle') // released, its pane would start the TUI again
        await expect(call('session.release', { session: s.id })).rejects.toThrow(/is archived/)
      }
      rmSync(join(w.dir, 'up'))
    }

    open(termName(undefined, 1), '/', SHELL_CMD) // the host's own stays
    for (const method of ['workspace.archive', 'workspace.remove'] as const) {
      const x = await make(),
        s = await released(x.id)
      tui(s)
      await up(x)
      // a shell with a program in front that ignores the hangup
      open(termName(x.id, 1), x.dir, SHELL_CMD)
      const held = `sh -c 'trap "" HUP; echo $$ > held; while :; do mkdir -p ${x.dir}/.late; sleep 0.05; done'`
      const keys = ['send-keys', '-t', `=${termName(x.id, 1)}:`, held, 'Enter']
      expect(run(['tmux', '-L', 'duckdock', ...keys]).exitCode).toBe(0)
      await until(() => existsSync(join(x.dir, '.late')), 5000, 'the program runs')
      const pid = Number(readFileSync(join(x.dir, 'held'), 'utf8'))
      await expect(call('workspace.export', { id: x.id })).rejects.toMatchObject({ kind: 'busy' })
      await expect(call(method, { id: x.id })).rejects.toMatchObject({ kind: 'busy' })
      expect([runs(nativeName(s.id)), runs(termName(x.id, 1)), existsSync(x.dir)]).toEqual([true, true, true])
      await call(method, { id: x.id, force: true })
      expect([runs(nativeName(s.id)), runs(termName(x.id, 1)), existsSync(x.dir)]).toEqual([false, false, false])
      expect(() => process.kill(pid, 0)).toThrow()
      if (method === 'workspace.archive') {
        expect(await status(s)).toBe('idle')
        await expect(call('session.release', { session: s.id })).rejects.toThrow(/is archived/)
      }
    }
    // a shell at its prompt holds nothing, and goes too
    const idle = await make()
    open(termName(idle.id, 1), idle.dir, SHELL_CMD)
    const atPrompt = async () =>
      (await call<{ terms: HostTerm[] }>('host.terms', {})).terms.some((t) => t.workspace === idle.id && !t.busy)
    await until(atPrompt, 5000, 'the shell') // till it starts, tmux's own process is in front
    await call('workspace.remove', { id: idle.id })
    expect([runs(termName(idle.id, 1)), runs(termName(undefined, 1))]).toEqual([false, true])
  },
  60_000,
)

// OSC 7501 in a terminal: tmux hides the bytes from hostd, so its list pipes each terminal's output to a reader
// (term-status.ts), which keeps the status on the pane. working ends at the shell's prompt; done stays.
test.skipIf(!Bun.which('tmux'))(
  "a terminal's program says its status (OSC 7501): it shows while it runs, and done stays after it",
  async () => {
    const dir = await repo()
    const claude = join(tmp, 'claude')
    mkdirSync(join(claude, 'sessions'), { recursive: true })
    setEnv('CLAUDE_CONFIG_DIR', claude)
    const { call, notes } = await client((await start(dir)).path)
    const binary = join(tmp, 'claude.sh')
    writeFileSync(binary, `#!/bin/sh\n[ "$*" = 'agents --json' ] && cat ${tmp}/said\n`, { mode: 0o755 })
    await call('settings.setHost', { patch: { agents: { claude: { binary } } } })
    const p = await call<Project>('project.add', { path: dir })
    const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
    const name = termName(ws.id, 1)
    const list = async () => (await call<{ terms: HostTerm[] }>('host.terms', {})).terms[0]
    open(name, tmp, SHELL_CMD)
    await until(async () => !!(await list()), 5000, 'listed') // the list starts its reader
    // a program that asks first gets the answer, as its input
    const n = PROGRAM_REPLY.length,
      reply = join(tmp, 'reply')
    const asks = `stty raw -echo; printf '\\033]7501;?\\007'; dd bs=1 count=${n} of=${reply} 2>/dev/null; stty sane`
    const wait = (f: string) => `while [ ! -e ${f} ]; do sleep 0.05; done`
    const cmd = `${asks}; ${wait('go')}; printf '\\033]7501;state=working\\007'; ${wait('end')}; printf '\\033]7501;state=done\\033\\\\'`
    expect(run(['tmux', '-L', 'duckdock', 'send-keys', '-t', `=${name}:`, cmd, 'Enter']).exitCode).toBe(0)
    await until(() => existsSync(reply) && readFileSync(reply, 'latin1').length === n, 10_000, 'the answer')
    expect(readFileSync(reply, 'latin1')).toBe(PROGRAM_REPLY)
    writeFileSync(join(tmp, 'go'), '')
    // one list: between two sleeps of its loop the shell itself is in front, so the next list may say it is not busy
    const working = await until(
      async () => ((t) => (t?.status?.state === 'working' ? t : null))(await list()),
      10_000,
      'working',
    )
    expect(working).toMatchObject({ busy: true })
    expect(working!.call).toBeUndefined()
    await until(async () => notes.splice(0).some((x) => x.method === 'terms'), 5000, 'told')
    writeFileSync(join(tmp, 'end'), '')
    await until(async () => (await list())?.status?.state === 'done', 10_000, 'done')
    await until(async () => !(await list())?.busy, 5000, 'at the prompt')
    expect(await list()).toMatchObject({ status: { state: 'done' }, call: { at: expect.any(Number) } })
    await until(async () => notes.some((x) => x.method === 'terms'), 5000, 'told again, by nobody asking')
    // Claude Code sends none in tmux: `claude agents --json` says it, by the pid, as its folder of sessions changes
    expect(run(['tmux', '-L', 'duckdock', 'send-keys', '-t', `=${name}:`, 'sleep 61', 'Enter']).exitCode).toBe(0)
    await until(async () => (await list())?.name === 'sleep 61', 5000, 'it runs')
    const pane = run(['tmux', '-L', 'duckdock', 'display-message', '-p', '-t', `=${name}:`, '#{pane_pid}'])
    const pid = Number(run(['ps', '-o', 'tpgid=', '-p', pane.stdout.toString().trim()]).stdout.toString())
    const says = async (x: { status: string; waitingFor?: string }, status: object) => {
      notes.splice(0)
      const all = [{ pid: 1, status: 'busy' }].concat({ pid, ...x })
      writeFileSync(join(tmp, 'said'), JSON.stringify(all))
      writeFileSync(join(claude, 'sessions', `${pid}.json`), JSON.stringify(x))
      await until(async () => Bun.deepEquals((await list())?.status, status), 10_000, `it says ${JSON.stringify(x)}`)
      await until(async () => notes.some((y) => y.method === 'terms'), 5000, 'told by nobody asking')
    }
    await says({ status: 'busy' }, { state: 'working' })
    await says({ status: 'waiting', waitingFor: 'permission prompt' }, { state: 'blocked', kind: 'permission' })
    await says({ status: 'idle' }, { state: 'done' })
    await says({ status: 'busy' }, { state: 'working' })
    // killed, it wrote no word: the next program has none of it
    process.kill(pid, 'SIGKILL')
    expect(run(['tmux', '-L', 'duckdock', 'send-keys', '-t', `=${name}:`, 'sleep 62', 'Enter']).exitCode).toBe(0)
    await until(async () => (await list())?.name === 'sleep 62', 5000, 'the next runs')
    expect((await list())?.status).toBeUndefined()
  },
  60_000,
)

// A host that no ssh command reaches (behind a hub): hostd opens the terminal on a connection of its own, which is tmux's
// from then on. The bridge is the real one, its hostd this test's.
test.skipIf(!Bun.which('tmux'))(
  'term.attach: a terminal over a hostd connection alone; a flood leaves the RPC one; gone and refused are told apart',
  async () => {
    const dir = await repo()
    // the bridge is this process's child, as an agent would be: not to this hostd
    const u = undefined
    const hostd = (await startServer(
      join(tmp, 'home'),
      () => fake,
      u,
      u,
      u,
      u,
      () => false,
    ))!
    const { path } = hostd
    const { call } = await client(path)
    const p = await call<Project>('project.add', { path: dir })
    const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
    const all = () => call<Result<'host.terms'>>('host.terms', {})
    const terms = async () => (await all()).terms
    const argv = tmuxNew(termName(ws.id, 1), '/nowhere') // the dir is hostd's to say
    const open = (a: string[], slow = false, bridge = [process.execPath, 'src/main.ts', 'hostd', '--bridge']) => {
      const s = { text: '', code: undefined as number | undefined, why: '', slow }
      const term = openTerm({
        host: 'member',
        wire: hostdWire(bridge, a, all, {
          ...process.env,
          DUCKDOCK_HOME: dirname(path),
        }),
        argv: a,
        cols: 80,
        rows: 24,
        by: 'mac',
        env: {},
        data: (b) => (s.text = (s.text + new TextDecoder().decode(b)).slice(-200_000)),
        size: () => {},
        exit: (c, why = '') => ((s.code = c), (s.why = why)),
        room: () => !s.slow,
      })
      return Object.assign(s, { term })
    }
    const none = open(tmuxAttach(argv)!)
    await until(() => none.code !== undefined, 10_000, 'no such terminal')
    expect([none.code, none.why]).toEqual([0, ''])
    const a = open(argv)
    a.term.input('pwd; echo HOME_IS_$DUCKDOCK_HOME.\r')
    await until(() => a.text.includes('HOME_IS_.'), 10_000, "a shell without hostd's own env")
    expect(a.text).toContain(dir)
    expect(await terms()).toMatchObject([{ workspace: ws.id, n: 1 }])
    // the host's own terminal of the same number, in the home folder
    const home = open(tmuxNew(termName(undefined, 1)))
    home.term.input("echo AT_$(pwd -P)_; read x; printf '\\033]7501;state=blocked\\007'; exec sleep 60\r")
    await until(() => home.text.includes(`AT_${realpathSync(homedir())}_`), 10_000, 'a shell in the home folder')
    const own = async () => (await terms()).filter((x) => x.workspace === undefined)
    // named and moved to the workspace, its program runs on there: its client ends, its status still arrives
    const { id, dir: at } = (await own())[0]!
    await call('term.rename', { n: 1, label: ' Дев  сервер ' })
    expect(await call('term.move', { n: 1, to: ws.id })).toEqual({ n: 2 })
    await until(() => home.code !== undefined, 10_000, 'moved')
    expect([home.code, await own()]).toEqual([0, []])
    const moved = open(tmuxAttach(tmuxNew(termName(ws.id, 2)))!)
    moved.term.input('\r')
    const there = async () => (await terms()).find((x) => x.workspace === ws.id && x.n === 2)
    await until(async () => (await there())?.status?.state === 'blocked', 10_000, 'its status')
    expect(await there()).toMatchObject({ id, dir: at, label: 'Дев сервер', name: 'sleep 60' })
    const nowhere = await call('term.move', { n: 1, to: ws.id }).catch((e: Error) => e)
    expect(String(nowhere)).toContain("can't find session")
    const here = await call<Result<'term.open'>>('term.open', { dir: tmp }) // its folder a split's
    const begun = async () => (await own()).some((x) => x.id === here.id && x.dir === realpathSync(tmp))
    await until(begun, 10_000, 'it is there')
    await call('term.kill', { n: here.n, force: true })
    await call('term.move', { workspace: ws.id, n: 2 })
    await until(async () => !!(await own())[0]?.busy, 10_000, 'its program listed')
    expect(await own()).toMatchObject([{ n: 1, name: 'sleep 60' }])
    await expect(call('term.kill', { n: 1 })).rejects.toMatchObject({ kind: 'busy' })
    await call('term.kill', { n: 1, force: true })
    expect(await terms()).toMatchObject([{ workspace: ws.id, n: 1 }])
    const b = open(argv)
    await until(() => b.text.includes('HOME_IS_.'), 10_000, 'the second client')
    b.slow = true
    a.term.input('yes 0123456789012345678901234567890123456789 | head -c 30000000; echo; echo FI""N\r')
    await until(() => /FIN\r?\n/.test(a.text.slice(-4000)), 30_000, 'the flood')
    expect(await terms()).toHaveLength(1)
    b.slow = false
    await until(() => /FIN\r?\n/.test(b.text.slice(-4000)), 20_000, 'the slow one')
    a.term.close()
    expect([a.code, (await terms()).length]).toEqual([-1, 1])
    b.term.input('exit 3\r')
    await until(() => b.code !== undefined, 10_000, 'its exit')
    expect(b.code).toBe(3)
    // a hub that prints a banner: refused with its reason, not a crash
    const noisy = open(argv, false, ['sh', '-c', 'echo; echo Welcome to the hub; sleep 5'])
    await until(() => noisy.code !== undefined, 5000, 'the banner')
    expect([noisy.code, noisy.why]).toEqual([-1, 'unreadable answer from the host'])
    // the folder gone, its terminal runs on and is attached
    const argv2 = tmuxNew(termName(ws.id, 2), '/nowhere') // 1 is still ending
    const c = open(argv2)
    c.term.input('echo re""ady\r')
    await until(() => c.text.includes('ready'), 10_000, 'a new one')
    c.term.close()
    renameSync(dir, `${dir}-moved`)
    const d = open(tmuxAttach(argv2)!)
    await until(() => d.text.includes('ready'), 10_000, 'attached without its folder')
    d.term.close()
    renameSync(`${dir}-moved`, dir)
    // a chat's agent in its own TUI: hostd's command, for a released chat alone
    const exe = join(tmp, 'agent')
    writeFileSync(exe, `#!/bin/sh\necho "$* IN $PWD" > ${exe}.ran\necho AGENT\nread x\nexit 6\n`, { mode: 0o755 })
    await call('settings.setHost', { patch: { agents: { claude: { binary: exe } } } })
    const s = await call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'x' })
    await until(async () => (await call<Session[]>('session.list')).some((x) => x.id === s.id && x.status === 'idle'))
    const native = tmuxNew(nativeName(s.id), '/nowhere', ['touch', join(tmp, 'mine')]) // the command is hostd's to say
    const early = open(native)
    await until(() => early.code !== undefined, 10_000, 'not released')
    expect([early.code, early.why]).toEqual([-1, `session ${s.id} is not released`])
    const { agentSessionId, cmd } = await call<Result<'session.release'>>('session.release', { session: s.id })
    // term.attach runs the argv release gave: the chat's MCP servers with it
    const args = cmd!.slice(cmd!.indexOf(exe) + 1)
    expect(args.slice(0, 3).join(' ')).toBe(`--resume ${agentSessionId} --mcp-config`)
    const idle = open(tmuxAttach(native)!)
    await until(() => idle.code !== undefined, 10_000, 'attach alone starts none')
    expect([idle.code, (await all()).sessions]).toEqual([0, []])
    const agent = open(native)
    await until(() => agent.text.includes('AGENT'), 10_000, 'the agent')
    expect(readFileSync(`${exe}.ran`, 'utf8')).toBe(`${args.join(' ')} IN ${realpathSync(dir)}\n`)
    expect((await all()).sessions).toEqual([s.id])
    agent.term.close()
    expect(await nativeEnded((_, m, p) => call(m, p), 'member', s.id, -1)).toBe(false)
    const again = open(tmuxAttach(native)!)
    await until(() => again.text.includes('AGENT'), 10_000, 'attached again')
    again.term.input('\r')
    await until(() => again.code !== undefined, 10_000, "the agent's exit")
    expect([again.code, (await all()).sessions]).toEqual([6, []]) // its pane stays for the code, not live
    expect(await nativeEnded((_, m, p) => call(m, p), 'member', s.id, 6)).toBe(true)
    expect((await call<Session[]>('session.list')).find((x) => x.id === s.id)?.status).toBe('idle')
    const late = open(native)
    await until(() => late.code !== undefined, 10_000, 'taken back')
    expect([late.code, late.why, existsSync(join(tmp, 'mine'))]).toEqual([-1, `session ${s.id} is not released`, false])
    const both = { workspace: ws.id, n: 1, session: s.id, open: true }
    for (const p of [both, { open: true }, { session: s.id, n: 1, open: true }])
      await expect(call('term.attach', p)).rejects.toThrow(/must be/)
    const bad = open(tmuxNew('dd-nows-1', '/'))
    await until(() => bad.code !== undefined, 10_000, 'refused')
    expect([bad.code, bad.why]).toEqual([-1, 'no workspace nows'])
    await hostd.stop()
  },
  120_000,
)

// The rights: an agent reads its own workspace's terminals as the host allows, and types only where it may.
test.skipIf(!Bun.which('tmux'))(
  "an agent types in a terminal that it opened or was given, till the human types there; never in another's, in plan mode or past the host's setting",
  async () => {
    const a = agent('commit'),
      c = await client((await start(await temp(), a.factory)).path)
    const p = await c.call<Project>('project.add', { path: await repo() })
    const make = () => c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    const [w, other] = [await make(), await make()]
    const chat = { workspace: w.id, agent: 'claude', permission: 'bypass', prompt: 'x', plan: false }
    const s = await c.call<Session>('session.create', chat)
    await waitStatus(c, s.id, 'idle')
    await c.call('secret.set', { name: 'API_TOKEN', value: 'hunter2hunter2' })
    const token = a.tokens.at(-1)!,
      as = <T>(m: string, x: object = {}) => c.call<T>(`term.agent_${m}`, { token, description: 'd', ...x })
    const mine = await c.call<Result<'term.open'>>('term.open', { workspace: w.id }),
      theirs = await c.call<Result<'term.open'>>('term.open', { workspace: other.id }),
      terminal = mine.id
    const type = (text: string, id = terminal) => as('send', { terminal: id, text, keys: ['Enter'] })
    const may = (agents: string) => c.call('settings.setHost', { patch: { terms: { agents } } })
    const give = () => c.call('term.give', { workspace: w.id, n: mine.n, session: s.id })

    await expect(as('list')).rejects.toMatchObject({ kind: 'refused' }) // off until the human allows it
    await may('look')
    expect(await as('list')).toMatchObject({ terms: [{ id: terminal, mine: false }] })
    for (const act of [as('open'), type('x'), give()]) await expect(act).rejects.toThrow('only look')
    await may('act')
    await expect(type('touch no')).rejects.toThrow('the human has this terminal')
    await expect(as('read', { terminal: theirs.id })).rejects.toMatchObject({ kind: 'absent' })

    await give()
    await type("cat <<E\n  # in\nE\necho ty''ped; echo hunter2''hunter2;")
    const seen = await as<Result<'term.agent_wait'>>('wait', { terminal, text: 'typed' })
    expect([seen.why, seen.term.mine]).toEqual(['text', true])
    const { text } = await as<Result<'term.agent_wait'>>('wait', { terminal })
    expect([text.includes('  # in'), text.includes('hunter2hunter2')]).toEqual([true, false])
    // The human's command rules hold in bypass too, for a line typed in parts
    const rules = {
      no: { decision: 'deny', prefix: [['touch'], ['no']] },
      may: { decision: 'ask', prefix: [['mkdir']] },
    }
    await c.call('settings.setHost', { patch: { permissions: { rules } } })
    await as('send', { terminal, text: 'touch' })
    await expect(as('send', { terminal, text: ' n', keys: ['o', 'Enter'] })).rejects.toThrow('rule "touch no"')
    // what a program took before it, an open quote and zsh's # hide no command
    await as('send', { terminal, keys: ['C-c'] })
    await as('send', { terminal, text: "echo don't", keys: ['Enter', 'q'] })
    for (const text of ['touch no', "cat <<E\ndon't\nE\ntouch no", 'echo a;# ; touch no', '\x15touch no'])
      await expect(type(text)).rejects.toThrow('rule "touch no"')
    await as('send', { terminal, text: 'touch no', keys: ['C-d'] })
    await expect(as('send', { terminal, keys: ['C-S-m'] })).rejects.toThrow('rule "touch no"')
    await expect(as('send', { terminal, keys: ['C-M-u', 'C-S-m'] })).rejects.toThrow('rule "touch no"')
    await as('send', { terminal, keys: ['C-c'] })
    const asks = async () =>
      (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter(
        (e) => e.type === 'approval_request',
      )
    for (const [i, decision] of ['deny', 'allow'].entries()) {
      const sent = type(`mkdir ${decision}\necho`).then(
        () => 'allow',
        () => 'deny',
      )
      const { id, input } = await until(async () => (await asks())[i])
      expect(input).toMatchObject({ command: `mkdir ${decision}\necho` })
      await c.call('session.approve', { session: s.id, id, decision })
      expect(await sent).toBe(decision)
    }
    await until(() => existsSync(join(w.dir, 'allow')), 10_000, 'allowed')
    expect(existsSync(join(w.dir, 'deny'))).toBe(false)
    await c.call('session.configure', { session: s.id, plan: true })
    await expect(type('touch no')).rejects.toThrow('plan mode')
    await c.call('session.configure', { session: s.id, plan: false })

    let drawn = false
    const human = openTerm({
      ...{ host: 'local', argv: tmuxAttach(tmuxNew(termName(w.id, mine.n)))!, cols: 80, rows: 24, by: 'mac', env: {} },
      ...{ data: () => (drawn = true), size: () => {}, exit: () => {}, room: () => true },
    })
    await until(() => drawn, 10_000, "the human's client")
    human.input('\x1b[I') // the focus alone takes nothing
    await type('echo still')
    const listed = async (id: string) => (await as<Result<'term.agent_list'>>('list')).terms.find((x) => x.id === id)!
    human.input('l') // the first key does, at once
    await until(async () => !(await listed(terminal)).mine, 10_000, 'taken back')
    await expect(type('touch no')).rejects.toThrow('the human has this terminal')
    human.close()
    // hostd's clients there: an agent's still, and the human's in a terminal that no agent had
    const pid = (x: string) => Bun.spawnSync([...tmuxSaid(x).slice(0, -1), '#{pane_pid}'], { env: process.env }).stdout
    const had = [termName(w.id, mine.n), termName(other.id, theirs.n)].map((x) => inAgentTerm([Number(pid(x))]))
    expect(had).toEqual([true, false])
    const own = await as<Result<'term.agent_open'>>('open', { name: 'Dev' })
    await type('exec sleep 60', own.id)
    await until(async () => (await listed(own.id)).busy, 10_000, 'it runs')
    // the keys alone, as a 0.17 client sends them
    run(['tmux', '-L', 'duckdock', 'send-keys', '-t', `=${termName(w.id, 2)}:`, '-l', 'x'])
    expect((await listed(own.id)).mine).toBe(false)
    await may('off')
    await expect(type('x', own.id)).rejects.toMatchObject({ kind: 'refused' })
    expect(existsSync(join(w.dir, 'no'))).toBe(false)
  },
  60_000,
)
