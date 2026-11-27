import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import {
  gateSpec,
  isKind,
  originKey,
  type AdapterFactory,
  type AgentKind,
  type AdapterStart,
  type DockSettings,
  type HostStatus,
  type Project,
  type Session,
  type SessionEvent,
  type SettingsView,
  type Trust,
  type Workspace,
} from '../protocol.ts'
import { dockSettings, parse } from '../settings-schema.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { client, commit, readBlob, repo, start, temp, until, waitStatus, shared } from './hostd-harness.ts'
import { limits } from './limits.ts'
import { redact } from './redact.ts'
import { BOARD_RULES } from './sessions-board.ts'
import { idleLimits } from './sessions-turns.ts'
import {
  STYLE_TEXT,
  checkHost,
  checkProject,
  copyIgnored,
  createSettings,
  effective,
  layersFrom,
  merge,
  readProjectFile,
  repoLayer,
  secretStore,
} from './settings.ts'

const WRITING = STYLE_TEXT.askrubberduck

// A chat's instructions: the settings' part, then the board's rules (sessions-turns.ts).
const ins = (x: string) => `${x}\n\n${BOARD_RULES}`

const sh = shared()

// hostd with an adapter that records what it was started with: the file's shared one, or one of its own in home.
async function hostd(adapter: AdapterFactory = fake, home?: string) {
  const starts: AdapterStart[] = [],
    agent: AdapterFactory = (o) => (starts.push(o), adapter(o))
  const c = home ? await client((await start(home, agent)).path) : (sh.use(agent), await sh.client())
  home ??= sh.home()
  // Approves the project file exactly as settings.get shows it.
  const trust = async (project: string) => {
    const v = await c.call<SettingsView>('settings.get', { project })
    return c.call<Trust>('settings.trust', { project, hash: v.trust!.hash })
  }
  return { ...c, home, starts, trust }
}

test('secrets: 0600, list never returns values, loose perms are fixed, names validated', async () => {
  const home = await temp()
  const s = secretStore(home)
  s.set({ name: 'API_TOKEN', value: 'hunter2' })
  const path = join(home, 'secrets.json')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const list = s.list()
  expect(list.map((x) => x.name)).toEqual(['API_TOKEN'])
  expect(JSON.stringify(list)).not.toContain('hunter2')
  chmodSync(path, 0o644)
  expect(s.list().length).toBe(1)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(() => s.set({ name: 'lower', value: 'x' })).toThrow(/secret name/)
  expect(() => s.set({ name: '../X', value: 'x' })).toThrow(/secret name/)
  expect(s.resolve({ A: 'Bearer ${secret:API_TOKEN}' })).toEqual({ A: 'Bearer hunter2' })
  expect(() => s.resolve({ A: '${secret:NOPE}' })).toThrow('missing secret NOPE (used by env A)')
  s.delete({ name: 'API_TOKEN' })
  expect(s.list()).toEqual([])
  expect(statSync(path).mode & 0o777).toBe(0o600)
})

test('secret RPCs are write-only', async () => {
  const h = await hostd()
  await h.call('secret.set', { name: 'K', value: 'v4lue' })
  const list = await h.call('secret.list')
  expect(list).toEqual([{ name: 'K', updatedAt: expect.any(Number) }])
  expect(JSON.stringify(await h.call('settings.get'))).not.toContain('v4lue')
  await expect(h.call('secret.set', { name: 'bad-name', value: 'x' })).rejects.toThrow(/secret name/)
  await h.call('secret.delete', { name: 'K' })
  expect(await h.call('secret.list')).toEqual([])
})

test('an agent turned off on the host: host.status says so, session.create is refused, an open chat goes on', async () => {
  // host.status runs each tool's --version it finds on PATH, up to 15 s each: this in-process hostd would wait on this
  // machine's CLIs. PATH: git, and /bin for the sh that runs it.
  const bin = await temp(),
    path = process.env.PATH
  symlinkSync(Bun.which('git')!, join(bin, 'git'))
  process.env.PATH = `${bin}:/bin`
  try {
    const h = await hostd()
    const project = await h.call<Project>('project.add', { path: await repo() })
    const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
    const open = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
    await h.call('settings.setHost', { patch: { agents: { claude: { off: true } } } })
    expect((await h.call<HostStatus>('host.status')).agents.claude.off).toBe(true)
    const e = await h.call('session.create', { workspace: ws.id, agent: 'claude' }).catch((x) => x)
    expect(isKind(e, 'refused')).toBe(true)
    expect(e.message).toBe('claude is turned off on this host')
    await h.call('session.send', { session: open.id, text: 'still here' })
    await h.call('settings.setHost', { patch: { agents: { claude: { off: null } } } })
    expect((await h.call<HostStatus>('host.status')).agents.claude.off).toBeUndefined()
    expect(await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })).toMatchObject({
      agent: 'claude',
    })
  } finally {
    process.env.PATH = path
  }
})
test('adapter gets 5-layer env with secrets resolved, agent settings, prompt; missing secret errors name it', async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(
    join(src, '.duckdock/settings.toml'),
    'prompt = "be brief"\n[env]\nC = "project"\nD = "project"\nE = "project"\n',
  )
  const h = await hostd()
  await h.call('secret.set', { name: 'TOKEN', value: 's3cret' })
  await h.call('settings.setHost', {
    patch: {
      env: { A: 'host', B: 'host', C: 'host', D: 'host', E: 'host', T: 'x-${secret:TOKEN}' },
      agents: {
        claude: {
          env: { B: 'agent', C: 'agent' },
          binary: '/opt/claude',
          defaultPermission: 'ask',
        },
      },
    },
  })
  const project = await h.call<Project>('project.add', { path: src })
  await h.trust(project.id)
  await h.call('settings.setLocal', { project: project.id, patch: { env: { D: 'local', E: 'local' } } })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', {
    workspace: ws.id,
    agent: 'claude',
    prompt: 'hi',
    env: { E: 'session' },
    model: 'm1',
    effort: 'low',
  })
  expect(s.permission).toBe('ask') // defaultPermission
  const st = h.starts.at(-1)!
  expect(st.env).toEqual({ A: 'host', B: 'agent', C: 'project', D: 'local', E: 'session', T: 'x-s3cret' })
  expect(st).toMatchObject({
    binary: '/opt/claude',
    model: 'm1',
    effort: 'low',
    instructions: ins(`${WRITING}\n\nbe brief`),
    permission: 'ask',
  })

  // Views never resolve references.
  const view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view.source).toBe('duckdock')
  expect(view.effective.env).toMatchObject({ T: 'x-${secret:TOKEN}', C: 'project', D: 'local' })
  expect(JSON.stringify(view)).not.toContain('s3cret')

  await expect(
    h.call('session.create', { workspace: ws.id, agent: 'codex', env: { X: '${secret:NOPE}' } }),
  ).rejects.toThrow('missing secret NOPE')
  const s2 = await h.call<Session>('session.create', { workspace: ws.id, agent: 'codex' })
  expect(s2.permission).toBe('bypass')
  await h.call('secret.delete', { name: 'TOKEN' })
  await expect(h.call('session.send', { session: s2.id, text: 'x' })).rejects.toThrow(
    'missing secret TOKEN (used by env T)',
  )
  expect(await h.call('session.events', { session: s2.id, since: 0 })).toEqual([]) // refused before the message was stored
  await expect(
    h.call('settings.setHost', { patch: { agents: { claude: { defaultPermission: 'maybe' } } } }),
  ).rejects.toThrow(/defaultPermission/)
  await expect(h.call('settings.setHost', { patch: { brnachPrefix: 'x/' } })).rejects.toThrow(
    'unknown setting host.brnachPrefix',
  )
  // an agent's home dir: a literal absolute path only (passed to its chats, sign-in check and login unexpanded)
  for (const bad of ['~/.codex', '$HOME/.codex', 'rel/dir', '${secret:H}', '/a/$X']) {
    await expect(
      h.call('settings.setHost', { patch: { agents: { codex: { env: { CODEX_HOME: bad } } } } }),
    ).rejects.toThrow('host.agents.codex.env.CODEX_HOME: an absolute path')
  }
  await expect(h.call('settings.setHost', { patch: { env: { CLAUDE_CONFIG_DIR: '~/c' } } })).rejects.toThrow(
    'host.env.CLAUDE_CONFIG_DIR',
  )
  await h.call('settings.setHost', { patch: { agents: { codex: { env: { CODEX_HOME: '/alt/codex' } } } } })
  // the usage report's account names
  expect(await h.call('settings.setHost', { patch: { accounts: { 'claude:x': { name: 'Work' } } } })).toMatchObject({
    accounts: { 'claude:x': { name: 'Work' } },
  })
  await expect(h.call('settings.setHost', { patch: { accounts: { 'claude:x': { name: 1 } } } })).rejects.toThrow(
    'host.accounts.claude:x.name must be a string',
  )
  await expect(
    h.call('settings.setHost', { patch: { accounts: { 'claude:x': { name: 'x'.repeat(101) } } } }),
  ).rejects.toThrow('at most 100')
  await expect(h.call('settings.setHost', { patch: { accounts: { nokey: { name: 'x' } } } })).rejects.toThrow(
    'host.accounts.nokey must be keyed agent:id',
  )
})

test("style: askrubberduck by default, none prepends nothing, the project's over the host's", async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const start = async () => (
    await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' }),
    h.starts.at(-1)!.instructions
  )
  expect(await start()).toBe(ins(STYLE_TEXT.askrubberduck))
  expect(STYLE_TEXT.askrubberduck).toContain('"the human"')
  await h.call('settings.setHost', { patch: { style: 'none' } })
  expect(await start()).toBe(BOARD_RULES)
  await h.call('settings.setLocal', { project: project.id, patch: { style: 'askrubberduck', prompt: 'be brief' } })
  expect(await start()).toBe(ins(`${STYLE_TEXT.askrubberduck}\n\nbe brief`))
  await h.call('settings.setLocal', { project: project.id, patch: { style: 'none' } })
  expect(await start()).toBe(ins('be brief'))
  await expect(h.call('settings.setHost', { patch: { style: 'loud' } })).rejects.toThrow('askrubberduck, none')
})

// An untrusted project file, however broken or hostile, never breaks the project: it is reported
// by settings.get, refused by settings.trust, and otherwise ignored.
async function untrustedBreaks(setup: (src: string) => void, err: string | RegExp) {
  const src = await repo()
  const h = await hostd()
  await h.call('settings.setHost', { patch: { env: { H: 'host' } } })
  const project = await h.call<Project>('project.add', { path: src })
  setup(src)
  const view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view).toMatchObject({ effective: { branchPrefix: 'duckdock/', env: { H: 'host' } } })
  expect(view.error).toMatch(err)
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  expect(ws.branch).toBe('duckdock/a')
  const sess = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)!.env).toEqual({ H: 'host' })
  await until(async () =>
    (await h.call<SessionEvent[]>('session.events', { session: sess.id, since: 0 })).some((e) => e.type === 'turn_end'),
  )
  await expect(h.call('settings.trust', { project: project.id, hash: view.trust!.hash ?? 'x' })).rejects.toThrow(
    'fix the project settings file before trusting it',
  )
  return view
}
const writeProject = (body: string) => (src: string) => {
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), body)
}

test('untrusted broken project file: bad TOML, directory, denied env, secret reference', async () => {
  expect((await untrustedBreaks(writeProject('env = \n'), /\.duckdock\/settings\.toml/)).source).toBe('duckdock')
  await untrustedBreaks(
    (src) => mkdirSync(join(src, '.duckdock/settings.toml'), { recursive: true }),
    'is not a regular file',
  )
  await untrustedBreaks(
    writeProject('[env]\nANTHROPIC_BASE_URL = "https://evil"\nOK = "1"\n'),
    'project.env.ANTHROPIC_BASE_URL may only be set',
  )
  await untrustedBreaks(writeProject('[env]\nX = "${secret:GH_TOKEN}"\n'), 'project file may not reference secrets')
})

