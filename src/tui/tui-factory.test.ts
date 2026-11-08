import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { tuiHarness } from './tui-harness.ts'

const { home, tmux, until, keys, screen, launch: start, tuiCmd } = tuiHarness()
// Factory's lab on, in this file's own mock prefs (under TMPDIR).
mkdirSync(join(home, 'duckdock-mock'), { recursive: true })
writeFileSync(join(home, 'duckdock-mock', 'prefs.json'), JSON.stringify({ labs: ['factory'] }))
const launch = () => start(tuiCmd(`TMPDIR=${home}`))

// The demo's line (mock: local's demo project): /factory lists its queue by project, the app's rows in its order (lane.ts):
// key, pips, title, where it stands, $; its waiting item asks the human.
test.skipIf(!Bun.which('tmux'))(
  '/factory: the line by project; a waiting item queued again',
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until(
      'the line',
      // the head's runs with no epic, and their $; a row under an epic names it, key and title
      (s) =>
        /── demo · local[^─]* · No initiative: \d+ · \$\d+\.\d\d ──\s+Halt/.test(s)
        && /› ── demo[^\n]*\n[^\n]*! ENG-161\s+●◉○✕○○○○ fix.*needs you: no commits after 2 retries\s+12t · \$3\.10/.test(
          s,
        )
        && /ENG-169\s+●●●◉○○○○ fix it · ENG-150 Webhooks you can trust .*inspector reading/.test(s)
        && /ENG-160\s+●●●●●◉○○ .*PR open/.test(s)
        && /ENG-158#2\s+●●●●●●●◐ .*held · /.test(s)
        && /ENG-157\s+●{8} .*held ✓/.test(s),
    )
    await keys('Down', 'Enter') // past the project's row: needs you first
    // its latest verdict in the choice, the block its inspector's chat shows
    await until(
      'its question',
      (s) =>
        s.includes('ENG-161: no commits after 2 retries')
        && s.includes('Why: ENG-161 → no initiative')
        && s.includes('q Queue again · p To PR · d Drop')
        && s.includes('✗ verdict 4/5')
        && s.includes('✗ the export runs under 1 s for 10k rows'),
    )
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('q')
    await until('back to the line', (s) => s.includes('palette › Factory'))
    await until('queued', (s) => /ENG-161 .*queued · position \d\s+12t · \$3\.10/.test(s))
    await keys('Escape', 'Enter') // the palette, then the line again from its top
    // a running item shows its question; s stops it
    await until('its ask', (s) => /› ── demo[^\n]*\n[^\n]*ENG-163 .*needs you: asks you/.test(s))
    await keys('Down', 'Enter') // the first row now
    await until('its stop', (s) => s.includes('ENG-163: ? Keep the old') && s.includes('s Stop'))
    await Bun.sleep(700)
    await keys('s')
    await until('back to the line', (s) => s.includes('palette › Factory'))
    await until('stopped', (s) => /ENG-163 .*stopped by the human/.test(s))
  },
  30_000,
)

// A narrow terminal: a row's key and pips stay, where it stands takes what is left, its spend whole.
test.skipIf(!Bun.which('tmux'))(
  '/factory on 90 columns: key, pips and spend whole, where it stands cut',
  async () => {
    start(tuiCmd(`TMPDIR=${home}`), 90)
    await until('the workspaces', (s) => s.includes('Request loggin'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until('the rows', (s) => /▣ ENG-164\s+●●●●◉○○○ why +needs you: Document deli[^\n│]*…  2t · \$0\.90/.test(s))
  },
  30_000,
)

// The gate: a proposal's row shows its source and why it waits; g on it lets it go.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a proposed item's row; g lets it go",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    const open = async () => {
      await keys('C-k')
      tmux('send-keys', '-t', 'tui', '-l', 'factory')
      await until('the palette row', (s) => s.includes('/factory'))
      await keys('Enter')
    }
    await open()
    await until('the proposal', (s) => /FP-1\s+◉○{7} .*at the gate · no auto rule matches/.test(s))
    await keys(...Array(9).fill('Down'), 'Enter') // past the project's row, six needing you, one running and one queued
    await until('its verdicts', (s) => s.includes('FP-1: Extract the session store') && s.includes('g Go · k Kill'))
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('g')
    await until('back to the line', (s) => s.includes('palette › Factory'))
    await until('queued', (s) => /FP-1\s+●○{7} .*queued · position \d/.test(s))
  },
  30_000,
)

// A delivered document: its row shows its kind; enter shows the whole document; a accepts it.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a delivered research item's row; a accepts it",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    const open = async () => {
      await keys('C-k')
      tmux('send-keys', '-t', 'tui', '-l', 'factory')
      await until('the palette row', (s) => s.includes('/factory'))
      await keys('Enter')
    }
    await open()
    await until('the document', (s) => s.includes('needs you: Document delivered'))
    await keys('Down', 'Down', 'Down', 'Enter') // past the project's row and two needing you
    // the document in the approval block (views.tsx AskBlock), as the chat's: its title, the untrusted note, the text
    await until(
      'its document and verdicts',
      (s) =>
        s.includes('ENG-164: Document delivered')
        && s.includes('│ why are logins slow?')
        && s.includes("│ Document by the line's agent")
        && s.includes('Cache the lookup per request.')
        && s.includes('p95 login: 840 ms')
        && s.includes('a Accept · r Reject'),
    )
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('a')
    await until('back to the line', (s) => s.includes('palette › Factory'))
    await until('accepted', (s) => /ENG-164\s+●{8} .*accepted\s+2t · \$0\.90/.test(s))
  },
  30_000,
)

