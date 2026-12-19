import { Database } from 'bun:sqlite'
import { afterEach, expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

import { fake } from '../adapters/fake.ts'
import { kitSync, moveLibrary } from '../client/kit-sync.ts'
import { createMockClient } from '../client/mock.ts'
import type { Call } from '../client/move.ts'
import { encodeKit, type KitFiles, packTar } from '../kit.ts'
import type { AdapterStart, HostOp, KitTool, Session, VaultEntry, Workspace } from '../protocol.ts'
import { openDb } from './db.ts'
import { cleanup, client, repo, sha256, start, temp, until, waitStatus } from './hostd-harness.ts'

const HOME = process.env.HOME
delete process.env.OPENCODE_CONFIG_DIR // a shell's own would put opencode's kits there
afterEach(async () => {
  await cleanup()
  process.env.HOME = HOME
  globalThis.fetch = realFetch
})
const realFetch = globalThis.fetch

const text = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
const kit = (files: Record<string, string>, toml = 'name = "vk-base"\n'): KitFiles =>
  new Map([['kit.toml', text(toml)], ...Object.entries(files).map(([p, s]) => [p, text(s)] as const)])
const SKILL = { 'skills/x/SKILL.md': '---\nname: x\n---\nhi\n' }

type C = Awaited<ReturnType<typeof client>>
// The kit's bytes as a blob on the host.
const put = async (c: C, b: Uint8Array) =>
  (await c.call<{ token: string }>('blob.write', { offset: 0, data: Buffer.from(b).toString('base64') })).token

// The library's main host group (groups.json, made on the first read).
const mainOf = async (c: C) => (await c.call<{ main: string }>('group.list')).main

// The library of c moved to another host and back, as a hub's moves do.
async function roundTrip(c: C) {
  const at: Record<string, C> = { c, d: await client((await start(await temp())).path) }
  const call = ((h: string, m: string, p: unknown) => at[h]!.call(m, p)) as Call
  for (const [from, to] of [
    ['c', 'd'],
    ['d', 'c'],
  ] as const) {
    const id = async (h: string) => (await call(h, 'library.state', {})).id
    const move = `${from}-${to}`
    await call(to, 'kit.pending', { from, id: await id(from), move })
    await call(from, 'kit.pending', { from: to, id: await id(to), move, self: await id(from), op: 'freeze' })
    await moveLibrary(call, from, to)
  }
}

async function rig() {
  const user = await temp()
  process.env.HOME = user // ~/.local/bin, codex's ~/.agents: the test's own
  const home = join(user, '.duckdock')
  const starts: AdapterStart[] = []
  const s = await start(home, (o) => (starts.push(o), fake(o)))
  const c = await client(s.path)
  const claude = join(user, 'claude'),
    oc = join(user, 'oc')
  // codex's skills are under $HOME/.agents whatever its home: turned off here.
  await c.call('settings.setHost', {
    patch: { env: { CLAUDE_CONFIG_DIR: claude, OPENCODE_CONFIG_DIR: oc }, agents: { codex: { off: true } } },
  })
  // In the library, then on this host: what kit-sync does.
  const send = async (files: KitFiles) => {
    const lib = await c.call<{ version: string; exec: string; name: string; approve?: true }>('kit.put', {
      token: await put(c, encodeKit(files)),
    })
    if (lib.approve) await c.call('kit.approve', { name: lib.name, exec: lib.exec })
    const b = await c.call<{ token: string }>('kit.get', { name: lib.name })
    const st = await c.call<{ token: string }>('blob.write', {
      offset: 0,
      data: Buffer.from(
        await (async () => {
          const r = await c.call<{ data: string }>('blob.read', { token: b.token, offset: 0 })
          return Buffer.from(r.data, 'base64')
        })(),
      ).toString('base64'),
    })
    return c.call<any>('kit.apply', { name: lib.name, version: lib.version, exec: lib.exec, token: st.token })
  }
  return { c, s, home, user, claude, oc, send, starts }
}

test('kit.apply places a kit for its agents; a new version removes what left it and leaves an edited file', async () => {
  const { c, claude, oc, send, starts } = await rig()
  const v1 = await send(kit({ ...SKILL, 'agents/rev.md': 'r1', 'commands/go.md': 'g1', 'instructions.md': 'Be dry.' }))
  expect(v1.conflicts).toEqual([])
  expect(v1.skipped).toEqual(['codex'])
  expect(readFileSync(join(claude, 'skills/x/SKILL.md'), 'utf8')).toContain('hi')
  expect(readFileSync(join(oc, 'agents/rev.md'), 'utf8')).toBe('r1')
  expect(readFileSync(join(claude, 'commands/go.md'), 'utf8')).toBe('g1')

  // Its instructions reach a chat started after it, after the style.
  const p = await c.call<{ id: string }>('project.add', { path: await repo() })
  const ws = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const chat = await c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  await c.call('session.send', { session: chat.id, text: 'hi' })
  await waitStatus(c, chat.id, 'idle')
  expect(starts.at(-1)!.instructions).toContain('Be dry.')

  writeFileSync(join(claude, 'commands/go.md'), 'mine')
  const v2 = await send(kit({ ...SKILL, 'agents/rev.md': 'r2' }))
  expect(existsSync(join(oc, 'commands/go.md'))).toBe(false) // left the kit, unchanged: gone
  expect(readFileSync(join(claude, 'commands/go.md'), 'utf8')).toBe('mine') // edited: kept
  expect(readFileSync(join(claude, 'agents/rev.md'), 'utf8')).toBe('r2')
  expect(v2.conflicts).toEqual([
    { path: join(claude, 'commands/go.md'), reason: 'edited', disk: sha256(Buffer.from('mine')), kit: '' },
  ])
  // keep: the human's file, no longer the kit's
  const r = await c.call<any>('kit.resolve', {
    name: 'vk-base',
    path: join(claude, 'commands/go.md'),
    take: 'keep',
    disk: sha256(Buffer.from('mine')),
    kit: '',
  })
  expect(r.conflicts).toEqual([])

  await c.call('kit.drop', { name: 'vk-base' })
  expect(existsSync(join(claude, 'skills/x'))).toBe(false)
  expect(readFileSync(join(claude, 'commands/go.md'), 'utf8')).toBe('mine')
  expect((await c.call<any>('kit.status')).kits).toEqual([])
})

test("opencode's kit goes under the host's XDG_CONFIG_HOME, where its config is read, without OPENCODE_CONFIG_DIR", async () => {
  const { c, user, send } = await rig()
  const xdg = join(user, 'xdg')
  await c.call('settings.setHost', { patch: { env: { OPENCODE_CONFIG_DIR: null, XDG_CONFIG_HOME: xdg } } })
  await send(kit(SKILL))
  expect(readFileSync(join(xdg, 'opencode/skills/x/SKILL.md'), 'utf8')).toContain('hi')
})

test("claude's kit goes under the host env's HOME, where its chats read it, not hostd's", async () => {
  const { c, user, send } = await rig()
  const home = join(user, 'host-home'),
    keep = process.env.CLAUDE_CONFIG_DIR // test-setup's, else it wins over any HOME
  delete process.env.CLAUDE_CONFIG_DIR
  try {
    await c.call('settings.setHost', { patch: { env: { CLAUDE_CONFIG_DIR: null, HOME: home } } })
    await send(kit(SKILL))
    expect(readFileSync(join(home, '.claude/skills/x/SKILL.md'), 'utf8')).toContain('hi')
    expect(existsSync(join(user, '.claude/skills/x'))).toBe(false)
  } finally {
    process.env.CLAUDE_CONFIG_DIR = keep
  }
})

test("a file not the kit's is a conflict; take writes the kit's, a stale take is refused; a same file is the kit's", async () => {
  const { c, claude, oc, send } = await rig()
  mkdirSync(join(claude, 'agents'), { recursive: true })
  writeFileSync(join(claude, 'agents/rev.md'), 'theirs')
  mkdirSync(join(oc, 'agents'), { recursive: true })
  writeFileSync(join(oc, 'agents/rev.md'), 'r1') // the kit's own content: taken as its
  const v = await send(kit({ ...SKILL, 'agents/rev.md': 'r1' }))
  const path = join(claude, 'agents/rev.md')
  expect(v.conflicts).toEqual([
    { path, reason: 'foreign', disk: sha256(Buffer.from('theirs')), kit: sha256(Buffer.from('r1')) },
  ])
  const ask = {
    name: 'vk-base',
    path,
    take: 'take',
    disk: sha256(Buffer.from('theirs')),
    kit: sha256(Buffer.from('r1')),
  }
  writeFileSync(path, 'theirs again')
  await expect(c.call('kit.resolve', ask)).rejects.toThrow('changed since')
  const r = await c.call<any>('kit.resolve', { ...ask, disk: sha256(Buffer.from('theirs again')) })
  expect(r.conflicts).toEqual([])
  expect(readFileSync(path, 'utf8')).toBe('r1')
})

test('a link on the way is a conflict: nothing written through it', async () => {
  const { claude, user, send } = await rig()
  const away = join(user, 'away')
  mkdirSync(away)
  mkdirSync(join(claude, 'skills'), { recursive: true })
  symlinkSync(away, join(claude, 'skills/x'))
  const v = await send(kit(SKILL))
  expect(v.conflicts.map((x: any) => x.reason)).toEqual(['link'])
  expect(existsSync(join(away, 'SKILL.md'))).toBe(false)
})

test('kit.apply refuses a version or exec not its own, and a tar outside the contract', async () => {
  const { c } = await rig()
  const b = encodeKit(kit(SKILL))
  const lib = await c.call<any>('kit.put', { token: await put(c, b) })
  await expect(
    c.call('kit.apply', { name: 'vk-base', version: lib.version, exec: 'f'.repeat(64), token: await put(c, b) }),
  ).rejects.toThrow('not the one sent')
  await expect(
    c.call('kit.apply', { name: 'vk-base', version: 'e'.repeat(64), exec: '', token: await put(c, b) }),
  ).rejects.toThrow('not the one sent')
  const bad = (files: KitFiles) => put(c, zstdCompressSync(packTar(files)))
  await expect(c.call('kit.put', { token: await bad(kit({ 'skills/../x': '1' })) })).rejects.toThrow('no place')
  await expect(c.call('kit.put', { token: await bad(kit({ 'bin/x': '1' })) })).rejects.toThrow('no place')
  expect((await c.call<any>('kit.list', { groups: true })).kits.map((k: any) => k.name)).toEqual(['vk-base'])
  // a client before 0.10.0 reads no groups: its kit-sync would drop every kit and the shared secrets
  for (const m of ['kit.list', 'vault.list']) await expect(c.call(m, {})).rejects.toThrow('update this duckdock')
})

test('a kit with install.sh or MCP runs its whole version; [tools] alone their hash; the chat gets its instructions', async () => {
  const { c } = await rig()
  const lib = async (files: KitFiles) => c.call<any>('kit.put', { token: await put(c, encodeKit(files)) })
  const sh = await lib(kit({ ...SKILL, 'install.sh': 'true' }))
  expect(sh.exec).toBe(sh.version)
  const tools = await lib(kit(SKILL, 'name = "vk-base"\n[tools]\npkg = [{ name = "ripgrep", cmd = "rg" }]\n'))
  expect(tools.exec).toMatch(/^[0-9a-f]{64}$/)
  expect(tools.exec).not.toBe(tools.version)
  // kit.list names the tools of the version hosts get (the wizard's "from" badges), by kind, a kind only with names
  const all = `pkg = [{ name = "ripgrep", cmd = "rg" }]\nnpm = [{ name = "@colbymchenry/codegraph", cmd = "codegraph" }]
[[tools.bin]]\nname = "fd"\nurl = "https://x.test/fd"\nsha256 = { linux-x64 = "${'0'.repeat(64)}" }\n`
  const full = await lib(kit(SKILL, `name = "vk-base"\n[tools]\n${all}`))
  const listed = async () => (await c.call<any>('kit.list', { groups: true })).kits[0].tools
  expect(await listed()).toBeUndefined() // no version ready yet
  await c.call('kit.approve', { name: 'vk-base', exec: full.exec })
  const ready = { pkg: ['ripgrep'], npm: ['@colbymchenry/codegraph'], bin: ['fd'] }
  expect(await listed()).toEqual(ready)
  // a version that waits for its approval: hosts still get the approved one's tools
  await lib(kit(SKILL, 'name = "vk-base"\n[tools]\npkg = [{ name = "htop" }]\n'))
  expect(await listed()).toEqual(ready)
  // install: the ready version's install.sh (the wizard waits for it), never the folder's while it waits
  const head = async () => (await c.call<any>('kit.list', { groups: true })).kits[0]
  expect(await head()).not.toHaveProperty('install')
  const withSh = await lib(kit({ ...SKILL, 'install.sh': 'true' }, `name = "vk-base"\n[tools]\n${all}`))
  expect(await head()).not.toHaveProperty('install')
  await c.call('kit.approve', { name: 'vk-base', exec: withSh.exec })
  expect((await head()).install).toBe(true)
  const plain = await lib(kit(SKILL))
  expect(plain.exec).toBe('')
  expect((await c.call<any>('kit.list', { groups: true })).kits[0]).not.toHaveProperty('tools')
  await expect(
    lib(kit(SKILL, 'name = "vk-base"\n[mcp.gh]\ncommand = "x"\nrepos = []\nenv = { T = "raw" }\n')),
  ).rejects.toThrow('a kit carries no values')
})

test("a hub's member takes kit.apply from its hub alone", async () => {
  const { c } = await rig()
  await c.call('settings.setHost', { patch: { hub: { name: 'build-box', epoch: 1 } } })
  const b = encodeKit(kit(SKILL))
  const lib = await c.call<any>('kit.put', { token: await put(c, b) })
  await expect(
    c.call('kit.apply', { name: 'vk-base', version: lib.version, exec: '', token: await put(c, b) }),
  ).rejects.toMatchObject({ kind: 'hub' })
})

test("a file the kit found as its own is the human's again on a drop; a kit that gave way takes the path back", async () => {
  const { c, user, claude, send } = await rig()
  mkdirSync(join(claude, 'agents'), { recursive: true })
  writeFileSync(join(claude, 'agents/rev.md'), 'r1') // the human's, the kit's bytes
  await send(kit({ ...SKILL, 'agents/rev.md': 'r1' }))
  await c.call('kit.drop', { name: 'vk-base' })
  expect(readFileSync(join(claude, 'agents/rev.md'), 'utf8')).toBe('r1') // found, never written: left

  // other gives way to vk-base on a path vk-base writes, with no conflict (the human, 2026-11-30: another kit's file is
  // no conflict); then vk-base drops: other takes it.
  rmSync(join(claude, 'agents/rev.md'))
  await send(kit({ ...SKILL, 'agents/rev.md': 'mine' }))
  const v = await send(kit({ 'agents/rev.md': 'theirs' }, 'name = "other"\n'))
  const path = join(claude, 'agents/rev.md')
  expect(v.conflicts).toEqual([])
  expect(v.shared).toEqual([{ kit: 'vk-base', files: 2 }]) // a path per agent dir
  expect(readFileSync(path, 'utf8')).toBe('mine')
  await c.call('kit.drop', { name: 'vk-base' })
  expect(readFileSync(path, 'utf8')).toBe('theirs')
  // vk-base gives way to other now; the human edits the file, then other drops: the edit stays, and vk-base shows it
  // as a conflict, not as a path a gone kit puts (the review of the kit host row, 2026-11-30).
  expect((await send(kit({ ...SKILL, 'agents/rev.md': 'mine' }))).shared).toEqual([{ kit: 'other', files: 2 }])
  writeFileSync(path, 'edited')
  await c.call('kit.drop', { name: 'other' })
  const back = (await c.call<any>('kit.status')).kits.find((k: any) => k.name === 'vk-base')
  expect(back.shared).toEqual([])
  expect(back.conflicts.find((x: any) => x.path === path).reason).toBe('foreign')
  expect(readFileSync(path, 'utf8')).toBe('edited')
  expect(user).toBeTruthy()
})

test('a broken kits.json fails kit.list instead of reading as no kit on any host', async () => {
  const { c, user } = await rig()
  await c.call('kit.put', { token: await put(c, encodeKit(kit(SKILL))), groups: [await mainOf(c)] })
  writeFileSync(join(user, '.duckdock/kits/kits.json'), '{"groups": {"vk-base": [],}}')
  await expect(c.call('kit.list', { groups: true })).rejects.toThrow('not valid JSON')
})

test('another kits.dir moves the library there; a folder that holds a library is refused, nothing moved', async () => {
  const { c, user } = await rig()
  const old = join(user, '.duckdock/kits'),
    m = await mainOf(c)
  await c.call('kit.put', { token: await put(c, encodeKit(kit(SKILL))), groups: [m] })
  writeFileSync(join(old, 'notes.txt'), 'mine')
  const taken = join(await temp(), 'taken')
  mkdirSync(taken)
  writeFileSync(join(taken, 'other.ddkit'), 'a kit')
  await expect(c.call('settings.setHost', { patch: { kits: { dir: taken } } })).rejects.toMatchObject({
    kind: 'choose',
  })
  await expect(c.call('settings.setHost', { patch: { kits: { dir: join(user, '.duckdock') } } })).rejects.toThrow(
    "hostd's own files",
  )
  expect([(await c.call<any>('kit.list', { groups: true })).dir, existsSync(join(old, 'vk-base.ddkit'))]).toEqual([
    old,
    true,
  ])
  const to = join(await temp(), 'kits')
  const move = { from: 'old-hub', id: 'other', move: 'M' },
    self = (await c.call<any>('library.state')).id
  await c.call('kit.pending', { ...move, self, op: 'freeze' })
  await expect(c.call('settings.setHost', { patch: { kits: { dir: to } } })).rejects.toThrow('moves to old-hub')
  await c.call('kit.pending', { ...move, op: 'unfreeze' })
  expect(existsSync(to)).toBe(false)
  await c.call('settings.setHost', { patch: { kits: { dir: to } } })
  const l = await c.call<any>('kit.list', { groups: true })
  expect([l.dir, l.kits.map((k: any) => [k.name, k.groups, !!k.ready]), await mainOf(c)]).toEqual([
    to,
    [['vk-base', [m], true]],
    m,
  ])
  expect([
    existsSync(join(old, 'vk-base.ddkit')),
    existsSync(join(old, 'kits.json')),
    existsSync(join(old, 'groups.json')),
    existsSync(join(old, 'notes.txt')),
  ]).toEqual([false, false, false, true])
})

type Lib = { name: string; version: string; exec: string; approve?: true; ready?: { version: string; exec: string } }
const lib = async (c: C, files: KitFiles) => c.call<Lib>('kit.put', { token: await put(c, encodeKit(files)) })

test('a version that runs something goes to no host till approved; a change that keeps its exec goes at once', async () => {
  const { c } = await rig()
  const TOOLS = 'name = "vk-base"\n[tools]\npkg = [{ name = "sh", cmd = "sh" }]\n'
  const a = await lib(c, kit(SKILL, TOOLS))
  expect(a.approve).toBe(true)
  expect(a.ready).toBeUndefined()
  await expect(c.call('kit.get', { name: 'vk-base' })).rejects.toThrow('no approved version')
  await expect(c.call('kit.approve', { name: 'vk-base', exec: 'f'.repeat(64) })).rejects.toMatchObject({
    kind: 'stale',
  })
  const ok = await c.call<Lib>('kit.approve', { name: 'vk-base', exec: a.exec })
  expect(ok.ready).toEqual({ version: a.version, exec: a.exec })
  // a skill changed, the tools not: the same exec, ready at once
  const b = await lib(c, kit({ 'skills/x/SKILL.md': '---\nname: x\n---\nbye\n' }, TOOLS))
  expect(b.ready?.version).toBe(b.version)
  // install.sh: the whole version is its exec, so each change waits again
  const s1 = await lib(c, kit({ ...SKILL, 'install.sh': 'true' }, TOOLS))
  await c.call('kit.approve', { name: 'vk-base', exec: s1.exec })
  const s2 = await lib(c, kit({ 'skills/x/SKILL.md': '---\nname: x\n---\nnew\n', 'install.sh': 'true' }, TOOLS))
  expect(s2.approve).toBe(true)
  expect(s2.ready?.version).toBe(s1.version)
  const r = await c.call<any>('kit.review', { name: 'vk-base' })
  expect(r.files.changed).toEqual(['skills/x/SKILL.md'])
  expect(r.to.pkg).toEqual([{ name: 'sh', cmd: 'sh' }])
})

test('install.sh runs once per text, with the kit as its folder; kit.rerun runs it again; a cut run is unknown after a restart', async () => {
  const { c, s, home, user, send } = await rig()
  const mark = join(user, 'ran')
  const v = await send(kit({ ...SKILL, 'install.sh': `test -f skills/x/SKILL.md && echo x >> ${mark}` }))
  const st = async () => (await c.call<any>('kit.status')).kits[0]
  const { until } = await import('./hostd-harness.ts')
  await until(async () => (await st()).script?.state === 'ok')
  expect(v.exec).toBe(v.version)
  await send(kit({ ...SKILL, 'agents/a.md': 'a', 'install.sh': `test -f skills/x/SKILL.md && echo x >> ${mark}` }))
  await until(async () => (await st()).version !== v.version)
  await Bun.sleep(300) // a second run would have written by now
  expect(readFileSync(mark, 'utf8')).toBe('x\n')
  await c.call('kit.rerun', { name: 'vk-base', script: true })
  await until(async () => readFileSync(mark, 'utf8') === 'x\nx\n')
  expect((await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text).toContain('install.sh exited 0')

  // hostd stops while it runs: the next start says unknown and runs nothing by itself
  await send(kit({ ...SKILL, 'install.sh': `echo y >> ${mark}; sleep 3` }))
  await until(async () => (await st()).script?.state === 'running')
  await s.stop()
  const c2 = await client((await start(home)).path)
  const st2 = async () => (await c2.call<any>('kit.status')).kits[0]
  expect((await st2()).script.state).toBe('unknown')
  await Bun.sleep(300)
  expect(readFileSync(mark, 'utf8')).toBe('x\nx\ny\n')
})

// Catches an answer echoed into the log, an answer to a question asked since (at), and sudo's password typed into
// a plain input.
test('install.sh that asks waits for kit.answer in its pty, with its step; unanswered past askMs it fails', async () => {
  const { limits } = await import('./limits.ts')
  const was = { askIdleMs: limits.askIdleMs, askMs: limits.askMs }
  Object.assign(limits, { askIdleMs: 150, askMs: 1500 })
  try {
    const { c, send } = await rig()
    const { until } = await import('./hostd-harness.ts')
    const st = async () => (await c.call<any>('kit.status')).kits[0]
    const ask = 'echo "@@duckdock step codegraph"; printf "Continue? [y/N] "; read a; test "$a" = yes-please'
    await send(kit({ ...SKILL, 'install.sh': ask }))
    await until(async () => (await st()).script?.state === 'asks')
    const s = (await st()).script
    expect(s.step).toBe('codegraph')
    expect(s.ask.text).toBe('Continue? [y/N]')
    // a tool's answer when install.sh asks: nothing of that asks
    const at = s.ask.at
    await expect(c.call('kit.answer', { name: 'vk-base', tool: 'pkg:jq', at, text: 'y' })).rejects.toThrow('asks now')
    await expect(c.call('kit.answer', { name: 'vk-base', at: at + 1, text: 'y' })).rejects.toThrow('asks now')
    await c.call('kit.answer', { name: 'vk-base', at, text: 'yes-please' })
    await until(async () => (await st()).script?.state === 'ok')
    const log = (await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text
    expect(log).not.toContain('@@duckdock')
    expect(log).not.toContain('yes-please')
    await expect(c.call('kit.answer', { name: 'vk-base', at, text: 'y' })).rejects.toThrow('asks now')

    await send(kit({ ...SKILL, 'install.sh': `${ask} # v2` }))
    await until(async () => (await st()).script?.state === 'asks')
    await until(async () => (await st()).script?.state === 'failed')
    expect((await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text).toContain('no answer in')

    await send(kit({ ...SKILL, 'install.sh': 'printf "[sudo] password for vk: "; read a' }))
    await until(async () => (await st()).script?.state === 'failed')
    expect((await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text).toContain('sudo wants a password')
  } finally {
    Object.assign(limits, was)
  }
})

test("a binary is placed in ~/.local/bin only with its sha256; a file not the kit's there is a conflict", async () => {
  const { c, user, send } = await rig()
  const body = new TextEncoder().encode('#!/bin/sh\necho hi\n')
  globalThis.fetch = (async () => new Response(body)) as unknown as typeof fetch
  const plat = `${process.platform}-${process.arch}`
  const bin = (sha: string, name = 'rtk') =>
    `name = "vk-base"\n[[tools.bin]]\nname = "${name}"\nurl = "https://x.test/${name}-{os}-{arch}"\nsha256 = { "${plat}" = "${sha}" }\n`
  const { until } = await import('./hostd-harness.ts')
  const tool = async (n: string) =>
    (await c.call<any>('kit.status')).kits[0]?.tools.find((t: any) => t.name === n)?.state
  await send(kit(SKILL, bin(sha256(body))))
  await until(async () => (await tool('rtk')) === 'ok')
  const f = join(user, '.local/bin/rtk')
  expect(readFileSync(f, 'utf8')).toContain('echo hi')
  expect(statSync(f).mode & 0o777).toBe(0o755)
  await send(kit(SKILL, bin('0'.repeat(64), 'bad')))
  await until(async () => (await tool('bad')) === 'failed')
  expect(existsSync(join(user, '.local/bin/bad'))).toBe(false)
  expect(existsSync(f)).toBe(false) // rtk left the kit, unchanged: gone
  // install.sh waits while a binary is not there
  const mark = join(user, 'ran')
  await send(kit({ ...SKILL, 'install.sh': `echo x > ${mark}` }, bin('0'.repeat(64), 'bad')))
  await until(async () =>
    (await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text.includes('install.sh waits for bad'),
  )
  expect(existsSync(mark)).toBe(false)
  writeFileSync(join(user, '.local/bin/mine'), 'x')
  await send(kit(SKILL, bin(sha256(body), 'mine')))
  expect(await tool('mine')).toBe('conflict')
  expect(readFileSync(join(user, '.local/bin/mine'), 'utf8')).toBe('x')
})

// npm i -g -- <name> on PATH for a test: waits for its gate (gate/<name>), then puts the command in ~/.local/bin;
// gate/<name>.fail fails that one try instead; gate/<name>.early puts the command there before it waits (npm's bin,
// then its postinstall).
function fakeNpm(user: string) {
  const bin = join(user, 'fake-npm'),
    gate = join(user, 'gate')
  mkdirSync(bin)
  mkdirSync(gate)
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh\n[ "$1" = prefix ] && exit\nn="$4"\nif [ -e "${gate}/$n.early" ]; then mkdir -p "$HOME/.local/bin"; printf '#!/bin/sh\\n' > "$HOME/.local/bin/$n"; chmod +x "$HOME/.local/bin/$n"; fi\nwhile [ ! -e "${gate}/$n" ] && [ ! -e "${gate}/$n.fail" ]; do sleep 0.05; done\nif [ -e "${gate}/$n.fail" ]; then rm "${gate}/$n.fail"; echo "npm error code EACCES: $n"; exit 1; fi\nmkdir -p "$HOME/.local/bin"\nprintf '#!/bin/sh\\n' > "$HOME/.local/bin/$n"\nchmod +x "$HOME/.local/bin/$n"\n`,
    { mode: 0o755 },
  )
  const PATH = process.env.PATH
  process.env.PATH = `${bin}:${PATH}`
  return {
    open: (n: string, how: '' | 'fail' | 'early' = '') => writeFileSync(join(gate, how ? `${n}.${how}` : n), ''),
    restore: () => void (process.env.PATH = PATH),
  }
}
const toolsOf = async (c: C) =>
  Object.fromEntries(((await c.call<any>('kit.status')).kits[0]?.tools ?? []).map((t: any) => [t.name, t])) as Record<
    string,
    KitTool
  >

// The wizard's kit rows and the Kits page read this: each tool queued at the run's start, then running with its
// start, then ok with its time, and the clients hear of each end at once. A Retry of a failed tool keeps the time of
// one installed before it.
test('a kit run reports each tool: queued, running from its start, ok with its time, a kits event at its end', async () => {
  const { c, user, send } = await rig()
  const npm = fakeNpm(user)
  try {
    const { until } = await import('./hostd-harness.ts')
    const tools = () => toolsOf(c)
    const kitsNotes = () => c.notes.filter((n) => n.method === 'kits').length
    npm.open('dd-a', 'early') // its command there while its installer still runs: running, not ok
    npm.open('dd-b', 'early') // its command there, then its install fails (npm's bin, then postinstall): failed
    await send(kit(SKILL, 'name = "vk-base"\n[tools]\nnpm = [{ name = "dd-a" }, { name = "dd-b" }]\n'))
    await until(async () => existsSync(join(user, '.local/bin/dd-a')))
    await Bun.sleep(100)
    const a = await tools()
    expect(a['dd-a']!.state).toBe('running')
    expect(a['dd-a']!.at).toBeGreaterThan(0)
    expect(a['dd-b']).toEqual({ kind: 'npm', name: 'dd-b', state: 'queued' })
    const heard = kitsNotes()
    npm.open('dd-a')
    await until(async () => (await tools())['dd-a']?.state === 'ok')
    const b = await tools()
    expect(b['dd-a']).toMatchObject({ at: a['dd-a']!.at, ms: expect.any(Number) })
    expect(b['dd-b']!.state).toBe('running')
    expect(kitsNotes()).toBeGreaterThan(heard)
    const heardB = kitsNotes()
    npm.open('dd-b', 'fail')
    await until(async () => (await tools())['dd-b']?.state === 'failed')
    expect(existsSync(join(user, '.local/bin/dd-b'))).toBe(true)
    await Bun.sleep(100)
    expect((await tools())['dd-b']!.state).toBe('failed') // the run's end, not the command there
    expect((await tools())['dd-b']!.ms).toBeGreaterThanOrEqual(0)
    expect((await tools())['dd-b']!.why).toBe('exit 1: npm error code EACCES: dd-b') // its cause, from its own output
    expect(kitsNotes()).toBeGreaterThan(heardB)
    // Retry: dd-b installed again though its command is there; dd-a, installed, keeps its time
    await c.call('kit.rerun', { name: 'vk-base', script: false })
    await until(async () => (await tools())['dd-b']?.state === 'running')
    npm.open('dd-b')
    await until(async () => (await tools())['dd-b']?.state === 'ok')
    expect((await tools())['dd-b']!.why).toBeUndefined()
    expect((await tools())['dd-a']).toEqual(b['dd-a']!)
  } finally {
    npm.restore()
  }
})

// A queued tool that its turn passes by shows what the host has: a file not the kit's at a binary's place is a
// conflict, never queued for good.
test('a queued binary whose place a file takes meanwhile reads as a conflict once its turn passes', async () => {
  const { c, user, send } = await rig()
  const npm = fakeNpm(user)
  try {
    const { until } = await import('./hostd-harness.ts')
    const plat = `${process.platform}-${process.arch}`
    await send(
      kit(
        SKILL,
        `name = "vk-base"\n[tools]\nnpm = [{ name = "dd-a" }]\n[[tools.bin]]\nname = "dd-c"\nurl = "https://x.test/dd-c"\nsha256 = { "${plat}" = "${'0'.repeat(64)}" }\n`,
      ),
    )
    await until(async () => (await toolsOf(c))['dd-a']?.state === 'running')
    expect((await toolsOf(c))['dd-c']!.state).toBe('queued')
    mkdirSync(join(user, '.local/bin'), { recursive: true })
    writeFileSync(join(user, '.local/bin/dd-c'), 'mine')
    npm.open('dd-a')
    await until(async () => (await toolsOf(c))['dd-a']?.state === 'ok')
    await until(async () => (await toolsOf(c))['dd-c']?.state === 'conflict')
  } finally {
    npm.restore()
  }
})

// A kit's [[plugins]] go by reference: kit.edit adds one, which runs code, so the version waits for approval; on apply
// the claude CLI adds its marketplace (none connected) and installs it; a codex one, codex off here, is not shown.
test('a kit plugin: its edit waits for approval, its apply adds the marketplace and installs it through the CLI', async () => {
  const { c, user, send } = await rig()
  const bin = join(user, 'fake-claude'),
    log = join(user, 'claude.log'),
    added = join(user, 'added')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in\n  "plugin marketplace list --json") if [ -e "${added}" ]; then echo '[{"name":"ponytail","source":"github","repo":"DietrichGebert/ponytail","installLocation":"/x"}]'; else echo '[]'; fi ;;\n  "plugin marketplace add "*) touch "${added}" ;;\n  "plugin install "*) mkdir -p "$CLAUDE_CONFIG_DIR/plugins"; printf '{"version":2,"plugins":{"%s":[{"installPath":"/x"}]}}' "$3" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json" ;;\nesac\n`,
    { mode: 0o755 },
  )
  const PATH = process.env.PATH
  process.env.PATH = `${bin}:${PATH}`
  try {
    const { until } = await import('./hostd-harness.ts')
    const plugins = [
      { agent: 'claude', name: 'ponytail', marketplace: 'ponytail', source: 'DietrichGebert/ponytail' },
      { agent: 'codex', name: 'ponytail', marketplace: 'ponytail' },
    ]
    const a = await lib(c, kit(SKILL))
    const e = await c.call<Lib>('kit.edit', { name: 'vk-base', base: a.version, plugins })
    expect(e.approve).toBe(true)
    const shown = await c.call<any>('kit.show', { name: 'vk-base' })
    expect(shown.manifest).toEqual({ plugins })

    const file = await c.call<{ data: string }>('kit.file', { name: 'vk-base', path: 'kit.toml' })
    const toml = Buffer.from(file.data, 'base64').toString()
    await send(kit(SKILL, toml))
    await until(async () => (await toolsOf(c))['ponytail@ponytail']?.state === 'ok')
    expect((await c.call<any>('kit.status')).kits[0].tools).toEqual([
      {
        kind: 'plugin',
        name: 'ponytail@ponytail',
        agent: 'claude',
        state: 'ok',
        at: expect.any(Number),
        ms: expect.any(Number),
      },
    ])
    expect(
      readFileSync(log, 'utf8')
        .split('\n')
        .filter((l) => l && !l.includes('list')),
    ).toEqual(['plugin marketplace add DietrichGebert/ponytail', 'plugin install ponytail@ponytail'])
    expect((await c.call<any>('kit.list', { groups: true })).kits[0].tools).toEqual({
      plugin: ['ponytail@ponytail', 'ponytail@ponytail'],
    })
  } finally {
    process.env.PATH = PATH
  }
})

// A claude CLI first on PATH that keeps its installed plugins as files: uninstall fails while <user>/stuck is there.
function fakeClaude(user: string) {
  const bin = join(user, 'fake-claude'),
    log = join(user, 'claude.log')
  mkdirSync(bin)
  writeFileSync(log, '')
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
p="$CLAUDE_CONFIG_DIR/plugins"; mkdir -p "$p/have"
case "$*" in
  *" list --json") echo '[]'; exit ;;
  "plugin install "*) [ ! -e "${user}/offline" ] || { echo offline; exit 1; }; : > "$p/have/$3" ;;
  "plugin uninstall "*) [ ! -e "${user}/stuck" ] || { echo "cannot remove $3"; exit 1; }; rm "$p/have/$3" ;;
esac
echo "$2 $3" >> "${log}"
l=; for f in "$p/have"/*; do [ ! -e "$f" ] || l="$l\${l:+,}\\"\${f##*/}\\":[{\\"installPath\\":\\"/x\\"}]"; done
echo "{\\"version\\":2,\\"plugins\\":{$l}}" > "$p/installed_plugins.json"
`,
    { mode: 0o755 },
  )
  const PATH = process.env.PATH
  process.env.PATH = `${bin}:${PATH}`
  return { log: () => readFileSync(log, 'utf8').split('\n').filter(Boolean), restore: () => (process.env.PATH = PATH) }
}

// A kit only ever installed its plugins: one taken out of it, or the whole kit, left them on every host.
test('a plugin goes from the host once no kit names it, only if a kit installed it; a failed removal is tried again', async () => {
  const { c, user, claude, send } = await rig()
  const cli = fakeClaude(user)
  try {
    const toml = (kit: string, ...names: string[]) =>
      `name = "${kit}"\n${names.map((n) => `[[plugins]]\nagent = "claude"\nname = "${n}"\nmarketplace = "m"\n`).join('')}`
    const ops = async () => (await c.call<HostOp[]>('host.ops')).map((x) => x.state)
    const ended = (n: number) =>
      until(async () => {
        const l = await ops()
        return l.length === n && l.every((x) => x === 'ok' || x === 'failed') ? l : undefined
      })
    // the human's own, there before the kit
    mkdirSync(join(claude, 'plugins/have'), { recursive: true })
    writeFileSync(join(claude, 'plugins/have/own@m'), '')
    writeFileSync(
      join(claude, 'plugins/installed_plugins.json'),
      '{"version":2,"plugins":{"own@m":[{"installPath":"/x"}]}}',
    )

    await send(kit(SKILL, toml('vk-base', 'own', 'a', 'b')))
    await ended(1)
    expect(cli.log()).toEqual(['install a@m', 'install b@m'])
    await send(kit({ 'skills/y/SKILL.md': SKILL['skills/x/SKILL.md'] }, toml('other', 'b')))
    await ended(2)
    // a new version without own and a: a goes, the human's own stays
    await send(kit(SKILL, toml('vk-base', 'b')))
    expect(await ended(3)).toEqual(['ok', 'ok', 'ok'])
    expect(cli.log().slice(2)).toEqual(['uninstall a@m'])
    // b stays while the other kit names it
    await c.call('kit.drop', { name: 'vk-base' })
    await c.call('kit.rerun', { name: 'other' })
    await ended(4)
    expect(cli.log().slice(3)).toEqual([])
    // its removal fails: the run says so, the next one tries again
    writeFileSync(join(user, 'stuck'), '')
    await send(kit({ 'skills/y/SKILL.md': SKILL['skills/x/SKILL.md'] }, toml('other')))
    expect((await ended(5)).at(-1)).toBe('failed')
    expect((await c.call<{ text: string }>('kit.log', { name: 'other' })).text).toContain('cannot remove b@m')
    rmSync(join(user, 'stuck'))
    await c.call('kit.drop', { name: 'other' })
    await until(() => cli.log().at(-1) === 'uninstall b@m')
    expect(readdirSync(join(claude, 'plugins/have'))).toEqual(['own@m'])

    // its install failed and the human installed it: theirs, and a later run does not take it over
    writeFileSync(join(user, 'offline'), '')
    await send(kit(SKILL, toml('late', 'c')))
    expect((await ended(6)).at(-1)).toBe('failed')
    rmSync(join(user, 'offline'))
    writeFileSync(join(claude, 'plugins/have/c@m'), '')
    writeFileSync(
      join(claude, 'plugins/installed_plugins.json'),
      '{"version":2,"plugins":{"own@m":[{"installPath":"/x"}],"c@m":[{"installPath":"/x"}]}}',
    )
    await c.call('kit.rerun', { name: 'late', script: false })
    expect((await ended(7)).at(-1)).toBe('ok')
    await send(kit(SKILL, toml('late')))
    await ended(8)
    expect(readdirSync(join(claude, 'plugins/have')).sort()).toEqual(['c@m', 'own@m'])
  } finally {
    cli.restore()
  }
})

// A fresh host: npm closed to the user, the agents brought by install.sh. A failed npm tool held install.sh back for
// good, and the plugins of an agent that install.sh brings waited for a second run.
test('a failed npm tool does not hold install.sh; the agent it brings gets its plugins in the same run, each tried once', async () => {
  const { c, user, send } = await rig()
  const npm = fakeNpm(user)
  const bin = join(user, '.local/bin'),
    log = join(user, 'claude.log')
  // one it installs, one it fails
  const claude = `#!/bin/sh\ncase "$*" in\n  *" list --json") echo '[]' ;;\n  "plugin install bad@m") echo "$3" >> "${log}"; exit 1 ;;\n  "plugin install "*) echo "$3" >> "${log}"; mkdir -p "$CLAUDE_CONFIG_DIR/plugins"; printf '{"version":2,"plugins":{"%s":[{"installPath":"/x"}]}}' "$3" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json" ;;\nesac\n`
  // this machine's own claude (brew's dirs are on every run's PATH) is not there for the test
  const real = Bun.which
  const which = spyOn(Bun, 'which').mockImplementation((cmd, x) =>
    cmd === 'claude' ? (existsSync(join(bin, cmd)) ? join(bin, cmd) : null) : real(cmd, x),
  )
  try {
    const { until } = await import('./hostd-harness.ts')
    npm.open('dd-a', 'fail')
    const p = (name: string) => `[[plugins]]\nagent = "claude"\nname = "${name}"\nmarketplace = "m"\n`
    const toml = `name = "vk-base"\n[tools]\nnpm = [{ name = "dd-a" }]\n${p('bad')}${p('good')}`
    const files = kit(
      {
        ...SKILL,
        'skills/x/claude.txt': claude,
        'install.sh': `mkdir -p "${bin}"; cp skills/x/claude.txt "${bin}/claude"; chmod +x "${bin}/claude"`,
      },
      toml,
    )
    await send(files)
    await until(async () => (await toolsOf(c))['good@m']?.state === 'ok')
    const t = await toolsOf(c)
    expect([t['dd-a']!.state, t['bad@m']!.state]).toEqual(['failed', 'failed'])
    expect((await c.call<any>('kit.status')).kits[0].script.state).toBe('ok')
    expect(readFileSync(log, 'utf8')).toBe('bad@m\ngood@m\n')
    const kitLog = async () => (await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text
    expect(await kitLog()).toContain('npm error code EACCES: dd-a')
    // a rerun with the CLI there: install.sh runs again, and the failed plugin is tried once, not once a pass
    await c.call('kit.rerun', { name: 'vk-base', script: true })
    npm.open('dd-a')
    await until(async () => (await toolsOf(c))['dd-a']?.state === 'ok')
    const ends = await until(async () => {
      const l = (await c.call<HostOp[]>('host.ops')).map((x) => x.state)
      return l.length === 2 && l.every((x) => x === 'ok' || x === 'failed') && l
    })
    expect(ends).toEqual(['failed', 'failed']) // a plugin failed: each run as a whole did too
    expect((await kitLog()).split('install.sh exited 0').length).toBe(3)
    expect(readFileSync(log, 'utf8')).toBe('bad@m\ngood@m\nbad@m\n')
  } finally {
    npm.restore()
    which.mockRestore()
  }
})

