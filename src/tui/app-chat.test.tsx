import { expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appHarness, fresh, home, onPr42, PREFS_DIR } from './app-harness.tsx'

// The TUI's chat and workspace views in-process (app-harness.tsx): panels and tabs, the transcript's rows, the chat
// commands, the ticket pin, drafts and the last-open chat. The demo's TUI opens on the chat "add request logging".
const send = async (h: Awaited<ReturnType<typeof appHarness>>, text: string) => (await h.type(text), h.keys('Enter'))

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

// A ! shell's row: its spinner and age at the right and its output's last lines as they come; stopped, its end.
test('a running ! shell shows its output live, then how it ended', async () => {
  const h = await fresh()
  await h.keys('C-k') // an idle chat: a playing turn would scroll the row away
  await h.type('Fix the login redirect loop')
  await h.until('the idle chat in the palette', (s) => /│› .*Fix the login redirect loop/.test(s))
  await h.keys('Enter')
  await h.until('the chat', (s) => s.includes('The duck is listening'))
  await h.keys('Enter') // from its row: the composer
  await h.until('its composer', (s) => s.includes('message (enter to send)'))
  await h.type('!sleep 30')
  await h.until('the typed command', (s) => s.includes('│ ! sleep 30'))
  await h.keys('Enter')
  const s = await h.until(
    'the live output',
    (s) => /! sleep 30\s{20,}\S \d+\.\ds/.test(s) && /⎿  tick \d+.*\n.*  tick \d+/.test(s),
  )
  expect(s).not.toContain('running')
  await h.keys('Escape')
  await h.until('its end', (s) => /✕ sleep 30\s+✕ killed · \d/.test(s) && !/tick \d/.test(s))
})

// The demo's "Long refactor" chat ends on another chat's message waiting for its user: /deliver sends it on, as the
// app's Deliver; then nothing is left for /discard (hostd says so: the chat's older events are not loaded).
test('a waiting message from another chat: /deliver relays it, /discard then finds none', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('Long refactor')
  await h.until('the chat in the palette', (s) => s.includes('Long refactor, many turns'))
  await h.keys('Enter')
  await h.until(
    'the waiting message',
    (s) =>
      s.includes('✉ Message from chat clean build dir · app') && s.includes('waiting for you: /deliver or /discard'),
  )
  await h.keys('Enter') // the workspaces row: into its composer
  await h.type('/deliver')
  await h.until('the command', (s) => /\/deliver\s+deliver the oldest waiting message/.test(s))
  await h.keys('Enter')
  await h.until(
    'delivered',
    (s) =>
      s.includes('┃ ✉ from chat clean build dir · app') // its From alone (DD-168): no message row, no ⎿ delivered
      && !s.includes('⎿  delivered')
      && !s.includes('waiting for you: /deliver'),
  )
  await h.type('/discard')
  await h.until('the command', (s) => /\/discard\s+discard the oldest waiting message/.test(s))
  await h.keys('Enter')
  await h.until('nothing left', (s) => s.includes('no message waiting in session'))
  expect(
    h.calls.filter(([, m]) => m === 'session.deliver').map(([, , p]) => (p as { deliver: boolean }).deliver),
  ).toEqual([true, false])
})

// The mock's branch is 2 behind its upstream; P pulls them in, level with it.
test('sync: a branch behind its upstream shows ↓N, P pulls it level', async () => {
  const h = await onPr42('w')
  await h.until('the sync line', (s) => /sync: ↑0 ↓2 2 to pull · fetched 5m/.test(s) && s.includes('→ origin/'))
  await h.keys('P')
  await h.until('the branch level with its upstream', (s) => /sync: ↑0 ↓0 up to date/.test(s))
  expect(h.calls.filter(([, m]) => m === 'workspace.git')).toEqual([
    ['local', 'workspace.git', expect.objectContaining({ op: 'pull' })],
  ])
})

