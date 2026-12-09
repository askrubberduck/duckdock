import { expect, test } from 'bun:test'

import { appHarness, fresh, toApproval } from './app-harness.tsx'

// The TUI's prompts in-process (app-harness.tsx): approvals, the agent's questions, plans, a line builder's asks.
// The demo's server-1 chat "clean build dir" asks to run rm -rf build; the TUI opens on another chat.
const approvals = (h: Awaited<ReturnType<typeof appHarness>>) => h.calls.filter(([, m]) => m === 'session.approve')

// ^k enter (as the ask line says) opens the chat waiting for approval, not shell mode; its keys show once.
test('a on the approval offers its two Always, the scope named; 1 grants it', async () => {
  const h = await toApproval()
  const prompt = await h.frame()
  expect(prompt).not.toContain('! shell')
  expect(prompt).toContain('│ ! Run this command?') // the transcript's block (views.tsx Approval), without keys
  expect(prompt.split('always').length - 1).toBe(1) // the prompt alone: no ask line, no footer keys
  await h.keys('a')
  await h.until(
    'the choice',
    (s) =>
      s.includes('1 until this agent session ends: Bash commands starting with rm -rf')
      && s.includes('2 a rule for this host…')
      && s.includes('1 2 choose'),
  )
  expect(approvals(h)).toEqual([]) // asked, not answered
  h.later(400) // CONFIRM_DELAY
  await h.keys('1')
  await h.until('the turn on', (s) => s.includes('Build dir removed and rebuilt.'))
  expect(approvals(h)).toEqual([['server-1', 'session.approve', expect.objectContaining({ decision: 'always' })]])
})

// Kitty's keyboard protocol (alternate keys on) sends alt+shift+1 as codepoint 1 with ! as its shifted key: M-!,
// never M-1 (chat tab 1): the approval waiting elsewhere, and with none waiting shell mode.
test("kitty's M-! answers the approval waiting elsewhere, then is shell mode; never chat tab 1", async () => {
  const h = await fresh()
  await h.burst('\x1b[49:33;4u')
  await h.until('the approval on the notice line', (s) => s.includes('enter open chat') && s.includes('esc back'))
  h.later(450) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('answered, none waiting', (s) => !s.includes('enter open chat') && !s.includes('M-! answers it'))
  expect(approvals(h)).toEqual([['server-1', 'session.approve', expect.objectContaining({ decision: 'allow' })]])
  await h.burst('\x1b[49:33;4u') // none waiting, the composer empty: shell mode
  await h.until('shell mode', (s) => s.includes('command (enter to run)'))
})

// N1: the oldest approval waiting anywhere, answered on the notice line; its chat never opens.
test('! answers the approval on the notice line without opening its chat, then gives the focus back', async () => {
  const h = await fresh()
  await h.keys('Tab', 'M-!') // from the workspaces list
  const s = await h.until(
    'the approval on the notice line',
    (s) =>
      s.includes(' ! clean build dir · Claude Code wants to run: rm -rf build')
      && s.includes('y allow  n deny  s deny and stop  a always…  N never (this session)'),
  )
  expect(s).toMatch(/ 1 \S? ?add request logging │/) // the chat on screen stays
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until(
    'answered, the list focused again',
    (s) =>
      !s.includes('clean build dir · Claude')
      && !s.includes('answers it')
      && s.includes('» workspaces')
      && / 1 \S? ?add request logging │/.test(s),
  )
  await h.keys('C-k')
  await h.type('clean build dir')
  await h.keys('Enter')
  await h.until('allowed in its chat', (s) => approvals(h).length === 1 && !s.includes('1 yes'))
  expect(approvals(h)).toEqual([['server-1', 'session.approve', expect.objectContaining({ decision: 'allow' })]])
})

test('M-! from the composer: esc leaves it waiting; enter opens the chat at its prompt', async () => {
  const h = await fresh()
  await h.keys('M-!')
  await h.until('the approval on the notice line', (s) => s.includes(' ! clean build dir · '))
  await h.keys('Escape')
  await h.until(
    'still waiting',
    (s) => s.includes('rm -rf build — M-! answers it') && s.includes('› message (enter to send)'),
  )
  await h.keys('M-!', 'Enter')
  await h.until("the chat's prompt", (s) => / 1 ! clean build dir │/.test(s) && s.includes('1 yes'))
  expect(approvals(h)).toEqual([])
})

