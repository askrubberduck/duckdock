import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { tuiHarness } from './tui-harness.ts'

const { home, tmux, until, keys, screen, launch: start, tuiCmd } = tuiHarness()
// Factory's lab on, in this file's own mock prefs (under TMPDIR).
mkdirSync(join(home, 'duckdock-mock'), { recursive: true })
writeFileSync(join(home, 'duckdock-mock', 'prefs.json'), JSON.stringify({ labs: ['factory'] }))
const launch = () => start(tuiCmd(`TMPDIR=${home}`))

// A builder's dispute and a role's acceptance under role+report: each row says so.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a disputing item's row and a role-accepted one's",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until(
      'the dispute and report rows',
      (s) => /ENG-167 .*needs you: disputes c2/.test(s) && /ENG-168 .*needs you: Accepted by architect/.test(s),
    )
    // the dispute's choice: its criterion, the builder's why and the inspector's evidence, before keep or drop
    await keys(...Array(5).fill('Down'), 'Enter') // past the project's row and four needing you
    await until(
      "the dispute's facts",
      (s) =>
        s.includes('⚖ The builder disputes c2')
        && s.includes('the export runs under 1 s for 10k rows')
        && s.includes('untrusted')
        && s.includes('speed is another ticket')
        && s.includes('timed 1.8 s on the fixture')
        && s.includes('k Keep · d Drop the criterion'),
    )
    // its evidence longer than the popup: ↓ scrolls it to its last line before keep or drop
    expect(await until('the evidence cut', (s) => s.includes('timed 1.8 s on the fixture'))).not.toContain(
      'median 1.8 s over 40 runs',
    )
    await Bun.sleep(700) // a key right after it opened is ignored
    await keys(...Array(45).fill('Down'))
    await until(
      'its last line',
      (s) => s.includes('median 1.8 s over 40 runs') && s.includes('k Keep · d Drop the criterion'),
    )
  },
  30_000,
)

// Its lab turned off elsewhere (the app writes the same prefs file): the open line, and a popup it opened, close.
test.skipIf(!Bun.which('tmux'))(
  '/factory closes once its lab is turned off elsewhere',
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until('the line', (s) => /── demo · local[^─]* ──\s+Halt/.test(s))
    await keys('Down', 'Enter')
    await until('its question', (s) => s.includes('q Queue again · p To PR · d Drop'))
    writeFileSync(join(home, 'duckdock-mock', 'prefs.json'), JSON.stringify({ labs: [] }))
    try {
      await until('closed', (s) => !s.includes('q Queue again') && !/── demo · local[^─]* ──\s+Halt/.test(s))
    } finally {
      writeFileSync(join(home, 'duckdock-mock', 'prefs.json'), JSON.stringify({ labs: ['factory'] }))
    }
  },
  30_000,
)

// f on a ticket: its readiness card, as the app's; p puts a ready one on the line by key, open blockers alone still
// offer p (it waits for them, queued: ⧗, not a red fact); E1 and E8 rows, the factory's blocks of the brief labeled
// so, the line's protected globs.
test.skipIf(!Bun.which('tmux'))(
  "a ticket's f: the readiness card; p puts it on the line, open blockers alone still offer p",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('Tab', 'T') // the workspace panel's T
    await until('the tickets list', (s) => s.includes('ENG-151 Rate-limit the webhook endpoint'))
    await keys('Down', 'Right') // ENG-151: blocked by ENG-142
    await until('the ticket', (s) => s.includes('ENG-151 · Todo') && s.includes('f To the line'))
    await Bun.sleep(700)
    await keys('f')
    await until(
      'its card, blockers waited for',
      (s) =>
        s.includes('⧗ Blockers closed — waits for ENG-142')
        && !s.includes('Fix in the ticket')
        && s.includes('p put on the line')
        && s.includes('✓ Ticket read from the tracker — linear')
        && s.includes('✓ Line set up'),
    )
    await keys('Escape') // the card nests under the ticket's page
    await until('the page again', (s) => !s.includes('Blockers closed') && s.includes('ENG-151 · Todo'))
    await Bun.sleep(1100) // not an esc esc
    await keys('Escape', 'Escape') // esc esc: all closed
    await until('all closed', (s) => !s.includes('ENG-151 · Todo') && !s.includes('ENG-151 Rate-limit'))
    await keys('T')
    await until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
    await keys('Right')
    await until('the ticket', (s) => s.includes('ENG-142 · In Progress'))
    await Bun.sleep(700)
    await keys('f')
    await until(
      'its card',
      (s) =>
        s.includes('✓ Acceptance criteria listed — 1 in the description')
        && s.includes('read again at every run start')
        && s.includes('p put on the line'),
    )
    // scrolled: the factory's block of the brief, then the line's settings
    for (let i = 0; i < 40 && !screen().includes("the factory's · the line's instruction"); i++) await keys('Down')
    await until("the factory's block", (s) => s.includes("the factory's · the line's instruction"))
    for (let i = 0; i < 60 && !screen().includes('protected .github/**'); i++) await keys('Down')
    await until("the line's globs", (s) => s.includes('protected .github/**, .')) // the line wraps there
    await Bun.sleep(700)
    await keys('p')
    await until('queued', (s) => s.includes('✓ ENG-142 · queued'))
  },
  30_000,
)