// The mock's "todos …" turn: a TodoWrite call and two lists, the first folded, the second (1 of 3 done) a checklist.
test('task lists: the last a checklist, earlier ones one line, the count on the status line until all are done', async () => {
  const h = await fresh()
  await send(h, 'todos plan')
  const s = await h.until(
    'the checklist',
    (s) => s.includes('Tasks 1/3') && s.includes('◐ Fix the guard') && s.includes('☐ 1/3'),
  )
  expect(s).toContain('☐ Tasks updated 0/3')
  expect(s).toContain('✓ Read the handler')
  expect(s).not.toContain('TodoWrite') // the list stands for its call
  await send(h, '/todos')
  await h.until('the popup', (s) => /Tasks 1\/3.*esc/s.test(s) && s.includes('◐ Fix the guard'))
  await h.keys('Escape')
  await send(h, 'todos done')
  await h.until(
    'all done: the segment gone',
    (s) => s.includes('Tasks 3/3') && !s.includes('☐ 3/3') && !s.includes('☐ 1/3'),
  )
})

// The mock answers a review at once: REJECT, two findings; a second round fixes the first round's.
test('/review: the verdict card in the chat and on its header; a second round stacks', async () => {
  const h = await fresh()
  await send(h, '/review')
  const s = await h.until(
    'the card',
    (s) => s.includes('REJECT') && s.includes('src/app.ts:3') && s.includes('review ✕ r1'),
  )
  expect(s).toContain('✕ c1 the task in the prompt is done')
  expect(s).toContain('src/log.ts:1 console.log left in · r1f2')
  expect(s).not.toMatch(/↳ review r1 │/) // no tab of its own (store.ts tabbed): its line here opens it
  expect(s).toContain('Checked by: review r1') // the kind line (DD-173)
  await send(h, '/findings')
  await h.until('the findings popup', (s) => s.includes('Review findings') && s.includes('r1f1'))
  await h.keys('Escape')
  await send(h, '/dismiss r1f2 debug build only')
  await h.until('dismissed', (s) => s.includes('dismissed: debug build only'))
  await send(h, '/review')
  await h.until('round 2', (s) => s.includes('fixed by 9a0e3b1') && s.includes('r2 4f1c2a2'))
})

// A builder's chat (mock: f00e builds ENG-166, which asks the human): its kind line in the pin's place, with the pin's
// needs-you (DD-173); ^a opens the answer, and once answered the line no longer asks.
test("a builder's kind line in its pin's place; ^a answers its needs-you", async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('Review the session cookie flags')
  await h.until('the chat in the palette', (s) => /›   demo › Fix the login redirect loop › Review the session/.test(s))
  await h.keys('Enter')
  const s = await h.until('the kind line', (s) =>
    /⚙ builder ENG-166\s+● working\s+needs you: a question to you {2}\^a/.test(s),
  )
  expect(s).not.toContain('●!○○○○○○') // no pin of its own
  await h.keys('C-a')
  await h.until('the answer field', (s) => s.includes('ENG-166: Should the export keep the v1 CSV columns'))
  await h.type('Drop legacy_id.')
  await h.keys('Enter')
  await h.until(
    'the line without needs-you',
    (s) => /⚙ builder ENG-166\s+● working/.test(s) && !s.includes('needs you: a question to you'),
  )
})

// ^a on a dispute (mock: f00f builds ENG-167) opens /factory's dispute block; its contents are app-factory.test.tsx's.
test("^a on a builder's dispute opens /factory's dispute block", async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('CSV speed')
  await h.until('the chat in the palette', (s) => /›   demo › Fix the login redirect loop › CSV speed/.test(s))
  await h.keys('Enter')
  await h.until('the pin', (s) => /ENG-167 .*needs you: .*\^a/.test(s))
  await h.keys('C-a')
  await h.until(
    "the dispute's block",
    (s) => s.includes('│ ⚖ The builder disputes c2') && s.includes('k Keep · d Drop the criterion · s Stop'),
  )
})

