import { expect, test } from 'bun:test'

import { tuiHarness } from './tui-harness.ts'

const { tmux, until, keys, fresh } = tuiHarness()

// The demo's "plan …" message: claude's plan (ExitPlanMode), asked for approval.
async function plan() {
  await fresh('DUCKDOCK_MOCK_SPEED=1') // at 10× this flow fails: it needs the demo at its own pace
  tmux('send-keys', '-t', 'tui', '-l', 'plan logging')
  await keys('Enter')
  const s = await until(
    'the plan prompt',
    (s) =>
      s.includes('1 Approve')
      && s.includes('3 Hand off')
      && s.includes('1. Wrap fetch in src/app.ts')
      && s.includes('◇ Plan · 1 step'),
  ) // the plan drawn too, a block of its own
  await Bun.sleep(400) // CONFIRM_DELAY
  return s
}

test.skipIf(!Bun.which('tmux'))(
  'a plan is its markdown, not JSON; 2 denies it, 3 then c hands it to a new chat',
  async () => {
    const s = await plan()
    expect(s).not.toContain('**Wrap**')
    expect(s).not.toContain('"plan"')
    await keys('2')
    await until(
      'denied: the block folds to its head',
      (s) => s.includes('◇ Plan denied ▸') && !s.includes('1. Wrap fetch') && !s.includes('⎿  denied'),
    )
    await until('the turn over', (s) => s.includes('OK, leaving the build dir alone.'))
    tmux('send-keys', '-t', 'tui', '-l', 'plan again')
    await keys('Enter')
    await until('the plan prompt again', (s) => s.includes('3 Hand off'))
    await Bun.sleep(400)
    await keys('3')
    await until('chat or workspace', (s) => s.includes('Hand the plan off to a new chat (c) or a new workspace (w)?'))
    await Bun.sleep(400)
    await keys('c')
    await until('the new chat implementing it', (s) => s.includes('Implement this plan:'))
  },
  30_000,
)
