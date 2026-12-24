// The settings layers (default < app < host < repo < file < local): what each sets, how a patch merges, and what a
// chat's agent starts with.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import {
  type AdapterFactory,
  type AdapterStart,
  type DockSettings,
  gateSpec,
  type HostStatus,
  isKind,
  permissionsOf,
  type Project,
  type Session,
  type SettingsView,
  type Trust,
  type Workspace,
  lineOf,
} from '../protocol.ts'
import { dockInput, dockSettings, dropRetired, parse } from '../settings-schema.ts'
import { copyIgnored } from './copy-ignored.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { cleanup, client, commit, repo, settingsEnv, start, temp } from './hostd-harness.ts'
import { BOARD_RULES } from './sessions-board.ts'
import {
  checkHost,
  checkProject,
  effective,
  hostLayersFactory,
  layersFrom,
  merge,
  repoLayer,
  STYLE_TEXT,
} from './settings-layers.ts'
import { createSettings, readProjectFile } from './settings.ts'

afterEach(cleanup)

const WRITING = STYLE_TEXT.askrubberduck

// A chat's instructions: the settings' part, then the board's rules (sessions-turns.ts).
const ins = (x: string) => `${x}\n\n${BOARD_RULES}`

// hostd with an adapter that records what it was started with.
async function hostd(adapter: AdapterFactory = fake, home?: string) {
  home ??= await temp()
  const starts: AdapterStart[] = []
  const c = await client((await start(home, (o) => (starts.push(o), adapter(o)))).path)
  // Approves the project file exactly as settings.get shows it.
  const trust = async (project: string) => {
    const v = await c.call<SettingsView>('settings.get', { project })
    return c.call<Trust>('settings.trust', { project, hash: v.trust!.hash })
  }
  return { ...c, home, starts, trust }
}

// SettingsView.under with no layer setting a key.
const UNSET = {
  autoArchiveOnMerge: false,
  deleteBranchOnArchive: false,
  pushUpstream: true,
  plan: true,
  style: 'askrubberduck' as const,
  subchats: false,
  feed: true,
  artifactCopy: true,
  commentWake: 'always' as const,
  artifactDir: '.duckdock/artifacts',
}

// Two hosts with a copy of one repository, its origin in two forms.
async function repoHosts() {
  const withOrigin = async (url: string) => {
    const d = await repo()
    await git(d, ['remote', 'add', 'origin', url])
    return d
  }
  const [a, b] = [await hostd(), await hostd()]
  const pa = await a.call<Project>('project.add', { path: await withOrigin('git@github.com:Me/x.git') })
  const pb = await b.call<Project>('project.add', { path: await withOrigin('https://github.com/me/x') })
  return { a, b, pa, pb }
}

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

test('adapter gets the env with secrets resolved, agent settings, prompt; missing secret errors name it', async () => {
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "be brief"\n[env]\nC = "project"\nD = "project"\n')
  const h = await hostd()
  await h.call('secret.set', { name: 'TOKEN', value: 's3cret' })
  await h.call('settings.setHost', {
    patch: {
      env: { C: 'host', D: 'host', T: 'x-${secret:TOKEN}' },
      agents: {
        claude: {
          binary: '/opt/claude',
          defaultPermission: 'ask',
        },
      },
    },
  })
  const project = await h.call<Project>('project.add', { path: src })
  await h.trust(project.id)
  await h.call('settings.setLocal', { project: project.id, patch: { env: { D: 'local' } } })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', {
    workspace: ws.id,
    agent: 'claude',
    prompt: 'hi',
    model: 'm1',
    effort: 'low',
  })
  expect(s.permission).toBe('ask') // defaultPermission
  const st = h.starts.at(-1)!
  expect(settingsEnv(st)).toEqual({ C: 'project', D: 'local', T: 'x-s3cret' })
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
  await expect(h.call('settings.setHost', { patch: { accounts: { nokey: { name: 'x' } } } })).rejects.toThrow(
    'host.accounts.nokey must be keyed agent:id',
  )
})

