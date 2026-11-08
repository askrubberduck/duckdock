import { expect, test } from 'bun:test'

import { appHarness, fresh, onPr42 } from './app-harness.tsx'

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
    (s) => /! sleep 30\s{20,}\S \d+s/.test(s) && /⎿  tick \d+.*\n.*  tick \d+/.test(s),
  )
  expect(s).not.toContain('running')
  await h.keys('Escape')
  await h.until('its end', (s) => /! sleep 30\s+✕ killed · \d/.test(s) && !/tick \d/.test(s))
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
      s.includes('⎿  delivered')
      && s.includes('✉ from chat clean build dir · app · delivered')
      && !s.includes('waiting for you'),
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
    (s) => s.includes('REJECT') && s.includes('src/app.ts:3') && s.includes('review ✗ r1'),
  )
  expect(s).toContain('✗ c1 the task in the prompt is done')
  expect(s).toContain('src/log.ts:1 console.log left in · r1f2')
  expect(s).toMatch(/│ 2 +↳ review r1 │/) // the reviewer's tab, after the chat it checks
  expect(s).toContain('◆ Checked by: review r1')
  await send(h, '/findings')
  await h.until('the findings popup', (s) => s.includes('Review findings') && s.includes('r1f1'))
  await h.keys('Escape')
  await send(h, '/dismiss r1f2 debug build only')
  await h.until('dismissed', (s) => s.includes('dismissed: debug build only'))
  await send(h, '/review')
  await h.until('round 2', (s) => s.includes('fixed by 9a0e3b1') && s.includes('r2 4f1c2a2'))
})

// A ticket's chat (mock: f00e builds ENG-166, which asks the human): the pin as an inverted line with its needs-you;
// ^a opens the answer, and once answered the pin no longer asks.
test('the ticket pin in a chat; ^a answers its needs-you', async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('Review the session cookie flags')
  await h.until('the chat in the palette', (s) => /›   demo › Fix the login redirect loop › Review the session/.test(s))
  await h.keys('Enter')
  await h.until('the pin', (s) => /ENG-166 fix it\s+●◉○○○○○○\s+needs you: a question to you {2}\^a/.test(s))
  await h.keys('C-a')
  await h.until('the answer field', (s) => s.includes('ENG-166: Should the export keep the v1 CSV columns'))
  await h.type('Drop legacy_id.')
  await h.keys('Enter')
  await h.until(
    'the pin without needs-you',
    (s) => /ENG-166 fix it\s+●◉○○○○○○/.test(s) && !s.includes('needs you: a question to you'),
  )
})

// ^a on a dispute (mock: f00f builds ENG-167) opens /factory's dispute block; its contents are tui-factory.test.ts's.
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
    (s) => s.includes('│ ⚖ The builder disputes c2') && s.includes('k Keep · d Drop the criterion'),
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
