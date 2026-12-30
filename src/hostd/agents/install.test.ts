// The host's queue (host-ops.ts) in a real hostd: tool.install runs the tool's hidden install, finds the tool after
// it, and every client hears each change (hostOps).
import { afterAll, afterEach, beforeAll, expect, onTestFinished, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CatalogAgent, HostOp } from '../../protocol.ts'
import { cleanup, client, sha256, start, temp, until } from '../hostd-harness.ts'
import { registryAt } from './acp-registry.ts'

afterEach(cleanup)

// A stand-in npm first on PATH: codegraph's install (npm i -g) writes a codegraph there. HOME: an empty one, so no
// ~/.local/bin of this machine's comes first.
let dir = ''
const was = { PATH: process.env.PATH, HOME: process.env.HOME }
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'duckdock-ops-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  mkdirSync(join(dir, 'home'))
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh\nr="${dir}/lib/node_modules"\ncase "$*" in "root -g") echo "$r"; exit ;; *node-agent*) mkdir -p "$r/@me/node-agent"; cd "$r/@me/node-agent"; echo '{"version":"1.0.0","bin":{"node-agent":"a.js"}}' > package.json; printf '#!/bin/sh\\n' > a.js; chmod +x a.js; ln -sf "$PWD/a.js" "${bin}/node-agent"; exit ;; esac\necho "npm $*"\nprintf '#!/bin/sh\\necho 9.9.9\\n' > "${bin}/codegraph"; chmod +x "${bin}/codegraph"\n`,
  )
  chmodSync(join(bin, 'npm'), 0o755)
  process.env.PATH = `${bin}:${process.env.PATH}`
  process.env.HOME = join(dir, 'home')
})
afterAll(() => {
  Object.assign(process.env, was)
  rmSync(dir, { recursive: true, force: true })
})

test('tool.install of a stand-in tool reaches ok, its log kept, and a hostOps event says so', async () => {
  const home = await temp()
  await start(home)
  const c = await client(join(home, 'hostd.sock'))
  expect(await c.call('tool.install', { tool: 'codegraph' })).toEqual({ key: 'codegraph' })
  const ok = await until(
    () =>
      c.notes.find(
        (n) => n.method === 'hostOps' && n.params.ops.some((o: HostOp) => o.key === 'codegraph' && o.state === 'ok'),
      ),
    20_000,
    'its ok',
  )
  expect(ok.params.ops).toMatchObject([{ key: 'codegraph', kind: 'install', tool: 'codegraph', state: 'ok', code: 0 }])
  expect((await c.call<{ text: string }>('host.opLog', { key: 'codegraph' })).text).toContain(
    'npm i -g @colbymchenry/codegraph',
  )
  c.close()
}, 30_000)

// A registry on this machine: an npm agent, an archive, one whose download is not what the registry says, a broken entry.
test('an agent of the catalog: installed into the settings, updated beside the version in use, never from a wrong download', async () => {
  const home = await temp(),
    folder = join(home, 'agents')
  const pack = async (v: string) => {
    const d = join(home, `pack-${v}`)
    mkdirSync(d)
    writeFileSync(join(d, 'agent'), `#!/bin/sh\necho ${v}\n`)
    await Bun.$`tar czf ${d}.tgz -C ${d} agent`.quiet()
    return readFileSync(`${d}.tgz`)
  }
  const files: Record<string, Buffer> = { '1.0.0': await pack('1.0.0'), '1.1.0': await pack('1.1.0') }
  let version = '1.0.0'
  const os = `${process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`
  const srv: Bun.Server<undefined> = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(r) {
      const f = files[new URL(r.url).pathname.slice(1).replace('.tgz', '')]
      if (f) return new Response(new Uint8Array(f))
      const archive = (sha: string, more = {}) => ({
        binary: {
          [os]: { archive: `${srv.url}${version}.tgz`, cmd: './agent', args: ['acp'], sha256: sha, ...more },
          [`${os}-musl`]: { archive: `${srv.url}${version}.tgz`, cmd: './agent', args: ['acp'], sha256: sha, ...more },
        },
      })
      const good = sha256(files[version]!)
      const agent = (id: string, distribution: object) => ({ id, name: id, version, distribution })
      return Response.json({
        agents: [
          agent('packed', archive(good)),
          agent('bad-sum', archive('0'.repeat(64))),
          agent('outside', archive(good, { cmd: '../../agent' })),
          agent('nosy', archive(good, { env: { X: '${secret:TOKEN}' } })),
          agent('nowhere', { binary: { 'plan9-mips': { archive: 'https://x.test/a.tgz', cmd: 'a' } } }),
          agent('node-agent', { npx: { package: '@me/node-agent@1.0.0', args: ['--acp'] } }),
          agent('codex-acp', { npx: { package: 'codex-acp@1.0.0' } }),
        ],
      })
    },
  })
  const url = registryAt.url
  registryAt.url = `${srv.url}registry.json`
  onTestFinished(() => {
    registryAt.url = url
    void srv.stop(true)
  })
  const c = await client((await start(home)).path)
  const run = async (tool: string, up?: true) => {
    await c.call('tool.install', { tool, ...(up && { up }) })
    const op = await until(
      async () =>
        (await c.call<HostOp[]>('host.ops')).find(
          (o) => o.key === tool && ['ok', 'failed', 'missing'].includes(o.state),
        ),
      20_000,
      tool,
    )
    return op.state
  }
  const agents = async () => (await c.call('settings.get', {})).host.agents ?? {}

  expect((await c.call('agent.catalog', {})).agents.map((a: CatalogAgent) => [a.id, a.by])).toEqual([
    ['acp:packed', 'archive'],
    ['acp:bad-sum', 'archive'],
    ['acp:nowhere', null],
    ['acp:node-agent', 'npm'],
  ])
  expect(await run('acp:bad-sum')).toBe('failed')
  expect(await agents()).toEqual({})
  expect(await run('acp:packed')).toBe('ok')
  const at = (v: string) => join(folder, 'packed', v, 'agent')
  expect(await agents()).toEqual({ 'acp:packed': { name: 'packed', command: [at('1.0.0'), 'acp'] } })
  // a second install takes nobody's entry over
  expect(await run('acp:packed')).toBe('failed')

  await c.call('settings.setHost', {
    patch: { agents: { 'acp:packed': { name: 'Mine', command: [at('1.0.0'), 'acp', '-v'] } } },
  })
  version = '1.1.0'
  await c.call('agent.catalog', { refresh: true })
  expect((await c.call('tool.updates', { refresh: true })).latest['acp:packed']).toBe('1.1.0')
  expect(await run('acp:packed', true)).toBe('ok')
  expect(await agents()).toEqual({ 'acp:packed': { name: 'Mine', command: [at('1.1.0'), 'acp', '-v'] } })
  expect(existsSync(at('1.0.0'))).toBe(true) // running chats use it
  expect((await c.call('host.status')).acp['acp:packed']).toEqual({
    path: at('1.1.0'),
    version: '1.1.0',
    via: { by: 'archive' },
  })

  // its program gone, as after a restore: an install brings it back and keeps the human's words
  rmSync(join(folder, 'packed'), { recursive: true })
  expect(await run('acp:packed')).toBe('ok')
  expect(await agents()).toEqual({ 'acp:packed': { name: 'Mine', command: [at('1.1.0'), 'acp', '-v'] } })

  expect(await run('acp:node-agent')).toBe('ok')
  expect((await agents())['acp:node-agent'].command).toEqual(['node-agent', '--acp'])
  c.close()
}, 60_000)

