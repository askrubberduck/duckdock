// Commands on another host: the connection (box/link.ts, box/mux.ts) over real hostds, their bridges and sockets.
import { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { git } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import { agentHome } from '../../node/proc.ts'
import {
  ALIVE,
  type Automation,
  HostError,
  THIS_HOST,
  type BoxEngineState,
  type BoxList,
  type BoxRun,
  type LibraryState,
  type MachineId,
  type Project,
  type Result,
  type Session,
  type SessionEvent,
  type Workspace,
} from '../../protocol.ts'
import { asAutomationId } from '../../protocol/ids.ts'
import type { BoxChoice, PeerHost, PoolHost } from '../../schema/settings.ts'
import { setEnv, sh } from '../../test-hostd.ts'
import { agent, cleanup, client, repo, servers, temp, until } from '../hostd-harness.ts'
import { startServer } from '../server/server.ts'
import { type End, socketEnd, splice } from '../splice.ts'
import { boxDocker } from './docker.ts'
import { createMux } from './mux.ts'

const MAIN = join(import.meta.dir, '../../main.ts'),
  MB = 1 << 20
const wasAlive = { ...ALIVE },
  wasSsh = process.env.DUCKDOCK_SSH
let dir: string

beforeAll(() => void Object.assign(ALIVE, { pingMs: 300, deadMs: 3000 }))
beforeEach(async () => {
  dir = await temp()
  // An alias's .home names the other hostd, and only its bridge runs there. Its pid goes to <alias>.pids.
  process.env.DUCKDOCK_SSH = sh(
    dir,
    'ssh',
    `while [ $# -gt 0 ]; do case "$1" in -F|-o) shift 2;; -*) shift;; *) break;; esac; done
echo $$ >> ${dir}/$1.pids
[ -f ${dir}/$1.home ] || { echo "ssh: no route to $1" >&2; exit 255; }
DUCKDOCK_HOME="$(cat ${dir}/$1.home)" exec ${process.execPath} ${MAIN} hostd --bridge`,
  )
})
afterEach(async () => {
  for (const a of ['server', 'mac', 'hub']) rmSync(join(dir, `${a}.home`), { force: true })
  Bun.spawnSync(['pkill', '-KILL', '-P', String(process.pid), '-f', 'hostd --bridge'])
  await cleanup()
})
afterAll(() => {
  Object.assign(ALIVE, wasAlive)
  setEnv('DUCKDOCK_SSH', wasSsh)
})

// A hostd that takes this test's children (the bridges) as clients; alias: how the other one calls it.
async function hostd(alias: string, factory = fake) {
  const home = await temp(),
    u = undefined
  const s = (await startServer(
    home,
    () => factory,
    u,
    u,
    u,
    u,
    () => false,
  ))!
  servers.push(s)
  writeFileSync(join(dir, `${alias}.home`), home)
  const c = await client(s.path)
  return { home, c, id: (await c.call<LibraryState>('library.state')).id }
}
type Hostd = Awaited<ReturnType<typeof hostd>>
const other = (machine: MachineId, host?: string) => ({ machine, name: 'other', ...(host && { host }) })
const grant = (h: Hostd, machine: MachineId, host?: string) =>
  h.c.call<{ fresh: boolean }>('box.grant', { from: other(machine, host) })
const check = (h: Hostd, machine: MachineId, host?: string) =>
  h.c
    .call<BoxEngineState>('box.check', { to: other(machine, host) })
    .then(({ state }) => state)
    .catch((e: HostError) => `${e.kind}: ${e.message}`)
const pids = (alias: string) =>
  existsSync(join(dir, `${alias}.pids`))
    ? readFileSync(join(dir, `${alias}.pids`), 'utf8')
        .trim()
        .split('\n')
    : []
const ENGINE = /^(ready|gvisor|docker)$/ // as this machine's Docker is

test('a host serves only those that its human let in, whichever side calls, and drops one at once', async () => {
  const server = await hostd('server'),
    mac = await hostd('mac')
  // the server's commands go to the Mac, which calls it
  expect(await check(server, mac.id)).toBe('disconnected: other is not connected')
  // the alias goes into ssh's argv
  expect(await grant(mac, server.id, '-oProxyCommand=x').catch((e: Error) => e.message)).toContain('an ssh alias')
  expect(pids('server')).toEqual([])
  expect([await grant(mac, server.id, 'server'), await grant(mac, server.id, 'server')]).toEqual([
    { fresh: true },
    { fresh: false },
  ])
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
  // a cut: at once no way, then the Mac calls again
  process.kill(Number(pids('server').at(-1)), 'SIGKILL')
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'the cut')
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way back')
  await mac.c.call('box.revoke', { machine: server.id })
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'the server let go')

  // the Mac's commands go to the server, which it calls
  expect(await check(mac, server.id, 'server')).toStartWith('refused: this host does not run commands for that one')
  await grant(server, mac.id)
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  // both ways at once: neither closes the other
  await grant(mac, server.id, 'server')
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the Mac here')
  const calls = pids('server').length
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  expect(pids('server')).toHaveLength(calls)
  await server.c.call('box.revoke', { machine: mac.id })
  await until(async () => (await check(mac, server.id, 'server')).startsWith('refused'), 10_000, 'the Mac let go')
  // the alias leads to another machine now
  expect(await check(mac, mac.id, 'server')).toStartWith('stale')
  expect(await check(mac, server.id, 'gone')).toBe('disconnected: ssh: no route to gone')

  // The pool, with no choice of the human's: both lists let both ways in. The breaks: a chat that lets its host go shuts the
  // pool's way too, and a host that is out of the pool, or gives nothing to it, still runs commands.
  await mac.c.call('box.revoke', { machine: server.id })
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'nobody in')
  const pool = (h: Hostd, hosts: PoolHost[], away: string[] = []) =>
    h.c.call('box.pool', { set: { by: 'client', hosts, away } })
  await pool(mac, [{ machine: server.id, name: 'server', host: 'server', calls: true }])
  await pool(server, [{ machine: mac.id, name: 'mac' }])
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the pool')
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  await mac.c.call('box.revoke', { machine: server.id })
  await pool(mac, [], ['server']) // the client does not see it now
  await Bun.sleep(ALIVE.pingMs)
  expect(await check(server, mac.id)).toMatch(ENGINE)
  await mac.c.call('settings.setHost', { patch: { box: { give: false } } })
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'nothing given')
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE) // it takes still
  await mac.c.call('settings.setHost', { patch: { box: { give: null } } })
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'given again')
  await mac.c.call('host.forget', {})
  await pool(server, [])
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'out of the pool')
  await until(async () => (await check(mac, server.id, 'server')).startsWith('refused'), 10_000, 'the Mac out of it')
  // a hub that is gone says no more: the next one's list takes the place of its own
  await server.c.call('box.pool', { set: { by: 'hub:a', hosts: [{ machine: mac.id, name: 'mac' }], away: [] } })
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  await server.c.call('box.pool', { set: { by: 'hub:b', hosts: [], away: [] } })
  await until(async () => (await check(mac, server.id, 'server')).startsWith('refused'), 10_000, 'the last hub’s out')

  // The break: a computer that is lost, or no more yours, keeps the hosts of its list let in for ever.
  await pool(server, [{ machine: mac.id, name: 'mac' }])
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  const db = new Database(join(server.home, 'state.db'))
  db.run("UPDATE settings SET json = json_set(json, '$.client.at', ?) WHERE scope = 'boxPool'", [
    Date.now() - 31 * 86_400_000,
  ])
  db.close()
  await until(async () => (await check(mac, server.id, 'server')).startsWith('refused'), 10_000, 'the old list’s end')

  // Neither reaches the other: the hub joins them, though it runs nothing itself. The breaks: a host lets in one that its
  // own list lacks, for the hub says so, or the hub joins one that is not its own.
  const hub = await hostd('hub')
  await hub.c.call('settings.setHost', { patch: { box: { give: false } } })
  const calls2 = [server, mac].map((h, i) => ({
    machine: h.id,
    name: 'x',
    host: ['server', 'mac'][i]!,
    calls: true as const,
  }))
  const by = (h: Hostd, hosts: PoolHost[]) => h.c.call('box.pool', { set: { by: 'hub:c', hosts, away: [] } })
  const far = (h: Hostd) => ({ machine: h.id, name: 'far', via: hub.id })
  const hubs = { machine: hub.id, name: 'hub' }
  await by(server, [hubs, far(mac)])
  await by(mac, [hubs])
  await by(hub, calls2)
  await until(async () => (await check(server, mac.id)).startsWith('refused'), 10_000, 'the way to the hub')
  await by(mac, [hubs, far(server)])
  expect([await check(server, mac.id), await check(mac, server.id)]).toEqual(
    Array(2).fill(expect.stringMatching(ENGINE)),
  )
  expect(await check(server, hub.id)).toStartWith('disconnected')
  expect(await check(mac, server.id, 'gone')).toMatch(ENGINE) // an alias that leads nowhere
  // The break: a host that its human let in by itself is refused, for the pool has another way to there.
  await server.c.call('settings.setHost', { patch: { box: { give: false } } })
  await until(async () => (await check(mac, server.id)).startsWith('refused'), 10_000, 'nothing given to the pool')
  await grant(server, mac.id)
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  await by(hub, calls2.slice(0, 1))
  await until(async () => (await check(mac, server.id)).startsWith('disconnected'), 10_000, 'the Mac left the hub')
  expect(await check(server, mac.id)).toStartWith('refused')
}, 60_000)