// The demo's "ask …" message: three questions (one choice, several, one with a typed answer), one at a time.
async function ask() {
  const h = await fresh()
  await h.type('ask away')
  await h.keys('Enter')
  await h.until(
    'the first question',
    (s) =>
      s.includes(' Target  Which build to clean?   ● ○ ○')
      && s.includes('› 1  debug ')
      && s.includes('2 release  the shipped one'),
  )
  h.later(400) // CONFIRM_DELAY
  return h
}

test("a digit picks, space toggles, ↑↓ enter opens Other… for the composer's text; the last answer sends them all", async () => {
  const h = await ask()
  await h.keys('2')
  await h.until('the second question', (s) => s.includes('What runs after?   ✓ ● ○') && s.includes('☐ test'))
  h.later(400)
  await h.keys('1', 'Space', 'Down', 'Space', '1', 'Enter') // digits toggle as space does: lint on, off, test, lint again
  await h.until(
    'the third question',
    (s) => s.includes('Output dir?   ✓ ✓ ●') && s.includes('3 Other…') && s.includes('type your own answer'),
  )
  h.later(400)
  await h.keys('Up', 'Enter')
  await h.until('the composer for the answer', (s) => s.includes('enter answer  esc back to the options'))
  await h.type('secret-ish')
  await h.keys('Escape') // back to the options: what was typed is gone, not left as the chat's draft
  await h.until('the options again', (s) => s.includes('Other…') && !s.includes('secret-ish'))
  h.later(400)
  await h.keys('Enter')
  await h.until(
    'an empty composer for the answer',
    (s) => s.includes('enter answer  esc back to the options') && !s.includes('secret-ish'),
  )
  await h.type('ot')
  await h.keys('Left', 'Left', 'Right') // the field's cursor, not the chat tabs
  await h.type('u')
  await h.keys('Enter')
  const s = await h.until(
    'the answers',
    (s) =>
      s.includes('✓ answered')
      && s.includes('⎿  release')
      && s.includes('⎿  lint, test')
      && s.includes('⎿  out')
      && s.includes('Going with release; lint, test; out.'),
  )
  expect(s).not.toContain('❯ out') // not sent as a message
  await h.until('the composer back, empty', (s) => s.includes('› message (enter to send)'))
})

test('esc declines the questions (it does not interrupt)', async () => {
  const h = await ask()
  await h.keys('Escape')
  const s = await h.until('declined', (s) => s.includes('✕ declined') && s.includes("OK, I won't ask."))
  expect(s).not.toContain('interrupted by user')
})

// The demo's "plan …" message: claude's plan (ExitPlanMode), asked for approval.
test('a plan is its markdown, not JSON; 2 denies it, 3 then c opens the new-chat form with it: esc leaves it waiting, enter hands it off', async () => {
  const h = await fresh()
  await h.type('plan logging')
  await h.keys('Enter')
  const s = await h.until(
    'the plan prompt',
    (s) =>
      s.includes('1 Approve')
      && s.includes('3 Hand off')
      && s.includes('1. Wrap fetch in src/app.ts')
      && s.includes('Plan · 1 step'),
  ) // the plan drawn too, a block of its own
  expect(s).not.toContain('**Wrap**')
  expect(s).not.toContain('"plan"')
  h.later(400) // CONFIRM_DELAY
  await h.keys('2')
  await h.until(
    'denied: the block folds to its head',
    (s) => s.includes('▸ Plan · 1 step · denied') && !s.includes('1. Wrap fetch') && !s.includes('⎿  denied'),
  )
  await h.until('the turn over', (s) => s.includes('OK, leaving the build dir alone.'))
  // the denied plan handed off all the same: /handoff picks it, c opens the form with it; nothing starts
  await h.type('/handoff')
  await h.keys('Enter')
  await h.until('the plan picker', (s) => s.includes('Hand off the plan') && s.includes('◇ Plan · plan logging'))
  await h.keys('Enter')
  await h.until('chat, workspace or host', (s) => s.includes('c New chat  w New workspace'))
  h.later(400)
  await h.keys('c')
  await h.until('the form', (s) => s.includes('plan from chat') && s.includes('Comment on the plan'))
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
  await h.keys('Escape')
  await h.until('the chat again', (s) => !s.includes('Comment on the plan'))
  await h.type('plan again')
  await h.keys('Enter')
  await h.until('the plan prompt again', (s) => s.includes('3 Hand off'))
  h.later(400)
  await h.keys('3')
  await h.until('chat, workspace or host', (s) => s.includes('c New chat  w New workspace'))
  h.later(400)
  await h.keys('c')
  const form = await h.until('the form', (s) => s.includes('plan from chat') && s.includes('Comment on the plan'))
  expect(form).not.toMatch(/ plan +‹/) // no plan mode here
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
  await h.keys('Escape')
  await h.until('the plan still waits', (s) => s.includes('3 Hand off') && !s.includes('Comment on the plan'))
  h.later(400)
  await h.keys('3')
  await h.until('the choice again', (s) => s.includes('c New chat  w New workspace'))
  h.later(400)
  await h.keys('w')
  await h.until('the form in a new workspace', (s) => s.includes('Comment on the plan'))
  await h.type('use sqlite')
  await h.keys('Enter')
  // the new chat starts with the plan's mirror, folded, not a "Continued from" row
  const n = await h.until('the new chat implementing it', (s) => s.includes('plan from chat «'))
  expect(n).not.toContain('Continued from')
  expect(n).toContain('❯ use sqlite')
  const made = h.calls.filter(([, m]) => /workspace\.create|session\.create|approve/.test(m)).slice(1)
  expect(made.map(([, m]) => m)).toEqual(['workspace.create', 'session.create', 'session.approve'])
  expect(made[1]![2]).toMatchObject({ plan: false, prompt: 'use sqlite', handed: { plan: expect.any(String) } })
})