// A drop killed only the process that ran: the run went on to install.sh, since a failed npm tool does not hold it.
test('a drop during an npm install starts nothing more, a run queued before it too; a new apply runs', async () => {
  const { c, user, send } = await rig()
  const npm = fakeNpm(user)
  const mark = join(user, 'ran')
  try {
    const { until } = await import('./hostd-harness.ts')
    const files = kit(
      { ...SKILL, 'install.sh': `echo x >> ${mark}` },
      'name = "vk-base"\n[tools]\nnpm = [{ name = "dd-a" }, { name = "dd-b" }]\n',
    )
    await send(files)
    await until(async () => (await toolsOf(c))['dd-a']?.state === 'running')
    await c.call('kit.rerun', { name: 'vk-base', script: true })
    await c.call('kit.drop', { name: 'vk-base' })
    expect((await c.call<any>('kit.status')).kits).toEqual([])
    npm.open('dd-a')
    npm.open('dd-b')
    const done = (n: number) => async () => {
      const l = (await c.call<HostOp[]>('host.ops')).map((x) => x.state)
      return l.length === n && l.every((x) => x === 'ok' || x === 'failed')
    }
    await until(done(2))
    expect([existsSync(mark), existsSync(join(user, '.local/bin/dd-b'))]).toEqual([false, false])
    await send(files)
    await until(done(3))
    expect(readFileSync(mark, 'utf8')).toBe('x\n')
  } finally {
    npm.restore()
  }
})

