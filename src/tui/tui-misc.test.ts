import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, screen, until, keys, fresh, stalled } = tuiHarness()

test.skipIf(!Bun.which('tmux'))(
  '^c ^c quits while the key queue is stuck',
  async () => {
    await stalled('queue')
    await keys('C-c', 'C-c')
    await until('the TUI gone', (s) => s.includes('EXIT=0'), 3000)
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  '^c ^c quits while the JS loop is blocked: the watchdog kills it and gives the terminal back cooked',
  async () => {
    await stalled('loop')
    // From when the block began (the TUI may take F12 late under load), not from when F12 was sent.
    for (
      const end = Date.now() + 12_000;
      tmux('display-message', '-p', '-t', 'tui', '#{pane_title}').stdout.toString().trim() !== 'stalled';
      await Bun.sleep(20)
    ) {
      if (Date.now() > end) throw new Error('the TUI never took F12')
    }
    await Bun.sleep(2500) // the heartbeat missed for 2 s
    await keys('C-c', 'C-c')
    // well before the 10 s stall ends; then stty -a, printed after EXIT
    const s = await until(
      "the TUI killed and stty's modes",
      (s) => s.includes('EXIT=137') && /(^|\s)-?icanon/.test(s),
      6000,
    )
    expect(s).toMatch(/(^|\s)icanon/)
    expect(s).not.toContain('Request logging') // off the alternate screen
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'the watchdog leaves the terminal to a child: a stall while suspended is not killed',
  async () => {
    await stalled('away')
    await Bun.sleep(2500)
    await keys('C-c', 'C-c') // the TUI reads them once it resumes: a normal quit, not the watchdog's kill
    const s = await until('the TUI quit', (s) => s.includes('EXIT='), 10_000)
    expect(s).toContain('EXIT=0')
  },
  30_000,
)

// A held y (a terminal without repeat flags sends plain keys) keeps restarting the wait, so it never answers.
test.skipIf(!Bun.which('tmux'))(
  '! ignores a held y on the notice line; a lone y after the pause answers',
  async () => {
    await fresh()
    await keys('Tab', '!')
    await until('the approval on the notice line', (s) =>
      s.includes(' ! clean build dir · Claude wants to run: rm -rf build'),
    )
    for (const end = Date.now() + 1000; Date.now() < end;) await keys('y') // ~1 s of y, back to back
    expect(screen()).toContain(' ! clean build dir · Claude wants to run: rm -rf build')
    await Bun.sleep(400)
    await keys('y')
    await until('answered', (s) => !s.includes('clean build dir · Claude') && !s.includes('answers it'))
  },
  30_000,
)

// N2: two zones, tab between them; the main view keeps its tab.
test.skipIf(!Bun.which('tmux'))(
  "tab cycles the workspaces list and the main view's tab; ^d ^s open changes and scripts",
  async () => {
    await fresh()
    await keys('Tab')
    await until('the workspaces focused', (s) => s.includes('» workspaces'))
    await keys('Tab')
    await until('the composer', (s) => !s.includes('» workspaces') && s.includes('› message (enter to send)'))
    await keys('C-d')
    await until("the changes' list", (s) => s.includes('enter fold/unfold'))
    await keys('Tab')
    await until(
      'the workspaces, the changes still shown',
      (s) => s.includes('» workspaces') && s.includes('enter open') && /▾ M app\.ts/.test(s),
    )
    await keys('Tab')
    await until("the changes' list again", (s) => !s.includes('» workspaces') && s.includes('enter fold/unfold'))
    await keys('C-s')
    await until(
      "the scripts' list and log",
      (s) => s.includes('space run/stop') && /│ › setup\s+ok │/.test(s) && s.includes('no output'),
    )
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'the scripts tab shows ✕ when a script failed (the setup), without opening it',
  async () => {
    await fresh()
    expect(screen()).toMatch(/│ scripts ─/) // nothing failed nor running here
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'clean build dir')
    await keys('Enter')
    await until("its workspace's tabs", (s) => / 1 ! clean build dir │ \+ │ changes( \d+)? │ scripts ✕ /.test(s))
    await keys('C-s')
    await until('the failed setup in the list', (s) => /│ › setup\s+failed/.test(s))
  },
  30_000,
)
