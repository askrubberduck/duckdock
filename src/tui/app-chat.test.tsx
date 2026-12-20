import { expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appHarness, fresh, home, onPr42, PREFS_DIR } from './app-harness.tsx'
import { C } from './views.tsx'

// The TUI's chat and workspace views in-process (app-harness.tsx): the transcript's rows, the chat commands, the
// ticket pin, drafts and the last-open chat; tabs, changes and the pointer in app-chat-{tabs,changes,pointer}. The demo's TUI opens on the chat "add request logging".
const send = async (h: Awaited<ReturnType<typeof appHarness>>, text: string) => (await h.type(text), h.keys('Enter'))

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

// The mock's branch is 2 behind its upstream; P pulls them in, level with it. Its chat works: the pull is refused as
// busy, a confirm asks, y pulls with force.
test('sync: a branch behind its upstream shows ↓N, P pulls it level after a busy confirm', async () => {
  const h = await onPr42('w')
  await h.until('the sync line', (s) => /sync: ↑0 ↓2 2 to pull · last fetch 5m/.test(s) && s.includes('→ origin/'))
  await h.keys('P')
  await h.until('the busy confirm', (s) => s.includes('pull anyway?')) // the question wraps
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('the branch level with its upstream', (s) => /sync: ↑0 ↓0 up to date/.test(s))
  expect(h.calls.filter(([, m]) => m === 'workspace.git')).toEqual([
    ['local', 'workspace.git', { id: expect.anything(), op: 'pull' }],
    ['local', 'workspace.git', expect.objectContaining({ op: 'pull', force: true })],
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
  await h.until('the chat in the palette', (s) => /›   demo › Fix the login redirect loop › Review the ses/.test(s))
  await h.keys('Enter')
  const s = await h.until('the kind line', (s) =>
    /⚙ builder ENG-166\s+● building\s+needs you: a question to you {2}\^a/.test(s),
  )
  expect(s).not.toContain('!○○○○') // no pin of its own
  await h.keys('C-a')
  await h.until('the answer field', (s) => s.includes('ENG-166: Should the export keep the v1 CSV columns'))
  await h.type('Drop legacy_id.')
  await h.keys('Enter')
  await h.until(
    'the line without needs-you',
    (s) => /⚙ builder ENG-166\s+● building/.test(s) && !s.includes('needs you: a question to you'),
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

// tui-restart.test.ts's drafts, on the mock: another client's draft (the app's) reaches the open composer through state.db; typing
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

// tui-restart.test.ts's last chat, on the mock: the chat remembered on quitting is gone (removed with its workspace e441 still there):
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

test('n, a new branch: the form sent empty makes the workspace alone; the message field has the slash menu and keeps lines', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab') // the workspaces panel's keys
  await h.until("the workspaces panel's keys", (s) => s.includes('n new workspace') && s.includes('I import chat'))
  await h.keys('n', 'Enter')
  await h.until('the new-chat form on a new branch', (s) => s.includes('› new chat') && s.includes('[New branch]'))
  await h.keys('Enter') // no message: the workspace alone
  await h.until(
    'the workspace without a chat',
    (s) => !s.includes('› new chat') && /›\s+· mallard\s+│/.test(s) && s.includes('0 chats'),
  )
  await h.keys('n', 'Enter')
  await h.until("the second workspace's form", (s) => s.includes('› new chat') && s.includes('[New branch]'))
  await h.keys('/', 'r')
  await h.until(
    'the slash menu in the message field',
    (s) => /│─+ 1\/\d+│/.test(s) && /│› \/review \[pr\]\s+Review the current changes/.test(s),
  )
  await h.keys('Escape', 'BSpace', 'BSpace') // esc closes the menu only
  expect(await h.frame()).toContain('› new chat')
  // ↑ goes up a line in the message (not to the field above).
  await h.keys('Space', 'Space', 'o', 'n', 'e', 'M-Enter', 't', 'w', 'o', 'Up', 'X')
  await h.until("the edit on the message's first line", (s) => /› prompt\s+  oXne\s+│[^\n]*\n[^\n]*│\s+two\s/.test(s))
  await h.keys('Enter')
  // Sent as typed: the leading spaces stay.
  const s = await h.until(
    'the chat started with both lines',
    (s) => !s.includes('› new chat') && /❯   oXne\s+│\n│.*││\s+two\s/.test(s),
  )
  expect(s).toMatch(/ 1 \S? ?oXne │/) // one chat, in the new workspace (teal)
  expect(s).toMatch(/· mallard\s+│/) // the first still has none (rows show no branch)
  expect(h.calls.filter(([, m]) => m === 'session.create')).toEqual([
    ['local', 'session.create', expect.objectContaining({ prompt: '  oXne\ntwo' })],
  ])
})

test('w: the PR header with its status and link', async () => {
  const h = await onPr42('w')
  await h.until(
    'the PR header',
    (s) => /PR: #42 Log every request Checks are running/.test(s) && s.includes('https://github.com/me/demo/pull/42'),
  )
})

// The system opener: a stand-in (clip.ts opener), never the real browser; it notes the URL it was given.
test("a link (a check's) asks how to open it; with the prefs' openGitLinks on my browser it opens at once", async () => {
  const { opener } = await import('./clip.ts') // after app-harness.tsx set the mock's dirs
  const stub = join(home, 'open'),
    opened = join(home, 'opened'),
    was = opener.argv
  writeFileSync(stub, `#!/bin/sh\necho "$1" >> "${opened}"\n`, { mode: 0o755 })
  const noted = () => existsSync(opened) && readFileSync(opened, 'utf8').endsWith('\n') // the shell makes the file before it writes
  opener.argv = (u) => [stub, String(u)]
  try {
    const url = 'https://github.com/me/demo/actions/runs/7042/job/8042' // the mock's test check: an Actions job
    let h = await onPr42('c')
    await h.until('the checks list', (s) => s.includes('Checks · #42'))
    await h.type('test')
    await h.until('its row', (s) => /│› … test /.test(s))
    await h.keys('Enter')
    await h.until('the ask', (s) => s.includes(`open ${url}`) && s.includes('b my browser  c copy link  esc cancel'))
    expect(existsSync(opened)).toBe(false)
    h.later(400) // a letter right after a choice opens is a typo, not the pick (CONFIRM_DELAY)
    await h.keys('b')
    await h.until('the link opened', noted)
    expect(readFileSync(opened, 'utf8')).toBe(`${url}\n`)
    await h.done()

    rmSync(opened)
    h = await onPr42('c')
    writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ openGitLinks: 'system' }))
    await h.until('the checks list', (s) => s.includes('Checks · #42'))
    await h.type('test')
    await h.until('its row', (s) => /│› … test /.test(s))
    await h.keys('Enter')
    await h.until('the link opened at once', noted)
    expect(readFileSync(opened, 'utf8')).toBe(`${url}\n`)
    expect(await h.frame()).not.toContain(`open ${url}`)
  } finally {
    opener.argv = was
  }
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
  await h.until('the composer shrunk to one row', (s) => /├─+┤\n(.*⑂.*\n)?(.*↓ to view.*\n)?.*│ › \S/.test(s)) // under the children and running lines
  await h.keys('Tab', 'n', 'Enter') // n's default place: a new branch
  await h.until('the new-chat form', (s) => s.includes('› new chat'))
  for (let i = 0; i < 12 && !/│› prompt/.test(await h.frame()); i++) await h.keys('Tab')
  await h.type('a')
  await h.keys('M-Enter')
  await h.type(long)
  await h.until("the form's message grown to its wrapped rows", (s) =>
    /› prompt\s+a\s+│.*\n.*│\s+w{20,}\s*│.*\n.*│\s+w{20,}\s*│.*\n.*│enter start/.test(s),
  )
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
  const { createMockClient } = await import('../client/mock.ts')
  const client = createMockClient(() => ({ steer: false })) // a send mid-turn waits in the queue
  const h = await fresh({ speed: 1, client }) // mid-turn: open chat is working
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
  await h.until('its confirm', (s) => s.includes('Remove the message from the queue?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('deleted from queue', (s) => s.includes('No queued messages'))
  await h.keys('Escape')
  await h.until('queue strip gone', (s) => !s.includes('◷ Queued'))
})

// The queue moved on while /queue was open: its cursor kept its line, so d removed the message after the one picked.
test('/queue: a message gone from the queue takes no other one with the next key', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const client = createMockClient(() => ({ steer: false }))
  const h = await fresh({ speed: 0.2, client }) // the turn outlasts the test: its end would deliver a message
  await h.until('composer while working', (s) => s.includes('message (enter to send)'))
  await send(h, 'first fix')
  await h.until('one queued', (s) => s.includes('◷ Queued (1)'))
  await h.idle() // one send at a time
  await send(h, 'second fix')
  await h.until('both queued', (s) => s.includes('◷ Queued (2)'))
  await h.idle() // the second counts from its send on
  await send(h, '/queue')
  await h.until('the popup', (s) => s.includes('d delete'))
  const s = client
    .hosts()
    .flatMap((x) => x.sessions)
    .find((x) => x.queue?.length === 2)!
  await client.call('local', 'session.queue', { session: s.id, id: s.queue![0]!.id, action: 'delete' })
  await h.until('the first gone', (s) => !s.includes('first fix'))
  await h.keys('d')
  expect(await h.settled()).not.toContain('Remove the message from the queue?')
})

// /pull's y did nothing: it checked the panel's focus, which a typed command does not have. A command that cannot act
// cleared the draft without a word.
test('/pull on a busy workspace pulls on y; a command refused here says so and stays typed', async () => {
  const h = await fresh()
  await h.until('the composer', (s) => s.includes('message (enter to send)'))
  await send(h, '/pull')
  await h.until('the busy confirm', (s) => s.includes('pull anyway?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.idle()
  expect(h.calls.filter(([, m]) => m === 'workspace.git').at(-1)![2]).toMatchObject({ op: 'pull', force: true })
  await send(h, '/parent') // a chat that is nobody's subchat
  await h.until('the reason', (s) => s.includes('/parent does nothing here now') && /› \/parent/.test(s))
})

// /btw asks an aside (Session.aside): its card shows over the composer with the mock's reply, and the chat's
// transcript gets no message; a bare /btw gives the card's keys, and d removes it after a y.
test('/btw shows a side question as a card out of the chat; d dismisses it', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('C-k')
  await h.type('Long refactor')
  await h.until('the chat in the palette', (s) => s.includes('Long refactor, many turns'))
  await h.keys('Enter')
  await h.until('its composer', (s) => s.includes('message (enter to send)'))
  await h.type('/btw what builds this repo? ')
  await h.paste('a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl') // the side question got its tag, [Pasted text #1]
  await h.keys('Enter')
  const s = await h.until('the card', (s) => s.includes('⑂ Side question') && s.includes('┃ what builds this repo?'))
  expect(h.calls.find(([, m]) => m === 'session.fork')![2]).toMatchObject({ ask: expect.stringContaining('k\nl') })
  expect(s).not.toMatch(/› what builds this repo\?/) // not a message of the chat
  await send(h, '/btw')
  await h.until('its keys', (s) => s.includes('f follow up · r return · k keep · d dismiss'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('d')
  await h.until('its confirm', (s) => s.includes('Dismiss the side question?'))
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('no card', (s) => !s.includes('⑂ Side question'))
})

// The composer's @ completion (client/complete.ts) in the slash menu's look: `@ma` lists the project's other chat by
// its handle, Enter puts `@mallard ` in the text as plain text, in a ticket link's colour.
test('@ in the composer: the chats of the project, enter inserts the tag and a space', async () => {
  const h = await fresh()
  await h.keys('C-k')
  await h.type('Fix the login redirect loop')
  await h.until('the chat in the palette', (s) => /│› .*Fix the login redirect loop/.test(s))
  await h.keys('Enter')
  await h.until('the chat', (s) => s.includes('The duck is listening'))
  await h.keys('Enter')
  await h.until('its composer', (s) => s.includes('message (enter to send)'))
  await h.type('ask @ma')
  await h.until('the candidate', (s) => /› @mallard\s+\S/.test(s))
  await h.keys('Enter')
  await h.until('the tag in the text', (s) => s.includes('ask @mallard') && !s.includes('› @mallard'))
  const link = [1, 3, 5].map((i) => parseInt(C.link.slice(i, i + 2), 16)).join()
  const marked = async () =>
    (await h.spans()).lines.some((l) =>
      l.spans.some((c) => c.text.trim() === '@mallard' && c.fg.toInts().slice(0, 3).join() === link),
    )
  for (const end = performance.now() + 2000; performance.now() < end && !(await marked()); await Bun.sleep(10));
  expect(await marked()).toBe(true)
})
