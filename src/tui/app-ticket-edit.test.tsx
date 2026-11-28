import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPr42 } from './app-harness.tsx'

// $VISUAL: a script doing what <home>/mode says to the ticket's file; race also changes the ticket in the (mock)
// tracker meanwhile, as someone else would. Set in-process: the mock's interactive passes this env on.
mkdirSync(join(home, 'duckdock-mock'), { recursive: true })
const mode = (m: string) => writeFileSync(join(home, 'mode'), m)
const editor = join(home, 'edit.sh')
writeFileSync(
  editor,
  `#!/bin/sh
cp "$1" "${home}/seen"
case $(cat "${home}/mode") in
  save) printf 'Fix the loop, edited\\n\\nNew body\\n' > "$1" ;;
  empty) : > "$1" ;;
  race) printf '{"ENG-142":{"title":"Theirs"}}' > "${home}/duckdock-mock/tracker.json"; printf 'Mine\\n\\nx\\n' > "$1" ;;
esac
`,
)
chmodSync(editor, 0o755)
const was = process.env.VISUAL
beforeAll(() => void (process.env.VISUAL = editor))
afterAll(() => void (was === undefined ? delete process.env.VISUAL : (process.env.VISUAL = was)))

const onPage = (s: string) => s.includes('ENG-142 · In Progress') && s.includes('e edit · m comment · v move')

// e (DD-77): the ticket as one file in $VISUAL on the host, the title first; saved, it is written; an empty file
// cancels; a ticket changed in the tracker meanwhile is not written, what changed said.
test('the ticket page edits in $VISUAL: saves, cancels on an empty file, stops on a tracker change', async () => {
  const h = await onPr42('T')
  await h.until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
  await h.keys('Right')
  const press = async (what: string, ok: (s: string) => boolean) => {
    await h.until('the page', onPage)
    h.later(450) // CONFIRM_DELAY
    await h.keys('e')
    await h.until(what, ok)
    expect(h.away.splice(0)).toEqual(['suspended', 'resumed']) // the TUI handed the terminal over and took it back
  }
  mode('empty')
  await press('the cancel said', (s) => s.includes('Edit canceled: the file was empty'))
  expect(await Bun.file(join(home, 'seen')).text()).toStartWith('Fix the login redirect loop\n\nKind: code\n') // the title, then the description
  mode('save')
  await press('the save said', (s) => s.includes('Saved ENG-142'))
  mode('race')
  await press('the stop said', (s) =>
    s.includes('ENG-142 changed in the tracker since you opened it, nothing was written: title'),
  )
}, 20_000)
