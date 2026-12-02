import { expect, test } from 'bun:test'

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