// The host row's progress: an item's setup repeats its step (2 of 2, never 3 nor back to 1), a step that the text does
// not name counts nothing, the end keeps its time, and its cause across a hostd restart.
test('install.sh reports n of its items, then its time and its cause; kit.log gives a tail of whole lines', async () => {
  const { c, s, home, user, send } = await rig()
  const { until } = await import('./hostd-harness.ts')
  const st = async () => (await c.call<any>('kit.status')).kits[0]?.script
  // each step waits for its file, so that the test sees it
  const say = (id: string, i: number) =>
    `echo "@@duckdock step ${id}"; echo out ${i}; while [ ! -e ${user}/go${i} ]; do sleep 0.02; done`
  const sh = [
    '# echo "@@duckdock step commented"',
    say('uv', 0),
    say('rtk', 1),
    say('$(echo other)', 2),
    say('uv', 3),
    'echo "rtk: unsupported platform"; exit 3',
  ].join('\n')
  await send(kit({ ...SKILL, 'install.sh': sh }))
  const seen: unknown[] = []
  for (const [i, id] of ['uv', 'rtk', 'other', 'uv'].entries()) {
    await until(async () => {
      const x = await st()
      const { text } = await c.call<{ text: string }>('kit.log', { name: 'vk-base' })
      return x?.step === id && text.includes(`out ${i}`)
    })
    const x = await st()
    seen.push([x.state, x.step, x.n, x.of])
    writeFileSync(join(user, `go${i}`), '')
  }
  expect(seen).toEqual([
    ['running', 'uv', 1, 2],
    ['running', 'rtk', 2, 2],
    ['running', 'other', 2, 2],
    ['running', 'uv', 2, 2],
  ])
  await until(async () => (await st()).state === 'failed')
  const end = await st()
  expect(end).toMatchObject({ code: 3, why: 'exit 3: rtk: unsupported platform' })
  expect(end.ms).toBeGreaterThan(0)
  expect(end.step).toBeUndefined()
  const log = async (tail: number) => (await c.call<{ text: string }>('kit.log', { name: 'vk-base', tail })).text
  await until(async () => (await log(400)).endsWith('install.sh exited 3\n'))
  expect(await log(30)).toBe('install.sh exited 3\n')
  await expect(log(0)).rejects.toThrow('tail')

  await s.stop()
  const c2 = await client((await start(home)).path)
  expect((await c2.call<any>('kit.status')).kits[0].script).toEqual(end)
})

