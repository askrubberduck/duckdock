import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appHarness, PREFS_DIR } from './app-harness.tsx'
import { C } from './views.tsx'

// /factory in-process (app-harness.tsx), its lab on: the demo's line (mock: local's demo project), its rows' popups, a
// ticket's readiness card. The rows and their actions themselves: items/factory.test.ts.
type H = Awaited<ReturnType<typeof appHarness>>
async function line(o: { width?: number; labs?: string[] } = {}) {
  const h = await appHarness({ width: o.width ?? 99, prefs: { labs: o.labs ?? ['factory'] } }) // a row a line
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until('the line', (s) => /── demo · local/.test(s))
  return h
}
// The row the pattern finds, picked and opened.
async function to(h: H, re: RegExp) {
  for (let i = 0; i < 30 && !re.test(await h.frame()); i++) await h.keys('Down')
  await h.until('its row picked', (s) => re.test(s))
  await h.keys('Enter')
}
// A choice's letter right after it opened is ignored (CONFIRM_DELAY): pressed then, nothing changes and no factory
// action is called; then it counts. Only factory.* writes: the live demo's reads go on (pr.list after a turn's end,
// session.events for a new chat), so the whole call list moves under any press.
const acts = (h: H) => h.calls.filter(([, m]) => m.startsWith('factory.') && m !== 'factory.list')
async function pick(h: H, key: string, still: string) {
  await h.idle()
  const n = acts(h).length
  await h.keys(key)
  expect(await h.settled()).toContain(still)
  expect(acts(h).slice(n)).toEqual([])
  h.later(400)
  await h.keys(key)
}

// A builder's dispute: its criterion, the builder's why and the reviewer's evidence, before keep or drop.
test("/factory: a disputing item's row and a role-accepted one's", async () => {
  const h = await line()
  await h.until(
    'the dispute and report rows',
    (s) => /ENG-167 .*needs you: disputes c2/.test(s) && /ENG-168 .*needs you: Accepted by architect/.test(s),
  )
  await h.keys(...Array(6).fill('Down'), 'Enter') // past the project's row, its needs-you header and four needing you
  await h.until(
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
  expect(await h.frame()).not.toContain('median 1.8 s over 40 runs')
  h.later(400)
  await h.keys(...Array(45).fill('Down'))
  await h.until(
    'its last line',
    (s) => s.includes('median 1.8 s over 40 runs') && s.includes('k Keep · d Drop the criterion'),
  )
})

// Its lab turned off elsewhere (the app writes the same prefs file): the open line, and a popup it opened, close.
test('/factory closes once its lab is turned off elsewhere', async () => {
  const h = await line()
  await h.until('the line, whole', (s) => /── demo · local[^─]* ──\s+Halt/.test(s))
  await h.keys('Down', 'Down', 'Enter') // past the project's row and its needs-you header
  await h.until('its question', (s) => s.includes('q Queue again · p To PR · d Drop'))
  writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ labs: [] }))
  await h.until('closed', (s) => !s.includes('q Queue again') && !/── demo · local[^─]* ──\s+Halt/.test(s))
})

