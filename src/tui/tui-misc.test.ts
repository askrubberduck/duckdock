import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, until, keys, stalled } = tuiHarness()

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
