import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Client } from '../client/types.ts'
import type { SessionId, WorkspaceId } from '../protocol.ts'
import { appHarness, home, keepHome } from './app-harness.tsx'
import { SPIN } from './keys.ts'

// The TUI in-process (app-harness.tsx) on a hostd of the test's own whose claude is fixtures/fake-claude.ts under the
// Agent SDK. Its tasks: a background one left by the first turn, two subagents by the second. HOME is a temp dir too.
const dropHome = keepHome()
const dd = join(home, 'dd'),
  bin = join(home, 'bin'),
  repo = join(home, 'repo')
for (const d of [join(home, 'home'), dd, bin, join(repo, '.duckdock')]) mkdirSync(d, { recursive: true })
writeFileSync(
  join(bin, 'claude'),
  `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, '../adapters/fixtures/fake-claude.ts')} "$@"\n`,
)
chmodSync(join(bin, 'claude'), 0o755)
writeFileSync(join(repo, '.duckdock/settings.toml'), `[scripts.run.dev]\ncommand = "sleep 600"\n`)
const env = {
  HOME: process.env.HOME,
  DUCKDOCK_HOME: process.env.DUCKDOCK_HOME,
  PATH: process.env.PATH,
  FAKE_CLAUDE_TURN: process.env.FAKE_CLAUDE_TURN,
}
Object.assign(process.env, {
  HOME: join(home, 'home'),
  DUCKDOCK_HOME: dd,
  PATH: `${bin}:${process.env.PATH}`,
  FAKE_CLAUDE_TURN: 'claude-tasks.jsonl',
})
const [{ createClient }, { startServer }, { ownHome, stopHostd }] = await Promise.all([
  import('../client/conn.ts'),
  import('../hostd/server.ts'),
  import('../test-hostd.ts'),
])
const server = (await startServer(ownHome(dd)))!
const client: Client = createClient(['local'])
afterAll(async () => {
  try {
    await client.removeHost('local')
    await server.stop()
    await stopHostd(dd)
  } finally {
    dropHome()
    for (const [k, v] of Object.entries(env))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
})

let w: WorkspaceId, s: SessionId
beforeAll(async () => {
  for (let i = 0; i < 100 && !client.hosts()[0]?.connected; i++) await Bun.sleep(50)
  const git = (...a: string[]) => Bun.spawnSync(['git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'init')
  const p = await client.call('local', 'project.add', { path: repo })
  await client.call('local', 'project.setTrust', { project: p.id, mode: 'trusted' })
  w = (await client.call('local', 'workspace.create', { project: p.id, mode: 'folder' })).id
  s = (
    await client.call('local', 'session.create', {
      workspace: w,
      agent: 'claude',
      permission: 'bypass',
      prompt: 'start the dev server',
    })
  ).id
}, 20_000)

const mount = () => appHarness({ client })

// The turn ended with the dev server running: the tab spins the bg mark in its colour (not a bare idle tab), the status line counts it. The hint no longer offers esc interrupt: the chat is idle.
test("a claude background task marks its chat's tab once the turn ended", async () => {
  const h = await mount()
  const tab = new RegExp(` 1 [${SPIN}] start the dev server`)
  await h.until(
    "the background task's mark on the tab",
    (x) => x.includes('turn 1 done') && !x.includes('esc interrupt') && x.includes('◑ 1 bg') && tab.test(x),
    12_000,
  )
}, 20_000)

// claude's task names only its description ("dev server"): the popup shows the Bash call's command too.
test("the tasks popup shows a bash task's command", async () => {
  const h = await mount()
  await h.until('the background task', (x) => x.includes('◑ 1 bg'))
  await h.keys('Down')
  const out = await h.until("the task's command", (x) => x.includes('Background tasks') && x.includes('$ bun run dev'))
  expect(out).toContain('dev server')
  await h.keys('Escape')
  await h.until('the popup closed', (x) => !x.includes('Background tasks'))
})

// One subagent's own tool calls come, the other's only as claude's task_progress: both rows say what they do now.
test("a running foreground subagent's row shows its latest step", async () => {
  const h = await mount()
  await client.call('local', 'session.send', { session: s, text: 'audit' })
  const group = await h.until('the folded calls', (x) => x.includes('▸ 2 tool uses'))
  const rows = group.split('\n'),
    y = rows.findIndex((row) => row.includes('▸ 2 tool uses'))
  await h.mouse.click(rows[y]!.indexOf('▸ 2 tool uses'), y)
  await h.until(
    "the subagent's latest step",
    (x) => x.includes('Subagent(auditor · Audit handlers)') && x.includes('2 tool uses · running · Read src/server.ts'),
    12_000,
  )
}, 20_000)

// The Agent call's name, else its subagent type: in the chat, the strip and the tasks popup.
test('a subagent shows its name', async () => {
  const h = await mount()
  await h.until("the strip's named line", (x) => x.includes('◐ auditor · Audit handlers'))
  await h.keys('Down')
  const out = await h.until(
    "the popup's named row",
    (x) => x.includes('Background tasks') && /◐ agent\s+auditor · Audit handlers/.test(x),
  )
  expect(out).toContain('general-purpose · Search the web')
  await h.keys('Escape')
  await h.until('the popup closed', (x) => !x.includes('Background tasks'))
})

test('a running subagent known only by its progress reports shows its latest step', async () => {
  const h = await mount()
  await h.until(
    "the progress-only subagent's step",
    (x) => x.includes('Subagent(general-purpose · Search the web)') && x.includes('3 tool uses · running · WebSearch'),
  )
})

test("a running script shows on its workspace's row", async () => {
  const h = await mount()
  await client.call('local', 'script.run', { workspace: w, name: 'dev' })
  await h.until('the running script on the workspace row', (x) => /repo\s+▶1/.test(x))
  await client.call('local', 'script.stop', { workspace: w, name: 'dev' })
  await h.until('the script gone from the row', (x) => !x.includes('▶1'))
})