// An install.sh that duckdock made (before 0.11.0) goes on after a failure: its last output was a later item's, and read
// as the cause. A value that became a secret after the run leaves the kept cause too. Its [commands] are in the script
// already: hostd does not run them itself.
test("a setup kit's install.sh that failed names its failed items, each with its own last line", async () => {
  const { c, user, send } = await rig()
  const { until } = await import('./hostd-harness.ts')
  const sh = `# duckdock setup kit: made by duckdock
# installs: nvm uv bun
failed=
bad() { echo "@@duckdock failed $1"; failed="$failed, $1"; }
echo "@@duckdock step nvm"
{ echo "nvm: no bash"; false; } || bad nvm
echo "@@duckdock step uv"
{ echo "uv: bad shell zsh-9"; false; } || bad uv
echo "@@duckdock step bun"
echo bun ready || bad bun
[ -z "$failed" ] || { echo "duckdock: failed: \${failed#, }"; exit 1; }
`
  const twice = join(user, 'twice')
  await send(kit({ ...SKILL, 'install.sh': sh }, `name = "vk-base"\n[commands.bun]\nsetup = "touch ${twice}"\n`))
  const st = async () => (await c.call<any>('kit.status')).kits[0]?.script
  await until(async () => (await st())?.state === 'failed')
  expect((await st()).why).toBe('exit 1: nvm, uv · nvm: nvm: no bash · uv: uv: bad shell zsh-9')
  const log = (await c.call<{ text: string }>('kit.log', { name: 'vk-base' })).text
  expect(log).toContain('bun ready\nduckdock: failed: nvm, uv\ninstall.sh exited 1\n')
  expect(log).not.toContain('@@duckdock')
  expect(existsSync(twice)).toBe(false)
  await c.call('secret.set', { name: 'LATE', value: 'bad shell zsh-9' })
  expect((await st()).why).not.toContain('zsh-9')
})

