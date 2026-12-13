// The host's queue (host-ops.ts) in a real hostd: tool.install runs the tool's hidden install, finds the tool after
// it, and every client hears each change (hostOps).
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { HostOp } from '../protocol.ts'
import { cleanup, client, start, temp, until } from './hostd-harness.ts'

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
    `#!/bin/sh\necho "npm $*"\nprintf '#!/bin/sh\\necho 9.9.9\\n' > "${bin}/codegraph"; chmod +x "${bin}/codegraph"\n`,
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
