import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, until, keys, fresh } = tuiHarness()

const send = async (text: string) => {
  tmux('send-keys', '-t', 'tui', '-l', text)
  await keys('Enter')
}

// The mock answers a review at once: REJECT, two findings; a second round fixes the first round's.
test.skipIf(!Bun.which('tmux'))(
  '/review: the verdict card in the chat and on its header; a second round stacks',
  async () => {
    await fresh()
    await send('/review')
    const s = await until(
      'the card',
      (s) => s.includes('REJECT') && s.includes('src/app.ts:3') && s.includes('review ✗ r1'),
    )
    expect(s).toContain('✗ c1 the task in the prompt is done')
    expect(s).toContain('src/log.ts:1 console.log left in · r1f2')
    expect(s).toMatch(/│ 2 +↳ review r1 │/) // the reviewer's tab, after the chat it checks
    expect(s).toContain('◆ Checked by: review r1')
    await send('/findings')
    await until('the findings popup', (s) => s.includes('Review findings') && s.includes('r1f1'))
    await keys('Escape')
    await send('/dismiss r1f2 debug build only')
    await until('dismissed', (s) => s.includes('dismissed: debug build only'))
    await send('/review')
    await until('round 2', (s) => s.includes('fixed by 9a0e3b1') && s.includes('r2 4f1c2a2'))
  },
  30_000,
)