// f on a ticket: its readiness card, as the app's; p puts a ready one on the line by key, open blockers alone still
// offer p (it waits for them, queued: ⧗, not a red fact); the factory's blocks of the brief labeled so, the line's
// protected globs.
test("a ticket's f: the readiness card; p puts it on the line, open blockers alone still offer p", async () => {
  const h = await appHarness({ prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab', 'T') // the workspace panel's T
  await h.until('the tickets list', (s) => s.includes('ENG-151 Rate-limit the webhook endpoint'))
  await h.keys('Down', 'Right') // ENG-151: blocked by ENG-142
  await h.until('the ticket', (s) => s.includes('ENG-151 · Todo') && s.includes('f To the line'))
  h.later(400)
  await h.keys('f')
  await h.until(
    'its card, blockers waited for',
    (s) =>
      s.includes('⧗ Blockers closed — waits for ENG-142')
      && !s.includes('Fix in the ticket')
      && s.includes('p put on the line')
      && s.includes('✓ Ticket read from the tracker — linear')
      && s.includes('✓ Line set up'),
  )
  await h.keys('Escape') // the card nests under the ticket's page
  await h.until('the page again', (s) => !s.includes('Blockers closed') && s.includes('ENG-151 · Todo'))
  h.later(1100) // not an esc esc
  await h.keys('Escape', 'Escape') // esc esc: all closed
  await h.until('all closed', (s) => !s.includes('ENG-151 · Todo') && !s.includes('ENG-151 Rate-limit'))
  await h.keys('T')
  await h.until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
  await h.keys('Right')
  await h.until('the ticket', (s) => s.includes('ENG-142 · In Progress'))
  h.later(400)
  await h.keys('f')
  await h.until(
    'its card',
    (s) =>
      s.includes('✓ Acceptance criteria listed — 1 in the description')
      && s.includes('read again at every run start')
      && s.includes('p put on the line'),
  )
  // scrolled: the factory's block of the brief, then the line's settings
  for (let i = 0; i < 40 && !(await h.frame()).includes("the factory's · the line's instruction"); i++)
    await h.keys('Down')
  await h.until("the factory's block", (s) => s.includes("the factory's · the line's instruction"))
  for (let i = 0; i < 60 && !(await h.frame()).includes('protected .github/**'); i++) await h.keys('Down')
  await h.until("the line's globs", (s) => s.includes('protected .github/**, .')) // the line wraps there
  h.later(400)
  await h.keys('p')
  await h.until('queued', (s) => s.includes('✓ ENG-142 · queued'))
})

// Restored from #264's tmux tests: what the builders' tests (items/factory.test.ts) cannot see.

// A delivered document: enter shows it in the approval block (views.tsx AskBlock) with the untrusted note; a accepts it.
test("/factory: a delivered research item's document with its untrusted note; a accepts it, back to the line", async () => {
  const h = await line()
  await h.until('the document', (s) => s.includes('needs you: Document delivered'))
  await h.keys('Down', 'Down', 'Down', 'Down', 'Enter') // past the project's row, its needs-you header and two needing you
  await h.until(
    'its document and verdicts',
    (s) =>
      s.includes('ENG-164: Document delivered')
      && s.includes('│ why are logins slow?')
      && s.includes("│ Document by the line's agent")
      && s.includes('Cache the lookup per request.')
      && s.includes('p95 login: 840 ms')
      && s.includes('a Accept · r Reject'),
  )
  await pick(h, 'a', 'a Accept · r Reject')
  await h.until('back to the line', (s) => s.includes('palette › Factory') && !s.includes('a Accept · r Reject'))
  await h.until('accepted', (s) => /ENG-164\s+●{8} .*accepted\s+2t · \$0\.90/.test(s))
})

// A narrow terminal: a row's key and pips stay, where it stands takes what is left, cut; its spend whole.
test('/factory on 90 columns: key, pips and spend whole, where it stands cut', async () => {
  const h = await line({ width: 90 })
  await h.until('the rows', (s) => /▣ ENG-164\s+●●●●!○○○ why +needs you: Document deli[^\n│]*…  2t · \$0\.90/.test(s))
})

// A queued item: c sets its class, and the pick goes back to its item, not the line.
test('/factory: c on a queued item sets its class, back to its item', async () => {
  const h = await line()
  await h.until('the queued row', (s) => /ENG-162 .*queued · position 1/.test(s))
  await h.keys(...Array(11).fill('Down'), 'Enter') // past the project's row, the seven that need you or run, three headers
  await h.until('its ticket', (s) => s.includes('ENG-162: fix it') && s.includes('c Class: standard'))
  await pick(h, 'c', 'c Class: standard')
  await h.until(
    'its classes',
    (s) => s.includes('standard (default): up to $10 and 30 turns') && s.includes('1 light · 2 standard · 3 deep'),
  )
  h.later(400)
  await h.keys('3')
  await h.until('back to its item', (s) => !s.includes('1 light · 2 standard') && s.includes('ENG-162: fix it'))
  await h.keys('Escape') // the line
  await h.until('its class', (s) => /ENG-162\s+\S+ deep · fix it/.test(s))
  expect(h.calls).toContainEqual(['local', 'factory.class', expect.objectContaining({ key: 'ENG-162', class: 'deep' })])
})

// A held run (merged, in its window): e an escaped defect with its reason (factory.escape); saved, back to its item.
test("/factory: a merged item's escaped defect, its reason typed, back to its item", async () => {
  const h = await line()
  await h.until('the held row', (s) => /ENG-158#2\s+●●●●●●●◐ .*held · /.test(s))
  await to(h, /›[^\n]*ENG-158#2/)
  await h.until('its choice', (s) => s.includes('e Escaped defect'))
  h.later(400)
  await h.keys('e')
  await h.until('its reason', (s) => s.includes('ENG-158: What escaped'))
  await h.type('logins loop again')
  await h.until('typed', (s) => s.includes('logins loop again'))
  h.later(400)
  await h.keys('Enter')
  await h.until(
    'saved, back to its item',
    (s) => !s.includes('ENG-158: What escaped') && s.includes('e Escaped defect'),
  )
  await h.keys('Escape') // the line
  await h.until('escaped', (s) => /ENG-158#2\s+\S+ .*escaped/.test(s))
})

// The project's watch and decide: enter on its models row picks one, then its model; t goes back to that choice.
test("/factory: decide's model set from the project's models row, back to its choice", async () => {
  const h = await line()
  await to(h, /›\s+watch off \(admitted 9\/10\) · decide off/)
  await h.until('which', (s) => s.includes('w Watch · d Decide'))
  h.later(400)
  await h.keys('d')
  await h.until(
    'the models',
    (s) => s.includes('o Off · t TypeSafe (jev-latest) · 1 claude opus') && !s.includes('2 claude'),
  )
  h.later(400)
  await h.keys('t')
  await h.until('back to its choice', (s) => s.includes('w Watch · d Decide') && !s.includes('o Off · t TypeSafe'))
  await h.keys('Escape') // the line
  await h.until('set', (s) => s.includes('watch off (admitted 9/10) · decide typesafe'))
})

// The mock's demo has two views: v in a row's popup chooses between them, its hint names its keys; esc closes it.
test('views: v with several views a chooser, its keys; esc closes it', async () => {
  const h = await line({ labs: ['factory', 'views'] })
  await h.until("ENG-160's views", (s) => /ENG-160 .*◆ floorplan  ◌ graphify/.test(s))
  await h.keys('Down', 'Down', 'Enter') // past the project's row and its needs-you header: ENG-161, no view built yet
  await h.until('its popup', (s) => s.includes('v view'))
  h.later(400)
  await h.keys('v')
  await h.until(
    'the chooser',
    (s) =>
      s.includes('ENG-161 · views')
      && /› floorplan\s+no build/.test(s)
      && /graphify\s+no build/.test(s)
      && s.includes('enter open · R rebuild · esc close'),
  )
  await h.keys('Escape')
  await h.until('the chooser closed', (s) => !s.includes('ENG-161 · views'))
})

// The host popup's factory settings (its lab on): a project value set, then reset to the host's (settings.setLocal).
test("factory settings from the host popup: a project value set, then reset to the host's", async () => {
  const h = await appHarness({ prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('Tab', 'H')
  await h.until('the host popup', (s) => s.includes('Factory settings'))
  await h.type('Factory settings')
  await h.keys('Enter')
  await h.until('its rows', (s) => s.includes('Factory settings · local') && /turns per task\s+30\*/.test(s))
  const local = () => h.calls.filter(([, m]) => m === 'settings.setLocal').map(([, , p]) => p)
  await h.type('turns per task')
  await h.keys('Enter')
  await h.until('its choice', (s) => s.includes('p project value · h host value'))
  h.later(400)
  await h.keys('p')
  await h.type('7')
  await h.keys('Enter')
  await h.until('the project value', (s) => /turns per task\s+30\*\s+7\s+local/.test(s))
  await h.keys('Enter')
  await h.until('its reset', (s) => s.includes("r Reset to the host's value"))
  h.later(400)
  await h.keys('r')
  await h.until('back to the default', (s) => /turns per task\s+30\*\s+·\s+default/.test(s))
  const project = (local()[0] as { project: string }).project
  expect(local()).toEqual([
    { project, patch: { factory: { maxTurns: 7 } } },
    { project, patch: { factory: { maxTurns: null } } },
  ])
})

// The Terminal view: from 100 columns the host panel above the list and a ticket on two lines; from 172 beside it.
test("/factory on 100 columns: the line's numbers, the hosts above the list, a ticket on two lines, a queued one on one", async () => {
  const h = await line({ width: 100 })
  await h.until(
    'the panel and the rows',
    (s) =>
      /Hosts · slots and load[^]*local +host 4\/– · demo 4\/1[^]*\n[^\n]*cpu ▕[^]*── demo · local/.test(s)
      && /ENG-167 [^\n]*\n[^\n]*needs you: disputes c2/.test(s)
      && /ENG-163 [^\n]*\n[^\n]*needs you: asks you/.test(s)
      && /── queued · 4[^\n]*\n[^\n]*ENG-162 [^\n]*queued · position 1/.test(s)
      && /\$\/result \S+ +fpy \S+ +[^\n]*Needs you \d+ +● line running/.test(s),
  )
})

test('/factory on 230 columns: the hosts beside the list, the sparks on the status line', async () => {
  const h = await line({ width: 230 })
  await h.until(
    'the panel beside, the numbers with their sparks',
    (s) => /── demo · local[^\n]*Halt[^\n]*│local +host 4\/–/.test(s) && /your time 0 min ▁{7} /.test(s),
  )
})

// DD-125: i (its filter empty) swaps the hosts for the selected row's inspector beside the list at 172+, and back; below
// 172 it is a popup over the list, esc closes it and the line stays; typed into a filter, i is a letter.
test("/factory: i the selected row's inspector, beside the list or over it; in a filter a letter", async () => {
  const wide = await line({ width: 230 })
  await wide.until('the hosts beside', (s) => s.includes('Hosts · slots and load'))
  await wide.keys('Down', 'Down') // past the project's row and its needs-you header
  await wide.type('i')
  await wide.until(
    'the inspector in their place',
    (s) => !s.includes('Hosts · slots and load') && /│why +/.test(s) && /│path +/.test(s),
  )
  await wide.type('i')
  await wide.until('the hosts again', (s) => s.includes('Hosts · slots and load') && !/│why +/.test(s))
  // on, then ↑ to the needs-you header: none shown, the hosts back; esc goes back, as with none open
  await wide.type('i')
  await wide.until('it again', (s) => /│why +/.test(s))
  await wide.keys('Up')
  await wide.until('on the header', (s) => s.includes('Hosts · slots and load') && !/│why +/.test(s))
  await wide.keys('Escape')
  await wide.until('back from the line', (s) => !/── demo · local/.test(s))
  const h = await line({ width: 140 })
  await h.type('i') // the project's row: no item, nothing to inspect
  expect(await h.settled()).toContain('A halt all')
  await h.keys('Down', 'Down')
  await h.type('i')
  await h.until('its popup', (s) => s.includes('Inspector · ') && /│why +/.test(s) && s.includes('i or esc close'))
  await h.keys('Escape')
  await h.until('the line', (s) => !s.includes('Inspector · ') && /── demo · local/.test(s))
  await h.type('xi')
  await h.until('filtered', (s) => s.includes('xi'))
  expect(await h.frame()).not.toContain('Inspector · ')
  // open, then a filter typed: it closes with it, and stays closed once the filter is gone
  await h.keys('BSpace', 'BSpace', 'Down', 'Down')
  await h.type('i')
  await h.until('its popup again', (s) => s.includes('Inspector · '))
  await h.type('x')
  await h.until('closed by the filter', (s) => !s.includes('Inspector · ') && s.includes('A halt all'))
  await h.keys('BSpace', 'Down')
  expect(await h.settled()).not.toContain('Inspector · ')
})

// DD-129: L (its filter empty) the legend in the hosts' place at 172+, else a popup over the list; L again hides it.
test('/factory: L the legend, beside the list or over it, and back', async () => {
  const wide = await line({ width: 230 })
  await wide.until('the hosts beside', (s) => s.includes('Hosts · slots and load'))
  await wide.type('L')
  await wide.until(
    'the legend in their place',
    (s) =>
      !s.includes('Hosts · slots and load')
      && s.includes('What the marks mean')
      && /│● ◉ ! ● ◐ ○ +stage pips/.test(s)
      && /│↺ ↺ ↺ +a step again/.test(s)
      && s.includes('L or esc close'),
  )
  await wide.type('L')
  await wide.until('the hosts again', (s) => s.includes('Hosts · slots and load') && !s.includes('What the marks mean'))
  const h = await line({ width: 90 })
  await h.type('L')
  await h.until('its popup', (s) => s.includes('What the marks mean') && /⛔ +blocked on another ticket/.test(s))
  await h.type('L')
  await h.until('the line', (s) => !s.includes('What the marks mean') && /── demo · local/.test(s))
})

// DD-119: A halts the whole line (each project of each connected host), R resumes it; stopped, the popup's frame is red
// and the Terminal view opens on the banner: who, when and what the halt holds.
test('/factory: A halts the whole line, R resumes it; stopped, a red frame and the banner', async () => {
  const h = await line({ width: 100 })
  await h.until('running', (s) => /● line running · \d+ running · /.test(s))
  const red = async () =>
    (await h.spans()).lines[1]!.spans.some((c) => c.fg.toInts().slice(0, 3).join() === hex(C.err).join()) // the top border
  expect(await red()).toBe(false)
  const halts = () => h.calls.filter(([, m]) => m === 'factory.halt')
  const all = (on: boolean): [string, string, unknown][] => [
    ['local', 'factory.halt', { project: 'p1', on }],
    ['server-1', 'factory.halt', { project: 'p2', on }],
  ]
  await h.type('A')
  await h.until('the banner', (s) => /■ LINE STOPPED · you · \d\d:\d\d — no new starts/.test(s))
  expect(halts()).toEqual(all(true)) // each project of each host
  expect(await red()).toBe(true)
  await h.type('R')
  await h.until('running again', (s) => !s.includes('LINE STOPPED') && /● line running/.test(s))
  expect(halts().slice(2)).toEqual(all(false))
  expect(await red()).toBe(false)
  // A filter typed: A and R are its letters
  await h.type('xAR')
  await h.until('filtered', (s) => s.includes('xAR'))
  expect(halts()).toHaveLength(4)
})
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