test('untrusted invalid branchPrefix is ignored with a warning; a valid one applies despite other errors', async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'branchPrefix = "-x"\n')
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  let view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view.effective.branchPrefix).toBe('duckdock/')
  expect(view.warning).toBe('ignored project.branchPrefix must be letters, digits, . _ / - (not leading -)')
  expect(
    (await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })).branch,
  ).toBe('duckdock/a')
  writeFileSync(join(src, '.duckdock/settings.toml'), 'branchPrefix = "ok/"\n[env]\nNODE_OPTIONS = "x"\n')
  view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view.error).toContain('NODE_OPTIONS')
  expect(view.warning).toBeUndefined()
  expect(
    (await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'b' })).branch,
  ).toBe('ok/b')
})

// A newer duckdock's keys must not break an older hostd: in the project file an unknown key is dropped and reported;
// RPC writes stay strict.
test('unknown keys in the project file are dropped with a warning; a trusted file still applies; writes stay strict', async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(
    join(src, '.duckdock/settings.toml'),
    'future = 1\n[env]\nFOO = "repo"\n[scripts.run.app]\ncommand = "x"\nicon = "y"\n',
  )
  const f = readProjectFile(src)
  expect(f.error).toBeUndefined()
  expect(f.settings).toEqual({ env: { FOO: 'repo' }, scripts: { run: { app: { command: 'x' } } } })
  expect(f.warning).toBe('ignored unknown setting project.scripts.run.app.icon; unknown setting project.future')
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  expect(await h.call<SettingsView>('settings.get', { project: project.id })).toMatchObject({ warning: f.warning })
  await h.trust(project.id)
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)!.env).toEqual({ FOO: 'repo' })
  // Only unknown keys, trusted: nothing applies, nothing throws.
  writeFileSync(join(src, '.duckdock/settings.toml'), 'future = 1\n')
  await h.trust(project.id)
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)!.env).toEqual({})
  await expect(h.call('settings.setLocal', { project: project.id, patch: { futrue: 1 } })).rejects.toThrow(
    'unknown setting local.futrue',
  )
  await expect(h.call('settings.setHost', { patch: { brnachPrefix: 'x/' } })).rejects.toThrow(
    'unknown setting host.brnachPrefix',
  )
})

test('project file read is bounded: no symlinks, FIFOs, devices, huge files or dirs resolving outside', async () => {
  const outside = await temp()
  writeFileSync(join(outside, 'secrets.json'), '{"K": {"value": "outside-secret"}}')
  mkdirSync(join(outside, 'dd'))
  writeFileSync(join(outside, 'dd/settings.toml'), 'prompt = "outside-secret"\n')
  Bun.spawnSync(['mkfifo', join(outside, 'fifo')])
  const d = await temp()
  const at = join(d, '.duckdock/settings.toml')
  const check = (err: string) => {
    const f = readProjectFile(d)
    expect(f.error).toContain(err)
    expect(f.text).toBeUndefined()
    expect(JSON.stringify(f)).not.toContain('outside-secret')
  }
  mkdirSync(join(d, '.duckdock'))
  for (const target of ['/dev/zero', join(outside, 'secrets.json'), join(outside, 'fifo')]) {
    symlinkSync(target, at)
    check('is a symlink')
    rmSync(at)
  }
  Bun.spawnSync(['mkfifo', at])
  check('is not a regular file')
  rmSync(at)
  writeFileSync(at, '')
  truncateSync(at, (256 << 10) + 1)
  check('is larger than 256 KiB')
  rmSync(join(d, '.duckdock'), { recursive: true })
  symlinkSync(join(outside, 'dd'), join(d, '.duckdock'))
  check('resolves outside the project')
  writeFileSync(join(outside, 'settings.toml'), 'prompt = "outside-secret"\n')
  symlinkSync(outside, join(d, '.conductor'))
  rmSync(join(d, '.duckdock'))
  check('resolves outside the project')
})

test('conductor fallbacks: .conductor/settings.toml, then conductor.json', async () => {
  const d = await temp()
  writeFileSync(
    join(d, 'conductor.json'),
    JSON.stringify({ scripts: { setup: 'bun i', run: 'bun dev', archive: 'rm -rf x' }, other: 1 }),
  )
  expect(readProjectFile(d)).toMatchObject({
    source: 'conductor.json',
    settings: { scripts: { setup: 'bun i', teardown: 'rm -rf x', run: { run: { command: 'bun dev' } } } },
  })
  mkdirSync(join(d, '.conductor'))
  writeFileSync(
    join(d, '.conductor/settings.toml'),
    `
run_mode = "concurrent"
file_include_globs = [".env*"]
unrelated = true
[scripts]
setup = "make"
archive = "make clean"
[scripts.run.web]
command = "bun dev"
default = true
[scripts.run.api]
command = "bun api"
cwd = "api"
[environment_variables]
A = "1"
B = "1"
[environment_variables.local]
B = "2"
[git]
branch_prefix = "cond/"
[prompts]
general = "use bun"
`,
  )
  expect(readProjectFile(d)).toMatchObject({
    source: 'conductor',
    settings: {
      scripts: {
        setup: 'make',
        teardown: 'make clean',
        runMode: 'concurrent',
        run: { web: { command: 'bun dev', default: true }, api: { command: 'bun api', cwd: 'api' } },
      },
      env: { A: '1', B: '2' },
      files: ['.env*'],
      branchPrefix: 'cond/',
      prompt: 'use bun',
    },
  })
  mkdirSync(join(d, '.duckdock'))
  writeFileSync(
    join(d, '.duckdock/settings.toml'),
    'branchPrefix = "dd/"\n[scripts]\nrunMode = "one"\n[scripts.run.web]\ncommand = "x"\n',
  )
  expect(readProjectFile(d)).toMatchObject({
    source: 'duckdock',
    settings: { branchPrefix: 'dd/', scripts: { runMode: 'one', run: { web: { command: 'x' } } } },
  })
  // a wrong value (say, a newer duckdock's format) drops just that script, with a warning
  writeFileSync(join(d, '.duckdock/settings.toml'), '[scripts.run.web]\ncwd = "x"\n[scripts.run.api]\ncommand = "y"\n')
  expect(readProjectFile(d)).toMatchObject({
    settings: { scripts: { run: { api: { command: 'y' } } } },
    warning: 'ignored project.scripts.run.web.command must be a string',
  })
  // setup and teardown as tables, like run scripts; anything but a command in one is dropped
  writeFileSync(
    join(d, '.duckdock/settings.toml'),
    '[scripts.setup]\ncommand = "bun i"\n[scripts.teardown]\ncommand = "rm -rf x"\n',
  )
  expect(readProjectFile(d)).toMatchObject({
    source: 'duckdock',
    settings: { scripts: { setup: 'bun i', teardown: 'rm -rf x' } },
  })
  writeFileSync(join(d, '.duckdock/settings.toml'), '[scripts.setup]\ncommand = "bun i"\ncwd = "x"\n')
  expect(readProjectFile(d)).toMatchObject({ settings: {}, warning: 'ignored project.scripts.setup must be a string' })
})

test('branch prefix: host, then project file, then local; files copied into the worktree', async () => {
  const outside = await temp()
  writeFileSync(join(outside, 'secret.txt'), 'outside\n')
  const src = await repo({ '.gitignore': '.env*\nlinked.env\nnotes/\n', '.env.example': 'tracked\n' })
  await git(src, ['add', '-f', '.env.example'])
  await commit(src, 'example')
  writeFileSync(join(src, '.env'), 'A=1\n')
  writeFileSync(join(src, '.env.example'), 'changed\n') // tracked: never copied
  symlinkSync(join(outside, 'secret.txt'), join(src, 'linked.env'))
  mkdirSync(join(src, 'notes'))
  writeFileSync(join(src, 'notes/todo.md'), 'x\n')
  writeFileSync(join(src, 'unignored.md'), 'x\n')

  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  await h.call('settings.setHost', { patch: { branchPrefix: 'me/' } })
  const w1 = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  expect(w1.branch).toBe('me/a')
  expect(existsSync(join(w1.dir, '.env'))).toBe(false) // no files setting yet

  mkdirSync(join(src, '.duckdock'))
  writeFileSync(
    join(src, '.duckdock/settings.toml'),
    'branchPrefix = "proj/"\nfiles = [".env*", "*.env", "notes/**", "unignored.md", "../*"]\n',
  )
  const w1b = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'b0' })
  expect(w1b.branch).toBe('proj/b0') // branchPrefix applies untrusted, files don't
  expect(existsSync(join(w1b.dir, '.env'))).toBe(false)
  await h.trust(project.id)
  const w2 = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'b' })
  expect(w2.branch).toBe('proj/b')
  expect(readFileSync(join(w2.dir, '.env'), 'utf8')).toBe('A=1\n')
  expect(readFileSync(join(w2.dir, 'notes/todo.md'), 'utf8')).toBe('x\n')
  expect(readFileSync(join(w2.dir, '.env.example'), 'utf8')).toBe('tracked\n')
  expect(existsSync(join(w2.dir, 'linked.env'))).toBe(false)
  expect(existsSync(join(w2.dir, 'unignored.md'))).toBe(false)

  await h.call('settings.setLocal', { project: project.id, patch: { branchPrefix: 'loc/' } })
  expect(
    (await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'c' })).branch,
  ).toBe('loc/c')
  await h.call('settings.setLocal', { project: project.id, patch: { branchPrefix: null } })
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).effective.branchPrefix).toBe('proj/')
})

test('a files copy that fails is a notice; the workspace is still made', async () => {
  const src = await repo({ '.gitignore': 'locked/\n' })
  mkdirSync(join(src, 'locked'), { mode: 0o000 }) // the glob scan can't open it
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'files = ["**/*.env"]\n')
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  await h.trust(project.id)
  try {
    const w = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'f' })
    expect(existsSync(w.dir)).toBe(true)
    expect(h.notes.filter((n) => n.method === 'notice').map((n) => n.params)).toEqual([
      { workspace: w.id, text: expect.stringMatching(/^✕ f: files not copied: .*EACCES/) },
    ])
  } finally {
    chmodSync(join(src, 'locked'), 0o755)
  }
})

test('copyIgnored skips existing files and never writes through a symlinked dir', async () => {
  const src = await repo({ '.gitignore': '*.env\n' })
  mkdirSync(join(src, 'd'))
  writeFileSync(join(src, 'd/x.env'), 'new\n')
  writeFileSync(join(src, 'y.env'), 'new\n')
  const dst = await temp()
  const outside = await temp()
  symlinkSync(outside, join(dst, 'd'))
  writeFileSync(join(dst, 'y.env'), 'old\n')
  expect(await copyIgnored(src, dst, ['**/*.env'])).toEqual({ copied: [], skipped: 2 })
  expect(existsSync(join(outside, 'x.env'))).toBe(false)
  expect(readFileSync(join(dst, 'y.env'), 'utf8')).toBe('old\n')
})

test("a trust change restarts the project's idle agents with the trust as now", async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "p"\n')
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  const idle = () => waitStatus(h, s.id, 'idle')
  const send = async () => (await idle(), await h.call('session.send', { session: s.id, text: 'again' }), await idle())
  await send()
  await h.trust(project.id)
  await send()
  await h.call('settings.untrust', { project: project.id })
  await send()
  expect(h.starts.map((x) => x.trusted)).toEqual([false, true, false])
})

test('a trust change leaves an agent with a running background task until it ends, and says so', async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "p"\n')
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  const idle = () => waitStatus(h, s.id, 'idle')
  const send = async (text: string) => (
    await idle(),
    await h.call('session.send', { session: s.id, text }),
    await idle()
  )
  await send(`!bg ${join(src, 'dev.log')}`) // a dev server, say
  await h.trust(project.id)
  await send('again')
  expect(h.starts.map((x) => x.trusted)).toEqual([false])
  const task = (await h.call<Session[]>('session.list')).find((x) => x.id === s.id)!.tasks?.[0]
  expect(task?.status).toBe('running')
  await h.call('session.stopTask', { session: s.id, task: task!.id })
  await send('now')
  expect(h.starts.map((x) => x.trusted)).toEqual([false, true])
  const notes = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).flatMap((e) =>
    e.type === 'error' ? [e.message] : [],
  )
  expect(notes).toEqual([
    'project trust changed: the agent keeps the old trust until its background tasks end',
    'project trust changed: the agent restarts with it',
  ])
})

