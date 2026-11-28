import { expect, test } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { tuiHarness } from './tui-harness.ts'

const { home, until, keys, onPr42 } = tuiHarness()
// $VISUAL: a script that keeps what it was given and saves an edit.
const editor = join(home, 'edit.sh')
writeFileSync(editor, `#!/bin/sh\ncp "$1" "${home}/seen"\nprintf 'Fix the loop, edited\\n\\nNew body\\n' > "$1"\n`)
chmodSync(editor, 0o755)

const HINT = 'e edit · m comment · v move · l link · t new ticket'
const onPage = (s: string) => s.includes('ENG-142 · In Progress') && s.includes(HINT)
// The page drawn whole, footer and all. A key in its first CONFIRM_DELAY is ignored, and a page read again may
// replace the one on screen any moment: press sends k again until ok shows (each act here is safe to repeat).
async function page() {
  await until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
  await keys('Right')
  await until('the ticket', onPage)
}
async function press(k: string, what: string, ok: (s: string) => boolean) {
  for (let n = 0; ; n++) {
    await until('the page', onPage)
    await Bun.sleep(450) // CONFIRM_DELAY
    await keys(k)
    try {
      return await until(what, ok, 3000)
    } catch (e) {
      if (n >= 3) throw e
    }
  }
}

// e (DD-77) in a real terminal: the TUI suspends for $VISUAL and resumes on its page, the edit saved. The cancel
// and the tracker race are app-ticket-edit.test.tsx's, in-process.
test.skipIf(!Bun.which('tmux'))(
  'the ticket page hands the terminal to $VISUAL and takes it back',
  async () => {
    await onPr42('T', `VISUAL=${editor}`)
    await page()
    await press('e', 'the save said', (s) => s.includes('Saved ENG-142'))
    expect(await Bun.file(join(home, 'seen')).text()).toStartWith('Fix the login redirect loop\n')
  },
  45_000,
)