// drafts.test.ts's, on the mock: another client's draft (the app's) reaches the open composer through state.db; typing
// on is this TUI's, committed on quit, no conflict.
test("a draft written elsewhere shows in the open composer; typing on is the TUI's, not a conflict", async () => {
  const { openState } = await import('../client/state.ts') // after app-harness.tsx set the mock's dirs
  const h = await fresh()
  const chat = h.store.state.selected!,
    s = openState(h.stateDir)
  s.apply({ client: 'other', from: 1, ops: [{ t: 'draft', key: chat, text: 'from the app', base: 0 }] })
  await h.until("the other's draft", (x) => x.includes('from the app'))
  await h.type(' and more')
  await h.until('typed on', (x) => x.includes('from the app and more'))
  await h.done() // the quit's commit
  expect(s.snapshot()).toMatchObject({ drafts: { [chat]: { text: 'from the app and more' } }, lost: [] })
  s.close()
})

// Session.suggestion: the composer shows the agent's guess at the next message while empty; tab takes it.
test("the agent's suggested next message in the empty composer; tab takes it", async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('Fix the login redirect loop')
  await h.until('the idle chat in the palette', (s) => /│› .*Fix the login redirect loop/.test(s))
  await h.keys('Enter')
  await h.until('the chat', (s) => s.includes('The duck is listening'))
  await h.keys('Enter')
  await h.until('its composer', (s) => s.includes('message (enter to send)'))
  await send(h, 'suggest run the tests')
  await h.until('the suggestion', (s) => s.includes('› run the tests  (Tab takes it)'))
  await h.keys('Tab')
  await h.until('taken as the draft', (s) => s.includes('› run the tests') && !s.includes('Tab takes it'))
})

// last.test.ts's, on the mock: the chat remembered on quitting is gone (removed with its workspace e441 still there):
// the usual start, its first chat, and no error said.
test('the remembered chat removed: the usual start, no error', async () => {
  const h = await appHarness({ last: { host: 'local', ws: 'e441', chat: 'gone' } })
  const s = await h.until('the usual start', (s) => s.includes('add request logging') && s.includes('Request logging'))
  expect(s).toMatch(/»\s+1 \S? ?add request logging │/)
  // The notice line (the mock's own rows show ✕: legacy, a failed setup): the demo's ask, no error.
  const rows = (await h.until('the ask', (s) => s.includes('M-! answers it'))).split('\n'),
    notice = rows[rows.findLastIndex((l) => l.startsWith('└')) + 1] // the line under the panels
  expect(notice).toContain('M-! answers it')
  expect(notice).not.toContain('✕')
})

// A row of the frame by its colours: whether a cell on it has bg (C.selBg) or fg (C.link halfway to white).
const SEL = [45, 45, 47],
  LIT = [247, 181, 149]
type H = Awaited<ReturnType<typeof appHarness>>
const tinted = async (h: H, y: number, what: 'bg' | 'fg', rgb: number[]) =>
  (await h.spans()).lines[y]!.spans.some((c) => c[what].toInts().slice(0, 3).join() === rgb.join())
// Waits (by frames, as until) for row y to take the tint or lose it.
async function tint(h: H, y: number, what: 'bg' | 'fg', rgb: number[], on = true) {
  for (const end = performance.now() + 2000; performance.now() < end; await Bun.sleep(10))
    if ((await tinted(h, y, what, rgb)) === on) return
  throw new Error(`row ${y} never ${on ? 'took' : 'lost'} ${what} ${rgb}:\n${await h.frame()}`)
}
// One burst: open another chat from the palette, then run a chat action from it at once (tui-harness.ts burstFrom).
async function burstFrom(action: string) {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('clean build dir')
  await h.until('the waiting chat in the palette', (s) => /│› ! app › clean build dir/.test(s))
  await h.burst(`\r\x0b${action}\r`)
  return h
}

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