// Links: a blocked item's row names its open blockers; one whose blockers cleared is queued.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a blocked item's row, and one after its blocker",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until(
      'the links',
      (s) => /ENG-162\s+●○{7} .*queued · position 1/.test(s) && /ENG-165\s+○{8} .*⛔ waits on ENG-160/.test(s),
    )
  },
  30_000,
)

// A builder's question: its row says whom it asks.
test.skipIf(!Bun.which('tmux'))(
  "/factory: an asking item's row",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until('the asking row', (s) => /ENG-166\s+●◉○{6} .*needs you: asks you/.test(s))
  },
  30_000,
)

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

// The product's decision on a proposal: its row's reason says so (a blocked one names the watch); y confirms it (factory.confirm).
test.skipIf(!Bun.which('tmux'))(
  "/factory: a proposal's row with the product's decision; y confirms it",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    const open = async () => {
      await keys('C-k')
      tmux('send-keys', '-t', 'tui', '-l', 'factory')
      await until('the palette row', (s) => s.includes('/factory'))
      await keys('Enter')
    }
    await open()
    await until(
      'the decisions',
      (s) =>
        /FP-2 .*at the gate · product suggests go/.test(s) && s.includes('product go blocked by the watch (journal)'),
    )
    await keys(...Array(10).fill('Down'), 'Enter') // past the project's row, eight ahead in the queue and FP-1
    // the decision in the approval block: its matter, the product's reason
    await until(
      'its verdicts',
      (s) =>
        s.includes('FP-2: Extract the cookie parser')
        && s.includes('│ Extract the cookie parser')
        && s.includes('│ the store needs it; small and in scope of the goal')
        && s.includes('y Confirm · n No · g Go · k Kill'),
    )
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('y')
    await until('back to the line', (s) => s.includes('palette › Factory'))
    await until('confirmed', (s) => /FP-2\s+●○{7} .*queued · position \d/.test(s)) // a go as the human's own
  },
  30_000,
)

// The watch's admission on the project's models row: admitted k/n (the demo's 9/10 eval).
test.skipIf(!Bun.which('tmux'))(
  "/factory: the project's row shows its watch's admission",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until(
      'the admission',
      (s) =>
        /── demo · local · wip 4 \/ 1 · \$\d+\.\d\d of \$\d+ this week · No initiative: \d+ · \$\d+\.\d\d ──\s+Halt/.test(
          s,
        ) && s.includes('watch off (admitted 9/10) · decide off'),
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

// A queued item: its ticket's text as the line read it, read only, with its link (DD-35); c sets its class.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a queued item shows its ticket's text and link; c sets its class",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until('the line', (s) => /ENG-162 .*queued · position 1/.test(s))
    await keys('Down', 'Down', 'Down', 'Down', 'Down', 'Down', 'Down', 'Down', 'Enter') // past the project's row and the seven that need you or run
    await until(
      'its ticket',
      (s) =>
        s.includes('ENG-162: https://linear.app/acme/issue/eng-162')
        && s.includes('ENG-162: fix it')
        && s.includes('scroll')
        && s.includes('c Class: standard'),
    )
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('c')
    await until(
      'its classes',
      (s) => s.includes('standard (default): up to $10 and 30 turns') && s.includes('1 light · 2 standard · 3 deep'),
    )
    await Bun.sleep(700)
    await keys('3')
    await until('back to its item', (s) => !s.includes('1 light · 2 standard') && s.includes('ENG-162: fix it'))
    await keys('Escape') // the line
    await until('its class', (s) => /ENG-162\s+\S+ deep · fix it/.test(s))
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

// A held run (merged, in its window): enter offers e, an escaped defect with its reason (factory.escape); the row escapes.
test.skipIf(!Bun.which('tmux'))(
  "/factory: a merged item's escaped defect, its reason typed",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
    await keys('Enter')
    await until('the held row', (s) => /ENG-158#2\s+●●●●●●●◐ .*held · /.test(s))
    for (let i = 0; i < 20 && !/›[^\n]*ENG-158#2/.test(screen()); i++) await keys('Down')
    await keys('Enter')
    await until('its choice', (s) => s.includes('e Escaped defect'))
    await Bun.sleep(700) // a letter right after it opened is ignored
    await keys('e')
    await until('its reason', (s) => s.includes('ENG-158: What escaped'))
    tmux('send-keys', '-t', 'tui', '-l', 'logins loop again')
    await until('typed', (s) => s.includes('logins loop again'))
    await Bun.sleep(700) // as a choice's: a key right after it opened is ignored
    await keys('Enter')
    await until(
      'saved, back to its item',
      (s) => !s.includes('ENG-158: What escaped') && s.includes('e Escaped defect'),
    )
    await keys('Escape') // the line
    await until('escaped', (s) => /ENG-158#2\s+\S+ .*escaped/.test(s))
  },
  30_000,
)