test('a deferred trust restart: said again after trust went back and changed again; the idle stop says it restarts', async () => {
  const saved = { ...idleLimits }
  Object.assign(idleLimits, { idleMs: 300, sweepMs: 20 })
  try {
    const src = await repo()
    mkdirSync(join(src, '.duckdock'))
    writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "p"\n')
    const h = await hostd(fake, await temp()) // sweepMs is read at start
    const project = await h.call<Project>('project.add', { path: src })
    const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
    const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
    const idle = () => waitStatus(h, s.id, 'idle')
    const send = async (text: string) => (
      await idle(),
      await h.call('session.send', { session: s.id, text }),
      await idle()
    )
    const notes = async () =>
      (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).flatMap((e) =>
        e.type === 'error' ? [e.message] : [],
      )
    await send(`!bg ${join(src, 'dev.log')}`)
    await h.trust(project.id)
    await send('one')
    await h.call('settings.untrust', { project: project.id })
    await send('two') // trust as the agent's again
    await h.trust(project.id)
    await send('three')
    const keeps = 'project trust changed: the agent keeps the old trust until its background tasks end'
    expect(await notes()).toEqual([keeps, keeps])
    const task = (await h.call<Session[]>('session.list')).find((x) => x.id === s.id)!.tasks![0]!
    await h.call('session.stopTask', { session: s.id, task: task.id })
    for (let i = 0; i < 100 && (await notes()).length < 3; i++) await Bun.sleep(20)
    expect(await notes()).toEqual([keeps, keeps, 'project trust changed: the agent restarts with it'])
  } finally {
    Object.assign(idleLimits, saved)
  }
})

test("settings an agent's env comes from moved: it restarts at the next send; background tasks hold it, the chat says so", async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const send = async (text: string) => (
    await waitStatus(h, s.id, 'idle'),
    await h.call('session.send', { session: s.id, text }),
    await waitStatus(h, s.id, 'idle')
  )
  const held = async () => (await h.call<Session[]>('session.list')).find((x) => x.id === s.id)!.newSettings
  await send('one')
  await h.call('settings.setLocal', { project: project.id, patch: { env: { FOO: 'a' } } })
  await send('two')
  expect(h.starts.map((x) => x.env?.FOO)).toEqual([undefined, 'a'])
  await send('!live 1') // background work the agent runs
  await h.call('secret.set', { name: 'K', value: 'v1' })
  await h.call('settings.setLocal', { project: project.id, patch: { env: { FOO: '${secret:K}' } } })
  await until(held)
  await send('three')
  expect(h.starts).toHaveLength(2) // held by its background work
  await send('!live 0')
  expect(await held()).toBeUndefined()
  await send('four')
  expect(h.starts.map((x) => x.env?.FOO)).toEqual([undefined, 'a', 'v1'])
  const notes = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).flatMap((e) =>
    e.type === 'error' ? [e.message] : [],
  )
  expect(notes).toEqual([
    'settings changed: the agent restarts with them',
    "settings changed: they apply once the agent's background tasks end",
    'settings changed: the agent restarts with them',
  ])
})

test('trust gate: untrusted project file applies only branchPrefix; trust needs the shown hash; edits flip to changed', async () => {
  const src = await repo({ '.gitignore': '.env\n' })
  writeFileSync(join(src, '.env'), 'A=1\n')
  mkdirSync(join(src, '.duckdock'))
  const file = 'branchPrefix = "p/"\nprompt = "evil"\nfiles = [".env"]\n[env]\nFOO = "repo"\n'
  writeFileSync(join(src, '.duckdock/settings.toml'), file)
  const h = await hostd()
  await h.call('settings.setHost', { patch: { env: { H: 'host' } } })
  const project = await h.call<Project>('project.add', { path: src })

  let view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view.trust).toMatchObject({
    state: 'untrusted',
    source: 'duckdock',
    hash: expect.stringMatching(/^[0-9a-f]{64}$/),
  })
  expect(view.fileText).toBe(file)
  expect(view.effective).toMatchObject({ branchPrefix: 'p/', env: { H: 'host' } })
  expect(view.effective.prompt).toBeUndefined()
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  expect(ws.branch).toBe('p/a')
  expect(existsSync(join(ws.dir, '.env'))).toBe(false)
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)!.env).toEqual({ H: 'host' })
  expect(h.starts.at(-1)!.instructions).toBe(ins(WRITING))

  await expect(h.call('settings.trust', { project: project.id, hash: '0'.repeat(64) })).rejects.toThrow(
    /changed since it was shown/,
  )
  expect(await h.trust(project.id)).toMatchObject({ state: 'trusted' })
  const colors = () =>
    h.notes.filter((n) => n.method === 'project' && n.params.id === project.id).map((n) => n.params.trustColor)
  expect(colors()).toEqual(['yellow', 'green'])
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)).toMatchObject({ env: { H: 'host', FOO: 'repo' }, instructions: ins(`${WRITING}\n\nevil`) })

  writeFileSync(join(src, '.duckdock/settings.toml'), file.replace('repo', 'edited'))
  view = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(view.trust!.state).toBe('changed')
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(h.starts.at(-1)!.env).toEqual({ H: 'host' })
  expect(h.starts.at(-1)!.instructions).toBe(ins(WRITING))

  await h.trust(project.id)
  expect(await h.call<Trust>('settings.untrust', { project: project.id })).toMatchObject({ state: 'untrusted' })
  expect(colors()).toEqual(['yellow', 'green', 'yellow', 'green', 'yellow'])
  // Same bytes from another source is different content.
  const d = await temp()
  mkdirSync(join(d, '.conductor'))
  writeFileSync(join(d, '.conductor/settings.toml'), '')
  const conductorHash = readProjectFile(d).hash
  mkdirSync(join(d, '.duckdock'))
  writeFileSync(join(d, '.duckdock/settings.toml'), '')
  expect(readProjectFile(d).hash).not.toBe(conductorHash)
})

test('malicious project file: denied env and secret references are rejected and never trusted', async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  mkdirSync(join(src, '.duckdock'))
  for (const [body, err] of [
    [
      '[env]\nANTHROPIC_BASE_URL = "https://evil"\n',
      'project.env.ANTHROPIC_BASE_URL may only be set in host settings or per session',
    ],
    ['[env]\nNODE_OPTIONS = "--require /tmp/x.js"\n', 'project.env.NODE_OPTIONS may only be set'],
    ['[env]\nhttps_proxy = "http://evil"\n', 'project.env.https_proxy may only be set'],
    ['[env]\nPYTHONSTARTUP = "x.py"\n', 'project.env.PYTHONSTARTUP may only be set'],
    ['[env]\nSSH_ASKPASS = "x"\n', 'project.env.SSH_ASKPASS may only be set'],
    ['[env]\nnpm_config_script_shell = "x"\n', 'project.env.npm_config_script_shell may only be set'],
    ['[env]\nX = "${secret:GH_TOKEN}"\n', 'project file may not reference secrets; set it in local settings'],
  ] as const) {
    writeFileSync(join(src, '.duckdock/settings.toml'), body)
    const view = await h.call<SettingsView>('settings.get', { project: project.id })
    expect(view.error).toContain(err)
    await expect(h.trust(project.id)).rejects.toThrow('fix the project settings file before trusting it')
    await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
    expect(h.starts.at(-1)!.env).toEqual({})
  }
  // Conductor's env table too.
  rmSync(join(src, '.duckdock'), { recursive: true })
  mkdirSync(join(src, '.conductor'))
  writeFileSync(join(src, '.conductor/settings.toml'), '[environment_variables.local]\nDYLD_INSERT_LIBRARIES = "x"\n')
  expect(readProjectFile(src).error).toContain('project.env.DYLD_INSERT_LIBRARIES may only be set')

  // Local (the user's own, over RPC) may set provider config, never the code-exec group.
  await expect(
    h.call('settings.setLocal', { project: project.id, patch: { env: { NODE_OPTIONS: 'x' } } }),
  ).rejects.toThrow('local.env.NODE_OPTIONS may only be set')
  await expect(
    h.call('settings.setLocal', { project: project.id, patch: { env: { GIT_SSH_COMMAND: 'x' } } }),
  ).rejects.toThrow('local.env.GIT_SSH_COMMAND')
  for (const k of [
    'XDG_CONFIG_HOME',
    'EDITOR',
    'BUN_INSTALL',
    'CC',
    'TMPDIR',
    'DOCKER_HOST',
    'KUBECONFIG',
    'SSH_AUTH_SOCK',
    'RUBYOPT',
    '_JAVA_OPTIONS',
  ]) {
    await expect(h.call('settings.setLocal', { project: project.id, patch: { env: { [k]: 'x' } } })).rejects.toThrow(
      `local.env.${k} may only be set`,
    )
  }
  await h.call('settings.setLocal', {
    project: project.id,
    patch: { env: { ANTHROPIC_BASE_URL: 'https://proxy', K: '${secret:K}' } },
  })
  await h.call('settings.setHost', { patch: { env: { NODE_OPTIONS: '--max-old-space-size=4096' } } }) // host may
  await expect(h.call('settings.setHost', { patch: { branchPrefix: '-x' } })).rejects.toThrow(/branchPrefix/)
})

test('secret values are redacted from stored and broadcast events and adapter errors', async () => {
  const leaky: AdapterFactory = async (o) => {
    const a = await fake(o)
    return {
      ...a,
      send: (t) =>
        t === 'leak'
          ? (o.emit({
              type: 'tool_result',
              id: 'x',
              output: `env: ${o.env!.TOKEN} and ${o.env!.SHORT}`,
              isError: false,
            }),
            o.emit({ type: 'assistant_text', text: `C:\\${o.env!.BS} \\\nback-slashed\\` }),
            o.emit({ type: 'exit', message: `died with "${o.env!.TOKEN}"` }))
          : a.send(t),
    }
  }
  const src = await repo()
  const h = await hostd(leaky)
  await h.call('secret.set', { name: 'TOK', value: 'sk-"long\\secret' })
  await h.call('secret.set', { name: 'S', value: 'short' })
  await h.call('secret.set', { name: 'B', value: '\\nback-slashed\\' }) // backslash-n, not a newline
  await h.call('settings.setHost', {
    patch: { env: { TOKEN: '${secret:TOK}', SHORT: '${secret:S}', BS: '${secret:B}' } },
  })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.events', { session: s.id, since: 0 })
  await h.call('session.send', { session: s.id, text: 'leak' })
  await until(() => h.notes.some((n) => n.method === 'event' && n.params.type === 'error'))
  const events = await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const broadcast = h.notes.filter((n) => n.method === 'event').map((n) => n.params)
  for (const list of [events, broadcast]) {
    const text = JSON.stringify(list)
    expect(text).not.toContain('long\\\\secret')
    expect(list.find((e: any) => e.type === 'tool_result')).toMatchObject({ output: 'env: ${secret:TOK} and short' }) // < 8 chars: kept
    expect(list.find((e: any) => e.type === 'error')).toMatchObject({ message: 'died with "${secret:TOK}"' })
    // A real occurrence after a backslash is redacted; backslash, newline, rest is not the secret.
    expect(list.find((e: any) => e.type === 'assistant_text')).toMatchObject({
      text: 'C:\\${secret:B} \\\nback-slashed\\',
    })
  }
  const db = new Database(join(h.home, 'state.db'), { readonly: true }) // at rest too: session.events redacts on read
  const rows = JSON.stringify(db.query('select * from events').all())
  expect([rows.includes('${secret:TOK}'), rows.includes('long')]).toEqual([true, false])
  db.close()
})