// The host as a fresh server: a closed PATH (its own tools are out of reach) with sudo and apt-get. apt-get install x
// copies pool/x's commands in.
function fakeApt(user: string, pool: Record<string, Record<string, string>>) {
  const bin = join(user, 'fake-apt'),
    log = join(user, 'apt.log')
  mkdirSync(bin)
  writeFileSync(log, '')
  for (const x of ['sh', 'true', 'cat', 'cp', 'mkdir', 'touch', 'git']) symlinkSync(Bun.which(x)!, join(bin, x))
  const stub = (p: string, body: string) => writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const [p, cmds] of Object.entries(pool)) {
    mkdirSync(join(user, 'pool', p), { recursive: true })
    for (const [n, body] of Object.entries(cmds)) stub(join(user, 'pool', p, n), body)
  }
  stub(join(bin, 'sudo'), '[ "$1" = -n ] && shift; [ "$1" = -- ] && shift; exec "$@"')
  stub(
    join(bin, 'apt-get'),
    `for n; do :; done; [ "$n" != update ] || exit 0; echo "$n" >> "${log}"; cp "${user}/pool/$n"/* "${bin}/"`,
  )
  const PATH = process.env.PATH
  process.env.PATH = bin
  return { log: () => readFileSync(log, 'utf8').trim().split('\n'), restore: () => void (process.env.PATH = PATH) }
}

// The catalog's items from kit.toml alone: the host manager's own names, what an item needs before it, one that fails
// with its cause while the others go on, a retry of that one alone, and a setup one time per text, a restart too.
test.skipIf(process.platform === 'darwin')(
  "a kit's items install by the host's names, in order; a failed one is retried alone; a setup runs once per text",
  async () => {
    const { c, s, home, user, send } = await rig()
    const apt = fakeApt(user, {
      'fd-find': { fdfind: 'true' },
      golang: { go: 'mkdir -p "$GOBIN"; cp "$0" "$GOBIN/gopls"' },
    })
    try {
      const ran = join(user, 'ran')
      const toml = (fzf: string) => `name = "vk-base"
[tools]
items = ["gopls", "fzf", "fd", "git"]
[commands.fzf]
install = "test -e ${user}/mended && cp ${user}/fake-apt/true ${user}/fake-apt/fzf || { echo no fzf here; false; }"
[commands.git]
setup = "${fzf}"
`
      const states = async (k: C) =>
        Object.fromEntries(Object.values(await toolsOf(k)).map((x) => [`${x.kind}:${x.name}`, x.state]))
      const ended = (k: C, n: number) =>
        until(async () => {
          const l = (await k.call<HostOp[]>('host.ops')).map((x) => x.state)
          return l.length === n && l.every((x) => x === 'ok' || x === 'failed') ? l : undefined
        })
      await send(kit(SKILL, toml(`echo one >> ${ran}`)))
      expect(await ended(c, 1)).toEqual(['failed'])
      expect(await states(c)).toEqual({
        'item:git': 'ok',
        'item:go': 'ok',
        'item:fd': 'ok',
        'item:fzf': 'failed',
        'item:gopls': 'ok',
      })
      expect((await toolsOf(c)).fzf!.why).toBe('exit 1: no fzf here')
      expect(apt.log()).toEqual(['fd-find', 'golang'])
      expect(existsSync(join(user, '.local/bin/gopls'))).toBe(true)

      writeFileSync(join(user, 'mended'), '')
      await c.call('kit.rerun', { name: 'vk-base', script: false })
      expect((await ended(c, 2)).at(-1)).toBe('ok')
      expect(apt.log()).toEqual(['fd-find', 'golang'])
      expect(readFileSync(ran, 'utf8')).toBe('one\n')

      await s.stop()
      const c2 = await client((await start(home)).path)
      expect(new Set(Object.values(await states(c2)))).toEqual(new Set(['ok']))
      await c2.call('kit.rerun', { name: 'vk-base', script: false })
      await ended(c2, 1)
      expect(readFileSync(ran, 'utf8')).toBe('one\n')
      await c2.call('kit.rerun', { name: 'vk-base', script: true })
      await ended(c2, 2)
      expect(readFileSync(ran, 'utf8')).toBe('one\none\n')
    } finally {
      apt.restore()
    }
  },
)

// floorplan is an item that a plugin installs: out of the items, it goes from the host as the kit's plugins do. Its
// command's change is a new thing to run.
test("an item that is a plugin installs with the kit's plugins and goes with its pick", async () => {
  const { c, user, send } = await rig()
  const cli = fakeClaude(user)
  try {
    const toml = (items: string, setup = '') =>
      `name = "vk-base"\n[tools]\nitems = [${items}]\n${setup && `[commands.floorplan]\nsetup = "${setup}"\n`}`
    const ok = (n: number) =>
      until(async () => {
        const l = await c.call<HostOp[]>('host.ops')
        return l.length === n && l.every((x) => x.state === 'ok')
      })
    const a = await send(kit(SKILL, toml('"git", "claude", "floorplan"')))
    await ok(1)
    expect(cli.log()).toContain('install floorplan@floorplan')
    expect((await toolsOf(c))['floorplan@floorplan']!.state).toBe('ok')
    // its setup waits for the plugin; a plugin the human installs after a failed run is theirs
    const b = await send(kit(SKILL, toml('"git", "claude", "floorplan"', `touch ${user}/set`)))
    expect(b.exec).not.toBe(a.exec)
    await ok(2)
    expect(existsSync(join(user, 'set'))).toBe(true)
    await send(kit(SKILL, toml('"git", "claude"')))
    await ok(3)
    expect(cli.log().at(-1)).toBe('uninstall floorplan@floorplan')
  } finally {
    cli.restore()
  }
})

// The human's host after an update: a kit_runs row that a build without ms and why kept still holds its install.sh
// (it calls sudo) back.
test("an earlier build's kit_runs row keeps install.sh from a second run", async () => {
  const { c, s, home, user, send } = await rig()
  const { until } = await import('./hostd-harness.ts')
  const mark = join(user, 'ran')
  const files = kit({ ...SKILL, 'install.sh': `echo x >> ${mark}` })
  await send(files)
  await until(async () => (await c.call<any>('kit.status')).kits[0]?.script?.state === 'ok')
  await s.stop()
  const db = new Database(join(home, 'state.db'))
  db.run('ALTER TABLE kit_runs DROP COLUMN ms')
  db.run('ALTER TABLE kit_runs DROP COLUMN why')
  db.close()
  const c2 = await client((await start(home)).path)
  const script = (await c2.call<any>('kit.status')).kits[0].script
  expect(script).toEqual({ state: 'ok', code: 0, at: script.at })
  await c2.call('kit.rerun', { name: 'vk-base', script: false })
  await until(async () => {
    const l = await c2.call<HostOp[]>('host.ops')
    return l.length === 1 && l[0]!.state === 'ok'
  })
  expect(readFileSync(mark, 'utf8')).toBe('x\n')
})

// install.sh failed for want of an npm tool: a Retry that installs the tool left it failed, as it runs once per text.
test('a retry that mends an npm tool runs a failed install.sh again, not one that passed', async () => {
  const { c, user, send } = await rig()
  const npm = fakeNpm(user)
  const mark = join(user, 'ran')
  try {
    const { until } = await import('./hostd-harness.ts')
    const st = async () => (await c.call<any>('kit.status')).kits[0]?.script?.state
    npm.open('dd-a', 'fail')
    await send(
      kit(
        { ...SKILL, 'install.sh': `echo x >> ${mark}; test -e "$HOME/.local/bin/dd-a"` },
        'name = "vk-base"\n[tools]\nnpm = [{ name = "dd-a" }]\n',
      ),
    )
    await until(async () => (await st()) === 'failed')
    npm.open('dd-a')
    await c.call('kit.rerun', { name: 'vk-base', script: false })
    await until(async () => (await st()) === 'ok')
    rmSync(join(user, '.local/bin/dd-a'))
    await c.call('kit.rerun', { name: 'vk-base', script: false })
    await until(async () => {
      const l = (await c.call<HostOp[]>('host.ops')).map((x) => x.state)
      return l.length === 3 && l.every((x) => x === 'ok' || x === 'failed')
    })
    expect(existsSync(join(user, '.local/bin/dd-a'))).toBe(true)
    expect(readFileSync(mark, 'utf8')).toBe('x\nx\n')
  } finally {
    npm.restore()
  }
})

test("a kit's MCP server is under the host's: the host's of its name wins", async () => {
  const { c, send } = await rig()
  await send(kit(SKILL, 'name = "vk-base"\n[mcp.gh]\ncommand = "x"\nrepos = []\nenv = { T = "${secret:KIT_T}" }\n'))
  const missing = async () => (await c.call<any>('settings.get', {})).mcpMissing
  expect(await missing()).toEqual({ gh: ['KIT_T'] })
  const kitMcp = async () => (await c.call<any>('settings.get', {})).kitMcp
  expect(await kitMcp()).toEqual({ gh: expect.objectContaining({ command: 'x', kit: { name: 'vk-base' } }) })
  await c.call('settings.setHost', { patch: { mcp: { gh: { command: 'y', repos: [] } } } })
  expect(await missing()).toBeUndefined()
  expect(await kitMcp()).toBeUndefined() // the host's of its name runs
})