test('n, enter (a new branch, its name made up) opens the new-chat form on the new workspace: esc leaves it chatless; the message field has the slash menu and keeps lines', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab') // the workspaces panel's keys
  await h.until("the workspaces panel's keys", (s) => s.includes('n new workspace') && s.includes('I import chat'))
  await h.keys('n', 'Enter')
  await h.until(
    'the new-chat form on the new workspace',
    (s) => s.includes('─new chat─') && s.includes('mallard · local') && s.includes('open the workspace without a chat'),
  )
  await h.keys('Escape') // no chat: the workspace alone
  await h.until(
    'the workspace without a chat',
    (s) => !s.includes('─new chat─') && /›\s+· mallard\s+│/.test(s) && s.includes('0 chats'),
  )
  await h.keys('n', 'Enter')
  await h.until("the second workspace's form", (s) => s.includes('─new chat─') && s.includes('teal · local'))
  await h.keys('/', 'r')
  await h.until(
    'the slash menu in the message field',
    (s) => /│─+ 1\/\d+│/.test(s) && /│› \/review \[pr\]\s+Review the current changes/.test(s),
  )
  await h.keys('Escape', 'BSpace', 'BSpace') // esc closes the menu only
  expect(await h.frame()).toContain('─new chat─')
  // ↑ goes up a line in the message (not to the field above); tab to the "or" row and shift-tab come back to it.
  await h.keys('Space', 'Space', 'o', 'n', 'e', 'M-Enter', 't', 'w', 'o', 'Up', 'X')
  await h.until("the edit on the message's first line", (s) => /› prompt\s+  oXne\s+│[^\n]*\n[^\n]*│\s+two\s/.test(s))
  await h.keys('Tab')
  await h.until('the "or" row focused', (s) => /│› or\s+open the workspace without a chat/.test(s))
  await h.keys('BTab')
  await h.until('the message focused again', (s) => /│› prompt\s+  oXne/.test(s))
  await h.keys('Enter')
  // Sent as typed: the leading spaces stay.
  const s = await h.until(
    'the chat started with both lines',
    (s) => !s.includes('─new chat─') && /❯   oXne\s+│\n│.*││\s+two\s/.test(s),
  )
  expect(s).toMatch(/ 1 \S? ?oXne │/) // one chat, in the new workspace (teal)
  expect(s).toMatch(/· mallard\s+│/) // the first still has none (rows show no branch)
  expect(h.calls.filter(([, m]) => m === 'session.create')).toEqual([
    ['local', 'session.create', expect.objectContaining({ prompt: '  oXne\ntwo' })],
  ])
})

test('w: the PR header with its checks summary and link', async () => {
  const h = await onPr42('w')
  await h.until(
    'the PR header',
    (s) =>
      /PR: #42 Log every request open · checks running/.test(s) && s.includes('https://github.com/me/demo/pull/42'),
  )
})

// The system opener: a stand-in (clip.ts opener), never the real browser; it notes the URL it was given.
test("a link (a check's) asks how to open it; with the prefs' openLinks on my browser it opens at once", async () => {
  const { opener } = await import('./clip.ts') // after app-harness.tsx set the mock's dirs
  const stub = join(home, 'open'),
    opened = join(home, 'opened'),
    was = opener.argv
  writeFileSync(stub, `#!/bin/sh\necho "$1" >> "${opened}"\n`, { mode: 0o755 })
  opener.argv = (u) => [stub, String(u)]
  try {
    const url = 'https://github.com/me/demo/pull/42/checks'
    let h = await onPr42('c')
    await h.until('the checks list', (s) => s.includes('Checks · #42'))
    await h.type('test')
    await h.until('its row', (s) => /│› … test /.test(s))
    await h.keys('Enter')
    await h.until('the ask', (s) => s.includes(`open ${url}`) && s.includes('b my browser  c copy link  esc cancel'))
    expect(existsSync(opened)).toBe(false)
    h.later(400) // a letter right after a choice opens is a typo, not the pick (CONFIRM_DELAY)
    await h.keys('b')
    await h.until('the link opened', () => existsSync(opened))
    expect(readFileSync(opened, 'utf8')).toBe(`${url}\n`)
    await h.done()

    rmSync(opened)
    h = await onPr42('c')
    writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ openLinks: 'system' }))
    await h.until('the checks list', (s) => s.includes('Checks · #42'))
    await h.type('test')
    await h.until('its row', (s) => /│› … test /.test(s))
    await h.keys('Enter')
    await h.until('the link opened at once', () => existsSync(opened))
    expect(readFileSync(opened, 'utf8')).toBe(`${url}\n`)
    expect(await h.frame()).not.toContain(`open ${url}`)
  } finally {
    opener.argv = was
  }
})