test("style: askrubberduck by default, none prepends nothing, the project's over every host's", async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const start = async () => (
    await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' }),
    h.starts.at(-1)!.instructions
  )
  expect(await start()).toBe(ins(STYLE_TEXT.askrubberduck))
  await h.call('settings.dock', { dock: { style: 'none' } })
  expect(await start()).toBe(BOARD_RULES)
  await h.call('settings.setLocal', { project: project.id, patch: { style: 'askrubberduck', prompt: 'be brief' } })
  expect(await start()).toBe(ins(`${STYLE_TEXT.askrubberduck}\n\nbe brief`))
  await h.call('settings.setLocal', { project: project.id, patch: { style: 'none' } })
  expect(await start()).toBe(ins('be brief'))
  await expect(h.call('settings.dock', { dock: { style: 'loud' as never } })).rejects.toThrow('askrubberduck, none')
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
  // over 100 MB in all: a wide glob does not fill the disk
  writeFileSync(join(src, 'big.env'), '')
  truncateSync(join(src, 'big.env'), (100 << 20) + 1) // sparse
  expect(await copyIgnored(src, await temp(), ['big.env'])).toEqual({ copied: [], skipped: 1 })
  expect(existsSync(join(outside, 'x.env'))).toBe(false)
  expect(readFileSync(join(dst, 'y.env'), 'utf8')).toBe('old\n')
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
    const { claudeExe } = await import('../adapters/claude-exe.ts')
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

test("host [factory] without on fills in a project's own and turns no line on", () => {
  const host = checkHost({
    factory: { maxUsd: 3, wip: 1 },
  })
  expect(effective(host).factory).toBeUndefined()
  expect(effective(host, {}).factory).toBeUndefined()
  expect(effective(host, { factory: { wip: 2 } }).factory).toEqual({ maxUsd: 3, wip: 2 })
  // A copy's limits and foreman alone turn no line on: the Factory tab writes them.
  expect(effective(host, null, { factory: { weekUsd: 9, foreman: {} } }).factory).toBeUndefined()
  // The host's wip is its shared places (tick), never a project's.
  expect(effective(host, null, { factory: { maxTurns: 9 } }).factory).toEqual({ maxUsd: 3, maxTurns: 9 })
  // All three layers: local over project over host, key by key.
  expect(effective(host, { factory: { wip: 2, maxTurns: 5 } }, { factory: { maxTurns: 9 } }).factory).toEqual({
    maxUsd: 3,
    wip: 2,
    maxTurns: 9,
  })
  expect(() => checkHost({ factory: { wipp: 1 } })).toThrow('factory.wipp')
})

// One table of the layer rule (effective, layersFrom, repoLayer): default < app < host < repo < file < local, and
// the layer each value comes from.
test('layers: each value from its highest layer, and from names that layer; a repo layer only by a network origin', () => {
  {
    // the app layer sits under the host: default < app < host < file < local, for a factory key and branchPrefix
    const app: DockSettings = {
      branchPrefix: 'app/',
      autoArchiveOnMerge: true,
      factory: { maxUsd: 1, maxTurns: 1, proposals: 1, heldDays: 1 },
    }
    const host = checkHost({ branchPrefix: 'host/', factory: { maxTurns: 2, proposals: 2, heldDays: 2 } })
    const file = { branchPrefix: 'file/', factory: { proposals: 3, heldDays: 3 } },
      local = { factory: { heldDays: 4 } }
    expect(effective({}).branchPrefix).toBe('duckdock/')
    expect(effective({}, null, undefined, app)).toMatchObject({ branchPrefix: 'app/', autoArchiveOnMerge: true })
    expect(effective(host, null, undefined, app).branchPrefix).toBe('host/')
    expect(effective(host, file, local, app)).toMatchObject({
      branchPrefix: 'file/',
      autoArchiveOnMerge: true,
      factory: { maxUsd: 1, maxTurns: 2, proposals: 3, heldDays: 4 },
    })
    expect(layersFrom(host, file, local, app)).toMatchObject({
      'factory.maxUsd': 'app',
      'factory.maxTurns': 'host',
      'factory.proposals': 'file',
      'factory.heldDays': 'local',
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
  }
  {
    // the repo layer sits between host and file: default < app < host < repo < file < local
    const app: DockSettings = { branchPrefix: 'app/', factory: { maxUsd: 1, maxTurns: 1, proposals: 1, heldDays: 1 } }
    const host = checkHost({ branchPrefix: 'host/', factory: { maxTurns: 2, proposals: 2, heldDays: 2 } })
    const repo = { branchPrefix: 'repo/', factory: { proposals: 5, heldDays: 5 } },
      file = { factory: { heldDays: 3 } },
      local = { factory: { heldDays: 4 } }
    expect(effective(host, null, undefined, app, repo)).toMatchObject({ branchPrefix: 'repo/' })
    expect(effective(host, { branchPrefix: 'file/', ...file }, local, app, repo)).toMatchObject({
      branchPrefix: 'file/',
      factory: { maxUsd: 1, maxTurns: 2, proposals: 5, heldDays: 4 },
    })
    expect(layersFrom(host, file, undefined, app, repo)).toMatchObject({
      'factory.maxUsd': 'app',
      'factory.maxTurns': 'host',
      'factory.proposals': 'repo',
      'factory.heldDays': 'file',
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
    expect(effective({}, null, { factory: { proposals: 1 } }, {}, { factory: { maxTurns: 3 } }).factory).toEqual({
      maxTurns: 3,
      proposals: 1,
    })
    expect(
      parse(dockSettings, { repos: { 'github.com/me/x': { factory: { on: true, wip: 2 } } } }, 'dock'),
    ).toBeTruthy()
  }
  {
    // repoLayer: only a network origin keys a repo layer, never a local path, file:// or a relative path
    const app: DockSettings = { repos: { 'github.com/me/x': { prompt: 'x' }, '/srv/x': { prompt: 'p' }, '../x': {} } }
    for (const o of ['git@github.com:me/x.git', 'https://github.com/me/x', 'ssh://git@github.com/me/x.git'])
      expect(repoLayer(app, o)).toEqual({ prompt: 'x' })
    for (const o of ['/srv/x', 'file:///srv/x', '../x', null]) expect(repoLayer(app, o)).toBeUndefined()
  }
  {
    // from: the layer of env, its names, scripts, files, prompt, plan and style
    const host = checkHost({ env: { H: 'h' } })
    const repo = { env: { R: 'r' }, scripts: { setup: 's' }, files: ['.env'], style: 'none' as const }
    expect(
      layersFrom(host, { prompt: 'p' }, { scripts: { run: { dev: { command: 'd' } } } }, { plan: false }, repo),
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
      plan: 'app',
      style: 'repo',
    })
  }
  {
    // layersFrom: the layer of each effective factory value; the host wip is no project's
    const host = checkHost({
      factory: { maxUsd: 3, wip: 4, tasks: { review: [{ agent: 'codex' }] } },
    })
    expect(layersFrom(host, { factory: { maxUsd: 5, proposals: 1 } }, { factory: { proposals: 2 } })).toEqual({
      'factory.maxUsd': 'file',
      'factory.tasks': 'host',
      'factory.tasks.review': 'host',
      'factory.proposals': 'local',
    })
  }
})

test("settings.dock: the client's app layer, kept apart from the host's, under it in every project", async () => {
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: await repo() })
  await h.call('settings.dock', { dock: { branchPrefix: 'app/', factory: { maxTurns: 7 } } })
  await h.call('settings.setLocal', { project: project.id, patch: { factory: { proposals: 1 } } })
  const v = await h.call<SettingsView>('settings.get', { project: project.id })
  expect(v).toMatchObject({
    app: { branchPrefix: 'app/' },
    host: {},
    effective: { branchPrefix: 'app/', factory: { maxTurns: 7, proposals: 1 } },
    from: { branchPrefix: 'app', 'factory.maxTurns': 'app', 'factory.proposals': 'local' },
  })
  await h.call('settings.setHost', { patch: { branchPrefix: 'me/' } })
  const w = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', name: 'a' })
  expect(w.branch).toBe('me/a')
  await expect(h.call('settings.dock', { dock: { factory: { wip: 1 } } })).rejects.toThrow('dock.factory.wip')
})

test('settings.setLocal edit: one that another write made unsafe is refused (kind stale), nothing written', async () => {
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: await repo() })
  const local = async () => (await h.call<SettingsView>('settings.get', { project: project.id })).local
  const other = (merge: object | null) =>
    h.call('settings.setLocal', { project: project.id, patch: { factory: { on: true, merge } } })
  const edit = (path: string, x: unknown, seen = false) =>
    h.call('settings.setLocal', { project: project.id, edit: { path, x, seen } }).catch((e: Error) => e)
  // the page showed merging on; another client turned it off: the edit would turn it on again
  await other({ signoff: 'always' })
  await other(null)
  expect([isKind(await edit('merge.signoff', 'protected'), 'stale'), await local()]).toEqual([
    true,
    { factory: { on: true } },
  ])
  // another client added a key: the reset drops its own key alone
  await other({ signoff: 'always', serial: true })
  await edit('merge.signoff', null)
  expect(await local()).toEqual({ factory: { on: true, merge: { serial: true } } })
  // the last key's reset turns merging off: refused unless the human saw the warning
  expect(isKind(await edit('merge.serial', null), 'stale')).toBe(true)
  await edit('merge.serial', null, true)
  expect(await local()).toEqual({ factory: { on: true } })
})