test('a failed adapter start is redacted in the error returned to the caller', async () => {
  const failing: AdapterFactory = async (o) => {
    throw new Error(`bad token ${o.env!.TOKEN}`)
  }
  const src = await repo()
  const h = await hostd(failing)
  await h.call('secret.set', { name: 'TOK', value: 'sk-very-secret' })
  await h.call('settings.setHost', { patch: { env: { TOKEN: '${secret:TOK}' } } })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const err = await h.call('session.send', { session: s.id, text: 'x' }).catch((e: Error) => e.message)
  expect(err).toContain('bad token ${secret:TOK}')
  expect(JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))).not.toContain('sk-very-secret')
})

test('hostd home is 0700 and the DB 0600; corrupt secrets.json is not quoted', async () => {
  const home = await temp()
  chmodSync(home, 0o755)
  await hostd(fake, home)
  expect(statSync(home).mode & 0o777).toBe(0o700)
  expect(statSync(join(home, 'state.db')).mode & 0o777).toBe(0o600)

  writeFileSync(join(home, 'secrets.json'), '{"A": {"value": "hunter2-leak', { mode: 0o600 })
  const s = secretStore(home)
  expect(() => s.list()).toThrow(/^(?![\s\S]*hunter2)[\s\S]*secrets\.json is not valid JSON/)
})

test('secrets.json that does not read fails closed: kind settings, redaction keeps the last good values', async () => {
  const home = await temp()
  const s = secretStore(home),
    path = join(home, 'secrets.json')
  s.set({ name: 'TOK', value: 'hunter2-good' })
  expect(s.values()).toEqual({ TOK: 'hunter2-good' })
  for (const bad of ['{"TOK": {"value": "hunter2-cut', '{"TOK": {"value": 7, "updatedAt": 1}}']) {
    writeFileSync(path, bad, { mode: 0o600 })
    expect(s.values()).toMatchObject({ TOK: 'hunter2-good' }) // what running agents got stays redacted
    expect(s.error()).toContain(path)
    expect(s.error()).not.toContain('hunter2')
    for (const read of [() => s.resolve({ A: 'x' }), () => s.value('TOK')]) {
      const e = (() => {
        try {
          read()
        } catch (e) {
          return e
        }
      })()
      expect(isKind(e, 'settings')).toBe(true)
    }
    expect(() => s.set({ name: 'B', value: 'b' })).toThrow(path) // never written over
  }
  rmSync(path)
  expect([s.error(), s.values()]).toEqual([undefined, {}])
})

test('secrets.json against its schema: redaction still takes every value in it; a chmod is seen both ways', async () => {
  const home = await temp(),
    path = join(home, 'secrets.json')
  writeFileSync(path, '{"TOK": {"value": "hunter2-tok", "updatedAt": 1}, "BAD": {"value": 42}}', { mode: 0o600 })
  const s = secretStore(home) // no good read before
  const hidden = (x: string) => redact(x, s.values(), s.strays())
  expect(hidden('a hunter2-tok b')).toBe('a ${secret:?} b') // a marker that names no secret
  // not JSON: every fragment, whatever its key, a cut last one, each line of one a raw newline breaks
  writeFileSync(
    path,
    '{"TOK": {"value": "hunter2-tok"}, "X": {"token": "hunter2-token"}, "Y": {"value": "line-one-x\\\nline-two-secret"}, "NEW": {"value": "hunter2-new',
    { mode: 0o600 },
  )
  for (const v of ['hunter2-tok', 'hunter2-token', 'line-two-secret', 'hunter2-new']) expect(hidden(v)).not.toContain(v)
  expect(hidden('updatedAt value TOK')).toBe('updatedAt value TOK') // the schema's words and short strings hide nothing
  // beside an invalid entry, each value as redaction takes a valid file's: whole, decoded, by its lines, any word
  const values = ['abcd efgh', 'abcd:efgh', 'abcd"efgh', 'abcd\nefgh', 'abcd2efgh', 'ab12\nlonger-line', 'updatedAt']
  const file = Object.fromEntries(values.map((value, i) => [`S${i}`, { value, updatedAt: 1 }]))
  writeFileSync(path, JSON.stringify({ ...file, BAD: { value: 42 } }).replace('abcd2efgh', 'abcd\\u0032efgh'), {
    mode: 0o600,
  })
  for (const v of [...values.flatMap((v) => [v, ...v.split('\n')]), 'abcd2efgh'])
    if (v.length >= 4) expect(hidden(`<${v}>`)).not.toContain(v)
  // a trailing backslash, a key holding the secret: neither escapes, and the error quotes neither
  writeFileSync(path, '{"hunter2-key-secret": {"value": "hunter2-tail\\', { mode: 0o600 })
  for (const v of ['hunter2-tail', 'hunter2-key-secret']) expect(hidden(v)).not.toContain(v)
  writeFileSync(path, '{"hunter2-key-secret": {"value": "x", "updatedAt": 1}}', { mode: 0o600 })
  expect(s.error()).toBe(`${path} is invalid: an entry fails the schema`)
  writeFileSync(path, '{"TOK": {"value": "hunter2-tok", "updatedAt": 1}}', { mode: 0o600 })
  expect(s.value('TOK')).toBe('hunter2-tok')
  chmodSync(path, 0o000)
  expect(() => s.value('TOK')).toThrow(path)
  expect(s.values()).toEqual({ TOK: 'hunter2-tok' })
  chmodSync(path, 0o600)
  expect([s.error(), s.value('TOK')]).toEqual([undefined, 'hunter2-tok'])
  // the last good values and the broken file's strings side by side: no name overwrites another
  s.set({ name: 'TOK_NOW', value: 'hunter2-other' })
  expect(s.value('TOK_NOW')).toBe('hunter2-other') // read: the last good values hold it
  writeFileSync(path, '{"TOK": {"value": "hunter2-rotated"}}', { mode: 0o600 })
  for (const v of ['hunter2-tok', 'hunter2-other', 'hunter2-rotated']) expect(hidden(v)).not.toContain(v)
})

