import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'

import type { Client } from '../client/types.ts'
import { tmuxNew } from '../lib/tmux.ts'
import { appHarness } from './app-harness.tsx'

// The terminal pane over the mock's echo: the terminal has every key (the app's own too), ^] leaves it running and, in the
// chat, shows the next one; its program's end brings the chat back.
test('the terminal pane: keys go to the terminal, ^] leaves and cycles, exit ends it', async () => {
  const h = await appHarness({ width: 100, height: 30 })
  await h.until('the chat', (s) => s.includes('message (enter to send)'))
  const command = async (c: string) => {
    await h.type(c)
    await h.until(c, (s) => new RegExp(`${c}\\s+\\S`).test(s))
    await h.keys('Enter')
  }
  await command('/shell')
  await h.until('the first terminal', (s) => /\[mock local\] dd-.*-1/.test(s) && s.includes('ctrl+]'))
  await h.keys('C-k', 'C-c')
  await h.type('привет?')
  const s = await h.until('the typed text', (x) => x.includes('привет?'))
  expect(s).not.toContain('message (enter to send)')
  await h.keys('C-]')
  await h.until('the chat again', (x) => x.includes('message (enter to send)') && !x.includes('привет'))
  await command('/shell-new')
  await h.until('a second terminal', (x) => /\[mock local\] dd-.*-2/.test(x) && x.includes('sh 1 │ sh 2'))
  await h.keys('C-]')
  await h.until('the chat', (x) => x.includes('message (enter to send)'))
  await h.keys('C-]')
  await h.until('the next terminal, the first', (x) => /\[mock local\] dd-.*-1/.test(x))
  // a burst: what follows ^] is the chat's, what follows opening is the terminal's
  await h.burst('\x1dfor the chat')
  await h.until('the draft', (x) => x.includes('› for the chat'))
  await h.burst('\x1dfor the shell')
  const b = await h.until('the burst in a terminal', (x) => x.includes('for the shell'))
  expect(b).toMatch(/dd-.*-2/)
  await h.keys('C-]')
  await h.until('the draft kept', (x) => x.includes('› for the chat') && !x.includes('for the chatfor'))
  await h.type('!')
  await h.until('the cursor at its end', (x) => x.includes('› for the chat!'))
  await h.keys('C-c', 'C-]')
  await h.until('a terminal', (x) => /\[mock local\] dd-/.test(x))
  await h.burst('\x1d\x1dls in one burst\r') // out and into the next: nothing of it reaches the chat
  await h.until('the burst in the next one', (x) => x.includes('ls in one burst') && /\[mock local\] dd-/.test(x))
  expect(h.calls.some(([, k]) => k === 'session.send')).toBe(false)
  await h.keys('C-]')
  await h.until('the chat', (x) => x.includes('message (enter to send)'))
  await h.keys('C-]')
  await h.until('the first one', (x) => /\[mock local\] dd-.*-1/.test(x))
  await h.type('exit')
  await h.keys('Enter')
  await h.until('the chat after its end', (x) => x.includes('message (enter to send)'))
  await h.keys('C-]')
  await h.until('the one left', (x) => /\[mock local\] dd-.*-2/.test(x) && !x.includes('│ sh'))
})

test("the host popup opens a terminal of the host itself; left, it runs on and the popup's row shows it again", async () => {
  const h = await appHarness({ width: 100, height: 40 })
  await h.until('the chat', (s) => s.includes('message (enter to send)'))
  const popup = async () => {
    await h.type('/host')
    await h.until('/host', (s) => /\/host\s+\S/.test(s))
    await h.keys('Enter')
    await h.until('its rows', (s) => /│› New terminal/.test(s))
  }
  await popup()
  await h.keys('Enter')
  await h.until("the host's own", (s) => s.includes('[mock local] ddhost-1'))
  await h.type('in the home')
  await h.until('the typed text', (s) => s.includes('in the home'))
  await h.keys('C-]')
  await h.until('the chat again', (s) => s.includes('message (enter to send)') && !s.includes('in the home'))
  await h.keys('C-]') // the workspace's, not the host's
  await h.until("the workspace's", (s) => /\[mock local\] dd-.*-1/.test(s) && !s.includes('ddhost'))
  await h.keys('C-]')
  await h.until('the chat', (s) => s.includes('message (enter to send)'))
  await popup()
  await h.until('its row', (s) => / sh +<1m ago/.test(s))
  await h.keys('Down')
  await h.until('its row picked', (s) => /│›   sh/.test(s))
  await h.keys('Enter')
  await h.until('the same one', (s) => s.includes('[mock local] ddhost-1'))
  // its space, in the store that the app shares: /terminals
  await h.keys('C-]')
  await h.type('/terminals')
  await h.until('/terminals', (s) => /\/terminals\s+\S/.test(s))
  await h.keys('Enter')
  await h.until('the list', (s) => /│› New terminal/.test(s) && / {3}sh /.test(s))
  await h.keys('Down')
  await h.type('a') // one more in its space
  await h.until('both in the strip', (s) => /sh.* │ /.test(s) && s.includes('[mock local] ddhost-2'))
  await h.keys('C-]') // to the list, on the next one
  await h.until('the next one picked', (s) => /│› +sh 1 /.test(s))
  await h.type('s')
  await h.until('the prompt', (s) => s.includes('Rename space'))
  await h.type('build')
  await h.keys('Enter')
  await h.until('the space', (s) => s.includes('── build ──'))
  await h.type('m')
  await h.until('its places', (s) => s.includes('A row of its own'))
  await h.keys('Enter')
  await h.until('no space', (s) => !s.includes('── build ──') && /── Terminals ──/.test(s))
  await h.type('x')
  await h.until('one ended', (s) => !/sh 1/.test(s))
})

