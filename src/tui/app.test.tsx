import { afterEach, expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// tmux tests ported in-process (app-harness.tsx), the same strings asserted; the originals stay in their tui-*.test.ts.
// The demo's server-1 chat "clean build dir" asks to run rm -rf build; the TUI opens on another chat.
let h: Awaited<ReturnType<typeof appHarness>> | undefined
afterEach(async () => (await h?.done(), (h = undefined)))
async function fresh() {
  h = await appHarness()
  await h.until("the other chat's approval", (s) =>
    s.includes('clean build dir: Claude wants to run: rm -rf build — M-! answers it'),
  )
  return h
}
const count = (s: string, x: string) => s.split(x).length - 1

// tui-approval.test.ts '2: a on the approval confirms always …'
test('a on the approval confirms always with its scope named, as the app; y grants it', async () => {
  const h = await fresh()
  await h.keys('C-k', 'Enter')
  await h.until('the approval prompt', (s) => / 1 ! clean build dir │/.test(s) && s.includes('1 yes'))
  h.later(400) // a key right after the prompt shows is ignored (CONFIRM_DELAY)
  await h.keys('a')
  await h.until(
    'the confirm',
    (s) => s.includes('Always allow Bash commands starting with rm -rf?') && s.includes('covers run without asking.'),
  )
  expect(await h.frame()).not.toContain('⎿  always allowed')
  expect(h.calls.some(([, m]) => m === 'session.approve')).toBe(false) // asked, not answered
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('always allowed', (s) => s.includes('⎿  always allowed'))
  await h.until('the turn on', (s) => s.includes('Build dir removed and rebuilt.'))
  expect(h.calls.filter(([, m]) => m === 'session.approve')).toEqual([
    ['server-1', 'session.approve', expect.objectContaining({ decision: 'always' })],
  ])
})

// tui-palette.test.ts 'popups stack: …'
test('popups stack: palette → host shows its path, esc goes back with the query kept, esc on the first closes, esc esc all; the keys show once', async () => {
  const h = await fresh()
  const toHost = async () => {
    await h.keys('C-k')
    await h.type('/host')
    await h.keys('Enter')
    return h.until(
      'the host popup from the palette',
      (s) => s.includes('palette › host · local') && /│› log in claude\s/.test(s) && s.includes('enter run'),
    )
  }
  const s = await toHost()
  expect(count(s, 'enter run')).toBe(1) // the frame's, not the status line's too
  await h.keys('Escape')
  await h.until(
    'the palette again, its query kept',
    (s) => s.includes('chats · workspaces · actions') && s.includes('│/ /host') && !s.includes('host · local'),
  )
  h.later(1100) // not an esc esc (ESC_AGAIN)
  await h.keys('Escape')
  await h.until('closed', (s) => !s.includes('chats · workspaces · actions') && s.includes('› message (enter to send)'))
  await toHost()
  await h.keys('Escape', 'Escape')
  await h.until(
    'all closed',
    (s) =>
      !s.includes('chats · workspaces · actions')
      && !s.includes('host · local')
      && s.includes('› message (enter to send)'),
  )
})

// tui-popups.test.ts "kitty's M-! …": alt+shift+1 as codepoint 1 with ! as its shifted key is M-!, never M-1.
test("kitty's M-! answers the approval waiting elsewhere, then is shell mode; never chat tab 1", async () => {
  const h = await fresh()
  await h.burst('\x1b[49:33;4u')
  await h.until('the approval on the notice line', (s) => s.includes('enter open chat') && s.includes('esc back'))
  h.later(450) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('answered, none waiting', (s) => !s.includes('enter open chat') && !s.includes('M-! answers it'))
  expect(h.calls.filter(([, m]) => m === 'session.approve')).toEqual([
    ['server-1', 'session.approve', expect.objectContaining({ decision: 'allow' })],
  ])
  await h.burst('\x1b[49:33;4u') // none waiting, the composer empty: shell mode
  await h.until('shell mode', (s) => s.includes('command (enter to run)'))
})