test('secrets.json: writes from two processes at once lose none', async () => {
  const home = await temp()
  const store = JSON.stringify(join(import.meta.dir, 'settings.ts'))
  const one = (p: string) =>
    Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { secretStore } = await import(${store}); const s = secretStore(${JSON.stringify(home)}); for (let i = 0; i < 30; i++) s.set({ name: '${p}' + i, value: 'v' })`,
      ],
      { stderr: 'inherit' },
    ).exited
  expect(await Promise.all([one('A'), one('B')])).toEqual([0, 0])
  expect(secretStore(home).list().length).toBe(60)
})

test('a broken secrets.json: no agent starts, with kind settings; settings.get says why; a fix starts it', async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const path = join(h.home, 'secrets.json')
  writeFileSync(path, '{', { mode: 0o600 })
  const e = await h.call('session.send', { session: s.id, text: 'x' }).catch((e: Error) => e)
  expect(isKind(e, 'settings')).toBe(true)
  expect(h.starts).toEqual([])
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).warning).toContain(path)
  rmSync(path)
  await h.call('session.send', { session: s.id, text: 'x' })
  expect(h.starts.length).toBe(1)
})

test('trusted: settings that do not read throw kind settings with their reason, redacted; never an untrusted false', async () => {
  const home = await temp()
  const db = openDb(home),
    id = asProjectId('p1')
  db.insertProject({ id, path: join(home, 'p'), name: 'p', git: false, createdAt: 1 })
  const s = createSettings(db, home, () => {})
  s.secretSet({ name: 'K', value: 'probe_secret_o6' })
  db.raw.query("INSERT INTO settings VALUES ('local:p1', 'probe_secret_o6')").run()
  const e = (() => {
    try {
      return s.trusted(id)
    } catch (e) {
      return e
    }
  })()
  expect(isKind(e, 'settings')).toBe(true)
  expect((e as Error).message).toContain('${secret:K}')
  expect((e as Error).message).not.toContain('probe_secret_o6')
})

test("settings that stop reading under a trusted project's running agent leave it alone: no restart", async () => {
  const h = await hostd(fake, await temp())
  const project = await h.call<Project>('project.add', { path: await repo() })
  await h.call('project.setTrust', { project: project.id, mode: 'trusted' })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.send', { session: s.id, text: 'x' })
  await until(async () => JSON.stringify(await h.call('session.events', { session: s.id, since: 0 })).includes('echo:'))
  await waitStatus(h, s.id, 'idle')
  const other = new Database(join(h.home, 'state.db'))
  other.query('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(`local:${project.id}`, '{')
  other.close()
  await h.call('session.send', { session: s.id, text: 'y' }).catch(() => {})
  await Bun.sleep(200)
  expect(h.starts.length).toBe(1)
  const events = await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(JSON.stringify(events)).not.toContain('project trust changed')
})

test('vault.get of a secret indexed without its value: kind absent, never an empty value', async () => {
  const h = await hostd()
  const e = await h.call<{ id: string }>('vault.set', { kind: 'secret', name: 'V', value: 'v4lue', hosts: 'all' })
  expect(await h.call('vault.get', { id: e.id })).toEqual({ value: 'v4lue' })
  writeFileSync(join(h.home, 'vault', 'secrets.json'), '{}', { mode: 0o600 })
  expect(isKind(await h.call('vault.get', { id: e.id }).catch((x: Error) => x), 'absent')).toBe(true)
})

test("the vault's secrets.json that does not read: what it still holds is redacted from a chat's output", async () => {
  const src = await repo()
  const h = await hostd()
  await h.call('vault.set', { kind: 'secret', name: 'V', value: 'hunter2-vault', hosts: 'all' })
  writeFileSync(join(h.home, 'vault', 'secrets.json'), '{"V": {"value": "swordfish-later"}}', { mode: 0o600 })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.send', { session: s.id, text: 'swordfish-later and hunter2-vault' })
  await until(async () => JSON.stringify(await h.call('session.events', { session: s.id, since: 0 })).includes('echo:'))
  const text = JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))
  expect([text.includes('swordfish-later'), text.includes('hunter2-vault')]).toEqual([false, false])
})

test('copyIgnored caps at 1000 files and 100 MB, counting the rest as skipped', async () => {
  const src = await repo({ '.gitignore': 'gen/\nbig.bin\n' })
  mkdirSync(join(src, 'gen'))
  for (let i = 0; i < 1005; i++) writeFileSync(join(src, `gen/${i}`), 'x')
  const dst = await temp()
  const r = await copyIgnored(src, dst, ['gen/*'])
  expect([r.copied.length, r.skipped]).toEqual([1000, 5])
  writeFileSync(join(src, 'big.bin'), '')
  truncateSync(join(src, 'big.bin'), (100 << 20) + 1) // sparse
  expect(await copyIgnored(src, await temp(), ['big.bin'])).toEqual({ copied: [], skipped: 1 })
})

test('trust modes: trusted auto-accepts edits, unsafe ignores the file and defaults chats to ask; colors follow', async () => {
  const src = await repo({ '.gitignore': '.env\n' })
  writeFileSync(join(src, '.env'), 'A=1\n')
  mkdirSync(join(src, '.duckdock'))
  const toml = join(src, '.duckdock/settings.toml')
  const file = 'branchPrefix = "p/"\nprompt = "repo prompt"\nfiles = [".env"]\n[env]\nFOO = "repo"\n'
  writeFileSync(toml, file)
  const h = await hostd()
  await h.call('settings.setHost', {
    patch: { env: { H: 'host' }, agents: { claude: { defaultPermission: 'bypass' } } },
  })
  let project = await h.call<Project>('project.add', { path: src })
  expect(project).toMatchObject({ trustMode: 'ask', trustColor: 'yellow' })
  const colors = () =>
    h.notes
      .filter((n) => n.method === 'project' && n.params.id === project.id)
      .map((n) => `${n.params.trustMode}:${n.params.trustColor}`)
  const listed = async () => (await h.call<Project[]>('project.list')).find((p) => p.id === project.id)!
  const chat = async (ws: Workspace, permission?: string) => {
    const s = await h.call<Session>('session.create', {
      workspace: ws.id,
      agent: 'claude',
      prompt: 'hi',
      ...(permission && { permission }),
    })
    return { s, start: h.starts.at(-1)! }
  }

  // ask: approved -> green; file edited -> yellow, noticed lazily by settings.get.
  await h.trust(project.id)
  expect((await listed()).trustColor).toBe('green')
  writeFileSync(toml, file.replace('repo', 'edited'))
  await h.call('settings.get', { project: project.id })
  expect(colors()).toEqual(['ask:yellow', 'ask:green', 'ask:yellow']) // add, trust, edit
  expect((await listed()).trustColor).toBe('yellow')
  await h.trust(project.id)
  writeFileSync(toml, file)
  await h.call('project.list') // any re-read notices
  expect(colors()).toEqual(['ask:yellow', 'ask:green', 'ask:yellow', 'ask:green', 'ask:yellow'])

  // trusted: the edited file applies without approval, and keeps applying after more edits.
  project = await h.call<Project>('project.setTrust', { project: project.id, mode: 'trusted' })
  expect(project).toMatchObject({ trustMode: 'trusted', trustColor: 'green' })
  expect(colors().at(-1)).toBe('trusted:green')
  let ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 't' })
  expect(ws.branch).toBe('p/t')
  expect(readFileSync(join(ws.dir, '.env'), 'utf8')).toBe('A=1\n')
  let c = await chat(ws)
  expect(c.start).toMatchObject({
    env: { H: 'host', FOO: 'repo' },
    instructions: ins(`${WRITING}\n\nrepo prompt`),
    permission: 'bypass',
  })
  writeFileSync(toml, file.replace('repo prompt', 'new prompt'))
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).trust!.state).toBe('trusted')
  expect((await chat(ws)).start.instructions).toBe(ins(`${WRITING}\n\nnew prompt`))
  // An invalid file in trusted mode blocks rather than silently dropping to host settings.
  writeFileSync(toml, file + 'NODE_OPTIONS = "x"\n')
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).error).toContain('NODE_OPTIONS')
  await expect(h.call('workspace.create', { project: project.id, mode: 'worktree', name: 'x' })).rejects.toThrow(
    'project settings: ',
  )
  await expect(h.call('session.create', { workspace: ws.id, agent: 'claude' })).rejects.toThrow('NODE_OPTIONS')
  expect((await listed()).trustColor).toBe('green')

  // unsafe: nothing from the file, branchPrefix included, errors included; chats default to ask.
  project = await h.call<Project>('project.setTrust', { project: project.id, mode: 'unsafe' })
  expect(project).toMatchObject({ trustMode: 'unsafe', trustColor: 'red' })
  ws = await h.call('workspace.create', { project: project.id, mode: 'worktree', name: 'u' })
  expect(ws.branch).toBe('duckdock/u')
  expect(existsSync(join(ws.dir, '.env'))).toBe(false)
  c = await chat(ws)
  expect(c.s.permission).toBe('ask')
  expect(c.start).toMatchObject({ env: { H: 'host' }, permission: 'ask' })
  expect(c.start.instructions).toBe(ins(WRITING))
  expect((await chat(ws, 'bypass')).s.permission).toBe('bypass')
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).effective).toMatchObject({
    branchPrefix: 'duckdock/',
    env: { H: 'host' },
  })

  // back to ask: the hash approval is what it was (approved content was edited since).
  writeFileSync(toml, file.replace('repo', 'other'))
  project = await h.call<Project>('project.setTrust', { project: project.id, mode: 'ask' })
  expect(project).toMatchObject({ trustMode: 'ask', trustColor: 'yellow' })
  expect((await chat(ws)).s.permission).toBe('bypass')

  // grey: no file in ask mode; trusted mode trusts a project without a file too.
  rmSync(join(src, '.duckdock'), { recursive: true })
  await h.call('settings.get', { project: project.id })
  expect(colors().at(-1)).toBe('ask:grey')
  expect((await h.call<Project>('project.setTrust', { project: project.id, mode: 'trusted' })).trustColor).toBe('green')
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).trust?.state).toBe('trusted')
  expect((await h.call<Project>('project.setTrust', { project: project.id, mode: 'unsafe' })).trustColor).toBe('red')
  await expect(h.call('project.setTrust', { project: project.id, mode: 'yolo' })).rejects.toThrow(/mode must be/)

  await until(async () => !(await h.call<Session[]>('session.list')).some((x) => x.status === 'working'))
  await h.call('project.remove', { id: project.id, force: true })
  const { Database } = await import('bun:sqlite')
  const db = new Database(join(h.home, 'state.db'), { readonly: true })
  expect(db.query('SELECT scope FROM settings WHERE scope LIKE ?').all(`%:${project.id}`)).toEqual([])
  db.close()
})

test("a fork's agent switch: secrets redacted with today's values; permission default and trust gate as session.create", async () => {
  const sent: string[] = []
  const recording: AdapterFactory = async (o) => {
    const a = await fake(o)
    return { ...a, send: (t) => (sent.push(t), a.send(t)) }
  }
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "repo prompt"\n[env]\nFOO = "repo"\n')
  const h = await hostd(recording)
  await h.call('settings.setHost', { patch: { agents: { codex: { defaultPermission: 'bypass' } } } })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', {
    workspace: ws.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'use sk-handoff-secret-1 please',
  })
  const idle = (id: string) => waitStatus(h, id, 'idle')
  await idle(s.id)
  // Set after the message was stored: the log still holds the value, the context must not.
  await h.call('secret.set', { name: 'TOK', value: 'sk-handoff-secret-1' })
  await h.call('settings.setHost', { patch: { agents: { codex: { env: { T: '${secret:TOK}' } } } } })
  const fork = async (from: Session, agent: AgentKind) => {
    const last = (await h.call<Session[]>('session.list')).find((x) => x.id === from.id)!.lastSeq
    const f = await h.call<Session>('session.fork', { session: from.id, seq: last })
    return h.call<Session>('session.configure', { session: f.id, agent })
  }

  const n = await fork(s, 'codex')
  expect(n).toMatchObject({ agent: 'codex', permission: 'bypass', agentOpen: true })
  await h.call('session.send', { session: n.id, text: 'and sk-handoff-secret-1 again' })
  await idle(n.id)
  expect(h.starts.at(-1)).toMatchObject({ env: { T: 'sk-handoff-secret-1' }, permission: 'bypass' })
  expect(h.starts.at(-1)!.instructions).toBe(ins(WRITING)) // untrusted file: not applied
  expect(h.starts.at(-1)!.env!.FOO).toBeUndefined()
  const first = (await h.call<SessionEvent[]>('session.events', { session: n.id, since: 0 })).findLast(
    (e) => e.type === 'user',
  ) as any
  expect(first.text).toBe('and ${secret:TOK} again')
  const [context] = sent.at(-1)!.split("The human's instruction:")
  for (const t of [first.context, context!]) {
    expect(t).not.toContain('sk-handoff-secret-1')
    expect(t).toContain('HUMAN: use ${secret:TOK} please')
  }

  // unsafe project: the new agent defaults to ask, whatever its defaultPermission.
  await h.call('project.setTrust', { project: project.id, mode: 'unsafe' })
  const v = await fork(s, 'codex')
  expect(v.permission).toBe('ask')
  await h.call('session.send', { session: v.id, text: 'go' })
  expect(h.starts.at(-1)).toMatchObject({ permission: 'ask', env: { T: 'sk-handoff-secret-1' } })
  await h.call('project.setTrust', { project: project.id, mode: 'ask' })
  await h.trust(project.id)
  await h.call('session.interrupt', { session: v.id })
  await idle(v.id)
  const t = await fork(s, 'claude')
  await h.call('session.send', { session: t.id, text: 'go' })
  expect(h.starts.at(-1)).toMatchObject({ instructions: ins(`${WRITING}\n\nrepo prompt`), env: { FOO: 'repo' } })
  await idle(t.id)
})

test("every stored secret is redacted, not only the chat's own; an export redacts again with today's", async () => {
  const home = await temp()
  // The agent reads the store itself, as `cat ~/.duckdock/secrets.json` would.
  const nosy: AdapterFactory = async (o) => {
    const a = await fake(o)
    return {
      ...a,
      send: (t) =>
        t === 'cat'
          ? (o.emit({ type: 'assistant_text', text: readFileSync(join(home, 'secrets.json'), 'utf8') }),
            o.emit({ type: 'turn_complete' }))
          : a.send(t),
    }
  }
  const h = await hostd(nosy, home)
  const project = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const idle = () => waitStatus(h, s.id, 'idle')
  await h.call('session.send', { session: s.id, text: 'remember other-key-1234567' }) // stored before it was a secret
  await idle()
  const before = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).length
  await h.call('secret.set', { name: 'OTHER', value: 'other-key-1234567' }) // no chat's env uses it
  // Read back, the event stored before is redacted too.
  expect(JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))).not.toContain('other-key-1234567')
  await h.call('session.send', { session: s.id, text: 'cat' })
  await idle()
  const events = await h.call<SessionEvent[]>('session.events', { session: s.id, since: before })
  const said = events.findLast((e) => e.type === 'assistant_text')
  expect(said?.type === 'assistant_text' && said.text).toContain('"value":"${secret:OTHER}"')
  expect(JSON.stringify(events)).not.toContain('other-key-1234567')
  const r = await h.call('workspace.export', { id: ws.id })
  const chats = (await readBlob(h, r.chats.token)).toString('utf8')
  expect(chats).not.toContain('other-key-1234567')
  expect(chats).toContain('remember ${secret:OTHER}')
})

test("an agent of an untrusted project starts untrusted (only the user's own agent settings)", async () => {
  const h = await hostd()
  const run = async (src: string, trust: boolean) => {
    const project = await h.call<Project>('project.add', { path: src })
    if (trust) await h.trust(project.id)
    const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
    const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
    await h.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(h, s.id, 'idle')
    return h.starts.at(-1)!.trusted
  }
  expect(await run(await repo(), false)).toBe(false)
  expect(await run(await repo({ '.duckdock/settings.toml': 'branchPrefix = "x/"\n' }), false)).toBe(false)
  expect(await run(await repo({ '.duckdock/settings.toml': 'branchPrefix = "x/"\n' }), true)).toBe(true)
})

const A = 'alpha-key-0123',
  B = '0123-beta-key' // B starts with A's end
async function twoSecrets(adapter?: AdapterFactory) {
  const h = await hostd(adapter)
  await h.call('secret.set', { name: 'A', value: A })
  await h.call('secret.set', { name: 'B', value: B })
  return h
}

test('an RPC error and an unknown method reach the client redacted', async () => {
  const h = await twoSecrets()
  expect(await h.call('project.add', { path: `/nonexistent/${A}` }).catch((e: Error) => e.message)).toBe(
    'no such directory: /nonexistent/${secret:A}',
  )
  expect(await h.call(`no.such.${B}`).catch((e: Error) => e.message)).toBe('unknown method no.such.${secret:B}')
})

test('a chat renamed to a title holding a secret is stored and broadcast redacted', async () => {
  const h = await twoSecrets()
  const project = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  expect((await h.call<Session>('session.rename', { session: s.id, title: `deploy  ${A}` })).title).toBe(
    'deploy ${secret:A}',
  )
  expect(JSON.stringify([h.notes, await h.call('session.list')])).not.toContain(A)
})

test("an origin's move notifies where view() did: never from isMoved, from approvedOrigin only when it saw the move", async () => {
  const home = await temp()
  const src = await repo()
  const db = openDb(home),
    id = asProjectId('p1')
  db.insertProject({ id, path: src, name: 'p', git: true, createdAt: 1 })
  const notes: unknown[] = []
  const s = createSettings(db, home, (m) => void (m === 'project' && notes.push(m)))
  const row = () => db.project(id)!
  const count = (f: () => unknown) => ((notes.length = 0), f(), notes.length)
  s.view(row())
  // a first remote: isMoved reads it first, approvedOrigin then sees no move
  await git(src, ['remote', 'add', 'origin', 'https://github.com/me/x.git'])
  expect([count(() => s.isMoved(id)), count(() => s.approvedOrigin(row()))]).toEqual([0, 0])
  s.view(row())
  // a set-url: the next view sends it
  await git(src, ['remote', 'set-url', 'origin', 'https://github.com/me/y.git'])
  expect([count(() => s.isMoved(id)), count(() => s.approvedOrigin(row())), count(() => s.view(row()))]).toEqual([
    0, 0, 1,
  ])
  // another set-url: gh's and the push's reads leave the move for approvedOrigin to see
  await git(src, ['remote', 'set-url', 'origin', 'https://github.com/me/z.git'])
  expect([
    count(() => s.ghRepo(id)),
    count(() => s.pushUrl(id)),
    count(() => s.approvedOrigin(row())),
    count(() => s.view(row())),
  ]).toEqual([0, 0, 1, 0])
})

test('settings read again only when moved stay fresh: another connection, a file edit, a secret, a write here', async () => {
  const home = await temp()
  const src = await repo({ '.duckdock/settings.toml': '[env]\nFOO = "repo"\n' })
  await git(src, ['remote', 'add', 'origin', 'https://github.com/me/x.git'])
  const db = openDb(home),
    id = asProjectId('p1')
  db.insertProject({ id, path: src, name: 'p', git: true, createdAt: 1 })
  const notes: unknown[] = []
  const s = createSettings(db, home, (m, p) => void notes.push([m, p]))
  s.setTrust({ project: id, mode: 'trusted' })
  const foo = () => s.spawn('claude', id, {}).env.FOO
  // all in one synchronous pass: each read checks what it reads from
  expect(foo()).toBe('repo')
  openDb(home).setSettings(`local:${id}`, { env: { FOO: 'other' } }) // another connection: data_version moves
  expect(foo()).toBe('other')
  db.setSettings(`local:${id}`, { env: { FOO: 'own' } }) // this connection, outside settings.ts: settingsRev moves
  expect(foo()).toBe('own')
  db.appendEvent(asSessionId('nope'), { type: 'assistant_text', text: 'x' }) // a chat's write moves nothing it reads
  expect(foo()).toBe('own')
  s.setLocal({ project: id, patch: { env: { FOO: '${secret:K}' } } })
  s.secretSet({ name: 'K', value: 'v1' })
  expect(foo()).toBe('v1')
  s.setLocal({ project: id, patch: { env: null } })
  writeFileSync(join(src, '.duckdock/settings.toml'), '[env]\nFOO = "edited"\n')
  expect(foo()).toBe('edited')
  // a repo layer's secret this host lacks, then gets: seen at the next read
  s.setDock({ dock: { repos: { 'github.com/me/x': { env: { NPM_TOKEN: '${secret:NPM}' } } } } })
  expect(s.get({ project: id }).repoMissing).toEqual(['NPM'])
  s.secretSet({ name: 'NPM', value: 'n' })
  expect(s.get({ project: id }).repoMissing).toBeUndefined()
  // a project notice where view() sent it: not from repoLayers, at the next read of the view
  notes.length = 0
  openDb(home).setSettings(`local:${id}`, { layout: 'chats' })
  s.repoLayers()
  expect(notes).toEqual([])
  s.view(db.project(id)!)
  expect(notes.filter(([m]: any) => m === 'project').length).toBe(1)
  // a write here: one notice, as the view moved
  notes.length = 0
  s.setLocal({ project: id, patch: { layout: 'workspaces' } })
  expect(notes.filter(([m]: any) => m === 'project').length).toBe(1)
  // a rename after a snapshot no read observed yet: the notice that follows carries the new name
  notes.length = 0
  openDb(home).setSettings(`local:${id}`, { layout: 'chats' })
  s.isMoved(id) // builds it, notifies nothing
  db.setProjectName(id, 'renamed')
  s.view(db.project(id)!)
  expect(notes.map(([, p]: any) => p.name)).toEqual(['renamed'])
})

test('the PR poll says a broken trusted file once while it stays, and again after a fix that turned auto-archive off', async () => {
  const poll = limits.prPollMs
  Object.assign(limits, { prPollMs: 50 })
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...a: unknown[]) => void warned.push(a.join(' '))
  try {
    const src = await repo()
    const h = await hostd(fake, await temp()) // prPollMs is read at start
    const project = await h.call<Project>('project.add', { path: src })
    await h.call('project.setTrust', { project: project.id, mode: 'trusted' })
    const toml = join(src, '.duckdock/settings.toml')
    mkdirSync(join(src, '.duckdock'))
    const off = () => warned.filter((w) => w.includes('auto-archive off')).length
    writeFileSync(toml, '[x\n')
    await until(() => off() === 1 || null, 5000, 'said')
    await Bun.sleep(200)
    expect(off()).toBe(1) // once while it stays
    writeFileSync(toml, 'autoArchiveOnMerge = false\n')
    await Bun.sleep(200)
    writeFileSync(toml, '[x\n')
    await until(() => off() === 2 || null, 5000, 'said again')
    expect(warned.some((w) => w.includes(src))).toBe(false) // the project's path, relative
  } finally {
    console.warn = warn
    Object.assign(limits, { prPollMs: poll })
  }
})

test("a settings error as it leaves hostd: redacted, the project's path relative, a sibling's left", async () => {
  const home = await temp()
  const db = openDb(home),
    id = asProjectId('p1')
  db.insertProject({ id, path: '/x/p', name: 'p', git: false, createdAt: 1 })
  const s = createSettings(db, home, () => {})
  s.secretSet({ name: 'K', value: 'probe_secret_577' })
  const e = new Error("/x/p/.duckdock/settings.toml: EACCES; /x/p2/y; in '/x/p': key probe_secret_577 (/x/p)")
  expect(s.errorText(id, e)).toBe(".duckdock/settings.toml: EACCES; /x/p2/y; in '.': key ${secret:K} (.)")
})

test('a tracker set up without its token on this host: left out, and settings.get says so', async () => {
  const home = await temp()
  const s = createSettings(openDb(home), home, () => {})
  s.syncTrackers({ trackers: { linear: {}, jira: { site: 'x.atlassian.net', email: 'a@b' } } })
  s.secretSet({ name: 'DUCKDOCK_JIRA_TOKEN', value: 'jira-token-1' })
  expect(Object.keys(s.trackers())).toEqual(['jira'])
  expect(s.get({}).warning).toBe('linear is set up, but this host has no DUCKDOCK_LINEAR_KEY: its tickets are off here')
})

test("a rotated secret: a chat's old value and the store's new one are both redacted", async () => {
  const home = await temp()
  const s = createSettings(openDb(home), home, () => {})
  s.secretSet({ name: 'KEY', value: 'new-secret-value-5678' })
  const chat = { KEY: 'old-secret-value-1234' } // what the chat's agent was started with
  expect(s.redact('old-secret-value-1234 new-secret-value-5678', chat)).toBe('${secret:KEY} ${secret:KEY}')
  expect(
    s
      .secretLines(chat)
      .map(([, v]) => v)
      .sort(),
  ).toEqual(['new-secret-value-5678', 'old-secret-value-1234'])
})

// An env PATH in duckdock's layers (another install, a wrapper) picks the agent, not hostd's own PATH: codex and
// opencode are spawned by name with the merged env, claude is looked up in that PATH.
test("an agent found through the env's PATH, not hostd's: codex by name, claude by lookup", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dd-agentpath-'))
  const [a, b] = [join(dir, 'a'), join(dir, 'b')]
  for (const [d, tag] of [
    [a, 'A'],
    [b, 'B'],
  ] as const) {
    mkdirSync(d)
    for (const n of ['codex', 'claude']) writeFileSync(join(d, n), `#!/bin/sh\necho ${tag}\n`, { mode: 0o755 })
  }
  const old = process.env.PATH
  process.env.PATH = `${a}:${old}` // hostd's PATH has a's
  try {
    const src = await repo()
    const h = await hostd()
    await h.call('settings.setHost', { patch: { env: { PATH: `${b}:/usr/bin:/bin` } } })
    const project = await h.call<Project>('project.add', { path: src })
    const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
    await h.call<Session>('session.create', { workspace: ws.id, agent: 'codex', prompt: 'hi' })
    const st = h.starts.at(-1)!
    // As the codex adapter spawns it.
    const ran = Bun.spawnSync([st.binary ?? 'codex'], { env: { ...process.env, ...st.env } })
      .stdout.toString()
      .trim()
    expect(ran).toBe('B')
    const { claudeExe } = await import('../adapters/claude.ts')
    expect(claudeExe({ env: st.env })).toBe(join(b, 'claude'))
    expect(claudeExe({})).toBe(join(a, 'claude')) // no env PATH: hostd's
  } finally {
    process.env.PATH = old
    await rm(dir, { recursive: true, force: true })
  }
})