// Real tmux, in a socket dir of its own. A first screen drawn before the emulator had its size wrapped.
test.skipIf(!Bun.which('tmux'))("another client's terminal: the first screen is drawn at its size", async () => {
  const was = process.env.TMUX_TMPDIR
  const tmp = (process.env.TMUX_TMPDIR = mkdtempSync('/tmp/dd-ctl-'))
  try {
    const { openTerm } = await import('../client/terms.ts')
    const { createMockClient } = await import('../client/mock.ts')
    const argv = tmuxNew('dd-w-1', '/tmp', ['sh'])
    const env = { LC_ALL: 'en_US.UTF-8' }
    let text = ''
    const data = (b: Uint8Array) => void (text += new TextDecoder().decode(b))
    const rest = { size() {}, exit() {}, room: () => true }
    const mac = openTerm({ host: 'local', argv, cols: 160, rows: 20, by: 'mac', env, data, ...rest })
    mac.input("printf '\\033[?1049h\\033[H%0150d|\\nsecond ' 0; echo row; cat\r") // a full screen program
    const client: Client = { ...createMockClient(), terminal: (o) => openTerm({ ...o, argv, env }) }
    const h = await appHarness({ width: 100, height: 30, client })
    await h.until('the program', () => text.includes('second row'))
    await h.until('the chat', (s) => s.includes('message (enter to send)'))
    await h.type('/shell')
    await h.until('/shell', (s) => /\/shell\s+\S/.test(s))
    await h.keys('Enter')
    const s = await h.until('its size', (x) => x.includes('mac sets the size: 160 × 20') && x.includes('second row'))
    expect(s).not.toContain('|')
    mac.close()
  } finally {
    Bun.spawnSync(['tmux', '-L', 'duckdock', 'kill-server'], { env: { ...process.env, TMUX: undefined } })
    if (was === undefined) delete process.env.TMUX_TMPDIR
    else process.env.TMUX_TMPDIR = was
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('/native: ^] takes the chat back and ends the agent, /native opens it again, its exit takes the chat back', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const client = createMockClient()
  const h = await appHarness({ width: 100, height: 30, client })
  const chat = (s: string) => s.includes('message (enter to send)')
  await h.until('the chat', chat)
  const native = async () => {
    await h.type('/native')
    await h.until('/native', (s) => /\/native\s+\S/.test(s))
    await h.keys('Enter')
    await h.until("the agent's terminal", (s) => /\[mock local\] dd-.*-native/.test(s) && s.includes('ctrl+]'))
  }
  const reclaims = () => h.calls.filter(([, k]) => k === 'session.reclaim').length
  const natives = async () => (await client.call('local', 'host.terms', {})).sessions.length
  await native()
  await h.keys('C-]')
  await h.until('the chat taken back', (s) => chat(s) && reclaims() >= 1)
  expect(await natives()).toBe(0)
  await native()
  await h.type('exit')
  await h.keys('Enter')
  await h.until('the chat taken back again', (s) => chat(s) && reclaims() >= 2)
  expect(await natives()).toBe(0)
})

// The first one's end took the chat back under the second (review, 2026-12-03).
test('/native dropped while its host is slow, then /native: the second waits for the end of the first', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const mock = createMockClient()
  const slow = Promise.withResolvers<void>()
  const did: string[] = []
  const client: Client = {
    ...mock,
    async call(host, k, p) {
      if (k === 'session.release' || k === 'session.reclaim') did.push(k.slice(8))
      if (k === 'session.release') await slow.promise
      return mock.call(host, k, p)
    },
  }
  const h = await appHarness({ width: 100, height: 30, client })
  await h.until('the chat', (s) => s.includes('message (enter to send)'))
  const native = async () => {
    await h.type('/native')
    await h.until('/native', (s) => /\/native\s+\S/.test(s))
    await h.keys('Enter')
  }
  await native()
  await h.until('the first release', () => did.length === 1)
  await h.keys('C-]')
  await native()
  slow.resolve()
  await h.until("the agent's terminal", (s) => /\[mock local\] dd-.*-native/.test(s))
  expect(did).toEqual(['release', 'reclaim', 'release'])
})

// A late list answer released the chat again after the human had left (review of #1352, R3-1).
test('/native left while the host lists its terminals: no release takes the chat again', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const mock = createMockClient()
  const slow = Promise.withResolvers<void>(),
    listed = Promise.withResolvers<void>()
  const did: string[] = []
  const client: Client = {
    ...mock,
    async call(host, k, p) {
      if (k === 'session.release' || k === 'session.reclaim') did.push(k.slice(8))
      if (k === 'host.terms' && did.length) (listed.resolve(), await slow.promise)
      return mock.call(host, k, p)
    },
  }
  const h = await appHarness({ width: 100, height: 30, client })
  await h.until('the chat', (s) => s.includes('message (enter to send)'))
  const store = await import('../client/store.ts')
  const s = (await mock.call('local', 'session.list', {}))[0]!
  await client.call('local', 'session.release', { session: s.id }) // released, its terminal gone
  await h.until('released', () => store.rows().some((r) => r.session.id === s.id && r.session.status === 'released'))
  await h.type('/native')
  await h.until('/native', (x) => /\/native\s+\S/.test(x))
  await h.keys('Enter')
  await listed.promise
  await h.keys('C-]')
  slow.resolve()
  // the next /native waits in line behind the first
  await h.type('/native')
  await h.until('/native', (x) => /\/native\s+\S/.test(x))
  await h.keys('Enter')
  await h.until("the agent's terminal", (x) => /\[mock local\] dd-.*-native/.test(x))
  expect(did).toEqual(['release', 'reclaim', 'release']) // left: taken back, and no second release
})