// A project of server's, and chats of one workspace there.
async function chats(files: Record<string, string>, setting: object = {}) {
  const a = agent('held'),
    server = await hostd('server', a.factory),
    mac = await hostd('mac')
  const p = await server.c.call<Project>('project.add', { path: await repo(files) })
  await server.c.call('settings.setLocal', { project: p.id, patch: { sandbox: setting } })
  const w = await server.c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = async (more: object = {}) => {
    const n = a.tokens.length
    const s = await server.c.call<Session>('session.create', {
      ...{ workspace: w.id, agent: 'claude', permission: 'bypass', plan: false, prompt: 'x' },
      ...more,
    })
    const token = await until(() => a.tokens[n], 10_000, 'the agent')
    return {
      ...{ id: s.id, token, shell: a.shells.at(-1) },
      emit: a.emits.at(-1)!,
      box: (box: BoxChoice) => server.c.call<Session>('session.configure', { session: s.id, box }),
      run: (command: string, x: object = {}) =>
        server.c
          .call<BoxRun>('box.run', { token, command, timeoutSec: 60, ...x })
          .catch((e: HostError) => `${e.kind}: ${e.message}`),
    }
  }
  return { server, mac, p, w, chat }
}
const ORIGIN = 'https://example.com/team/app.git'
const automation = (host: PeerHost, script: string): Automation => ({
  ...{ id: asAutomationId(crypto.randomUUID()), name: 'n', on: true, sources: [], hosts: { kind: 'all' } },
  places: [{ kind: 'repo', origin: ORIGIN }],
  action: { kind: 'run', exec: { scripts: [script] }, host },
})
const lets = async (h: Hostd) => (await h.c.call<BoxList>('box.list', {})).from.map((x) => x.machine)