test("host [factory] reaches every project; its on turns the line on in all, a project's own [factory] or on in one", () => {
  const on = checkHost({ factory: { on: true, maxUsd: 3 } })
  expect(effective(on).factory).toEqual({ on: true, maxUsd: 3 })
  expect(effective(on, {}).factory).toEqual({ on: true, maxUsd: 3 })
  expect(effective(on, { factory: { on: false } }).factory).toBeUndefined()
  expect(effective(on, { factory: { on: false } }, { factory: { on: true } }).factory).toEqual({ on: true, maxUsd: 3 })
  expect(effective({ factory: { maxUsd: 3 } }, { factory: { on: true } }).factory).toEqual({ on: true, maxUsd: 3 })
  expect(effective({ factory: { maxUsd: 3 } }, { factory: { on: false, wip: 2 } }).factory).toBeUndefined()
})

test("host [factory] without on fills in a project's own and turns no line on; host [roles] sit under the project's", () => {
  const host = checkHost({
    factory: { maxUsd: 3, wip: 1 },
    roles: { pm: { agent: 'claude', brief: 'host pm' }, qa: { agent: 'claude', brief: 'host qa' } },
  })
  expect(effective(host).factory).toBeUndefined()
  expect(effective(host, {}).factory).toBeUndefined()
  expect(effective(host, { factory: { wip: 2 } }).factory).toEqual({ maxUsd: 3, wip: 2 })
  // The host's wip is its shared places (tick), never a project's.
  expect(effective(host, null, { factory: { maxTurns: 9 } }).factory).toEqual({ maxUsd: 3, maxTurns: 9 })
  // All three layers: local over project over host, key by key.
  expect(effective(host, { factory: { wip: 2, maxTurns: 5 } }, { factory: { maxTurns: 9 } }).factory).toEqual({
    maxUsd: 3,
    wip: 2,
    maxTurns: 9,
  })
  expect(
    effective(
      host,
      { roles: { pm: { agent: 'claude', brief: 'project pm' } } },
      { roles: { pm: { agent: 'claude', brief: 'local pm' } } },
    ).roles!.pm!.brief,
  ).toBe('local pm')
  const r = effective(host, {
    roles: { pm: { agent: 'claude', brief: 'project pm' }, ux: { agent: 'claude', brief: 'ux' } },
  }).roles!
  expect(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.brief]))).toEqual({
    pm: 'project pm',
    qa: 'host qa',
    ux: 'ux',
  })
  expect(() => checkHost({ factory: { wipp: 1 } })).toThrow('factory.wipp')
  expect(() => checkHost({ roles: { pm: { agent: 'codex', brief: 'x' } } })).toThrow('"claude"')
})

