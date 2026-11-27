import { expect, test } from 'bun:test'

import { appHarness, fresh } from './app-harness.tsx'

// The TUI's zones and keys in-process (app-harness.tsx): tab between the workspaces list and the main view's tabs,
// the composer's keys and esc, the palette's bursts. The demo's TUI opens on the chat "add request logging".

// One burst: open another chat from the palette, then run a chat action from it at once (tui-harness.ts burstFrom).
async function burstFrom(action: string) {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('clean build dir')
  await h.until('the waiting chat in the palette', (s) => /│› ! app › clean build dir/.test(s))
  await h.burst(`\r\x0b${action}\r`)
  return h
}

// N2: two zones, tab between them; the main view keeps its tab.
test("tab cycles the workspaces list and the main view's tab; ^d ^s open changes and scripts", async () => {
  const h = await fresh()
  await h.keys('Tab')
  await h.until('the workspaces focused', (s) => s.includes('» workspaces'))
  await h.keys('Tab')
  await h.until('the composer', (s) => !s.includes('» workspaces') && s.includes('› message (enter to send)'))
  await h.keys('C-d')
  await h.until("the changes' list", (s) => s.includes('enter fold/unfold'))
  await h.keys('Tab')
  await h.until(
    'the workspaces, the changes still shown',
    (s) => s.includes('» workspaces') && s.includes('enter open') && /▾ M app\.ts/.test(s),
  )
  await h.keys('Tab')
  await h.until("the changes' list again", (s) => !s.includes('» workspaces') && s.includes('enter fold/unfold'))
  await h.keys('C-s')
  await h.until(
    "the scripts' list and log",
    (s) => s.includes('space run/stop') && /│ › setup\s+ok │/.test(s) && s.includes('no output'),
  )
})

// A project outside git (the demo's notes) has no changes: no tab, ^d opens nothing.
test('outside git the tabs have no changes and ^d does nothing', async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('summarise meeting notes')
  await h.until('the palette row', (s) => s.includes('/ summarise meeting notes'))
  await h.keys('Enter')
  await h.until('its tabs', (s) => /notes › summarise meeting notes {2}\+ │ scripts /.test(s))
  expect(await h.frame()).not.toMatch(/│ changes/)
  await h.keys('C-d')
  await h.idle()
  expect(await h.frame()).not.toContain('enter fold/unfold')
})

test('the scripts tab shows ✕ when a script failed (the setup), without opening it', async () => {
  const h = await fresh()
  expect(await h.frame()).toMatch(/│ scripts ─/) // nothing failed nor running here
  await h.keys('C-k')
  await h.type('clean build dir')
  await h.keys('Enter')
  await h.until("its workspace's tabs", (s) => / 1 ! clean build dir │ \+ │ changes( \d+)? │ scripts ✕ /.test(s))
  await h.keys('C-s')
  await h.until('the failed setup in the list', (s) => /│ › setup\s+failed/.test(s))
})

test("no command mode: the composer types the old verbs, one esc interrupts, esc esc clears, tab to a list's letters", async () => {
  const h = await fresh({ speed: 1 }) // mid-turn: at 10x the open chat's turn ends about 1.6 s in
  await h.type('mudcovt?')
  await h.until('all typed', (s) => s.includes('› mudcovt?') && !s.includes('keys · ')) // u: no usage, ?: a draft
  await h.keys('Escape') // one esc: the turn, the draft and the focus stay
  await h.until('interrupted', (s) => s.includes('interrupted by user') && s.includes('› mudcovt?'))
  await h.keys('Escape', 'Escape')
  await h.until('the draft cleared', (s) => s.includes('› message (enter to send)'))
  await h.keys('?')
  await h.until(
    "the composer's keys",
    (s) => s.includes('keys · chat view') && /│[› ] \^k {6}palette/.test(s) && /│[› ] esc esc clear the draft/.test(s),
  )
  await h.keys('Escape', 'Tab', 'n', 'Enter') // the workspaces list: n, enter is a new workspace (a new branch)
  await h.until('its new-chat form', (s) => s.includes('─new chat─'))
  await h.keys('Escape', 'Up', 'Enter') // the form (the workspace left without a chat), then the chat's row: its composer
  await h.until(
    'the composer focused',
    (s) => s.includes('› message (enter to send)') && !s.includes('»workspaces') && !s.includes('» workspaces'),
  )
})

