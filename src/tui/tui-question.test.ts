import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, until, keys, fresh } = tuiHarness()

// The demo's "ask …" message: three questions (one choice, several, one with a typed answer), one at a time.
async function ask() {
  await fresh('DUCKDOCK_MOCK_SPEED=1') // at 10× this flow fails: it needs the demo at its own pace
  tmux('send-keys', '-t', 'tui', '-l', 'ask away')
  await keys('Enter')
  await until(
    'the first question',
    (s) =>
      s.includes(' Target  Which build to clean?   ● ○ ○')
      && s.includes('› 1  debug ')
      && s.includes('2 release  the shipped one'),
  )
  await Bun.sleep(400) // CONFIRM_DELAY
}

test.skipIf(!Bun.which('tmux'))(
  "a digit picks, space toggles, ↑↓ enter opens Other… for the composer's text; the last answer sends them all",
  async () => {
    await ask()
    await keys('2')
    await until('the second question', (s) => s.includes('What runs after?   ✓ ● ○') && s.includes('☐ test'))
    await Bun.sleep(400)
    await keys('1', 'Space', 'Down', 'Space', '1', 'Enter') // digits toggle as space does: lint on, off, test, lint again
    await until(
      'the third question',
      (s) => s.includes('Output dir?   ✓ ✓ ●') && s.includes('3 Other…') && s.includes('type your own answer'),
    )
    await Bun.sleep(400)
    await keys('Up', 'Enter')
    await until('the composer for the answer', (s) => s.includes('enter answer  esc back to the options'))
    tmux('send-keys', '-t', 'tui', '-l', 'secret-ish')
    await keys('Escape') // back to the options: what was typed is gone, not left as the chat's draft
    await until('the options again', (s) => s.includes('Other…') && !s.includes('secret-ish'))
    await Bun.sleep(400)
    await keys('Enter')
    await until(
      'an empty composer for the answer',
      (s) => s.includes('enter answer  esc back to the options') && !s.includes('secret-ish'),
    )
    tmux('send-keys', '-t', 'tui', '-l', 'ot')
    await keys('Left', 'Left', 'Right') // the field's cursor, not the chat tabs
    tmux('send-keys', '-t', 'tui', '-l', 'u')
    await keys('Enter')
    const s = await until(
      'the answers',
      (s) =>
        s.includes('✓ answered')
        && s.includes('⎿  release')
        && s.includes('⎿  lint, test')
        && s.includes('⎿  out')
        && s.includes('Going with release; lint, test; out.'),
    )
    expect(s).not.toContain('❯ out') // not sent as a message
    await until('the composer back, empty', (s) => s.includes('› message (enter to send)'))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'esc declines the questions (it does not interrupt)',
  async () => {
    await ask()
    await keys('Escape')
    const s = await until('declined', (s) => s.includes('✕ declined') && s.includes("OK, I won't ask."))
    expect(s).not.toContain('interrupted by user')
  },
  30_000,
)