test('the TUI confirms a completed Codex plan and starts a new turn', async () => {
  const { createMockClient } = await import('../client/mock.ts')
  const client = createMockClient()
  const { asSessionId } = await import('../ids.ts')
  const session = asSessionId('b004')
  const chat = await client.call('local', 'session.configure', { session, plan: true })
  const h = await appHarness({ client, last: { host: 'local', ws: chat.workspace.id, chat: session } })
  await h.until('the Codex chat', (s) => s.includes('explain build'))
  await h.type('plan logging')
  await h.keys('Enter')
  await h.until('plan approval', (s) => s.includes('1 Approve') && s.includes('Plan · 1 step'))
  h.later(400)
  await h.keys('1')
  await h.until('the approved plan', (s) => s.includes('Plan · 1 step · approved'))
  expect(approvals(h)).toEqual([['local', 'session.approve', expect.objectContaining({ decision: 'allow' })]])
})

// The demo's "line …" message: the chat asks the human as a factory line's builder does (factory_ask, DD-54).
test("a line builder's question to the human: its card in the chat, the waiting mark, answered from the prompt", async () => {
  const h = await fresh()
  await h.type('line ask')
  await h.keys('Enter')
  const s = await h.until(
    'the card',
    (s) =>
      s.includes('? asks you')
      && s.includes('Keep the v1 CSV columns?')
      && s.includes('untrusted text')
      && s.includes("your answer to the line's question")
      && s.includes('echo: line ask'),
  )
  expect(s).not.toContain('factory_ask (MCP)')
  expect(s).toMatch(/ \? add request logging │/) // its tab: the waiting mark, a question
  await h.type('Keep them.')
  await h.keys('Enter')
  const done = await h.until('the answer on the card', (s) => s.includes('? asked you') && s.includes('⎿  Keep them.'))
  expect(done).not.toContain('❯ duckdock factory')
  expect(done).not.toMatch(/ \? add request logging │/)
})

test('a refused second ask: a failed row; the open question keeps the prompt (? mark) and gets the answer', async () => {
  const h = await fresh()
  await h.type('line twice')
  await h.keys('Enter')
  const s = await h.until(
    'the card and the refused row',
    (s) => s.includes('? asks you') && s.includes('factory_ask (MCP)') && s.includes('echo: line twice'),
  )
  expect(s.split('? asks you').length - 1).toBe(1)
  expect(s).not.toContain('Or drop them?\n') // no card of its own
  expect(s).toContain("? your answer to the line's question")
  await h.type('Keep them.')
  await h.keys('Enter')
  await h.until('the answer on the open card', (s) => s.includes('? asked you') && s.includes('⎿  Keep them.'))
})

