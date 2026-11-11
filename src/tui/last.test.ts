import { beforeAll, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { onOwnHostd } from './tui-harness.ts'

// The real TUI against a hostd of the test's own (tui-harness.ts onOwnHostd); its last.json in cfg.
const { tmux, until, keys, home, client, start } = await onOwnHostd('dd-last-')
// The open chat's transcript: its first message echoed.
const open = (s: string) => s.match(/echo: (alpha|bravo)/g)?.join() ?? ''
// ^c ^c, then the TUI's exit ends its tmux session.
const quit = async () => {
  await keys('C-c', 'C-c')
  for (let i = 0; i < 50 && tmux('has-session', '-t', 'tui').exitCode === 0; i++) await Bun.sleep(100)
  expect(tmux('has-session', '-t', 'tui').exitCode).not.toBe(0)
}
const it = test.skipIf(!Bun.which('tmux')) // in order: each starts from the one before

beforeAll(async () => {
  for (let i = 0; i < 100 && !client.hosts()[0]?.connected; i++) await Bun.sleep(50)
  for (const name of ['alpha', 'bravo']) {
    const dir = join(home, name)
    mkdirSync(dir)
    const p = await client.call('local', 'project.add', { path: dir })
    const w = await client.call('local', 'workspace.create', { project: p.id, mode: 'folder' })
    await client.call('local', 'session.create', {
      workspace: w.id,
      agent: 'claude',
      permission: 'bypass',
      prompt: name,
    })
  }
})

it('the chat open when the TUI was killed is open on the next start', async () => {
  start()
  await until('the first chat (the usual start)', (s) => open(s) === 'echo: alpha')
  await keys('Tab') // the workspaces panel
  await keys('Down', 'Down') // past the other project's row to its workspace
  await until('the bravo chat', (s) => open(s) === 'echo: bravo')
  start() // the terminal killed under it (launch's kill-session: SIGHUP), not a quit: remembered as it changed
  await until('the bravo chat again', (s) => open(s) === 'echo: bravo')
}, 30_000)

it('the chat open on quitting is open on the next start', async () => {
  await quit()
  start()
  await until('the bravo chat after a quit', (s) => open(s) === 'echo: bravo')
  await quit()
}, 30_000)