test('esc, typing, esc keeps the draft; only two esc in a row clear it', async () => {
  const h = await fresh({ speed: 1 }) // mid-turn: at 10x the open chat's turn ends about 1.6 s in
  await h.keys('Escape') // the running turn
  await h.until('interrupted', (s) => s.includes('interrupted by user'))
  await h.type('draft')
  await h.keys('Escape')
  await h.type('NEW')
  await h.keys('Escape')
  expect(await h.settled()).toContain('› draftNEW')
  await h.keys('Escape')
  await h.until('cleared by esc esc', (s) => s.includes('› message (enter to send)'))
})

test("the palette's top / latest move the transcript; it lists no composer key it cannot run", async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('send')
  const s = await h.until(
    'the filtered palette, its last row drawn',
    (s) => s.includes('│/ send') && /│[› ] discard the oldest.*\/discard│/.test(s),
  )
  expect(s).not.toMatch(/│[› ] send\s+enter│/)
  await h.keys('Escape', 'C-k')
  await h.type('many turns')
  await h.keys('Enter')
  // its message still waits (Session.pending): the tab keeps its unread mark once read
  // its last message, the factory's: a strip, its text folded to 3 rows (DD-168)
  await h.until(
    'the long chat',
    (s) => / 1 ● Long refactor, many turns │/.test(s) && s.includes('⚡ factory · check failed'),
  )
  await h.keys('C-k')
  await h.type('/top')
  await h.keys('Enter')
  await h.until('its top', (s) => /─ top ─┤/.test(s))
  await h.idle() // the older page its top asked for: in tmux it lands while /latest is typed
  await h.keys('C-k')
  await h.type('/latest')
  await h.keys('Enter')
  await h.until('its end again', (s) => !/─ top ─┤/.test(s) && !/─ \d+% ─┤/.test(s))
})

test('a burst opening a chat, then /remote from the palette, turns on the chat it opened', async () => {
  const h = await burstFrom('remote')
  await h.until(
    'Remote Control on the opened chat',
    (s) => / 1 \S? ?clean build dir │/.test(s) && s.includes('Remote Control:'),
  )
  await h.keys('C-k') // back to the chat the TUI opened on: its remote stayed off
  await h.type('add request logging')
  await h.keys('Enter')
  expect(await h.until('the first chat', (s) => / 1 \S? ?add request logging │/.test(s))).not.toContain(
    'Remote Control:',
  )
})

test('the same burst with remove asks to remove the chat it opened', async () => {
  const h = await burstFrom('remove chat')
  const s = await h.until('the remove confirm', (s) => s.includes('confirm') && /Remove chat \w+ \(/.test(s))
  expect(s).toMatch(/Remove chat \w+ \(clean build dir\)\?/)
})

// Each key of a burst acts on the text the keys before it typed: OpenTUI reports an edit only on a microtask.
test("a command typed and sent in one burst runs: not the menu's pick for its first character", async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Fix the login redirect loop'))
  await h.type('/')
  await h.until('the menu', (s) => s.includes('/compact'))
  await h.burst('new\r')
  await h.until('the new-chat form', (s) => s.includes('─new chat─'))
})

test("during a turn the lists' hint says esc interrupts", async () => {
  const h = await fresh({ speed: 1 }) // mid-turn: at 10x the open chat's turn ends about 1.6 s in
  await h.keys('Tab')
  await h.until('the hint', (s) =>
    s.trimEnd().split('\n').at(-1)!.startsWith('esc interrupt  ! approve  R restart hostd  enter open'),
  )
})