test("a line question's options: listed numbered; a bare number answers with that option's label", async () => {
  const h = await fresh()
  await h.type('line pick')
  await h.keys('Enter')
  // The composer's prompt answers the question only once it shows the row's ask (its placeholder): the transcript's
  // options come with the events, the row a frame or more later under load, and an enter before it sends the digit as
  // a message, which starts a turn.
  await h.until(
    'the options and the answer prompt',
    (s) =>
      s.includes('1. Keep them — v1 readers go on')
      && s.includes('2. Drop legacy_id')
      && s.includes("your answer to the line's question"),
  )
  await h.type('2')
  await h.until('the digit in the composer', (s) => !s.includes("your answer to the line's question"))
  await h.keys('Enter')
  await h.until("option 2's label as the answer", (s) => s.includes('? asked you') && s.includes('⎿  Drop legacy_id'))
})

// Only a deliberate key answers: neither a bare or held enter nor a paste. The answer's call would be made at once.
const unanswered = async (h: Awaited<ReturnType<typeof appHarness>>) => {
  const s = await h.settled()
  expect(s).toContain('1 yes')
  expect(s).not.toMatch(/⎿  (always allowed|allowed|denied)/)
  expect(approvals(h)).toEqual([])
}

test("the approval is a prompt in the composer's place: ↑↓ enter answer, then the composer is back", async () => {
  const h = await toApproval()
  const s = await h.frame()
  expect(s).toMatch(/1 yes\s+2 no\s+3 no, and stop\s+4 always…\s+5 never \(this session\)/)
  expect(s).not.toContain('type a message')
  await h.keys('Down', 'Enter') // 2: no
  await h.until('denied', (s) => s.includes('⎿  denied') && s.includes('OK, leaving the build dir alone.'))
  await h.until('the composer back', (s) => s.includes('› message (enter to send)') && !s.includes('1 yes'))
  expect(approvals(h)).toEqual([['server-1', 'session.approve', expect.objectContaining({ decision: 'deny' })]])
})

test("a on the notice line asks which Always, as the chat's prompt; 1 grants the named scope", async () => {
  const h = await fresh()
  await h.keys('Tab', 'M-!')
  await h.until('the approval on the notice line', (s) =>
    s.includes(' ! clean build dir · Claude Code wants to run: rm -rf build'),
  )
  h.later(400)
  await h.keys('a')
  await h.until('the choice', (s) => s.includes('2 a rule for this host…'))
  expect(approvals(h)).toEqual([])
  h.later(400)
  await h.keys('1')
  await h.until('always allowed', () => approvals(h).length === 1)
  expect(approvals(h)).toEqual([['server-1', 'session.approve', expect.objectContaining({ decision: 'always' })]])
})

test('s denies and stops the turn', async () => {
  const h = await toApproval()
  await h.type('s')
  await h.until('stopped', () => approvals(h).length === 1)
  expect(approvals(h)).toEqual([
    ['server-1', 'session.approve', expect.objectContaining({ decision: 'deny', stop: true })],
  ])
  await h.until('its row says so', (s) => s.includes('denied, turn stopped'))
})

test('N answers never, where always names its scope', async () => {
  const h = await toApproval()
  await h.type('N')
  await h.until(
    'never',
    (s) => s.includes('⎿  never allowed this session') && s.includes('OK, leaving the build dir alone.'),
  )
})

test('↓ enter in one burst answers the highlighted no', async () => {
  const h = await toApproval()
  await h.burst('\x1b[B\r')
  const s = await h.until('denied', (s) => s.includes('⎿  denied'))
  expect(s).not.toContain('⎿  allowed')
})

test('↓ then enter answers the highlighted one: always… asks which, 1 the named scope', async () => {
  const h = await toApproval()
  await h.keys('Down', 'Down', 'Down', 'Enter')
  await h.until("always' choice", (s) => s.includes('2 a rule for this host…'))
  h.later(400)
  await h.keys('1')
  await h.until('always allowed', () => approvals(h).length === 1)
  expect(approvals(h)).toEqual([
    [expect.anything(), 'session.approve', expect.objectContaining({ decision: 'always' })],
  ])
})