test("b in changes switches the diff's base among the app's, asking hostd for that diff", async () => {
  const h = await onPr42('C-d') // the changes tab
  await h.until('the branch diff', (s) => s.includes('2 files changed +8 −1 · diff · branch · ↑1'))
  await h.keys('b')
  await h.until('the diff against the trunk', (s) => s.includes('2 files changed +8 −1 · diff · branch · vs main'))
  await h.keys('b') // this PR's own branch: only what is not pushed, another diff asked
  await h.until(
    "the diff against the PR's head",
    (s) => s.includes('1 file changed +2 −1 · diff · branch · vs #42') && /M README\.md\s+\+2 −1 │/.test(s),
  )
  await h.keys('b')
  await h.until("the workspace's own base again", (s) => s.includes('2 files changed +8 −1 · diff · branch · ↑1'))
})

test("] in changes steps to what is not committed, then each of the branch's commits, newest first", async () => {
  const h = await onPr42('C-d')
  await h.until('the branch diff', (s) => s.includes('· diff · branch · ↑1'))
  await h.keys(']')
  await h.until('the uncommitted diff', (s) => s.includes('· diff · uncommitted'))
  await h.keys(']')
  await h.until('the newest commit', (s) => s.includes('· diff · commit c200000 wire the p')) // the info cut beside the tabs
  await h.keys(']')
  await h.until('the one before', (s) => s.includes('· diff · commit c100000 start'))
  await h.keys('[')
  await h.until('the newest commit again', (s) => s.includes('· diff · commit c200000'))
  await h.keys('[')
  await h.until('the uncommitted diff again', (s) => s.includes('· diff · uncommitted'))
  await h.keys('[')
  await h.until('the whole branch again', (s) => s.includes('· diff · branch · ↑1'))
})

// The changes are a tab beside the chat's: the file list on the left (status, name, dir, +/-), every file's diff on
// the right under its header. An edit mid-turn shows without leaving it.
test('changes: a main-view tab with the file list and the stacked diff; t tree, enter folds; a mid-turn edit refreshes it', async () => {
  const h = await fresh({ speed: 3 }) // the turn's write lands after the keys below: at 10x it would come first
  await h.keys('Escape') // end the demo's opening turn so write notes.md starts its own turn rather than queueing
  await h.until('opening turn stopped', (s) => s.includes('interrupted by user'))
  const left = (s: string) =>
    s
      .split('\n')
      .map((l) => l.slice(0, 44))
      .join('\n')
  expect(left(await h.frame())).not.toMatch(/changes|scripts/) // the left column: the workspaces only
  await h.type('write notes.md')
  await h.keys('Enter', 'C-d') // sent: ^d (nothing to delete) is the changes tab
  let s = await h.until(
    'the changes tab',
    (s) =>
      /│ \+ │ changes \d+ │ scripts/.test(s)
      && /│ M app\.ts src\s+\+5 −1 │ ▾ M app\.ts src\s+\+5 −1 │/.test(s)
      && /│ A log\.ts src\s+\+3 −0 │/.test(s),
  )
  expect(s).toMatch(/▾ A log\.ts src\s+\+3 −0 │\n.*1 \+ export function log/)
  expect(s).toContain('enter fold/unfold  t tree/flat')
  await h.keys('j') // log.ts, before the turn writes
  s = await h.until(
    'the file the turn wrote, while it still runs',
    (s) => /│ A notes\.md\s+\+1 −0 │/.test(s) && s.includes('3 files changed +9 −1'),
  )
  expect(s).not.toContain('echo: write notes.md') // the turn has not ended (nor is its chat on screen)
  expect(s.indexOf('A notes.md')).toBeLessThan(s.indexOf('M app.ts')) // listed before the file picked
  await h.keys('Enter') // still log.ts, by its path
  await h.until('log.ts folded', (s) => /│ ▸ A log\.ts/.test(s) && /│ ▾ M app\.ts/.test(s) && /│ ▾ A notes\.md/.test(s))
  await h.keys('t')
  await h.until(
    'the tree',
    (s) => /│ src\/\s+│/.test(s) && /│   M app\.ts\s+\+5 −1 │/.test(s) && /│ A notes\.md\s+\+1 −0 │/.test(s),
  )
  await h.keys('k', 'Enter') // app.ts: above log.ts in the tree
  await h.until('app.ts folded', (s) => /│ ▸ M app\.ts src\s+\+5 −1 │/.test(s) && /│ ▸ A log\.ts/.test(s))
  await h.keys('j', 'j', 'Space') // notes.md, after the src folder
  await h.until('all folded', (s) => /│ ▸ M app\.ts/.test(s) && /│ ▸ A log\.ts/.test(s) && /│ ▸ A notes\.md/.test(s))
  await h.keys('Left') // the chat's tab again (esc would interrupt the turn)
  await h.until('the chat again', (s) => s.includes('› message (enter to send)') && !/│ ▸ M app\.ts/.test(s))
})