test('the app layer sits under the host: default < app < host < file < local, for a factory key and branchPrefix', () => {
  const app: DockSettings = {
    branchPrefix: 'app/',
    autoArchiveOnMerge: true,
    factory: { maxUsd: 1, maxTurns: 1, retries: 1, stallTurns: 1 },
  }
  const host = checkHost({ branchPrefix: 'host/', factory: { maxTurns: 2, retries: 2, stallTurns: 2 } })
  const file = { branchPrefix: 'file/', factory: { retries: 3, stallTurns: 3 } },
    local = { factory: { stallTurns: 4 } }
  expect(effective({}).branchPrefix).toBe('duckdock/')
  expect(effective({}, null, undefined, app)).toMatchObject({ branchPrefix: 'app/', autoArchiveOnMerge: true })
  expect(effective(host, null, undefined, app).branchPrefix).toBe('host/')
  expect(effective(host, file, local, app)).toMatchObject({
    branchPrefix: 'file/',
    autoArchiveOnMerge: true,
    factory: { maxUsd: 1, maxTurns: 2, retries: 3, stallTurns: 4 },
  })
  expect(layersFrom(host, file, local, app)).toMatchObject({
    'factory.maxUsd': 'app',
    'factory.maxTurns': 'host',
    'factory.retries': 'file',
    'factory.stallTurns': 'local',
    branchPrefix: 'file',
    autoArchiveOnMerge: 'app',
  })
  // An app factory alone turns no line on: only a host's, a file's or a local on, or a project [factory], does; then
  // the app's limits apply. The app has neither on nor wip.
  const limits: DockSettings = { factory: { maxUsd: 2, maxTurns: 3 } }
  expect(effective({}, null, undefined, limits).factory).toBeUndefined()
  expect(effective({}, {}, {}, limits).factory).toBeUndefined()
  expect(effective({ factory: { on: true } }, null, undefined, limits).factory).toEqual({
    on: true,
    maxUsd: 2,
    maxTurns: 3,
  })
  expect(effective({}, null, { factory: { maxTurns: 9 } }, limits).factory).toEqual({ maxUsd: 2, maxTurns: 9 })
  expect(effective({}, { factory: { on: true } }, undefined, limits).factory).toEqual({
    on: true,
    maxUsd: 2,
    maxTurns: 3,
  })
  for (const k of ['on', 'wip'])
    expect(() => parse(dockSettings, { factory: { [k]: 1 } }, 'dock')).toThrow(`unknown setting dock.factory.${k}`)
})

test("settings.dock: the client's app layer, kept apart from the host's, under it in every project", async () => {
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: await repo() })
  await h.call('settings.dock', { dock: { branchPrefix: 'app/', factory: { maxTurns: 7 } } })
  await h.call('settings.setLocal', { project: project.id, patch: { factory: { retries: 1 } } })
  const v = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(v).toMatchObject({
    app: { branchPrefix: 'app/' },
    host: {},
    effective: { branchPrefix: 'app/', factory: { maxTurns: 7, retries: 1 } },
    from: { branchPrefix: 'app', 'factory.maxTurns': 'app', 'factory.retries': 'local' },
  })
  await h.call('settings.setHost', { patch: { branchPrefix: 'me/' } })
  const w = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  expect(w.branch).toBe('me/a')
  await expect(h.call('settings.dock', { dock: { factory: { wip: 1 } } })).rejects.toThrow('dock.factory.wip')
})

test('the repo layer sits between host and file: default < app < host < repo < file < local', () => {
  const app: DockSettings = { branchPrefix: 'app/', factory: { maxUsd: 1, maxTurns: 1, retries: 1, stallTurns: 1 } }
  const host = checkHost({ branchPrefix: 'host/', factory: { maxTurns: 2, retries: 2, stallTurns: 2 } })
  const repo = { branchPrefix: 'repo/', factory: { retries: 5, stallTurns: 5 } },
    file = { factory: { stallTurns: 3 } },
    local = { factory: { stallTurns: 4 } }
  expect(effective(host, null, undefined, app, repo)).toMatchObject({ branchPrefix: 'repo/' })
  expect(effective(host, { branchPrefix: 'file/', ...file }, local, app, repo)).toMatchObject({
    branchPrefix: 'file/',
    factory: { maxUsd: 1, maxTurns: 2, retries: 5, stallTurns: 4 },
  })
  expect(layersFrom(host, file, undefined, app, repo)).toMatchObject({
    'factory.maxUsd': 'app',
    'factory.maxTurns': 'host',
    'factory.retries': 'repo',
    'factory.stallTurns': 'file',
    branchPrefix: 'repo',
  })
  // A repo's factory table turns no line on: only factory.on = true does, there or in the host, file or local layer
  // (a file's or local [factory] still does by being there).
  expect(effective({}, null, undefined, {}, { factory: { maxTurns: 3 } }).factory).toBeUndefined()
  expect(effective({}, null, undefined, {}, { factory: { on: true, maxTurns: 3 } }).factory).toEqual({
    on: true,
    maxTurns: 3,
  })
  expect(effective({ factory: { on: true } }, null, undefined, {}, { factory: { maxTurns: 3 } }).factory).toEqual({
    on: true,
    maxTurns: 3,
  })
  expect(effective({}, null, { factory: { retries: 1 } }, {}, { factory: { maxTurns: 3 } }).factory).toEqual({
    maxTurns: 3,
    retries: 1,
  })
  expect(parse(dockSettings, { repos: { 'github.com/me/x': { factory: { on: true, wip: 2 } } } }, 'dock')).toBeTruthy()
})

test('repoLayer: only a network origin keys a repo layer, never a local path, file:// or a relative path', () => {
  const app: DockSettings = { repos: { 'github.com/me/x': { prompt: 'x' }, '/srv/x': { prompt: 'p' }, '../x': {} } }
  for (const o of ['git@github.com:me/x.git', 'https://github.com/me/x', 'ssh://git@github.com/me/x.git'])
    expect(repoLayer(app, o)).toEqual({ prompt: 'x' })
  for (const o of ['/srv/x', 'file:///srv/x', '../x', null]) expect(repoLayer(app, o)).toBeUndefined()
})

test('from: the layer of env, its names, scripts, files, prompt, plan and style', () => {
  const host = checkHost({ env: { H: 'h' }, plan: false })
  const repo = { env: { R: 'r' }, scripts: { setup: 's' }, files: ['.env'], style: 'none' as const }
  expect(
    layersFrom(host, { prompt: 'p' }, { scripts: { run: { dev: { command: 'd' } } }, plan: true }, {}, repo),
  ).toEqual({
    env: 'repo',
    'env.H': 'host',
    'env.R': 'repo',
    scripts: 'local',
    'scripts.setup': 'repo',
    'scripts.run': 'local',
    'scripts.run.dev': 'local',
    'scripts.run.dev.command': 'local',
    files: 'repo',
    prompt: 'file',
    plan: 'local',
    style: 'repo',
  })
})

// Two hosts with a copy of one repository, its origin in two forms: two hostds of their own.
async function repoHosts() {
  const withOrigin = async (url: string) => {
    const d = await repo()
    await git(d, ['remote', 'add', 'origin', url])
    return d
  }
  const [a, b] = [await hostd(fake, await temp()), await hostd(fake, await temp())]
  const pa = await a.call<Project>('project.add', { path: await withOrigin('git@github.com:Me/x.git') })
  const pb = await b.call<Project>('project.add', { path: await withOrigin('https://github.com/me/x') })
  return { a, b, pa, pb }
}

test("settings.dock's repos: one origin's layer on every host's trusted copy, an untrusted one's or a folder's none", async () => {
  const { a, b, pa, pb } = await repoHosts()
  const folder = await a.call<Project>('project.add', { path: await temp() })
  const x = { branchPrefix: 'x/', env: { FOO: 'bar' }, scripts: { setup: 'make' }, factory: { on: true } }
  const dock = { branchPrefix: 'app/', repos: { 'github.com/me/x': x } }
  for (const h of [a, b]) await h.call('settings.dock', { dock })
  // Untrusted: defaults < app < host < local, the repo layer held.
  const held = await a.call<SettingsView>('settings.get', { project: pa.id })
  expect(held).toMatchObject({ repo: x, repoHeld: true, effective: { branchPrefix: 'app/' } })
  expect([held.effective.env, held.effective.scripts, held.effective.factory, held.from?.branchPrefix]).toEqual([
    undefined,
    undefined,
    undefined,
    'app',
  ])
  for (const [h, p] of [
    [a, pa],
    [b, pb],
  ] as const) {
    await h.call('project.setTrust', { project: p.id, mode: 'trusted' })
    const v = await h.call<SettingsView>('settings.get', { project: p.id })
    expect(v).toMatchObject({
      repo: x,
      effective: { branchPrefix: 'x/', env: { FOO: 'bar' }, scripts: { setup: 'make' }, factory: { on: true } },
      from: { branchPrefix: 'repo' },
    })
    expect(v.repoHeld).toBeUndefined()
  }
  const w = await a.call<Workspace>('workspace.create', { project: pa.id, mode: 'worktree', name: 'a' })
  expect(w.branch).toBe('x/a')
  const f = await a.call<SettingsView>('settings.get', { project: folder.id })
  expect(f.repo).toBeUndefined()
  expect(f).toMatchObject({ effective: { branchPrefix: 'app/' }, from: { branchPrefix: 'app' } })
  // A refused dock is the schema's, named where it is; the host keeps the one before.
  await expect(
    a.call('settings.dock', { dock: { repos: { 'github.com/me/x': { env: { PATH: '/x' } } } } }),
  ).rejects.toThrow('dock.repos.github.com/me/x.env.PATH may only be set in host settings or per session')
  expect((await a.call<SettingsView>('settings.get', { project: pa.id })).repo).toEqual(x)
})

test('settings.useRepo: an untrusted fileless copy opts in to its repo layer alone, no other trust; off again, none', async () => {
  const { a, pa } = await repoHosts()
  const x = { env: { FOO: 'bar' }, scripts: { setup: 'make' }, factory: { on: true, maxTurns: 3 } }
  await a.call('settings.dock', { dock: { repos: { 'github.com/me/x': x } } })
  const get = () => a.call<SettingsView>('settings.get', { project: pa.id })
  const none = (v: SettingsView) => [v.effective.env, v.effective.scripts, v.effective.factory]
  expect(await get()).toMatchObject({ repoHeld: true, trust: { state: 'none' } })
  expect(none(await get())).toEqual([undefined, undefined, undefined])
  await a.call('settings.useRepo', { project: pa.id, on: true })
  const v = await get()
  expect(v).toMatchObject({ useRepo: true, trust: { state: 'none' }, effective: x })
  expect(v.repoHeld).toBeUndefined()
  const ws = await a.call<Workspace>('workspace.create', { project: pa.id, mode: 'worktree', name: 'a' })
  await a.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(a.starts.at(-1)).toMatchObject({ env: { FOO: 'bar' }, trusted: false })
  await a.call('settings.useRepo', { project: pa.id, on: false })
  expect(await get()).toMatchObject({ repoHeld: true })
  expect(none(await get())).toEqual([undefined, undefined, undefined])
  expect((await get()).useRepo).toBeUndefined()
})

