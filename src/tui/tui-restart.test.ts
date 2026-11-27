import { beforeAll, expect, test } from 'bun:test'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { openState } from '../client/state.ts'
import { until as by } from '../test-hostd.ts'
import { onOwnHostd } from './tui-harness.ts'

// The real TUI against a hostd of the test's own (tui-harness.ts onOwnHostd), started again after a quit or a killed
// terminal (start's kill-session: SIGHUP); its state.db in cfg. Two chats: alpha, the usual first, and bravo.
const { tmux, until, keys, home, cfg, client, start } = await onOwnHostd('dd-restart-')
// The open chat's transcript: its first message echoed.
const open = (s: string) => s.match(/echo: (alpha|bravo)/g)?.join() ?? ''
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
    await Bun.sleep(400) // CONFIRM_DELAY
    await keys('y')
  }
  await by(gone, 5000, 'the exit')
}
const file = join(cfg, 'duckdock', 'state.db')
const drafts = () => {
  const s = openState(join(cfg, 'duckdock')),
    d = Object.fromEntries(Object.entries(s.snapshot().drafts).filter(([, x]) => x.text))
  s.close()
  return d
}

beforeAll(async () => {
  await by(() => client.hosts()[0]?.connected, 5000, 'the hostd')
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

test.skipIf(!Bun.which('tmux'))(
  'a restart keeps the draft and the open chat, after a quit and after the terminal was killed under it',
  async () => {
    start()
    await until('the first chat (the usual start)', (s) => open(s) === 'echo: alpha')
    // a draft typed and not sent: in the composer again after quitting
    tmux('send-keys', '-t', 'tui', '-l', 'half a thought')
    await until('the typed draft', (s) => s.includes('half a thought'))
    await quit() // at once: the save on quit, not the one after typing
    expect(statSync(file).mode & 0o777).toBe(0o600)
    start()
    await until('the draft after the restart', (s) => s.includes('half a thought'))
    // the terminal killed under it keeps the draft too; sending it removes it
    tmux('send-keys', '-t', 'tui', '-l', ' more')
    await until('the longer draft', (s) => s.includes('half a thought more'))
    start()
    await until('the longer draft after the kill', (s) => s.includes('half a thought more'))
    await keys('Enter', 'Enter') // the chats list's enter: the composer; then send
    await until('the composer emptied', (s) => !s.includes('││ › half a thought more')) // the panel's chat row keeps the title
    // the chat open on quitting is open on the next start
    await quit()
    start()
    await until('the alpha chat after a quit', (s) => open(s) === 'echo: alpha')
    // the chat open when the terminal was killed is open on the next start: remembered as it changed
    await keys('Tab') // the workspaces panel
    await keys('Down', 'Down') // past the other project's row to its workspace
    await until('the bravo chat', (s) => open(s) === 'echo: bravo')
    start()
    await until('the bravo chat again', (s) => open(s) === 'echo: bravo')
    await quit()
    start()
    await until('the bravo chat after a quit', (s) => open(s) === 'echo: bravo')
    await quit()
    expect(drafts()).toEqual({})
  },
  60_000,
)
