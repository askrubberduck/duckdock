import { expect, test } from 'bun:test'

import { appHarness, fresh, toApproval } from './app-harness.tsx'

// The TUI's prompts in-process (app-harness.tsx): approvals, the agent's questions, plans, a line builder's asks.
// The demo's server-1 chat "clean build dir" asks to run rm -rf build; the TUI opens on another chat.
const approvals = (h: Awaited<ReturnType<typeof appHarness>>) => h.calls.filter(([, m]) => m === 'session.approve')

test('a on the approval confirms always with its scope named, as the app; y grants it', async () => {
  const h = await toApproval()
  await h.keys('a')
  await h.until(
    'the confirm',
    (s) => s.includes('Always allow Bash commands starting with rm -rf?') && s.includes('covers run without asking.'),
  )
  expect(await h.frame()).not.toContain('⎿  always allowed')
  expect(approvals(h)).toEqual([]) // asked, not answered
  h.later(400) // CONFIRM_DELAY
  await h.keys('y')
  await h.until('always allowed', (s) => s.includes('⎿  always allowed'))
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
  await h.keys('Tab', '!') // from the workspaces list
  const s = await h.until(
    'the approval on the notice line',
    (s) =>
      s.includes(' ! clean build dir · Claude wants to run: rm -rf build')
      && s.includes(
        'y allow  a always: Bash commands starting with rm -rf  n deny  N never (this session)  enter open chat  esc back',
      ),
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
  await h.until('allowed in its chat', (s) => s.includes('⎿  allowed') && !s.includes('1 yes'))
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
test('a plan is its markdown, not JSON; 2 denies it, 3 then c hands it to a new chat', async () => {
  const h = await fresh()
  await h.type('plan logging')
  await h.keys('Enter')
  const s = await h.until(
    'the plan prompt',
    (s) =>
      s.includes('1 Approve')
      && s.includes('3 Hand off')
      && s.includes('1. Wrap fetch in src/app.ts')
      && s.includes('◇ Plan · 1 step'),
  ) // the plan drawn too, a block of its own
  expect(s).not.toContain('**Wrap**')
  expect(s).not.toContain('"plan"')
  h.later(400) // CONFIRM_DELAY
  await h.keys('2')
  await h.until(
    'denied: the block folds to its head',
    (s) => s.includes('◇ Plan denied ▸') && !s.includes('1. Wrap fetch') && !s.includes('⎿  denied'),
  )
  await h.until('the turn over', (s) => s.includes('OK, leaving the build dir alone.'))
  await h.type('plan again')
  await h.keys('Enter')
  await h.until('the plan prompt again', (s) => s.includes('3 Hand off'))
  h.later(400)
  await h.keys('3')
  await h.until('chat or workspace', (s) => s.includes('Hand the plan off to a new chat (c) or a new workspace (w)?'))
  h.later(400)
  await h.keys('c')
  await h.until('the new chat implementing it', (s) => s.includes('Implement this plan:'))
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
  expect(s).toMatch(/ ! add request logging │/) // its tab: the waiting mark
  await h.type('Keep them.')
  await h.keys('Enter')
  const done = await h.until('the answer on the card', (s) => s.includes('? asked you') && s.includes('⎿  Keep them.'))
  expect(done).not.toContain('❯ duckdock factory')
  expect(done).not.toMatch(/ ! add request logging │/)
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
  await h.until(
    'the options',
    (s) =>
      s.includes('1. Keep them — v1 readers go on') && s.includes('2. Drop legacy_id') && s.includes('echo: line pick'),
  )
  await h.type('2')
  await h.keys('Enter')
  await h.until("option 2's label as the answer", (s) => s.includes('? asked you') && s.includes('⎿  Drop legacy_id'))
})