test("settings.dock's repos: one origin's layer on every host's trusted copy, an untrusted one's or a folder's none", async () => {
  const { a, b, pa, pb } = await repoHosts()
  const folder = await a.call<Project>('project.add', { path: await temp() })
  const x = { branchPrefix: 'x/', env: { FOO: 'bar' }, scripts: { setup: 'make' }, factory: { on: true }, plan: true }
  const dock = { branchPrefix: 'app/', plan: false, repos: { 'github.com/me/x': x } }
  for (const h of [a, b]) await h.call('settings.dock', { dock })
  // Untrusted: defaults < app < host < local, the repo layer held.
  const held = await a.call<SettingsView>('settings.get', { project: pa.id })
  const base = { ...UNSET, plan: false, branchPrefix: 'app/', scripts: { runMode: 'concurrent' } },
    local = { ...UNSET, plan: true, branchPrefix: 'x/', scripts: { setup: 'make', runMode: 'concurrent' } }
  expect(held).toMatchObject({
    repo: x,
    repoHeld: true,
    effective: { branchPrefix: 'app/' },
    under: { repo: { plan: false }, local: { plan: false } },
  })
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
    // under: the inherited settings alone (no env), each layer's without itself and those over it
    expect(v.under).toEqual({ repo: base, local })
    await h.call('settings.setLocal', { project: p.id, patch: { plan: false, subchats: true } })
    const own = await h.call<SettingsView>('settings.get', { project: p.id })
    expect([own.under, own.from?.subchats]).toEqual([{ repo: base, local }, 'local'])
  }
  // A file that applies is under the copy's own, over the repository's; an untrusted one under neither.
  await mkdir(join(pa.path, '.duckdock'), { recursive: true })
  await Bun.write(
    join(pa.path, '.duckdock/settings.toml'),
    `plan = false
feed = false
baseBranch = "dev"
files = [".env"]
artifactDir = "docs"
layout = "chats"
[scripts]
setup = "bun i"
teardown = "rm -rf x"
runMode = "nonconcurrent"
[env]
A = "b"
`,
  )
  const fromFile = {
    ...base,
    feed: false,
    baseBranch: 'dev',
    files: ['.env'],
    artifactDir: 'docs',
    layout: 'chats' as const,
    scripts: { setup: 'bun i', teardown: 'rm -rf x', runMode: 'nonconcurrent' as const },
  }
  // trusted: the repository's layer is under the file
  for (const [mode, want] of [
    ['trusted', { ...fromFile, branchPrefix: 'x/' }],
    ['ask', base],
  ] as const) {
    await a.call('project.setTrust', { project: pa.id, mode })
    expect((await a.call<SettingsView>('settings.get', { project: pa.id })).under).toEqual({
      repo: base,
      local: want,
    })
  }
  await rm(join(pa.path, '.duckdock'), { recursive: true })
  await a.call('project.setTrust', { project: pa.id, mode: 'trusted' })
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

test("decision providers: the host's checked; decide.model takes a claude or a provider's config, or false", () => {
  expect(
    checkHost({ decision: { typesafe: { model: 'jev-2', url: 'https://typesafe.example/v1/' } } }).decision,
  ).toEqual({ typesafe: { model: 'jev-2', url: 'https://typesafe.example/v1/' } })
  for (const [typesafe, err] of [
    [{ model: '' }, 'a model name'],
    [{ url: 'ftp://x' }, 'an http(s) URL'],
    [{ url: 'typesafe' }, 'an http(s) URL'],
    [{ key: 'not a name' }, 'a secret name'],
    [{ protocol: 'openai' }, '"systemone"'],
    [{ token: 'k' }, 'unknown setting'],
  ] as const)
    expect(() => checkHost({ decision: { typesafe } })).toThrow(err)
  for (const name of ['codex', 'model', 'builder'])
    expect(() => checkHost({ decision: { [name]: {} } })).toThrow("not an agent's")
  const ok = [
    [{ agent: 'claude', model: 'sonnet', effort: 'high', fast: true }, 'claude:sonnet'],
    [{ agent: 'typesafe' }, 'typesafe'],
    [{ agent: 'typesafe', model: 'jev-2' }, 'typesafe:jev-2'],
    [{ agent: 'respan', model: 'span-02' }, 'respan:span-02'],
  ] as const
  for (const [model, spec] of ok) {
    expect(checkHost({ factory: { decide: { model } } }).factory?.decide?.model).toEqual(model)
    expect(gateSpec(model)).toBe(spec)
  }
  expect(checkHost({ factory: { decide: { model: false } } }).factory?.decide?.model).toBe(false)
  for (const [model, err] of [
    [{ agent: 'codex', model: 'gpt-6' }, 'not codex'],
    ['claude:sonnet', 'a table'],
    [{ agent: 'claude', x: 1 }, 'unknown setting'],
  ] as const) {
    expect(() => checkHost({ factory: { decide: { model } } })).toThrow(err)
  }
})

test('a stored factory line that does not parse says so where it applies, refuses no other write, and goes with the write that mends it', async () => {
  const home = await temp(),
    db = openDb(home),
    id = asProjectId('p1'),
    src = await repo({}),
    bad = { steps: { review: { when: { label: 'ui' } } } } as never,
    said = 'factory.steps.review.when.label'
  db.insertProject({ id, path: src, name: 'p', git: true, createdAt: 1 })
  db.setSettings('host', { factory: bad })
  db.setSettings(`local:${id}`, { factory: bad })
  const s = createSettings(db, home, () => {}),
    error = () => s.get({ project: id }).effective.lineError
  expect(error()).toBe(`unknown setting host.${said}`)
  // a deny rule goes in; the table stays as it was
  const rules = { rm: { decision: 'deny' as const, prefix: [['rm']] } }
  expect(s.setHost({ patch: { permissions: { rules } } })).toMatchObject({ permissions: { rules }, factory: bad })
  expect(s.setLocal({ project: id, patch: { permissions: { rules } } }).factory).toEqual(bad)
  expect(error()).toBe(`unknown setting host.${said}`)
  expect(() => s.setHost({ patch: { branchPrefix: 1 } })).toThrow('host.branchPrefix')
  expect(() => s.setHost({ patch: { factory: { steps: { check: { off: true } } } } })).toThrow(said)
  s.setHost({ patch: { factory: { steps: null } } })
  expect(error()).toBe(`unknown setting local.${said}`)
  s.setLocal({ project: id, patch: { factory: null } })
  expect(error()).toBeUndefined()

  // dock.json's, from its start: every project's, or its repository's alone
  const started = (dock: object) => {
    db.setSettings('dock', dock)
    const n = createSettings(db, home, () => {})
    return [n, n.get({ project: id }).effective.lineError] as const
  }
  const [n, all] = started({ factory: bad })
  expect(all).toBe(`unknown setting dock.${said}`)
  n.setDock({ dock: {} })
  expect(n.get({ project: id }).effective.lineError).toBeUndefined()
  expect(started({ repos: { 'github.com/me/x': { factory: bad } } })[1]).toBeUndefined()
  await git(src, ['remote', 'add', 'origin', 'git@github.com:me/x.git'])
  db.setSettings(`mode:${id}`, { mode: 'trusted' })
  expect(started({ repos: { 'github.com/me/x': { factory: bad } } })[1]).toContain(said)
})

test('before 0.10.0: a stored [typesafe] reads as [decision.typesafe] from the start; a patch of it goes there too', async () => {
  const home = await temp(),
    db = openDb(home)
  db.setSettings('host', { typesafe: { model: 'jev-2', url: 'https://t.example/v1' } })
  const s = createSettings(db, home, () => {})
  expect(db.settings('host')).toEqual({ decision: { typesafe: { model: 'jev-2', url: 'https://t.example/v1' } } })
  expect(s.setHost({ patch: { typesafe: { url: null } } }).decision).toEqual({ typesafe: { model: 'jev-2' } })
})

test('before 0.11.0: a retired [factory] key parses: a saved layer drops it silently, the file shows it ignored, a patch is refused', async () => {
  const home = await temp(),
    db = openDb(home),
    id = asProjectId('p1')
  const src = await repo({
    '.duckdock/settings.toml':
      '[factory]\nwip = 1\nretries = 5\n[factory.decide.model]\nagent = "typesafe"\n[factory.product]\nrole = "pm"\ngoal = "Ship"\n[factory.steps.look]\nask = "product"\n[factory.steps.review]\nskip = ["race", "diverge"]\n[roles.pm]\nagent = "claude"\nbrief = "b"\n',
  })
  db.insertProject({ id, path: src, name: 'p', git: true, createdAt: 1 })
  db.setSettings('host', { factory: { maxUsd: 3, stallTurns: 9, route: { auto: true } } })
  db.setSettings('dock', { factory: { classes: { light: { reviewers: 0 } }, builder: { agent: 'codex' } } })
  db.setSettings(`local:${id}`, {
    factory: { kinds: { code: { builder: { agent: 'codex' } } }, decide: { votes: 3 } },
  } as never)
  db.insertProject({ id: asProjectId('p2'), path: join(home, 'p2'), name: 'q', git: true, createdAt: 1 })
  db.setSettings('local:p2', {
    factory: { steps: { look: { ask: 'product' }, review: { skip: ['race'], minutes: 9 } } },
  } as never) // the role in another layer
  const s = createSettings(db, home, () => {})
  s.setTrust({ project: id, mode: 'trusted' })
  expect([db.settings('host'), db.settings('dock'), db.settings(`local:${id}`)]).toEqual([
    { factory: { maxUsd: 3 } },
    { factory: {} },
    { factory: { kinds: { code: {} } } },
  ])
  expect(db.settings('local:p2')).toEqual({ factory: { steps: { review: { minutes: 9 }, merge: { off: true } } } })
  const v = s.get({ project: id })
  expect([v.file, v.warning]).toEqual([
    // before 0.12.0: the product's goal is the project's, and no item races
    { factory: { wip: 1, goal: 'Ship', steps: { review: { skip: ['diverge'] }, merge: { off: true } } } },
    'ignored project.factory.steps.look (retired: the line has no ask or agent steps, each merge waits for you until you remove them); project.roles (retired); project.factory.retries (retired); project.factory.product (retired); project.factory.decide (retired)',
  ])
  // before 0.14.0: the built-in step plan; a step of the project's by that name stays
  const plan = { off: true, minutes: 5 },
    x = { steps: { plan, look: { after: 'plan', run: ['r'] } }, hooks: [{ on: ['step:plan'], run: ['r'] }] }
  expect(dropRetired({ factory: x }, 'project')).toEqual(['project.factory.steps.plan (retired)'])
  expect(x).toEqual({ steps: { look: { before: 'build', run: ['r'] } }, hooks: [] } as never)
  const own = { steps: { plan: { before: 'build', run: ['r'] }, look: { after: 'plan', run: ['r'] } } }
  expect([dropRetired({ factory: own }, 'project'), own.steps.look.after]).toEqual([[], 'plan'])
  expect(() => s.setHost({ patch: { factory: { reviewers: 2 } } })).toThrow('host.factory.reviewers is retired')
  expect(() => s.setLocal({ project: id, patch: { factory: { watch: { votes: 3 } } } })).toThrow(
    'local.factory.watch is retired',
  )
  // before 0.14.0: a project's decide model; a host's stays
  const decide = { factory: { decide: { model: { agent: 'typesafe' } } } }
  expect(() => s.setLocal({ project: id, patch: decide })).toThrow('local.factory.decide is retired')
  expect(s.setHost({ patch: { factory: { tasks: null, retries: null } } }).factory).toEqual({ maxUsd: 3 }) // a 0.10 clear
  // a 0.10 client's dock.json at settings.dock's door: taken, the key gone
  expect(parse(dockInput, { repos: { 'github.com/me/x': { factory: { retries: 1, wip: 2 } } } }, 'dock')).toEqual({
    repos: { 'github.com/me/x': { factory: { wip: 2 } } },
  })
})

test('before 0.14.0: a step with ask or agent goes with a warning, and each merge waits for the human', async () => {
  const home = await temp(),
    db = openDb(home),
    id = asProjectId('p1'),
    gate = '(retired: the line has no ask or agent steps, each merge waits for you until you '
  const src = await repo({
    '.duckdock/settings.toml': `
[scripts.run.r]
command = "true"
[factory.steps.legal]
after = "review"
ask = "human"
[factory.steps.docs]
after = "legal"
agent = { agent = "claude" }
instruction = "x"
[factory.steps.scan]
after = "docs"
run = ["r"]
outcomes = ["ok", "odd"]
on = { odd = "legal" }
when = { labels = "ui", not = { steps = { legal = "redo" } } }
[factory.steps.merge]
when = { labels = "ui" }
[[factory.rules]]
when = { steps = { legal = "redo" } }
set = { class = "deep" }
[[factory.rules]]
set = { maxUsd = 2 }
[[factory.hooks]]
on = ["held", "step:legal", "step:docs:pass"]
run = ["r"]
`,
  })
  db.insertProject({ id, path: src, name: 'p', git: true, createdAt: 1 })
  db.setSettings(`local:${id}`, {
    factory: { wip: 1, steps: { ask: { before: 'review', ask: 'role:pm' }, near: { after: 'legal', run: ['r'] } } },
  } as never)
  const s = createSettings(db, home, () => {})
  s.setTrust({ project: id, mode: 'trusted' })
  const v = s.get({ project: id })
  expect(db.settings(`local:${id}`)).toEqual({
    factory: { wip: 1, steps: { near: { after: 'legal', run: ['r'] }, merge: { off: true } } },
  })
  expect(v.file?.factory).toEqual({
    steps: {
      scan: { after: 'review', run: ['r'], outcomes: ['ok', 'odd'], on: { odd: 'hold' }, when: { labels: 'ui' } },
      merge: { off: true },
    },
    rules: [{ set: { maxUsd: 2 } }],
    hooks: [{ on: ['held'], run: ['r'] }],
  })
  for (const x of ['steps.legal', 'steps.docs', 'steps.scan.when', 'rules[0]'])
    expect(v.warning).toContain(`project.factory.${x} ${gate}remove them)`)
  expect(v.warning).toContain(`local.factory.steps.ask ${gate}clear factory.steps.merge.off)`)
  // a saved step beside one that the repo's file has lost: the error names it
  expect(lineOf(v.effective).error).toBe('factory.steps.near.after must be a step of the line')
  expect(() => s.setLocal({ project: id, patch: { factory: { steps: { ask: { ask: 'human' } } } } as never })).toThrow(
    'local.factory.steps.ask is retired',
  )
})

test("an agent config replaces whole across layers and in a patch: a project's agent never runs on the host's model or effort", () => {
  const host = checkHost({
    factory: { decide: { model: { agent: 'claude', model: 'opus', effort: 'high', fast: true } } },
  })
  const app = parse(dockInput, { factory: { decide: { model: { agent: 'typesafe' } } } }, 'dock')
  expect(hostLayersFactory(app, {}).decide?.model).toEqual({ agent: 'typesafe' })
  expect(hostLayersFactory(app, host).decide?.model).toEqual(host.factory!.decide!.model!)
  expect(
    merge(host, { factory: { decide: { model: { agent: 'claude', model: 'sonnet' } } } }).factory?.decide?.model,
  ).toEqual({
    agent: 'claude',
    model: 'sonnet',
  })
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

test("a rule's edit replaces it whole: the old one's tool, why and examples do not stay", async () => {
  const c = await client((await start(await temp())).path)
  const was = { decision: 'deny', tool: 'Bash', why: 'x', match: [['Bash']] }
  await c.call('settings.setHost', { patch: { permissions: { rules: { k: was } } } })
  await c.call('settings.setHost', {
    patch: { permissions: { rules: { k: { decision: 'allow', prefix: [['ls']] } } } },
  })
  const v = await c.call<SettingsView>('settings.get', {})
  expect(v.host.permissions?.rules).toEqual({ k: { decision: 'allow', prefix: [['ls']] } })
  c.close()
})

test("permissions: every host's rules hold with the host's, its own of a name in its place; its reviewer and rounds first", () => {
  const model = { agent: 'claude', model: 'haiku' } as const,
    typesafe = { agent: 'typesafe' } as const
  const r = (decision: 'allow' | 'ask' | 'deny') => ({ decision, prefix: [['git'], ['push']] })
  type P = DockSettings['permissions']
  const cases: [app: P, host: P, rules: string[], reviewer: unknown, rounds: number][] = [
    [undefined, undefined, [], undefined, 5],
    [{ rules: { a: r('deny') } }, undefined, ['app/a deny'], undefined, 5],
    [{ rules: { a: r('deny') } }, { rules: { a: r('allow') } }, ['host/a allow'], undefined, 5], // weaker: the host's word
    [{ rules: { a: r('allow') } }, { rules: { b: r('deny') } }, ['app/a allow', 'host/b deny'], undefined, 5],
    [{ review: { model, agentRounds: 2 } }, undefined, [], model, 2],
    [{ review: { model, agentRounds: 2 } }, { review: { model: false } }, [], undefined, 2],
    [{ review: { model, agentRounds: 2 } }, { review: { model: typesafe, agentRounds: 7 } }, [], typesafe, 7],
    [{ review: { model: false } }, { review: { model } }, [], model, 5],
  ]
  for (const [a, h, rules, reviewer, agentRounds] of cases) {
    const app = parse(dockSettings, { ...(a && { permissions: a }) }, 'dock'),
      host = checkHost({ ...(h && { permissions: h }) })
    const got = effective(host, null, undefined, app).permissions?.rules ?? {}
    expect(Object.entries(got).map(([k, x]) => `${k} ${x.decision}`)).toEqual(rules)
    expect(permissionsOf(app, host)).toMatchObject({ agentRounds })
    expect(permissionsOf(app, host).reviewer).toEqual(reviewer as never)
  }
  // a project's deny still holds over the host's allow of every host's name: no layer but the host's replaces
  const local = checkProject({ permissions: { rules: { a: r('deny') } } }, 'local')
  const all = effective(checkHost({ permissions: { rules: { a: r('allow') } } }), null, local).permissions!.rules!
  expect(Object.keys(all)).toEqual(['host/a', 'local/a'])
  expect(() => parse(dockSettings, { permissions: { codexServer: true } }, 'dock')).toThrow('codexServer') // a host's alone
})