// The input grows with its wrapped rows, not only its newlines, and shrinks back.
test("the composer and the form's message grow with a wrapping line and shrink when it goes", async () => {
  const h = await appHarness({ width: 100 })
  await h.until('the chat', (s) => s.includes('› message (enter to send)'))
  const long = 'w'.repeat(150) // wider than the input: three rows
  await h.type('a')
  await h.keys('M-Enter')
  await h.type(long)
  // every row shows: the first line was not scrolled away
  await h.until('the composer grown to four rows', (s) =>
    /│ › a\s+│\n.*│   w{20,}\s*│\n.*│   w{20,}\s*│\n.*│   w+\s*│\n.*└/.test(s),
  )
  await h.keys('C-c') // clear: back to one row
  await h.until('the composer shrunk to one row', (s) => /├─+┤\n(.*│ [◐⧗▶] .*\n)*.*│ › \S/.test(s)) // under the running strip
  await h.keys('Tab', 'n', 'Enter')
  await h.until('the new-chat form', (s) => s.includes('─new chat─'))
  for (let i = 0; i < 12 && !/│› prompt/.test(await h.frame()); i++) await h.keys('Tab')
  await h.type('a')
  await h.keys('M-Enter')
  await h.type(long)
  await h.until("the form's message grown to its wrapped rows", (s) =>
    /› prompt\s+a\s+│.*\n.*│\s+w{20,}\s*│.*\n.*│\s+w{20,}\s*│.*\n.*│  or /.test(s),
  )
})

// Hover: the pointer over a button gives it the selection tone, over a link brightens it; leaving takes both back.
test('the pointer over a button or a link highlights it until it leaves', async () => {
  const h = await appHarness()
  const s = await h.until(
    'the whole demo chat',
    (s) => s.includes('docs/api/http') && s.includes('e2e suite: 48 passed'),
  )
  const lines = s.split('\n')
  expect(await tinted(h, 0, 'bg', SEL)).toBe(false)
  await h.mouse.moveTo(lines[0]!.indexOf('│ + ') + 2, 0) // the tabs' +
  await tint(h, 0, 'bg', SEL)
  await h.mouse.moveTo(70, 3)
  await tint(h, 0, 'bg', SEL, false)

  const y = lines.findIndex((l) => l.includes('docs/api/http'))
  expect(await tinted(h, y, 'fg', LIT)).toBe(false)
  await h.mouse.moveTo(lines[y]!.indexOf('https') + 3, y)
  await tint(h, y, 'fg', LIT)
  await h.mouse.moveTo(70, 3)
  await tint(h, y, 'fg', LIT, false)
})