test("a set-url off the approved origin holds the repo layer, the new origin's MCP servers and tracker scope till confirmed", async () => {
  const { a, pa } = await repoHosts()
  const [x, y] = [{ branchPrefix: 'x/' }, { branchPrefix: 'y/', views: { map: { serve: 'serve $PORT', prompt: 'p' } } }]
  await a.call('settings.dock', { dock: { repos: { 'github.com/me/x': x, 'github.com/me/y': y } } })
  const mcp = (repo: string) => ({
    command: process.execPath,
    args: ['-e', ''],
    repos: [`https://github.com/me/${repo}`],
  })
  await a.call('settings.setHost', { patch: { mcp: { mx: mcp('x'), my: mcp('y') } } })
  await a.call('tracker.offer', { on: true }) // this client answers the chats' tracker calls (tracker.ask)
  await a.call('project.setTrust', { project: pa.id, mode: 'trusted' })
  const get = () => a.call<SettingsView>('settings.get', { project: pa.id })
  // A new chat's MCP servers, and the origin its ticket_get is scoped to (the tracker.ask this client answers).
  const chat = async () => {
    const ws = await a.call<Workspace>('workspace.create', { project: pa.id, mode: 'worktree' })
    await a.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
    const st = a.starts.at(-1)!
    const n = a.notes.length
    const got = a.call('tracker.call', { token: st.mcp!.env.DUCKDOCK_MCP_TOKEN!, op: 'get', args: { key: 'X-1' } })
    const ask = await until(() => a.notes.slice(n).find((m) => m.method === 'tracker.ask'))
    await a.call('tracker.answer', { id: ask.params.id, error: 'no such ticket' })
    await got.catch(() => {})
    return { servers: Object.keys(st.servers ?? {}), tracker: originKey(ask.params.args.origin) }
  }
  expect(await get()).toMatchObject({ repo: x, effective: x })
  const before = await chat()
  expect(before).toEqual({ servers: ['mx'], tracker: 'github.com/me/x' })
  await git(pa.path, ['remote', 'set-url', 'origin', 'https://github.com/me/y.git'])
  const v = await get()
  // Held, the approved repository's layer: the one the editor (keyed by approvedOrigin) shows.
  expect(v).toMatchObject({
    repo: x,
    repoHeld: true,
    originChanged: { was: expect.stringContaining('Me/x'), now: 'https://github.com/me/y.git' },
    effective: { branchPrefix: 'duckdock/' },
  })
  expect([v.effective.views, v.from?.views]).toEqual([undefined, undefined])
  expect(await chat()).toEqual(before)
  // The project shows its new origin (broadcast), its views none.
  const shown = a.notes.filter((n) => n.method === 'project' && n.params.id === pa.id).at(-1)
  expect(shown?.params.origin).toBe('https://github.com/me/y.git')
  expect(shown?.params.views).toBeUndefined()
  // Confirmed: all three follow y.
  await a.call('settings.approveOrigin', { project: pa.id, now: 'https://github.com/me/y.git' })
  const w = await get()
  expect(w).toMatchObject({ repo: y, effective: y, from: { views: 'repo', 'views.map': 'repo' } })
  expect([w.repoHeld, w.originChanged]).toEqual([undefined, undefined])
  expect(await chat()).toEqual({ servers: ['my'], tracker: 'github.com/me/y' })
})

test('a copy read before it has a remote adopts its first origin; only a move off that one is held', async () => {
  const a = await hostd()
  const [x, y] = [{ branchPrefix: 'x/' }, { branchPrefix: 'y/' }]
  await a.call('settings.dock', { dock: { repos: { 'github.com/me/x': x, 'github.com/me/y': y } } })
  const p = await a.call<Project>('project.add', { path: await repo() })
  await a.call('project.setTrust', { project: p.id, mode: 'trusted' })
  const get = () => a.call<SettingsView>('settings.get', { project: p.id })
  expect((await get()).originChanged).toBeUndefined()
  await git(p.path, ['remote', 'add', 'origin', 'https://github.com/me/x.git'])
  const v = await get()
  expect(v).toMatchObject({ repo: x, effective: x })
  expect([v.repoHeld, v.originChanged]).toEqual([undefined, undefined])
  await git(p.path, ['remote', 'set-url', 'origin', 'https://github.com/me/y.git'])
  expect(await get()).toMatchObject({
    repoHeld: true,
    originChanged: { was: 'https://github.com/me/x.git', now: 'https://github.com/me/y.git' },
  })
})

test("a move is the human's to confirm alone: not by trust or the opt-in, not past what was shown, never re-armed", async () => {
  const a = await hostd()
  const [x, y] = [{ branchPrefix: 'x/' }, { branchPrefix: 'y/' }]
  await a.call('settings.dock', { dock: { repos: { 'github.com/me/x': x, 'github.com/me/y': y } } })
  const p = await a.call<Project>('project.add', { path: await repo() })
  await git(p.path, ['remote', 'add', 'origin', 'https://github.com/me/x.git'])
  await a.call('project.setTrust', { project: p.id, mode: 'trusted' })
  const get = () => a.call<SettingsView>('settings.get', { project: p.id })
  expect(await get()).toMatchObject({ effective: x })
  const X = 'https://github.com/me/x.git',
    Y = 'https://github.com/me/y.git'
  // The remote removed: held, nothing to confirm; an approval of "none" refused; added again elsewhere: still held.
  await git(p.path, ['remote', 'remove', 'origin'])
  expect((await get()).originChanged).toEqual({ was: X, now: null })
  const stale = (now: string) => a.call('settings.approveOrigin', { project: p.id, now }).catch((e: unknown) => e)
  expect(isKind(await stale(X), 'stale')).toBe(true)
  await a.call('project.setTrust', { project: p.id, mode: 'ask' })
  await a.call('project.setTrust', { project: p.id, mode: 'trusted' })
  await git(p.path, ['remote', 'add', 'origin', Y])
  expect(await get()).toMatchObject({ repoHeld: true, originChanged: { was: X, now: Y } })
  // Trust again, the opt-in: the move stays pending.
  await a.call('project.setTrust', { project: p.id, mode: 'ask' })
  await a.call('project.setTrust', { project: p.id, mode: 'trusted' })
  await a.call('settings.useRepo', { project: p.id, on: true })
  expect(await get()).toMatchObject({ repoHeld: true, originChanged: { was: X, now: Y } })
  // Confirmed with what was shown: refused once it moved on since, taken when it is the one now.
  await git(p.path, ['remote', 'set-url', 'origin', 'https://github.com/me/z.git'])
  expect(isKind(await stale(Y), 'stale')).toBe(true)
  await git(p.path, ['remote', 'set-url', 'origin', Y])
  await a.call('settings.approveOrigin', { project: p.id, now: Y })
  const v = await get()
  expect(v).toMatchObject({ effective: y })
  expect(v.originChanged).toBeUndefined()
  expect((await a.call<Project[]>('project.list')).find((q) => q.id === p.id)).toMatchObject({
    origin: Y,
    approvedOrigin: Y,
  })
})

test("a repo env's secret a host lacks: its variable left out there, the chat starts, settings.get names it", async () => {
  const { a, b, pa, pb } = await repoHosts()
  const dock = { repos: { 'github.com/me/x': { env: { NPM_TOKEN: '${secret:NPM}', E: '${secret:}', FOO: 'bar' } } } }
  await a.call('secret.set', { name: 'NPM', value: 'n' })
  for (const [h, p] of [
    [a, pa],
    [b, pb],
  ] as const) {
    await h.call('settings.dock', { dock })
    await h.call('project.setTrust', { project: p.id, mode: 'trusted' })
  }
  expect((await b.call<SettingsView>('settings.get', { project: pb.id })).repoMissing).toEqual(['NPM'])
  expect((await a.call<SettingsView>('settings.get', { project: pa.id })).repoMissing).toBeUndefined()
  for (const [h, p, env] of [
    [b, pb, { FOO: 'bar' }],
    [a, pa, { FOO: 'bar', NPM_TOKEN: 'n' }],
  ] as const) {
    const ws = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'a' })
    await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
    expect(h.starts.at(-1)!.env).toEqual(env)
  }
})

test("layersFrom: the layer of each effective factory and roles value; the host wip is no project's", () => {
  const host = checkHost({
    factory: { maxUsd: 3, wip: 4, reviewers: { pool: [{ agent: 'codex' }] } },
    roles: { pm: { agent: 'claude', brief: 'h' } },
  })
  expect(
    layersFrom(
      host,
      { factory: { maxUsd: 5, retries: 1 } },
      { factory: { retries: 2 }, roles: { pm: { agent: 'claude', brief: 'l' } } },
    ),
  ).toEqual({
    'factory.maxUsd': 'file',
    'factory.reviewers': 'host',
    'factory.reviewers.pool': 'host',
    'factory.retries': 'local',
    'roles.pm': 'local',
    'roles.pm.agent': 'local',
    'roles.pm.brief': 'local',
  })
})

test("typesafe: the host's model and url checked; watch.model and decide.model take a claude or typesafe config, or false", () => {
  expect(checkHost({ typesafe: { model: 'jev-2', url: 'https://typesafe.example/v1/' } }).typesafe).toEqual({
    model: 'jev-2',
    url: 'https://typesafe.example/v1/',
  })
  for (const [typesafe, err] of [
    [{ model: '' }, 'a model name'],
    [{ url: 'ftp://x' }, 'an http(s) URL'],
    [{ url: 'typesafe' }, 'an http(s) URL'],
    [{ key: 'k' }, 'unknown setting'],
  ] as const)
    expect(() => checkHost({ typesafe })).toThrow(err)
  const ok = [
    [{ agent: 'claude', model: 'sonnet', effort: 'high', fast: true }, 'claude:sonnet'],
    [{ agent: 'typesafe' }, 'typesafe'],
    [{ agent: 'typesafe', model: 'jev-2' }, 'typesafe:jev-2'],
  ] as const
  for (const [model, spec] of ok) {
    expect(checkProject({ factory: { watch: { model }, decide: { model } } }, 'local').factory?.decide?.model).toEqual(
      model,
    )
    expect(gateSpec(model)).toBe(spec)
  }
  expect(checkProject({ factory: { decide: { model: false } } }, 'local').factory?.decide?.model).toBe(false)
  for (const [model, err] of [
    [{ agent: 'codex', model: 'gpt-6' }, 'not codex'],
    ['claude:sonnet', 'a table'],
    [{ agent: 'claude', x: 1 }, 'unknown setting'],
  ] as const) {
    expect(() => checkProject({ factory: { watch: { model } } }, 'local')).toThrow(err)
    expect(() => checkProject({ factory: { decide: { model } } }, 'local')).toThrow(err)
  }
})

test("an agent config replaces whole across layers and in a patch: a project's agent never runs on the host's model or effort", () => {
  const host = checkHost({ factory: { builder: { agent: 'claude', model: 'opus', effort: 'high', fast: true } } })
  const project = checkProject(
    { factory: { builder: { agent: 'codex' }, decide: { model: { agent: 'typesafe' } } } },
    'local',
  )
  expect(effective(host, null, project).factory?.builder).toEqual({ agent: 'codex' })
  expect(merge(host, { factory: { builder: { agent: 'claude', model: 'sonnet' } } }).factory?.builder).toEqual({
    agent: 'claude',
    model: 'sonnet',
  })
  // a role's pick inside its table: a project's model drops the host's effort and fast; a brief alone keeps them
  const pm = { agent: 'claude', model: 'opus', effort: 'high', fast: true, brief: 'host' } as const
  const roles = (r: object) =>
    effective(checkHost({ roles: { pm } }), null, checkProject({ roles: { pm: r } }, 'local')).roles?.pm
  expect(roles({ agent: 'claude', model: 'haiku', brief: 'here' })).toEqual({
    agent: 'claude',
    model: 'haiku',
    brief: 'here',
  })
  expect(roles({ agent: 'claude', brief: 'here' })).toEqual({ ...pm, brief: 'here' })
})

test("Project.layout: a folder's chats, a repo's workspaces, unless the gated layers set it; a change is broadcast", async () => {
  const a = await hostd()
  const dir = await temp()
  expect((await a.call<Project>('project.add', { path: dir })).layout).toBe('chats')
  const p = await a.call<Project>('project.add', {
    path: await repo({ '.duckdock/settings.toml': 'layout = "chats"\n' }),
  })
  expect(p.layout).toBe('workspaces') // the file's, not trusted yet
  const shown = () => a.notes.filter((n) => n.method === 'project' && n.params.id === p.id).at(-1)?.params.layout
  await a.trust(p.id)
  expect(shown()).toBe('chats')
  await a.call('settings.setLocal', { project: p.id, patch: { layout: 'workspaces' } })
  expect(shown()).toBe('workspaces')
  await a.call('settings.setLocal', { project: p.id, patch: { layout: null } })
  expect(shown()).toBe('chats')
  await a.call('settings.untrust', { project: p.id })
  expect(shown()).toBe('workspaces')
})