// Stray input on the approval prompt answers nothing: each case on a fresh prompt, the prompt still waiting after it.
test('stray input answers nothing: a bare enter, a paste, a held key, slow typing, a finder burst with y, tab tab y', async () => {
  type H = Awaited<ReturnType<typeof appHarness>>
  const cases: [string, (h: H) => Promise<unknown>, boolean?][] = [
    ['a bare enter', (h) => h.keys('Enter')],
    [
      'a paste, then enter, and no draft',
      async (h) => {
        await h.paste('hello world')
        await h.burst('\r')
        await unanswered(h)
        await h.keys('Tab') // the composer under the workspaces panel: the paste is not in it
        expect(await h.until('the composer', (s) => s.includes('› type a message'))).not.toContain('hello world')
      },
      true,
    ],
    [
      "a held key (kitty's repeat flag), enter or y",
      async (h) => {
        await h.burst('\x1b[13;1:2u')
        h.later(600)
        await h.burst('\x1b[121;1:2u')
      },
    ],
    [
      "another chat opened from the finder in the same burst as y: neither it nor the prompt's chat",
      async (h) => {
        await h.keys('C-k')
        await h.until('the palette', (s) => s.includes('chats · workspaces · actions'))
        await h.type('add req')
        h.later(300)
        await h.burst('\ry')
        await h.until('the other chat open', (s) => / 1 \S? ?add request logging │/.test(s))
        h.later(1000)
        expect(await h.settled()).toContain('clean build dir: Claude Code wants to run: rm -rf build — M-! answers it') // still waiting
        expect(approvals(h)).toEqual([])
      },
      true,
    ],
    [
      'tab tab y in one burst: it leaves the prompt',
      async (h) => {
        await h.burst('\t\ty')
        // Still waiting: its prompt (the y typed into the composer brings it back) or, from a list, the ask line.
        expect(await h.settled()).toMatch(/1 yes|clean build dir: Claude Code wants to run: rm -rf build/)
        expect(approvals(h)).toEqual([])
      },
      true,
    ],
  ]
  for (const [what, act, checked] of cases) {
    const h = await toApproval()
    try {
      await act(h)
      if (!checked) await unanswered(h)
    } catch (e) {
      throw new Error(`${what}: ${(e as Error).message}`)
    } finally {
      await h.done()
    }
  }
  // slow typing from the moment the prompt shows (its a included): each key under CONFIRM_DELAY after the one before
  const h = await fresh()
  await h.keys('C-k', 'Enter')
  await h.until('the approval prompt', (s) => s.includes('1 yes'))
  for (const c of 'data') (h.later(250), await h.type(c))
  await unanswered(h)
}, 60_000) // six prompts mounted in turn: room for a loaded machine

// A held y (a terminal without repeat flags sends plain keys) keeps restarting the wait, so it never answers.
test('! ignores a held y on the notice line; a lone y after the pause answers', async () => {
  const h = await fresh()
  await h.keys('Tab', 'M-!')
  await h.until('the approval on the notice line', (s) =>
    s.includes(' ! clean build dir · Claude Code wants to run: rm -rf build'),
  )
  for (let i = 0; i < 20; i++) (h.later(50), await h.keys('y')) // ~1 s of y, back to back
  expect(await h.frame()).toContain(' ! clean build dir · Claude Code wants to run: rm -rf build')
  expect(approvals(h)).toEqual([])
  h.later(400)
  await h.keys('y')
  await h.until('answered', (s) => !s.includes('clean build dir · Claude') && !s.includes('answers it'))
})

test("duckdock's own commands in the / menu run from the composer", async () => {
  const h = await fresh()
  await h.type('/mo')
  await h.until('/model in the menu', (s) => /\/model\s+model/.test(s))
  await h.keys('BSpace', 'BSpace')
  await h.type('usage')
  await h.keys('Enter')
  await h.until('the usage popup', (s) => s.includes('usage · Claude Code · local'))
  await h.keys('Escape')
  expect(await h.until('the composer empty again', (s) => s.includes('› message (enter to send)'))).not.toContain(
    '❯ /usage',
  ) // not sent
})

test("/checks lists the open chat's workspace PR checks", async () => {
  const h = await fresh()
  await h.type('/checks')
  await h.keys('Enter')
  await h.until('the checks list', (s) => s.includes('Checks · #42'))
})