test("the human's Claude Code channel goes into its user settings in the chats' env, every other key kept; stable pins the installed version; unset takes back duckdock's", async () => {
  const home = await temp(),
    conf = join(home, 'claude-conf'),
    file = join(conf, 'settings.json')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  mkdirSync(conf)
  writeFileSync(file, '{\n    "model": "opus",\n    "env": { "A": "1" },\n    "z": [1]\n}\n')
  // a claude on the host: hostd sets the channel only where the agent is there
  const claude = join(home, 'claude')
  writeFileSync(claude, '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 })
  const c = await client((await start(home)).path)
  // every host's stable; the host's own env moves Claude's config dir, as its chats get it
  await c.call('settings.setHost', {
    patch: { agents: { claude: { binary: claude, env: { CLAUDE_CONFIG_DIR: conf } } } },
  })
  await c.call('settings.dock', { dock: { agents: { claude: { channel: 'stable' } } } })
  await until(() => readFileSync(file, 'utf8').includes('"stable"'))
  expect(readFileSync(file, 'utf8')).toBe(
    '{\n    "model": "opus",\n    "env": {\n        "A": "1"\n    },\n    "z": [\n        1\n    ],\n    "autoUpdatesChannel": "stable",\n    "minimumVersion": "2.1.0"\n}\n',
  )
  // the host's own wins over every host's; latest leaves the pin
  await c.call('settings.setHost', { patch: { agents: { claude: { channel: 'latest' } } } })
  await until(() => read().autoUpdatesChannel === 'latest')
  expect(read()).toEqual({
    model: 'opus',
    env: { A: '1' },
    z: [1],
    autoUpdatesChannel: 'latest',
    minimumVersion: '2.1.0',
  })
  // a higher pin of the human's stays
  writeFileSync(file, JSON.stringify({ ...read(), minimumVersion: '3.0.0' }))
  await c.call('settings.setHost', { patch: { agents: { claude: { channel: 'stable' } } } })
  await until(() => read().autoUpdatesChannel === 'stable')
  expect(read().minimumVersion).toBe('3.0.0')
  // unset: the key duckdock wrote goes, every other key stays
  await c.call('settings.setHost', { patch: { agents: { claude: { channel: 'unset' } } } })
  await until(() => !('autoUpdatesChannel' in read()))
  expect(read()).toEqual({ model: 'opus', env: { A: '1' }, z: [1], minimumVersion: '3.0.0' })
  c.close()
})
