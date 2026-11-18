import { beforeAll, expect, test } from 'bun:test'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { openState } from '../client/state.ts'
import { onOwnHostd } from './tui-harness.ts'

// The real TUI against a hostd of the test's own (tui-harness.ts onOwnHostd); its state.db in cfg.
const { tmux, until, keys, home, cfg, client, start } = await onOwnHostd('dd-drafts-')
// The palette's quit (^c would clear the draft), its confirm if a draft is unsent, y once CONFIRM_DELAY passed.
const gone = () => tmux('has-session', '-t', 'tui').exitCode !== 0
const quit = async () => {
  await keys('C-k')
  tmux('send-keys', '-t', 'tui', '-l', 'quit')
  await until('the quit row', (s) => /│› quit duckdock\s/.test(s))
  await keys('Enter')
  if (
    (await until('the confirm or the exit', (s) => s.includes('quit with an unsent draft') || gone())).includes(
      'quit with',
    )
  ) {
    await Bun.sleep(400)
    await keys('y')
  }
  for (let i = 0; i < 50 && !gone(); i++) await Bun.sleep(100)
  expect(gone()).toBe(true)
}
const file = join(cfg, 'duckdock', 'state.db')
const drafts = () => {
  const s = openState(join(cfg, 'duckdock')),
    d = Object.fromEntries(Object.entries(s.snapshot().drafts).filter(([, x]) => x.text))
  s.close()
  return d
}
const it = test.skipIf(!Bun.which('tmux')) // in order: each starts from the one before

beforeAll(async () => {
  for (let i = 0; i < 100 && !client.hosts()[0]?.connected; i++) await Bun.sleep(50)
  const dir = join(home, 'alpha')
  mkdirSync(dir)
  const p = await client.call('local', 'project.add', { path: dir })
  const w = await client.call('local', 'workspace.create', { project: p.id, mode: 'folder' })
  await client.call('local', 'session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'alpha',
  })
})

it('a draft typed and not sent is in the composer again after quitting and a new start', async () => {
  start()
  await until('the chat', (s) => s.includes('echo: alpha'))
  tmux('send-keys', '-t', 'tui', '-l', 'half a thought')
  await until('the typed draft', (s) => s.includes('half a thought'))
  await quit() // at once: the save on quit, not the one after typing
  expect(statSync(file).mode & 0o777).toBe(0o600)
  start()
  await until('the draft after the restart', (s) => s.includes('half a thought'))
}, 30_000)

it('the terminal killed under it keeps the draft too; sending it removes it', async () => {
  tmux('send-keys', '-t', 'tui', '-l', ' more')
  await until('the longer draft', (s) => s.includes('half a thought more'))
  start() // kill-session: SIGHUP
  await until('the longer draft after the kill', (s) => s.includes('half a thought more'))
  await keys('Enter', 'Enter') // the chats list's enter: the composer; then send
  await until('the composer emptied', (s) => !s.includes('││ › half a thought more')) // the panel's chat row keeps the title
  await quit()
  expect(drafts()).toEqual({})
}, 30_000)