// Menus and lists by mouse: hovered rows take the selection tone; a click is selecting the row and its key (a slash
// command: tab, inserting it; a workspace row: enter, opening its chat).
test('a slash command and a workspace row highlight under the pointer and act on a click', async () => {
  const h = await fresh() // the other chat's ask line first: arriving between a point and its click, it moves the rows
  const at = (s: string, what: string) => {
    const y = s.split('\n').findIndex((l) => l.includes(what))
    return [s.split('\n')[y]!.indexOf(what) + 2, y] as const
  }
  await h.type('/i') // /import first: the agent's commands come after duckdock's own
  const [sx, sy] = at(await h.until('the slash menu', (s) => /\/init\s+Write/.test(s)), '/init')
  expect(await tinted(h, sy, 'bg', SEL)).toBe(false) // the first command is the picked one
  await h.mouse.moveTo(sx, sy)
  await tint(h, sy, 'bg', SEL)
  await h.mouse.click(sx, sy)
  await h.until('/init in the composer', (s) => /› \/init\s/.test(s) && !/\/init\s+Write/.test(s))

  const [wx, wy] = at(await h.frame(), 'Fix the login redirect loop')
  expect(await tinted(h, wy, 'bg', SEL)).toBe(false)
  await h.mouse.moveTo(wx, wy)
  await tint(h, wy, 'bg', SEL)
  await h.mouse.click(wx, wy)
  await h.until(
    'its chat open',
    (s) => /»\s+1\s+\S?\s*Fix the login redirect loop │/.test(s) && /│›\s+\S?\s*Fix the login redirect loop/.test(s),
  )
})

// A popup owns the mouse: a click on a row behind it neither selects that row nor presses the popup's enter
// (the new-chat form, its host choice focused, would send itself).
test('a click behind the new-chat form leaves the form and the selection alone', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Fix the login redirect loop'))
  await h.type('/new')
  await h.keys('Enter')
  const f = await h.until('the new-chat form', (s) => s.includes('─new chat─') && /│\s+host\s/.test(s))
  await h.mouse.click(
    65,
    f.split('\n').findIndex((l) => /│\s+host\s/.test(l)),
  )
  const s0 = await h.until('its host choice focused', (s) => /›\s+host\s/.test(s))
  const y = s0.split('\n').findIndex((l) => l.includes('Fix the login redirect loop'))
  await h.mouse.click(s0.split('\n')[y]!.indexOf('Fix') + 2, y)
  const s = await h.settled()
  expect(s).toContain('─new chat─') // not sent
  expect(s).not.toMatch(/│›\s+Fix the login redirect loop/) // not selected
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
})

// DD-88: after a reset, the rewound events' line shows them and hides them again, a click each; /expand too.
test("a reset chat: the rewound events' line shows them, then hides them again", async () => {
  const h = await fresh({ speed: 3 }) // the rewound event lands before the Write the turn plays next
  await h.until('the chat', (s) => s.includes('✻ Thought'))
  const k = h.store.state.selected!,
    es = h.store.state.events.get(k)!
  const at = es.at(-1)!.seq + 1
  es.push({ type: 'rewound', to: 1, session: es[0]!.session, seq: at, ts: es.at(-1)!.ts })
  h.store.changed()
  await send(h, '/expand') // it unfolds a clear, not the rewound events: the line alone shows them
  await h.until('expanded', (s) => s.includes('⎿  File created'))
  const toggle = async (line: RegExp) => {
    const rows = (await h.frame()).split('\n'),
      y = rows.findIndex((l) => line.test(l))
    await h.mouse.click(rows[y]!.search(line) + 1, y)
  }
  await h.until('folded', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes('✻ Thought'))
  await toggle(/▸ \d+ rewound events — show/)
  await h.until('shown', (s) => /▾ \d+ rewound events — hide/.test(s) && s.includes('✻ Thought'))
  await toggle(/▾ \d+ rewound events — hide/)
  await h.until('hidden again', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes('✻ Thought'))
})