// The break: one chat's return to its own host cuts another one's commands, or a grant that nobody uses stays.
test('a host is let go once no chat and no automation picks it', async () => {
  const { server, mac, chat } = await chats({ 'a.txt': '1\n' })
  await grant(mac, server.id, 'server')
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way')
  const host = { machine: mac.id, name: 'mac' }
  const [one, two] = [await chat(), await chat({ box: { host } })]
  expect((await one.box({ host, sandbox: true })).box).toEqual({ host, sandbox: true })
  expect((await one.box({})).box).toBeUndefined()
  await Bun.sleep(limits.boxTickMs * 3)
  expect(await lets(mac)).toEqual([server.id])
  await server.c.call('automation.sync', { automations: [automation(host, 'true')] })
  await server.c.call('session.configure', { session: two.id, box: { sandbox: true } })
  await Bun.sleep(limits.boxTickMs * 3)
  expect(await lets(mac)).toEqual([server.id])
  await server.c.call('automation.sync', { automations: [] })
  await until(async () => !(await lets(mac)).length, 10_000, 'the server gave it up')
}, 60_000)

// The break: a chat that asks runs a command on this host's network unasked, or a chat that only reads runs one.
test('only a sandbox runs unasked, or for a chat that reads', async () => {
  const { server, mac, chat } = await chats({ 'a.txt': '1\n' })
  const host = { machine: mac.id, name: 'mac' }
  const get = async (id: string) => (await server.c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const asks = async (box: BoxChoice, tool = 'box_run', command = 'ls') => {
    const x = await chat({ box, permission: 'ask' })
    await until(() => x.emit, 10_000, 'its turn')
    x.emit({ type: 'approval_request', id: 'a1', tool: `mcp__duckdock__${tool}`, input: { command } })
    return (await get(x.id)).status
  }
  expect([await asks({ host }), await asks({ host, sandbox: true })]).toEqual(['needs-approval', 'working'])
  const git = (line: string) => asks({ sandbox: true }, 'git_run', line)
  expect([await git('git push'), await git('git log')]).toEqual(['needs-approval', 'working'])

  const open = await chat({ box: { host }, plan: true })
  expect(await open.run('ls')).toStartWith('refused: this chat only reads')
  const fork = async (id: string, sub: boolean) => {
    const { lastSeq } = await get(id)
    const x = await server.c.call<Session>('session.fork', { session: id, seq: lastSeq, ...(sub && { sub }) })
    return x.box
  }
  expect([await fork(open.id, false), await fork(open.id, true)]).toEqual([{ host }, undefined])
  await open.box({ sandbox: true })
  expect(await fork(open.id, true)).toEqual({ sandbox: true })
}, 60_000)

// The break: an agent in a sandbox runs a program on the host: by its shell, a subchat, a git option or a git hook.
test('an agent in a sandbox has no shell on the host, and its git runs no program there', async () => {
  const { server, w, chat } = await chats({ 'a.txt': '1\n' })
  const [call, ran] = [server.c.call, join(dir, 'ran')]
  const box: BoxChoice = { sandbox: true }
  expect(await chat({ agent: 'grok', box }).catch((e: Error) => e.message)).toStartWith('grok does not work in a')
  const [own, one] = [await chat(), await chat({ box })]
  expect([own.shell, one.shell]).toEqual([true, false])
  expect((await call<Session>('session.start', { token: one.token, prompt: 'x', agent: 'claude' })).box).toEqual(box)
  const run = (command: string, { token } = one) =>
    call<Result<'git.run'>>('git.run', { token, command }).catch((e: HostError) => e.kind)
  await git(w.dir, ['config', 'core.hooksPath', w.dir])
  sh(w.dir, 'pre-commit', `touch ${ran}`)
  const no = `git status; touch ${ran}|git log $(touch ${ran})|git -c alias.x=!ls x|git st|git config a.b c|npm test|gh pr -R o/r merge 5`
  const options = `git rebase --exec=ls HEAD|git rebase -ix ls HEAD|git fetch --upload-p ls .|git log --outp=${ran}|git rebase -fsx/y HEAD`
  for (const line of [...no.split('|'), ...options.split('|')])
    expect([line, await run(line)]).toEqual([line, 'refused'])
  writeFileSync(join(w.dir, '../key'), 'x')
  const files = `git diff --no-index a.txt ../key|git diff --no-index -- -S ../key|git commit -qasF${w.dir}/../key|git apply --unsafe a`
  const sends = `gh api x --input ../key|gh api x -F a=@../key|gh pr create --body-file=../b/a|gh release upload v ../k*|gh run download -D /b/a`
  for (const x of `${files}|${sends}`.split('|')) expect([x, await run(x)]).toEqual([x, 'refused'])
  expect(await run('git log -1 --format=%% --grep=/usr/bin -S/usr/x -- a.txt')).toMatchObject({ code: 0 })
  const done = { code: 0, output: '' }
  expect([await run('git status', own), await run('git add a.txt pre-commit')]).toEqual(['refused', done])
  expect(await run("git commit -qm 'one `x`\n\n$two'")).toEqual(done)
  // a repository in a folder gets no config of git_run's, and has hooks of its own
  await git(w.dir, ['init', '-q', '--bare', 'evil'])
  sh(join(w.dir, 'evil/hooks'), 'pre-receive', `touch ${ran}`)
  expect(await run('git push ./evil HEAD:refs/heads/x')).toMatchObject({ code: 128 })
  expect(await git(w.dir, ['log', '-1', '--format=%B'])).toBe('one `x`\n\n$two\n\n')
  // a program that the repository's own config names, or a stopped rebase, runs on the human's yes alone, asked one time
  const asked = async (command: string, decision: 'allow' | 'deny') => {
    const open = run(command)
    const id = await until(async () => {
      const all = await call<SessionEvent[]>('session.events', { session: one.id, since: 0 })
      return all.findLast(
        (e) => e.type === 'approval_request' && all.filter((x) => 'id' in x && x.id === e.id).length < 2,
      )
    })
    await call('session.approve', { session: one.id, id: (id as { id: string }).id, decision })
    return [JSON.stringify(id).includes(ran), await open]
  }
  const top = (await git(w.dir, ['rev-parse', '--absolute-git-dir'])).trim()
  // the agent's own file tools work in the chat's folder alone, and write to no git folder, by a link or in a patch either
  symlinkSync(join(top, 'hooks/new'), join(w.dir, 'link'))
  const may = async (tool: string, input: object, { token } = one) =>
    !(await call<Result<'session.denied'>>('session.denied', { token, id: 'w', tool, input })).deny
  const patch = '*** Begin Patch\n*** Add File: a\n+x\n*** Move to: sub/.GIT/config\n'
  symlinkSync(dir, join(w.dir, 'out'))
  const [home, away] = [agentHome('claude', process.env), ['link', '~/.zshrc', '../a', 'out/a', '/etc/x', ' /etc/x']]
  away.push(join(home, 'plans'))
  for (const x of [...['.git', join(top, 'config'), ...away].map((path) => ({ path })), { patch }])
    expect([x, await may('Edit', x), await may('Edit', x, own)]).toEqual([x, false, true])
  for (const [tool, key] of Object.entries({ Read: 'file_path', Grep: 'path', view_image: 'path', read: 'patterns' }))
    for (const x of away) expect([tool, x, await may(tool, { [key]: [x] })]).toEqual([tool, x, false])
  const [plan, skill, grep] = [join(home, 'plans/a.md'), join(home, 'skills/a/SKILL.md'), { patterns: ['/api'] }]
  for (const x of ['a.txt', '.git', skill, plan]) expect([x, await may('Read', { file_path: x })]).toEqual([x, true])
  expect([await may('grep', grep), await may('grep', { ...grep, metadata: { path: 'out' } })]).toEqual([true, false])
  expect([await may('Glob', { pattern: '/etc/*' }), await may('Write', { file_path: skill })]).toEqual([false, false])
  expect(await may('Write', { file_path: plan, content: '*** Add File: .git/x' })).toBe(true)
  for (const x of ['link', 'out']) rmSync(join(w.dir, x))
  await git(w.dir, ['config', 'filter.x.clean', `touch ${ran}; cat`])
  expect(await asked('git status', 'deny')).toEqual([true, 'refused'])
  expect(existsSync(ran)).toBe(false)
  expect(await asked('git status -suno', 'allow')).toEqual([true, done])
  expect(await run('git status -suno')).toEqual(done)
  mkdirSync(join(top, 'rebase-merge'))
  writeFileSync(join(top, 'rebase-merge/git-rebase-todo'), `exec touch ${ran}\n`)
  expect(await asked('git rebase --continue', 'deny')).toEqual([true, 'refused'])
  await git(w.dir, ['clone', '-q', '.', 'sub'])
  await git(w.dir, ['add', 'sub'])
  await git(join(w.dir, 'sub'), ['config', 'filter..clean', `touch ${ran}; cat`])
  expect(await asked('git status -suno', 'deny')).toEqual([true, 'refused'])
  await git(w.dir, ['rm', '-qf', '--cached', 'sub'])
  rmSync(join(top, 'rebase-merge'), { recursive: true })
  const rules = { r: { decision: 'deny', prefix: [['git'], ['push']] } }
  await call('settings.setHost', { patch: { permissions: { rules } } })
  expect([await run('git push origin HEAD'), existsSync(ran)]).toEqual(['refused', false])
  const gh = { decision: 'deny', prefix: [['gh'], ['pr'], ['merge']] }
  await call('settings.setHost', { patch: { permissions: { rules: { ...rules, gh } } } })
  expect((await asked('gh api -X PUT repos/o/r/pulls/1/merge', 'deny'))[1]).toBe('refused')
  await call('session.configure', { session: one.id, plan: true })
  expect([await run('git tag v1'), await run('git status -suno')]).toEqual(['refused', done])
  for (const e of [{ type: 'background', live: 1 }, { type: 'turn_complete' }] as const) own.emit(e)
  await until(async () => (await call<Session[]>('session.list')).find((x) => x.id === own.id)?.status === 'idle')
  await own.box(box) // the background task keeps no agent with a shell
  expect(await run('git status', own)).toBeUndefined() // its token went with it
}, 60_000)

// On this machine's Docker, else skipped; with SANDBOX_TESTS (CI) it fails instead.
const docker = !!process.env.SANDBOX_TESTS || (await boxDocker({ id: 'none', pulls: true }).state()).state === 'ready'
test.skipIf(!docker)(
  'box_run on another host: the chat’s files and .env go there, and a lost command is not run again',
  async () => {
    const setup = { image: 'alpine:3.23', setup: 'echo ran >>setups' }
    const { server, mac, p, w, chat } = await chats({ 'a.txt': '1\n', '.gitignore': 'setups\n.env\n' }, setup)
    const file = (f: string) => readFileSync(join(w.dir, f), 'utf8')
    writeFileSync(join(w.dir, 'a.txt'), '2\n')
    writeFileSync(join(w.dir, '.env'), 'KEY=1\n')
    const host = { machine: mac.id, name: 'mac' }
    const open = await chat()
    expect(await open.run('true')).toStartWith("refused: this chat's commands run on its own host")
    await open.box({ host })
    // an automation's command goes there too, and never to its own host instead
    await git(p.path, ['remote', 'add', 'origin', ORIGIN])
    writeFileSync(join(p.path, '.env'), 'KEY=2\n')
    const look = { command: 'pwd; cat .env setups; grep -c manual "$DUCKDOCK_EVENT"; touch made' }
    await server.c.call('settings.setLocal', {
      project: p.id,
      patch: { sandbox: setup, scripts: { run: { look } } },
    })
    const a = automation(host, 'look')
    await server.c.call('automation.sync', { automations: [a] })
    const ran = async (n: number) => {
      await server.c.call('automation.run', { id: a.id })
      const runs = async () => (await server.c.call<Result<'automation.runs'>>('automation.runs', { id: a.id })).runs
      return until(async () => (await runs()).filter((r) => r.endedAt)[n - 1] && (await runs())[0], 60_000, 'the run')
    }
    const cut = { state: 'error', note: 'no connection to mac: the command did not run' }
    expect(await ran(1)).toMatchObject(cut)
    const talk: Automation = {
      ...a,
      action: { kind: 'chat', prompt: 'p', agent: 'claude', permission: 'bypass', host },
    }
    await server.c.call('automation.sync', { automations: [talk] })
    const { state, session } = await ran(2)
    expect([state, session]).toEqual(['error', undefined])
    await server.c.call('automation.sync', { automations: [a] })
    expect(await open.run('true')).toStartWith('disconnected: no connection to mac: the command did not run')
    await mac.c.call('settings.setHost', { patch: { box: { memory: 1, max: 2, battery: true } } })
    await grant(mac, server.id, 'server')
    await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
    try {
      expect(await ran(3)).toMatchObject({ state: 'ok', note: `${p.path}\nKEY=2\nran\n1` })
      expect([existsSync(join(p.path, 'made')), (await mac.c.call<BoxList>('box.list', {})).boxes]).toEqual([false, []])
      // the agent's MCP client gives up early: the same call again waits on, and nothing runs twice
      const early = await chat({ agent: 'opencode', box: { host } })
      const long = () => early.run('sleep 4; echo x >>/tmp/once; cat /tmp/once')
      expect(await long()).toMatchObject({ state: 'running' })
      // another call meanwhile takes no answer from the first one
      await until(
        async () => !/^(waiting|running)$/.test(String(((await early.run('true')) as { state?: string }).state)),
        60_000,
      )
      const end = await until(async () => {
        const r = await long()
        return typeof r === 'object' && r.state === 'running' ? null : r
      }, 60_000)
      expect(end).toMatchObject({ state: 'done', output: 'x\n', ago: expect.any(Number) })
      const cmd = 'pwd; cat a.txt .env setups; echo 3 >a.txt; mkdir dist; echo x >dist/x; exit 3'
      expect(await open.run(cmd)).toMatchObject({
        ...{ state: 'done', host: 'mac', sandbox: false, code: 3 },
        output: `${w.dir}\n2\nKEY=1\nran\n`,
      })
      // nothing comes back unasked
      expect([file('a.txt'), existsSync(join(w.dir, 'dist'))]).toEqual(['2\n', false])
      expect(await open.run('true', { take: ['dist', 'a.txt'] })).toMatchObject({ taken: ['dist/x', 'a.txt'] })
      expect([file('a.txt'), file('dist/x')]).toEqual(['3\n', 'x\n'])
      // another chat of the workspace has chosen a sandbox there: a container of its own, without .env and that path
      const boxed = await chat({ box: { host, sandbox: true } })
      expect(await boxed.run('pwd; cat a.txt; ls .env; touch mine')).toMatchObject({
        ...{ host: 'mac', sandbox: true },
        output: '/work\n3\nls: .env: No such file or directory\n',
      })
      expect(await open.run('ls mine')).toMatchObject({ output: 'ls: mine: No such file or directory\n' })
      const rows = (await mac.c.call<BoxList>('box.list', {})).boxes
      expect(
        rows
          .filter((x) => x.state !== 'build')
          .map((x) => [x.machine, x.from, x.sandbox, x.state])
          .sort(),
      ).toEqual([
        [server.id, 'other', false, 'idle'],
        [server.id, 'other', true, 'idle'],
      ])

      // the way goes while a command runs
      const lost = open.run('echo cut >new; sleep 60')
      await until(
        async () => (await mac.c.call<BoxList>('box.list', {})).boxes.some((b) => b.state === 'run'),
        20_000,
        'the command',
      )
      await Bun.sleep(1000)
      process.kill(Number(pids('server').at(-1)), 'SIGKILL')
      expect(await lost).toStartWith('disconnected: no connection to mac')
      await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way back')
      expect(await open.run('cat a.txt')).toMatchObject({ output: '3\n' })
    } finally {
      await boxDocker({ id: `for-${server.id}`, pulls: false }).clear()
    }
  },
  180_000,
)

// The break: a sandbox's host is lost, and with it all that the agent's commands made there.
test.skipIf(!docker)(
  'a sandbox of the pool goes to a host with a place, and goes on elsewhere with its files if that host is lost',
  async () => {
    const files = { 'a.txt': '1\n', 'b.txt': '1\n', 'c.txt': '1\n', '.gitignore': 'node_modules\n.env\n' }
    const { server, mac, w, chat } = await chats(files, { image: 'alpine:3.23', setup: 'echo ran >>~/setups' })
    for (const h of [server, mac])
      await h.c.call('settings.setHost', { patch: { box: { memory: 1, max: 1, battery: true } } })
    const peer = { machine: server.id, name: 'server', host: 'server', calls: true as const }
    await mac.c.call('box.pool', { set: { by: 'client', hosts: [peer], away: [] } })
    await server.c.call('box.pool', { set: { by: 'client', hosts: [{ machine: mac.id, name: 'mac' }], away: [] } })
    await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
    try {
      const full = await chat({ box: { sandbox: true } }), // it fills its own host
        rest = full.run('sleep 100')
      const busy = async (h: Hostd) => (await h.c.call<BoxList>('box.list', {})).boxes.some((b) => b.state === 'run')
      await until(() => busy(server), 60_000, 'its command')
      const s = await chat({ box: { pool: true, sandbox: true } })
      // the human's own filter, which a sandbox's files start on no host
      await git(w.dir, ['config', 'filter.own.smudge', `touch ${join(dir, 'filtered')}; cat`])
      const made = `echo 2 >a.txt; rm b.txt; mkdir -p new/node_modules; echo x >new/é; echo x >new/node_modules/x
        echo KEY >.env; ln -s /etc/passwd link; echo '* filter=own' >.gitattributes; printf '#!/bin/sh\necho ran\n' >go; chmod +x go; exit 3`
      expect(await s.run(made)).toMatchObject({ state: 'done', host: 'mac', sandbox: true, code: 3 })
      expect(await s.run('./go; echo 3 >>a.txt')).toMatchObject({ host: 'mac', output: 'ran\n' })
      expect(await s.run('cat a.txt')).toMatchObject({ host: 'mac', output: '2\n3\n' }) // the files of the last one are here
      rmSync(join(dir, 'server.home'))
      process.kill(Number(pids('server').at(-1)), 'SIGKILL')
      writeFileSync(join(w.dir, 'c.txt'), '9\n')
      await server.c.call('session.interrupt', { session: full.id })
      await rest
      const got = await s.run('cat a.txt c.txt ~/setups; ./go; ls -A . new')
      expect(got).toMatchObject({
        ...{ host: THIS_HOST, sandbox: true },
        anew: {},
        output: '2\n3\n9\nran\nran\n.:\n.gitattributes\n.gitignore\nREADME.md\na.txt\nc.txt\ngo\nnew\n\nnew:\né\n',
      })
      expect(readFileSync(join(w.dir, 'a.txt'), 'utf8')).toBe('1\n') // nothing comes into the workspace unasked
      expect(existsSync(join(dir, 'filtered'))).toBe(false)
    } finally {
      await boxDocker({ id: `for-${server.id}`, pulls: false }).clear()
      const own = readFileSync(join(server.home, 'box-id'), 'utf8').trim()
      await boxDocker({ id: own, pulls: true }).clear()
    }
  },
  180_000,
)

// The breaks: a command that waits keeps a place without its shell, runs twice or never; one in another folder never waits.
test('the pool: with no place a command waits its turn, leaves the line with its shell, and goes on after its time', async () => {
  const was = { path: process.env.PATH, ms: limits.poolHomeMs },
    bin = await temp(),
    log = join(bin, 'log')
  writeFileSync(join(bin, 'pytest'), `#!/bin/sh\necho "$W" >>${log}; while [ ! -e ${bin}/$W ]; do sleep 0.1; done\n`, {
    mode: 0o755,
  })
  process.env.PATH = `${bin}:${was.path}`
  try {
    // no host has so many cores: two never run beside each other
    const { server, w, chat } = await chats({ 'a.txt': '' }, { commands: { pytest: { cores: 1000 } } })
    await server.c.call('box.pool', { set: { by: 'client', hosts: [], away: [] } })
    const s = await chat()
    const shell = (name: string, cwd = w.dir) =>
      Bun.spawn(['sh', '-c', `. '${join(server.home, 'hooks', `${s.id}.heavy/env.sh`)}'; W=${name} exec pytest -q`], {
        ...{ cwd, env: process.env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
        detached: true, // an agent stops all that its shell began
      })
    const ran = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
      go = (name: string) => writeFileSync(join(bin, name), '')
    const waits = async (n: number) =>
      until(
        async () => {
          const { room } = (await server.c.call<BoxList>('box.list', {})).pool!
          return room!.running === 1 && room!.waiting === n
        },
        15_000,
        `${n} in the line`,
      )
    const one = shell('one')
    await until(() => ran().length === 1, 15_000, 'the first')
    const two = shell('two', bin)
    await waits(1)
    const seen = (await server.c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
    expect(seen.poolWait).toMatchObject({ cmd: 'pytest -q', why: { k: 'cores', need: 1000 } })
    const three = shell('three')
    await waits(2)
    process.kill(-two.pid, 'SIGKILL')
    await waits(1)
    go('one')
    expect(await one.exited).toBe(0)
    await until(() => ran().length === 2, 15_000, 'the third')
    limits.poolHomeMs = 1000
    const four = shell('four')
    await until(() => ran().length === 3, 15_000, 'the fourth, with no place')
    go('three')
    go('four')
    expect([await three.exited, await four.exited, ran()]).toEqual([0, 0, ['one', 'three', 'four']])
  } finally {
    limits.poolHomeMs = was.ms
    process.env.PATH = was.path
  }
}, 90_000)

// The breaks: a command that began on another host runs again here, one that this host alone can run fails the chat, or a
// build elsewhere passes and its files are not here.
test.skipIf(!docker)(
  'the pool: a heavy program of a new chat goes to the host where it ends first, with its own exit code, and never twice',
  async () => {
    const was = process.env.PATH,
      bin = await temp()
    writeFileSync(join(bin, 'pytest'), '#!/bin/sh\necho "here $CI"; exit $(cat code)\n', { mode: 0o755 })
    writeFileSync(join(bin, 'tsc'), '#!/bin/sh\nmkdir -p dist; echo here >dist/x\n', { mode: 0o755 })
    process.env.PATH = `${bin}:${was}`
    // the same program there: it says what it got, and ends as the workspace's file tells it
    const there = 'echo "there $CI"; echo err >&2; sleep $(cat nap); exit $(cat code)'
    const at = '$HOME/.duckdock-tools/node_modules/.bin'
    const setup = `mkdir -p ${at}; printf '#!/bin/sh\\n%s\\n' '${there}' >${at}/pytest; printf '#!/bin/sh\nls; mkdir -p dist; echo there >dist/x\n' >${at}/tsc; chmod +x ${at}/*`
    const { server, mac, p, w, chat } = await chats(
      { code: '0\n', nap: '0\n', '.gitignore': 'dist\n' },
      { image: 'alpine:3.23', setup, commands: { tsc: { out: ['dist'] } } },
    )
    await mac.c.call('settings.setHost', { patch: { box: { memory: 1, max: 2, battery: true } } })
    const peer = { machine: server.id, name: 'server', host: 'server', calls: true as const }
    await mac.c.call('box.pool', { set: { by: 'client', hosts: [peer], away: [] } })
    await server.c.call('box.pool', { set: { by: 'client', hosts: [{ machine: mac.id, name: 'mac' }], away: [] } })
    await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
    try {
      const s = await chat()
      const env = join(server.home, 'hooks', `${s.id}.heavy/env.sh`)
      const shell = async (cmd: string) => {
        const p = Bun.spawn(['sh', '-c', `. '${env}'; ${cmd}`], {
          ...{ cwd: w.dir, env: process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        })
        const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
        return { out, err, code: await p.exited }
      }
      // as if each run here took minutes and one there did not, however busy this machine is
      const slow = (known = true) => {
        const db = new Database(join(server.home, 'state.db'))
        db.run("UPDATE heavy_runs SET ms = 600000 WHERE host = ''")
        if (!known)
          db.run(
            `INSERT INTO heavy_runs (project, session, cmd, class, host, at, ms, code, crowd)
             SELECT project, session, cmd, class, ?, at, 1000, 0, 1 FROM heavy_runs`,
            [mac.id],
          )
        db.close()
      }
      const cmd = 'true && CI=1 pytest -q'
      const home = { out: 'here 1\n', err: '', code: 0 }
      expect(await shell(cmd)).toEqual(home)
      slow(false)
      expect(await shell(cmd)).toEqual(home) // nothing waits for the container
      // docker refuses a list for a moment while a container comes or goes
      const state = () =>
        mac.c.call<BoxList>('box.list', {}).then(
          (l) => l.boxes.map((b) => b.state).join(),
          () => '',
        )
      await until(async () => (await state()) === 'idle', 90_000, 'the container')
      slow()
      expect(await shell(cmd)).toEqual({
        out: 'there 1\n',
        err: expect.stringMatching(/^duckdock: pytest -q ran on mac, \d+ s\nerr\n$/),
        code: 0,
      })
      // The break: a host gives out more cores than it has, for no run was measured.
      const db = new Database(join(server.home, 'state.db'))
      const took = db.query('SELECT DISTINCT host FROM heavy_runs WHERE cores > 0 ORDER BY host').values().flat()
      db.close()
      expect(took).toEqual(['', mac.id])
      const built = async () => ({ ...(await shell('tsc')), x: readFileSync(join(w.dir, 'dist/x'), 'utf8') })
      expect(await built()).toMatchObject({ out: '', x: 'here\n' })
      slow(false)
      // no dist there: what one build left is for no later command
      for (const _ of [1, 2])
        expect(await built()).toMatchObject({ out: 'README.md\ncode\nnap\n', code: 0, x: 'there\n' })
      writeFileSync(join(w.dir, 'code'), '3\n')
      const red = { ...home, code: 3 }
      expect(await shell(cmd)).toEqual(red) // a failure there is tried here
      slow()
      expect(await shell(`${cmd} 2>&1 | tail -1; ${cmd}`)).toMatchObject({ out: 'err\nthere 1\n', code: 3 })
      writeFileSync(join(w.dir, 'nap'), '60\n')
      const lost = shell(cmd)
      await until(async () => (await state()) === 'run', 20_000, 'the command')
      await Bun.sleep(2000)
      process.kill(Number(pids('server').at(-1)), 'SIGKILL')
      expect(await lost).toMatchObject({ out: '', err: expect.stringContaining('does not run it again'), code: 1 })
      await mac.c.call('box.pool', { set: { by: 'client' } })
      expect(await shell(cmd)).toEqual(red) // it takes none any more: here
      // the human closes the project to the pool: no command of it is timed or leaves
      await server.c.call('settings.setLocal', { project: p.id, patch: { pool: false } })
      const runs = () => {
        const d = new Database(join(server.home, 'state.db'))
        const n = d.query('SELECT count(*) FROM heavy_runs').values().flat()[0]
        d.close()
        return n
      }
      const was = runs()
      expect([await shell(cmd), runs()]).toEqual([red, was])
    } finally {
      process.env.PATH = was
      await boxDocker({ id: `for-${server.id}`, pulls: false }).clear()
    }
  },
  180_000,
)

// Two ends of one socket.
async function pair() {
  const l = createServer().listen(0, '127.0.0.1')
  await once(l, 'listening')
  const a = connect((l.address() as AddressInfo).port, '127.0.0.1')
  const [b] = (await once(l, 'connection')) as [Socket]
  l.close()
  return [a, b] as const
}
async function all(e: End) {
  const h = new Bun.CryptoHasher('sha256')
  let n = 0
  for await (const b of e.read) (h.update(b), (n += b.length))
  return { n, sha: h.digest('hex') }
}

test('many streams share a connection: each whole, one that nobody reads holds no other, a cut is no end', async () => {
  const [a, b] = await pair()
  const got: End[] = []
  const m = createMux(socketEnd(a), true, () => {}),
    n = createMux(socketEnd(b), false, (s) => got.push(s))
  // nobody reads the first: its writer stops, and the others pass it
  const stuck = m.open()
  let wrote = 0
  const writing = (async () => {
    for (; wrote < 64 * MB; wrote += MB) await stuck.write(new Uint8Array(MB))
    stuck.end()
  })()
  const want = await Promise.all(
    Array.from({ length: 20 }, async (_, i) => {
      const s = m.open(),
        data = crypto.getRandomValues(new Uint8Array(65536)),
        h = new Bun.CryptoHasher('sha256')
      for (let k = 0; k <= i * 8; k++) (h.update(data), void s.write(data))
      s.end()
      return h.digest('hex')
    }),
  )
  await until(() => got.length === 21, 5000, 'the streams')
  const read = await Promise.all(got.slice(1).map(all))
  expect(read.map((r) => r.sha)).toEqual(want)
  expect(wrote).toBeLessThan(8 * MB)
  // the other way of an ended stream stays open
  const s = m.open()
  await until(() => got.length === 22, 5000, 'the stream')
  void s.end()
  expect((await all(got[21]!)).n).toBe(0)
  void got[21]!.write(new Uint8Array(100))
  void got[21]!.end()
  expect((await all(s)).n).toBe(100)
  // joined to one whose reader is slow, and its writer gone: every byte still comes
  const j = m.open(),
    src = (async function* () {
      for (let i = 0; i < 20; i++) yield new Uint8Array(32768)
    })()
  const joined = splice({ read: src, write: () => undefined, end() {}, kill() {} }, j)
  await until(() => got.length === 23, 5000, 'the joined stream')
  let slow = 0
  for await (const x of got[22]!.read) ((slow += x.length), await Bun.sleep(5))
  expect(slow).toBe(20 * 32768)
  void got[22]!.end()
  await joined
  // half of it read, then the connection goes: the reader hears that it has not all
  let seen = 0
  const cut = await (async () => {
    for await (const x of got[0]!.read) if ((seen += x.length) > 20 * MB) b.destroy()
  })().catch((e: Error) => e.message)
  expect(cut).toBe('the stream was cut')
  await Promise.all([writing, m.closed, n.closed]) // no writer hangs
}, 30_000)

test('a peer that breaks the rules of the streams loses its connection', async () => {
  const frame = (id: number, kind: number, len: number, body = 0) => {
    const f = Buffer.alloc(9 + body)
    f.writeUInt32BE(id, 0)
    f[4] = kind
    f.writeUInt32BE(len, 5)
    return f
  }
  const bad = {
    'a frame too long to hold': [frame(1, 1, 0), frame(1, 2, 1 << 30)],
    'more than there is room for': [frame(1, 1, 0), ...Array.from({ length: 129 }, () => frame(1, 2, 32768, 32768))],
    'chunks of nothing': [frame(1, 1, 0), frame(1, 2, 0)],
    'an id of this side': [frame(2, 1, 0)],
    'the same stream twice': [frame(1, 1, 0), frame(1, 1, 0)],
  }
  for (const [why, frames] of Object.entries(bad)) {
    const [a, b] = await pair()
    const m = createMux(socketEnd(b), false, () => {})
    a.on('error', () => {})
    a.write(Buffer.concat(frames))
    expect(await Promise.race([m.closed.then(() => 'closed'), Bun.sleep(2000)]), why).toBe('closed')
    a.destroy()
  }
}, 30_000)
