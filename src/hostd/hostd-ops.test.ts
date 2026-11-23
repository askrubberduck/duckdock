// The host's queue (host-ops.ts) in a real hostd: tool.install runs the tool's hidden install, finds the tool after
// it, and every client hears each change (hostOps).
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