// DD-177: a known ticket key in the chat is a link; a click on it opens the ticket's popup. SHA-256 stays text.
test('a click on a ticket key in a message opens its ticket popup', async () => {
  const h = await fresh()
  await send(h, 'see ENG-142 and SHA-256')
  // Where the key is now (the agent's reply moves the rows): a click there, again till its popup shows.
  const at = (s: string, word: string) => {
    const y = s.split('\n').findIndex((l) => l.includes('❯ see ENG-142'))
    return [s.split('\n')[y]!.indexOf(word) + 2, y] as const
  }
  const s = await h.until('the message', (s) => s.includes('❯ see ENG-142 and SHA-256'))
  expect(s).not.toContain('ENG-142 · In Progress')
  for (let i = 0; i < 20 && !(await h.frame()).includes('ENG-142 · In Progress'); i++) {
    const f = await h.until('the message', (s) => s.includes('❯ see ENG-142'))
    await h.mouse.click(...at(f, 'ENG-142'))
    await h.until('the ticket popup', (s) => s.includes('ENG-142 · In Progress'), 100).catch(() => {})
  }
  await h.until('the ticket popup', (s) => s.includes('ENG-142 · In Progress'))
})

test('a slow session.send shows the optimistic message with Sending… and clears it once hostd accepts', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const gate = Promise.withResolvers<void>()
  const client = createMockClient()
  const orig = client.call.bind(client)
  client.call = ((host, method, params) => {
    if (method === 'session.send') return gate.promise.then(() => orig(host, method, params))
    return orig(host, method, params)
  }) as typeof client.call
  const h = await fresh({ client })
  await h.keys('C-k')
  await h.type('Fix the login redirect loop')
  await h.until('idle chat', (s) => /│› .*Fix the login redirect loop/.test(s))
  await h.keys('Enter')
  await h.until('empty chat', (s) => s.includes('The duck is listening'))
  await h.keys('Enter')
  await h.until('composer', (s) => s.includes('message (enter to send)'))
  await send(h, 'slow message')
  await h.until('optimistic pending row', (s) => s.includes('❯ slow message') && s.includes('Sending…'))
  // A second submit while the first is in flight keeps the new draft in the composer without clobbering the first
  await send(h, 'queued draft')
  await h.until('new draft stays in composer', (s) => s.includes('queued draft') && s.includes('❯ slow message'))
  gate.resolve()
  await h.until('settled without Sending…', (s) => s.includes('❯ slow message') && !s.includes('Sending…'))
  expect(h.calls.filter(([, m]) => m === 'session.send').length).toBe(1)
})

test('a mid-turn send queues above the composer (not in the transcript) and /queue edits or deletes it', async () => {
  const h = await fresh({ speed: 1 }) // mid-turn: open chat is working
  await h.until('composer while working', (s) => s.includes('message (enter to send)'))
  await send(h, 'later fix')
  const queuedFrame = await h.until(
    'queued strip above composer',
    (s) => s.includes('◷ Queued (1) · sends after turn') && s.includes('1  later fix'),
  )
  expect(queuedFrame).not.toContain('❯ later fix')

  // /queue opens the popup; e returns text to the composer and removes from queue
  await send(h, '/queue')
  await h.until('queue popup open', (s) => s.includes('Queued (1)') && s.includes('e edit'))
  await h.keys('e')
  await h.until('returned to composer', (s) => !s.includes('◷ Queued (1)') && s.includes('later fix'))

  // Queue again and delete via /queue -> d
  await h.keys('Enter')
  await h.until('re-queued', (s) => s.includes('◷ Queued (1)') && s.includes('1  later fix'))
  await send(h, '/queue')
  await h.until('queue popup open again', (s) => s.includes('Queued (1)') && s.includes('d delete'))
  await h.keys('d')
  await h.until('deleted from queue', (s) => s.includes('No queued messages'))
  await h.keys('Escape')
  await h.until('queue strip gone', (s) => !s.includes('◷ Queued'))
})