test('a library snapshot carries its kits, ready versions, hosts and approvals; a pending library takes no change', async () => {
  const { c, user } = await rig()
  const TOOLS = 'name = "vk-base"\n[tools]\npkg = [{ name = "sh", cmd = "sh" }]\n'
  const a = await lib(c, kit(SKILL, TOOLS))
  await c.call('kit.approve', { name: 'vk-base', exec: a.exec })
  const m = await mainOf(c)
  await c.call('kit.assign', { name: 'vk-base', groups: [m] })
  writeFileSync(join(user, '.duckdock/kits/broken.ddkit'), 'not a kit') // left out of the snapshot
  const move = { from: 'old-hub', id: 'other', move: 'M' }
  await expect(c.call('kit.pending', move)).rejects.toMatchObject({ kind: 'choose' }) // it holds a kit
  const self = (await c.call<any>('library.state')).id
  await c.call('kit.pending', { ...move, self, op: 'freeze' })
  expect((await c.call<any>('kit.list', { groups: true })).pending).toBe('old-hub')
  await expect(c.call('kit.assign', { name: 'vk-base', groups: [] })).rejects.toThrow('moves to old-hub')
  await c.call('kit.pending', { ...move, op: 'unfreeze' })
  await roundTrip(c)
  const l = await c.call<any>('kit.list', { groups: true })
  expect(l.pending).toBeUndefined()
  expect(l.kits).toEqual([
    expect.objectContaining({ name: 'vk-base', groups: [m], ready: { version: a.version, exec: a.exec } }),
  ])
  expect(await mainOf(c)).toBe(m) // groups.json goes with the snapshot
  // start again: empty, the vault too
  await c.call('vault.set', { kind: 'secret', name: 'TOK', value: 'tok-value' })
  await c.call('kit.pending', { from: null })
  expect(existsSync(join(user, '.duckdock/vault/secrets.json'))).toBe(false)
  expect((await c.call<any>('vault.list', { groups: true })).entries).toEqual([])
  expect((await c.call<any>('kit.list', { groups: true })).kits).toEqual([])
})

// Behaviour change (the human, 2026-12-05): kits and the vault go to host groups. An older build's kits.json and
// vault.json read in groups once: all hosts as main's; a list of hosts, or one host's own kit, kept where it is
// till the human assigns it; a held secret on none. The source and the host one hostd here, as a hub's own.
test('an older library reads in groups: all hosts as main, a host list kept and not dropped, till assigned', async () => {
  const { c, home, user } = await rig()
  const m = await mainOf(c)
  for (const name of ['vk-base', 'notes', 'mine'])
    await c.call('kit.put', {
      token: await put(
        c,
        encodeKit(kit({ [`skills/${name}/SKILL.md`]: `---\nname: ${name}\n---\n` }, `name = "${name}"\n`)),
      ),
      groups: [m],
    })
  await c.call('vault.set', { kind: 'secret', name: 'ALL', value: 'all-value' })
  await c.call('vault.set', { kind: 'secret', name: 'HELD', value: 'held-value' })
  await c.call('vault.set', { kind: 'file', name: '~/.netrc', value: Buffer.from('n').toString('base64'), groups: [m] })
  const s = kitSync({
    call: ((_: string, x: string, p: unknown) => c.call(x, p)) as Call,
    targets: () => ['c'],
    source: () => 'c',
    log: () => {},
  })
  const placed = async () => (await c.call<any>('kit.status')).kits.map((k: any) => k.name).toSorted()
  const shared = async () =>
    (await c.call<{ name: string; from?: string }[]>('secret.list')).filter((x) => x.from).map((x) => x.name)
  s.sync('c')
  await until(async () => (await placed()).length === 3 && existsSync(join(user, '.netrc')))
  // as an older build left them, groups.json not made yet
  const kits = join(home, 'kits/kits.json'),
    index = join(home, 'vault/vault.json')
  const j = JSON.parse(readFileSync(kits, 'utf8')),
    v = JSON.parse(readFileSync(index, 'utf8'))
  writeFileSync(
    kits,
    JSON.stringify({ hosts: { 'vk-base': 'all', notes: ['c'], mine: 'all', none: [] }, own: ['mine'] }),
  )
  const old: Record<string, unknown> = { ALL: 'all', HELD: null, '~/.netrc': ['c'] }
  writeFileSync(
    index,
    JSON.stringify({ entries: v.entries.map(({ groups: _, ...e }: any) => ({ ...e, hosts: old[e.name] })) }),
  )
  rmSync(join(home, 'kits/groups.json'))
  expect(j.groups).toBeTruthy()
  const now = async () => [
    (await c.call<any>('kit.list', { groups: true })).kits.map((k: any) => [k.name, k.groups.length, !!k.kept]),
    (await c.call<any>('vault.list', { groups: true })).entries.map((e: VaultEntry) => [
      e.name,
      e.groups.length,
      !!e.kept,
    ]),
  ]
  const want = [
    [
      ['mine', 0, true],
      ['none', 0, false], // on no host: on no group, not kept
      ['notes', 0, true],
      ['vk-base', 1, false],
    ],
    [
      ['ALL', 1, false],
      ['HELD', 0, false],
      ['~/.netrc', 0, true],
    ],
  ]
  expect(await now()).toEqual(want)
  const main = await mainOf(c)
  expect((await c.call<any>('kit.list', { groups: true })).kits.find((k: any) => k.name === 'vk-base').groups).toEqual([
    main,
  ])
  // written once: a second read finds groups, the same
  expect([Object.keys(JSON.parse(readFileSync(kits, 'utf8'))), await now()]).toEqual([['groups', 'kept'], want])
  // a pass drops no kept kit or file; the held secret leaves the shared layer, as a held one never went
  s.sync('c')
  await until(async () => (await shared()).join() === 'ALL')
  expect([await placed(), existsSync(join(user, '.netrc'))]).toEqual([['mine', 'notes', 'vk-base'], true])
  // the human's assignment takes kept off: unassigned, it leaves the host
  await c.call('kit.assign', { name: 'notes', groups: [] })
  s.sync('c')
  await until(async () => !(await placed()).includes('notes'))
  expect(await placed()).toEqual(['mine', 'vk-base'])
})

// A group's put makes or changes it; main stays, another's delete takes its kits and vault entries off it.
test('host groups: put makes one, delete refuses main, a deleted group leaves its kits and entries', async () => {
  const { c } = await rig()
  const m = await mainOf(c)
  const { id } = await c.call<{ id: string }>('group.put', { name: 'Review', env: { STAGE: 'review' } })
  await c.call('group.put', { id, name: 'Reviews' })
  // env by name: two writers lose none of each other's keys; null takes one out
  await c.call('group.put', { id, env: { A: '1' } })
  await c.call('group.put', { id, env: { B: '2', A: null } })
  const g = (await c.call<any>('group.list')).groups[id]
  expect([g.name, g.env]).toEqual(['Reviews', { STAGE: 'review', B: '2' }])
  // folders by name too; the last one out takes the key with it: a 0.10 hostd reads groups.json strictly
  const data = { path: '/srv/data', ignore: ['*.tmp'], own: { [crypto.randomUUID()]: { path: '~/data' } } }
  await c.call('group.put', { id, folders: { notes: { path: '~/notes' } } })
  await c.call('group.put', { id, folders: { data } })
  await c.call('group.put', { id, folders: { notes: null } })
  expect((await c.call<any>('group.list')).groups[id].folders).toEqual({ data })
  await c.call('group.put', { id, folders: { data: null } })
  expect('folders' in (await c.call<any>('group.list')).groups[id]).toBe(false)
  await expect(c.call('group.put', { id: crypto.randomUUID() })).rejects.toThrow('no group')
  await c.call('kit.put', { token: await put(c, encodeKit(kit(SKILL))), groups: [m, id] })
  await c.call('vault.set', { kind: 'secret', name: 'TOK', value: 't', groups: [id] })
  await expect(c.call('group.delete', { id: m })).rejects.toMatchObject({ kind: 'refused' })
  await c.call('group.delete', { id })
  expect([
    Object.keys((await c.call<any>('group.list')).groups),
    (await c.call<any>('kit.list', { groups: true })).kits[0].groups,
    (await c.call<any>('vault.list', { groups: true })).entries[0].groups,
  ]).toEqual([[m], [m], []])
})

// What group.put refuses of folders, over hostd and the mock alike. own names a machine, by its hostd's lasting id.
test('group folders: a path of a system, a home or a key, and two folders that meet on one machine, are refused', async () => {
  const { c } = await rig(),
    mock = createMockClient(),
    [mac, other] = [crypto.randomUUID(), crypto.randomUUID()]
  // one of each kind: not under ~ or a known root, a . or .. part, an empty one, a control character, a system folder, a
  // home or a disk itself, a hidden folder or Library in one, .ssh and .duckdock anywhere, a name that only a disk folds
  const bad = ['notes', '~', '~/a/../..', '~/x/', '~/x\x7f', '/etc/ssh', '/tmp/x', '/home/me', '/Volumes/disk'].concat([
    '~/.Config/nvim',
    '/root/.aws',
    '~/library/Keychains',
    '/Volumes/disk/.hidden',
    '/Volumes/disk/Users/me/.aws',
    '/Volumes/disk/etc',
    '/home/.x/me/code',
    '/srv/.SSH/x',
    '~/a/.duckdock',
    '/constructor/data',
    '/mnt/disk/home/me/code',
    '/media/me/disk',
    '/home/org/me/.aws',
    '/Uſers/me',
    '~/a/.ßh',
    '~/Librar\u200cy/x',
  ])
  const good = {
    a: { path: '~/code/x/.github' },
    b: { path: '/Volumes/disk/photos' },
    c: { path: '/data/notes' },
    d: { path: '/media/me/disk/photos' },
  }
  for (const call of [
    (m: string, p: object) => c.call<any>(m, p),
    (m: string, p: object) => mock.call('server-1', m as 'group.put', p) as Promise<any>,
  ]) {
    const { main } = await call('group.list', {})
    const { id } = await call('group.put', { name: 'gpu' })
    const put = (group: string, folders: object) => call('group.put', { id: group, folders })
    for (const path of bad) {
      await expect(put(id, { x: { path } })).rejects.toThrow('a folder under')
      await expect(put(id, { x: { path: '~/x', own: { [mac]: { path } } } })).rejects.toThrow('a folder under')
    }
    await put(id, good)
    await put(id, { a: null, b: null, c: null, d: null })
    await expect(put(id, { 'a/b': { path: '~/x' } })).rejects.toThrow('a name of letters')
    await expect(put(id, { x: { path: '~/x', own: { local: {} } } })).rejects.toThrow('a machine id')

    await put(main, { src: { path: '~/code', own: { [mac]: { path: '~/work' } } } })
    const meet = 'meet on one machine'
    await expect(put(main, { b: { path: '~/code' } })).rejects.toThrow(meet)
    await expect(put(main, { b: { path: '~/Code/lib' } })).rejects.toThrow(meet)
    await expect(put(main, { b: { path: '~/café' }, c: { path: '~/cafe\u0301/x' } })).rejects.toThrow(meet)
    await expect(put(main, { b: { path: '~/b' }, c: { path: '~/b/c' } })).rejects.toThrow(meet)
    await expect(put(id, { b: { path: '~/b', own: { [mac]: { path: '~/work/b' } } } })).rejects.toThrow(meet)
    await expect(put(id, { b: { path: '~/work', own: { [mac]: {} } } })).rejects.toThrow(meet)
    // the same text on other machines, and a name that only starts alike
    await put(id, { b: { path: '~/code', own: { [other]: { path: '~/work' } } } })
    await put(main, { code2: { path: '~/code2', own: { [mac]: { path: '~/work2' } } } })
    const { groups } = await call('group.list', {})
    expect([Object.keys(groups[main].folders), Object.keys(groups[id].folders)]).toEqual([['src', 'code2'], ['b']])
  }
})