test('/fork, /fork-ws, /reset are in the / menu; on a working chat /fork picks, /reset refuses with the busy hint', async () => {
  const h = await fresh({ speed: 1 }) // mid-turn: at 10x the open chat's turn ends about 1.6 s in
  await h.type('/fork')
  await h.until(
    'the fork commands',
    (s) => /\/fork\s+a new chat in this workspace: a copy up to a turn or a plan/.test(s) && s.includes('/fork-ws'),
  )
  await h.keys('Enter')
  await h.until('the fork picker', (s) => s.includes('New chat from here'))
  await h.keys('Escape')
  await h.type('/reset')
  await h.keys('Enter')
  expect(await h.until('the busy hint', (s) => s.includes('✕ finish or interrupt the turn first'))).not.toContain(
    'Rewind chat to here',
  ) // no picker
})

test('? on an empty draft opens the keys: a 2-line header, no key that does nothing on the row', async () => {
  const h = await fresh()
  await h.keys('?')
  let s = await h.until('the keys of the chat', (s) => s.includes('keys · chat view'))
  expect(s).not.toContain('› ?')
  await h.keys('Escape', 'Tab', '?') // the workspaces panel, on a workspace not archived, its host connected
  s = await h.until('the keys of the workspaces', (s) => s.includes('keys · workspaces'))
  expect(s).toMatch(/│[› ] n {7}new workspace/)
  expect(s).not.toMatch(/│[› ] r {7}restore/)
  expect(s).toMatch(/│[› ] R {7}restart hostd/) // any connected host: a forced reinstall (#88)
  const ls = s.split('\n'),
    title = ls.findIndex((l) => l.includes('keys · workspaces'))
  const first = ls.findIndex((l, i) => i > title + 1 && /│[› ] \S+ {2,}\S/.test(l)) // the first key; above it the filter, the versions and the header
  expect(s).toMatch(/duckdock \S+\+\S+/) // full build ids
  expect(s).toMatch(/hostd \S+\+\S+\s+local/)
  expect(first - title - 2).toBeLessThanOrEqual(4)
  await h.keys('Escape', 'Enter') // the composer (enter opens the row); a draft: ? types
  await h.type('why?')
  await h.until('the ? typed', (s) => s.includes('› why?'))
})

// A chat that only owes a reply (a line's ask: Session.owes): the open one keeps M-! as shell mode (an owed reply
// can wait for days); from another chat the line names it and M-! opens it, but ! stays shell mode.
test('M-! opens another chat that owes a reply; ! never does', async () => {
  const h = await fresh()
  await h.burst('\x1b[49:33;4u')
  await h.until('the approval on the notice line', (s) => s.includes('enter open chat'))
  h.later(450) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('answered, none waiting', (s) => !s.includes('enter open chat') && !s.includes('M-! answers it'))
  await h.type('line ask')
  await h.keys('Enter')
  await h.until('its card', (s) => s.includes('Keep the v1 CSV columns?') && s.includes('echo: line ask'))
  expect(await h.settled()).not.toContain('waiting for you — M-!') // no other chat waits, or M-! would open it
  await h.burst('\x1b[49:33;4u') // the open chat is the only one that owes a reply: shell mode
  await h.until('shell mode', (s) => s.includes('command (enter to run)'))
  const rows = (await h.frame()).split('\n'),
    y = rows.findIndex((l) => l.includes('Fix the login redirect loop'))
  await h.mouse.click(rows[y]!.indexOf('Fix the login'), y) // another chat
  // The mock sets the builder chats' owes on its first factory.* call: name the next chat only once they owe.
  const owes = (id: string) => h.store.rows().some((r) => r.session.id === id && r.session.owes)
  await h.until('the builder chats owing a reply', () => owes('f00e') && owes('f00f'))
  const line = await h.settled()
  expect(line).toMatch(/! [^:\n]+: waiting for you — M-! answers it/)
  const name = /! ([^:\n]+): waiting for you — M-! answers it/.exec(line)![1]!
  const open = h.store.state.selected
  expect(await h.settled()).not.toContain('command (enter to run)')
  await h.keys('!') // another chat waits, still shell mode, in the chat that is open
  await h.until('shell mode again', (s) => s.includes('command (enter to run)'))
  expect(h.store.state.selected).toBe(open)
  await h.burst('\x1b[49:33;4u')
  await h.until('its chat open', () => h.store.sessionOf(h.store.state.selected!)?.title === name)
})
