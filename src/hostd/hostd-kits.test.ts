import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

import { fake } from '../adapters/fake.ts'
import { encodeKit, type KitFiles, packTar } from '../kit.ts'
import type { AdapterStart, Session, Workspace } from '../protocol.ts'
import { cleanup, client, repo, sha256, start, temp, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

const text = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
const kit = (files: Record<string, string>, toml = 'name = "vk-base"\n'): KitFiles =>
  new Map([['kit.toml', text(toml)], ...Object.entries(files).map(([p, s]) => [p, text(s)] as const)])
const SKILL = { 'skills/x/SKILL.md': '---\nname: x\n---\nhi\n' }

type C = Awaited<ReturnType<typeof client>>
// The kit's bytes as a blob on the host.
const put = async (c: C, b: Uint8Array) =>
  (await c.call<{ token: string }>('blob.write', { offset: 0, data: Buffer.from(b).toString('base64') })).token

async function rig() {
  const user = await temp()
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
    const lib = await c.call<{ version: string; exec: string; name: string }>('kit.put', {
      token: await put(c, encodeKit(files)),
    })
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
  return { c, user, claude, oc, send, starts }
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
  expect((await c.call<any>('kit.list')).kits.map((k: any) => k.name)).toEqual(['vk-base'])
})

test('a kit with install.sh or MCP runs its whole version; [tools] alone their hash; the chat gets its instructions', async () => {
  const { c } = await rig()
  const lib = async (files: KitFiles) => c.call<any>('kit.put', { token: await put(c, encodeKit(files)) })
  const sh = await lib(kit({ ...SKILL, 'install.sh': 'true' }))
  expect(sh.exec).toBe(sh.version)
  const tools = await lib(kit(SKILL, 'name = "vk-base"\n[tools]\npkg = [{ name = "ripgrep", cmd = "rg" }]\n'))
  expect(tools.exec).toMatch(/^[0-9a-f]{64}$/)
  expect(tools.exec).not.toBe(tools.version)
  const plain = await lib(kit(SKILL))
  expect(plain.exec).toBe('')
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

  // other gives way to vk-base on a path vk-base writes, then vk-base drops: other takes it.
  rmSync(join(claude, 'agents/rev.md'))
  await send(kit({ ...SKILL, 'agents/rev.md': 'mine' }))
  const v = await send(kit({ 'agents/rev.md': 'theirs' }, 'name = "other"\n'))
  const path = join(claude, 'agents/rev.md')
  const cf = v.conflicts.find((x: any) => x.path === path)
  expect(cf.reason).toBe('kit')
  await c.call('kit.resolve', { name: 'other', path, take: 'keep', disk: cf.disk, kit: cf.kit })
  await c.call('kit.drop', { name: 'vk-base' })
  expect(readFileSync(path, 'utf8')).toBe('theirs')
  expect(user).toBeTruthy()
})

test('a broken kits.json fails kit.list instead of reading as no kit on any host', async () => {
  const { c, user } = await rig()
  await c.call('kit.put', { token: await put(c, encodeKit(kit(SKILL))), hosts: 'all' })
  writeFileSync(join(user, '.duckdock/kits/kits.json'), '{"hosts": {"vk-base": "all",}}')
  await expect(c.call('kit.list')).rejects.toThrow('not valid JSON')
})