test("vault.put writes under $HOME only: not over the host's own file unasked, not through a link, not in duckdock's home", async () => {
  const { c, user } = await rig()
  const data = Buffer.from('ssh-ed25519 AAAA k').toString('base64')
  mkdirSync(join(user, '.ssh'), { recursive: true })
  writeFileSync(join(user, '.ssh/authorized_keys'), 'mine\n')
  await expect(c.call('vault.put', { path: '~/.ssh/authorized_keys', mode: 0o600, data })).rejects.toThrow(
    "this host's own",
  )
  expect(readFileSync(join(user, '.ssh/authorized_keys'), 'utf8')).toBe('mine\n')
  mkdirSync(join(user, 'away'))
  symlinkSync(join(user, 'away'), join(user, 'lnk'))
  await expect(c.call('vault.put', { path: '~/lnk/x', mode: 0o600, data })).rejects.toThrow('a link')
  expect(existsSync(join(user, 'away/x'))).toBe(false)
  await expect(c.call('vault.put', { path: '~/.duckdock/x', mode: 0o600, data })).rejects.toThrow("duckdock's own home")
  await expect(c.call('vault.put', { path: '~/../etc/x', mode: 0o600, data })).rejects.toThrow('must be')
  // its own: written 0600, replaced by the vault, dropped only while unchanged
  await c.call('vault.put', { path: '~/.netrc', mode: 0o600, data })
  expect(statSync(join(user, '.netrc')).mode & 0o777).toBe(0o600)
  writeFileSync(join(user, '.netrc'), 'edited')
  await c.call('vault.drop', { path: '~/.netrc', sha256: sha256(Buffer.from(data, 'base64')) })
  expect(readFileSync(join(user, '.netrc'), 'utf8')).toBe('edited')
})

test("the vault takes no secret by a name of duckdock's; its files and the secrets stay out of the archive", async () => {
  const { c, user } = await rig()
  for (const name of ['DUCKDOCK_JIRA_TOKEN', 'DUCKDOCK_ANY'])
    await expect(c.call('vault.set', { kind: 'secret', name, value: 'x' })).rejects.toThrow("duckdock's own name")
  await c.call('secret.set', { name: 'GH', value: 'own' })
  await c.call('vault.secrets', { values: { GH2: 'v' } })

  await c.call('vault.set', { kind: 'secret', name: 'VAULT_T', value: 'tok' })
  await c.call('vault.put', { path: '~/notes/key', mode: 0o600, data: Buffer.from('k').toString('base64') })
  writeFileSync(join(user, 'notes/plain'), 'p')
  for (const d of ['replaced', 'hub']) {
    mkdirSync(join(user, '.duckdock', d), { recursive: true })
    writeFileSync(join(user, '.duckdock', d, 'x'), 'x')
  }
  writeFileSync(join(user, '.duckdock/secrets.json.ab.tmp'), '{}')
  writeFileSync(join(user, '.duckdock/secrets-shared.json.ab.tmp'), '{}')
  const { files, list } = await c.call<{ files: { path: string }[]; list: string }>('archive.list', {
    paths: ['~/notes', '~/.duckdock'],
  })
  const paths = files.map((f) => f.path)
  expect(paths).toContain('notes/plain')
  expect(paths).not.toContain('notes/key')
  expect(paths.some((p) => /secrets(-shared)?\.json|\.duckdock\/(vault|replaced|hub)\//.test(p))).toBe(false)
  await expect(c.call('archive.read', { path: 'notes/key', offset: 0, length: 10, list })).rejects.toThrow(
    'not in the archive set',
  )
})

// The source and the host one hostd here, as a hub's own.
test("kit-sync's shared secrets: a name of duckdock's and a lost value stop no other; a library that moves empties nothing", async () => {
  const { c, home } = await rig()
  const d = await client((await start(await temp())).path)
  const at: Record<string, C> = { c, d }
  const call = ((h: string, m: string, p: unknown) => at[h]!.call(m, p)) as Call
  // One whole pass: the second one's kit.list comes after it. then: after the first pass's vault.list.
  const pass = async (then = async () => {}) => {
    let lists = 0,
      first = true
    const s = kitSync({
      call: (async (h: string, m: string, p: unknown) => {
        if (m === 'kit.list') lists++
        const r = await at[h]!.call(m, p)
        if (m === 'vault.list' && first) ((first = false), await then())
        return r
      }) as Call,
      targets: () => ['c'],
      source: () => 'c',
      log: () => {},
    })
    s.sync('c')
    s.sync('c')
    await until(() => lists === 2)
  }
  const names = async () =>
    (await c.call<{ name: string; from?: string }[]>('secret.list')).filter((x) => x.from).map((x) => x.name)
  const set = (name: string, value: string) => c.call<{ id: string }>('vault.set', { kind: 'secret', name, value })
  for (const n of ['A', 'B', 'Z']) await set(n, `${n}-value`)
  // as a vault of an older build holds it
  const index = join(home, 'vault/vault.json'),
    values = join(home, 'vault/secrets.json')
  const j = JSON.parse(readFileSync(index, 'utf8'))
  writeFileSync(
    index,
    JSON.stringify({ entries: [...j.entries, { ...j.entries[0], id: crypto.randomUUID(), name: 'DUCKDOCK_OLD' }] }),
  )
  const v = JSON.parse(readFileSync(values, 'utf8'))
  writeFileSync(values, JSON.stringify({ ...v, DUCKDOCK_OLD: { value: 'x', updatedAt: 1 } }), { mode: 0o600 })
  await pass()
  expect(await names()).toEqual(['A', 'B', 'Z'])

  const { B: _, ...lost } = v
  writeFileSync(values, JSON.stringify(lost), { mode: 0o600 })
  await set('A', 'A-second')
  await pass()
  expect(await names()).toEqual(['A', 'B', 'Z']) // B's value is on the host alone now
  expect(readFileSync(join(home, 'secrets-shared.json'), 'utf8')).toContain('A-second')

  // a move that begins in the middle of a pass: nothing sent
  const id = async (h: string) => (await call(h, 'library.state', {})).id
  await call('d', 'kit.pending', { from: 'c', id: await id('c'), move: 'M' })
  const ids = [await id('c'), await id('d')]
  const z = (await c.call<any>('vault.list', { groups: true })).entries.find((e: { name: string }) => e.name === 'Z')
  await c.call('vault.delete', { id: z.id })
  await pass(() => c.call('kit.pending', { from: 'd', id: ids[1], move: 'M', self: ids[0], op: 'freeze' }))
  expect(await names()).toEqual(['A', 'B', 'Z'])
  await pass()
  await moveLibrary(call, 'c', 'd') // c's vault is erased
  await pass()
  expect(await names()).toEqual(['A', 'B', 'Z'])
  expect((await d.call<any>('vault.list', { groups: true })).entries.map((e: { name: string }) => e.name)).toEqual([
    'A',
    'B',
    'DUCKDOCK_OLD',
  ])
})

test("a broken vault.json fails the vault, never reads as empty; a second name for duckdock's home stays out of the archive", async () => {
  const { c, user } = await rig()
  await c.call('vault.set', { kind: 'secret', name: 'TOK', value: 't' })
  writeFileSync(join(user, '.duckdock/vault/vault.json'), '{"entries": [{"id": "../../x"}]}')
  await expect(c.call('vault.list', { groups: true })).rejects.toThrow()
  symlinkSync(join(user, '.duckdock'), join(user, 'dd'))
  const { files } = await c.call<{ files: { path: string }[] }>('archive.list', { paths: ['~/dd'] })
  expect(files.some((f) => f.path.includes('secrets.json') || f.path.includes('vault'))).toBe(false)
})

test('a pack with a key is refused, an import of it warns; a dry put writes nothing; an export with a key is refused; a reserved MCP name too', async () => {
  const { c } = await rig()
  const KEY = { ...SKILL, 'agents/a.md': `ghp_${'x'.repeat(36)}` }
  await expect(lib(c, kit(KEY))).rejects.toThrow('looks like a key')
  const token = await put(c, encodeKit(kit(KEY)))
  const dry = await c.call<any>('kit.put', { token, from: 'import', dry: true })
  expect(dry.warnings).toEqual(['agents/a.md:1 (ghp_…)'])
  expect((await c.call<any>('kit.list', { groups: true })).kits).toEqual([])
  const k = await c.call<any>('kit.put', { token, from: 'import', as: 'other' })
  expect(k.name).toBe('other')
  await expect(c.call('kit.get', { name: 'other', export: true })).rejects.toThrow('looks like a key')
  const again = await c.call<any>('kit.put', {
    token: await put(c, encodeKit(kit(SKILL, 'name = "other"\n'))),
    dry: true,
  })
  expect(again.replaces?.name).toBe('other')
  // a reserved MCP name (duckdock…): a pack refuses it, an import of an old export drops that server
  const RESERVED = kit(SKILL, 'name = "res"\n[mcp.duckdock-x]\ncommand = "x"\nrepos = []\n')
  await expect(lib(c, RESERVED)).rejects.toThrow('duckdock')
  const res = await c.call<any>('kit.put', { token: await put(c, encodeKit(RESERVED)), from: 'import' })
  expect(res.name).toBe('res')
  const as = await c.call<any>('kit.put', { token: await put(c, encodeKit(RESERVED)), from: 'import', as: 'res-2' })
  expect(as.name).toBe('res-2')
})

test("a capture takes a host's agent's files as a kit; placed back there it has no conflict", async () => {
  const { c, claude, send } = await rig()
  mkdirSync(join(claude, 'skills/s'), { recursive: true })
  writeFileSync(join(claude, 'skills/s/SKILL.md'), '---\nname: s\n---\nhi\n')
  mkdirSync(join(claude, 'agents'), { recursive: true })
  writeFileSync(join(claude, 'agents/rev.md'), 'review')
  const what = await c.call<any>('kit.capturable', { agent: 'claude' })
  expect(what).toMatchObject({ skills: ['s'], agents: ['rev'] })
  const b = await c.call<{ token: string }>('kit.capture', {
    agent: 'claude',
    name: 'mine',
    title: 'Мой кит',
    agents: ['claude'],
    skills: what.skills,
    subagents: what.agents,
    commands: [],
  })
  const r = await c.call<{ data: string }>('blob.read', { token: b.token, offset: 0 })
  const { readKit } = await import('../kit.ts')
  const got = readKit(Buffer.from(r.data, 'base64'))
  expect(got.manifest).toMatchObject({ name: 'mine', title: 'Мой кит' })
  const v = await send(got.files)
  expect(v.conflicts).toEqual([])
  expect(v.files).toBe(2)
  // nothing outside the agent's dirs
  await expect(
    c.call('kit.capture', { agent: 'claude', name: 'x', skills: ['s/../../..'], subagents: [], commands: [] }),
  ).rejects.toThrow('no skill, agent or command name')
})

test("a capture carries the host's MCP server whose env names secrets only; the vault's Replace keeps the host's own beside", async () => {
  const { c, user, claude } = await rig()
  mkdirSync(join(claude, 'skills/s'), { recursive: true })
  writeFileSync(join(claude, 'skills/s/SKILL.md'), '---\nname: s\n---\n')
  await c.call('settings.setHost', {
    patch: {
      mcp: {
        gh: { command: 'npx', args: ['-y', 'gh-mcp'], repos: ['github.com/a/*'], env: { T: '${secret:GH_T}' } },
        raw: { command: 'x', repos: [], env: { T: 'a-literal-value' } },
      },
    },
  })
  const what = await c.call<any>('kit.capturable', { agent: 'claude' })
  expect(what.mcp).toEqual(['gh'])
  await expect(
    c.call('kit.capture', { agent: 'claude', name: 'm', skills: ['s'], subagents: [], commands: [], mcp: ['raw'] }),
  ).rejects.toThrow('holds a value')
  const b = await c.call<{ token: string }>('kit.capture', {
    agent: 'claude',
    name: 'm',
    skills: ['s'],
    subagents: [],
    commands: [],
    mcp: ['gh'],
  })
  const r = await c.call<{ data: string }>('blob.read', { token: b.token, offset: 0 })
  const { readKit } = await import('../kit.ts')
  const k = readKit(Buffer.from(r.data, 'base64'))
  expect(k.manifest.mcp?.gh).toEqual({
    command: 'npx',
    args: ['-y', 'gh-mcp'],
    repos: ['github.com/a/*'],
    env: { T: '${secret:GH_T}' },
  })
  expect(k.manifest.secrets).toEqual(['GH_T'])
  expect(k.exec).toBe(k.version)

  writeFileSync(join(user, '.netrc'), 'mine')
  const data = Buffer.from('vault').toString('base64')
  await c.call('vault.put', { path: '~/.netrc', mode: 0o600, data, over: sha256(Buffer.from('mine')) })
  const { readdirSync } = await import('node:fs')
  const kept = readdirSync(join(user, '.duckdock/replaced'))
  expect(kept.length).toBe(1)
  expect(readFileSync(join(user, '.duckdock/replaced', kept[0]!), 'utf8')).toBe('mine')
})

test('kit.edit makes a version from the one shown; a stale base, a key or a mixed name refuses it', async () => {
  const { c } = await rig()
  await c.call('kit.put', { token: await put(c, encodeKit(kit({ ...SKILL, 'agents/r.md': 'r' }))) })
  await c.call('kit.put', {
    token: await put(c, encodeKit(kit({ 'skills/y/SKILL.md': '---\nname: y\n---\n' }, 'name = "b"\n'))),
  })
  const shown = await c.call<any>('kit.show', { name: 'vk-base' })
  expect(shown.files.map((f: { path: string }) => f.path)).toEqual(['agents/r.md', 'kit.toml', 'skills/x/SKILL.md'])
  const f = await c.call<{ data: string }>('kit.file', { name: 'vk-base', path: 'agents/r.md' })
  expect(Buffer.from(f.data, 'base64').toString()).toBe('r')
  const k = await c.call<any>('kit.edit', {
    name: 'vk-base',
    base: shown.version,
    title: 'База',
    drop: ['agents/r.md'],
    take: [{ kit: 'b', paths: ['skills/y'] }],
  })
  expect(k).toMatchObject({ name: 'vk-base', title: 'База', parts: { skills: 2, agents: 0 } })
  expect(k.ready.version).toBe(k.version) // runs nothing: ready at once
  await expect(c.call('kit.edit', { name: 'vk-base', base: shown.version, title: 'x' })).rejects.toThrow(
    'changed since',
  )
  const key = Buffer.from('AKIA' + 'ABCDEFGHIJKLMNOP').toString('base64')
  await expect(
    c.call('kit.edit', { name: 'vk-base', base: k.version, put: [{ path: 'agents/k.md', data: key }] }),
  ).rejects.toThrow('looks like a key')
})

// An agent in bypass asks nobody, so what it saves waits for the human: even a version that runs nothing, or only what
// is approved already.
test("a chat's agent reads, makes and edits a kit; its version goes to no host till the human approves that one", async () => {
  const { c, starts, home } = await rig()
  const p = await c.call<{ id: string }>('project.add', { path: await repo() })
  const ws = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const chat = await c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  await c.call('session.send', { session: chat.id, text: 'hi' })
  await waitStatus(c, chat.id, 'idle')
  const token = starts.at(-1)!.mcp!.env.DUCKDOCK_MCP_TOKEN!
  const call = <T = any>(m: 'list' | 'read' | 'save', x: object = {}) => c.call<T>(`kit.agent_${m}`, { token, ...x })
  const dirOf = (d: string, files: Record<string, string>) => {
    for (const [f, t] of Object.entries(files)) {
      mkdirSync(join(ws.dir, d, f, '..'), { recursive: true })
      writeFileSync(join(ws.dir, d, f), t)
    }
    return d
  }
  // no client ever listed a library on this host: it is another's
  await expect(call('list')).rejects.toMatchObject({ kind: 'hub' })
  await c.call('kit.list', { groups: true })

  // create
  const TOML = 'name = "py"\n'
  const first = dirOf('kit', { 'kit.toml': TOML, 'skills/x/SKILL.md': '---\nname: x\n---\nhi\n' })
  const a = await call('save', { name: 'py', folder: first })
  expect(a).toMatchObject({ name: 'py', exec: '', groups: [], approve: true })
  expect(a.ready).toBeUndefined()
  await expect(call('save', { name: 'py', folder: first })).rejects.toThrow('is there already')
  const m = await mainOf(c)
  await c.call('kit.assign', { name: 'py', groups: [m] })
  await expect(c.call('kit.get', { name: 'py' })).rejects.toThrow('no approved version')
  const approve = async () =>
    c.call<Lib>('kit.approve', {
      name: 'py',
      exec: (await c.call<any>('kit.review', { name: 'py', items: true })).to.exec,
    })
  expect((await approve()).ready?.version).toBe(a.version)

  // read
  const l = await call('list')
  expect(l.items).toContain('uv')
  expect(l.kits).toEqual([expect.objectContaining({ name: 'py', groups: [m] })])
  const { kit: shown } = await call('read', { name: 'py' })
  expect(shown.files.map((f: any) => f.path)).toEqual(['kit.toml', 'skills/x/SKILL.md'])
  expect((await call('read', { name: 'py', path: 'kit.toml' })).text).toBe(TOML)
  await expect(call('read', { name: 'py', path: '../kits.json' })).rejects.toThrow('no ../kits.json')

  // edit: the folder goes over the version read; it runs nothing, and still waits
  const next = dirOf('next', { 'skills/y/SKILL.md': '---\nname: y\n---\nyo\n' })
  const b = await call('save', { name: 'py', base: shown.version, folder: next, drop: ['skills/x'] })
  expect(b).toMatchObject({ exec: '', approve: true, groups: [m], parts: { skills: 1 } })
  expect((await c.call<any>('kit.list', { groups: true })).kits[0]).toMatchObject({
    approve: true,
    ready: { version: a.version },
  })
  await expect(call('save', { name: 'py', base: shown.version, folder: next })).rejects.toMatchObject({ kind: 'stale' })
  // an edit by the human does not release it, nor does an approval of another version
  const e = await c.call<any>('kit.edit', { name: 'py', base: b.version, title: 'Py' })
  expect(e).toMatchObject({ approve: true, ready: { version: a.version } })
  await expect(c.call('kit.approve', { name: 'py', exec: b.version })).rejects.toMatchObject({ kind: 'stale' })
  await roundTrip(c)
  expect((await c.call<any>('kit.list', { groups: true })).kits[0]).toMatchObject({
    approve: true,
    ready: { version: a.version },
  })
  expect((await approve()).ready?.version).toBe(e.version)

  // the approved first version again by the agent (V1, V2, V1): it waits again
  const v1 = await call('save', { name: 'py', base: e.version, folder: first, drop: ['skills/y'] })
  expect(v1).toMatchObject({ version: a.version, approve: true, ready: { version: e.version } })
  // a pack over it, or a copy of it under a new name, waits too
  const cur = await c.call<{ token: string }>('kit.get', { name: 'py', current: true })
  const held = Buffer.from((await c.call<any>('blob.read', { token: cur.token, offset: 0 })).data, 'base64')
  const copy = await c.call<any>('kit.put', { token: await put(c, held), from: 'import', as: 'copy' })
  expect(copy).toMatchObject({ name: 'copy', approve: true })
  expect(copy.ready).toBeUndefined()
  const packed = kit({ 'skills/z/SKILL.md': '---\nname: z\n---\n' }, TOML)
  const pk = await lib(c, packed)
  expect(pk).toMatchObject({ approve: true, ready: { version: e.version } })
  expect((await approve()).ready?.version).toBe(pk.version)
  // the hosts' own version saved again needs no approval
  const same = await call('save', { name: 'py', base: pk.version, folder: dirOf('empty', { '.keep': '' }) })
  expect(same).toMatchObject({ version: pk.version, ready: { version: pk.version } })
  expect(same.approve).toBeUndefined()
  await c.call('kit.remove', { name: 'copy' })

  // items: [tools] and [commands] as the editor makes them; the same exec again later still waits
  const d = await call('save', { name: 'py', base: pk.version, folder: next, items: ['jq', 'uv'] })
  expect(d).toMatchObject({ approve: true, ready: { version: pk.version } })
  expect((await call('read', { name: 'py' })).kit.manifest.tools).toEqual({ items: ['uv', 'jq'] })
  const t = await call('save', { name: 'py', base: d.version, folder: next, items: ['jq'] })
  await approve()
  const t2 = await call('save', {
    name: 'py',
    base: t.version,
    folder: dirOf('more', { 'agents/r.md': 'r' }),
  })
  expect(t2.exec).toBe(t.exec)
  expect(t2).toMatchObject({ approve: true, ready: { version: t.version } })
  await expect(c.call('kit.approve', { name: 'py', exec: t2.exec })).rejects.toMatchObject({ kind: 'stale' })
  const sh = dirOf('sh', { 'kit.toml': 'name = "sh"\n', 'install.sh': 'true' })
  // a client before 0.11.0 shows no items and sends none: it neither approves them nor saves the kit without them
  await expect(c.call('kit.review', { name: 'py' })).rejects.toThrow('update this duckdock')
  await expect(
    c.call('kit.edit', { name: 'py', base: t2.version, title: 'P', tools: {}, commands: {} }),
  ).rejects.toThrow('update this duckdock')
  const own = await call('save', { name: 'sh', folder: sh })
  expect(own).toMatchObject({ approve: true, exec: own.version })
  // its own install.sh stays beside the items
  await call('save', { name: 'sh', base: own.version, folder: sh, items: ['jq'] })
  expect((await call('read', { name: 'sh', path: 'install.sh' })).text).toBe('true')
  expect((await call('read', { name: 'sh' })).kit.manifest.tools).toEqual({ items: ['jq'] })

  // refusals
  const key = dirOf('key', { 'kit.toml': 'name = "key"\n', 'agents/a.md': `ghp_${'x'.repeat(36)}` })
  await expect(call('save', { name: 'key', folder: key })).rejects.toThrow('looks like a key')
  const link = dirOf('link', { 'kit.toml': 'name = "link"\n', 'agents/a.md': 'a' })
  symlinkSync('/etc/hosts', join(ws.dir, 'link/agents/b.md'))
  await expect(call('save', { name: 'link', folder: link })).rejects.toThrow('is a link')
  const hard = dirOf('hard', { 'kit.toml': 'name = "hard"\n', 'agents/a.md': 'a' })
  linkSync(join(ws.dir, 'hard/agents/a.md'), join(ws.dir, 'hard/agents/b.md'))
  await expect(call('save', { name: 'hard', folder: hard })).rejects.toThrow('is a hard link')
  symlinkSync(home, join(ws.dir, 'away'))
  for (const folder of ['..', 'away'])
    await expect(call('save', { name: 'out', folder })).rejects.toThrow('escapes the workspace')
  const fresh = dirOf('fresh', { 'kit.toml': 'name = "fresh"\n' })
  const pend = { name: 'fresh', folder: fresh }
  const db = openDb(home)
  const was = db.sessionOpts(chat.id)
  db.setSessionOpts(chat.id, { ...was, readOnly: true })
  await expect(call('save', pend)).rejects.toThrow('read-only')
  db.setSessionOpts(chat.id, { ...was, reviewOf: chat.id })
  for (const m of ['list', 'read', 'save'] as const)
    await expect(call(m, pend)).rejects.toThrow('a reviewer chat has no kit tools')
  db.setSessionOpts(chat.id, was)
  db.close()
  const self = (await c.call<any>('library.state')).id
  await c.call('kit.pending', { from: 'old-hub', id: 'other', move: 'M', self, op: 'freeze' })
  await expect(call('save', pend)).rejects.toThrow('moves to old-hub')
  await c.call('settings.setHost', { patch: { hub: { name: 'build-box', epoch: 1 } } })
  for (const m of ['list', 'read', 'save'] as const) await expect(call(m, pend)).rejects.toMatchObject({ kind: 'hub' })
})
