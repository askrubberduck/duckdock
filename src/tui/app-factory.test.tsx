import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { mockOut } from '../client/mock.ts'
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
  await h.until('the line', (s) => /─ needs you/.test(s))
  return h
}
// The row the pattern finds, picked and opened.
async function to(h: H, re: RegExp) {
  for (let i = 0; i < 30 && !re.test(await h.frame()); i++) await h.keys('Down')
  await h.until('its row picked', (s) => re.test(s))
  await h.keys('Enter', 'Enter')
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
  await h.keys(...Array(5).fill('Down'), 'Enter', 'Enter') // past its needs-you header and four needing you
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
  await h.keys('Down', 'Enter', 'Enter') // past its needs-you header
  await h.until('its question', (s) => s.includes('q Queue again · p To PR · d Drop'))
  writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ labs: [] }))
  await h.until('closed', (s) => !s.includes('q Queue again') && !/─ needs you/.test(s))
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
  await h.keys('Down', 'Down', 'Down', 'Enter', 'Enter') // past its needs-you header and two needing you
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
  await h.keys(...Array(10).fill('Down'), 'Enter', 'Enter') // past the seven that need you or run, three headers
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

// The mock's demo has two views: v in a row's popup chooses between them, its hint names its keys; esc closes it.
test('views: v with several views a chooser, its keys; esc closes it', async () => {
  const h = await line({ labs: ['factory', 'views'] })
  await h.until("ENG-160's views", (s) => /ENG-160 .*◆ floorplan  ◌ graphify/.test(s))
  await h.keys('Down', 'Enter', 'Enter') // past its needs-you header: ENG-161, no view built yet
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

// DD-140: the Terminal view, the whole screen in a faint frame titled factory, its width and layout on the right; the
// duck's prompt with the merge and release switches, the line's numbers on its right; a faint rule while the line runs.
// Narrow (100–171): the line box on top (the hosts, two lines of the ways in and stations), the runs with the keys and
// its window on their frame, the log at the bottom; wide (172+): the runs, beside them the line box (a line each), the
// log and the legend with the keys.
const row = (s: string, re: RegExp) => s.split('\n').some((l) => re.test(l))
test('/factory on 100 columns: the frame, the prompt and numbers, the line box on top, the runs, the log', async () => {
  const h = await line({ width: 100 })
  await h.until('the frame', (s) => {
    const ls = s.split('\n')
    return (
      /^┌─ factory ─+ all projects · 100 cols · narrow ─┐$/.test(ls[0]!)
      && /^│ >[_ ] duckdock factory +wip \d+\/– +\$\/r \S+ +fpy \S+ +auto \S+ +! +10 needs you +● running │$/.test(
        ls[1]!,
      )
      && /^│─{98}│$/.test(ls[2]!)
      && /^│ ┌─ hosts · slots and load ─+┐ │$/.test(ls[3]!)
      && row(s, /│local +host 4\/– · demo 4\/1 /)
      && row(s, /│ +cpu ▕/)
      && row(s, /│provider all up +merge queue 1 ENG-160 +release v0\.4\.13 candidate · 1 joined/)
      && row(s, /│reviewers — +backlog 4 · blocked 1 +no auto rule/)
      && row(s, /┌─ runs ─+ j\/k ↑↓ move · shift\+↑↓ reorder the queue · enter inspect · [^─]*… ─┐/)
      && row(s, /└─+ 1–\d+ of \d+ ─┘/)
      && row(s, /┌─ log ─+ moves · questions · decisions · merge · release ─┐/)
      && !s.includes('what the marks mean')
      && /ENG-167 [^\n]*\n[^\n]*needs you: disputes c2/.test(s)
    )
  })
})

test('/factory on 140 columns: the log at the bottom, the numbers whole', async () => {
  const h = await line({ width: 140 })
  await h.until(
    'the frame',
    (s) =>
      row(s, /^┌─ factory ─+ all projects · 140 cols · narrow ─┐$/)
      && row(
        s,
        /^│ >[_ ] duckdock factory · merge \+ release on +wip local 4\/–·server-1 4\/– +\$\/result \S+ +fpy \S+ +autonomy \S+ +! +10 needs you +● running │$/,
      )
      && row(s, /│\d\d:\d\d ENG-163 working · asked architect: Keep the old \/login route/)
      && row(s, /┌─ log ─+ moves · questions · decisions · merge · release ─┐/),
  )
})

test('/factory on 200 columns: the runs, beside them the line box, the log and the legend with the keys', async () => {
  const h = await line({ width: 200 })
  await h.until('the frame', (s) => {
    const ls = s.split('\n')
    return (
      /^┌─ factory ─+ all projects · 200 cols · wide ─┐$/.test(ls[0]!)
      && /^│ >[_ ] duckdock factory · merge \+ release on +wip local 4\/–·server-1 4\/– +\$\/result \$\d\.\d\d +\S* +fpy \d+% +\S* +autonomy \S+ +decide 0·product 0·you 0 +! +10 needs you +● running │$/.test(
        ls[1]!,
      )
      && /^│─{198}│$/.test(ls[2]!)
      && /^│ ┌─ runs · each ticket by the path it took ─+ needs · running · queued · blocked · held · release · backlog · done · projects ─┐ ┌─ line · host slots, load and ways in ─+┐ │$/.test(
        ls[3]!,
      )
      && row(s, /│you queued 13 skips the gate · agent 3 · chat 0 · tracker 0 ·/)
      && row(s, /│no auto rule: each proposal waits for you · \$0 of \$40 this w/)
      && row(s, /│backlog 4 · blocked 1 · open in the tracker +│/)
      && row(s, /│merge queue 1 ENG-160 · in order, M1–M9 first +│/)
      && row(s, /│release v0\.4\.13 candidate · 1 joined · merged 1 · kept 1/)
      && row(s, /│reviewers — +│/)
      && row(s, /│provider all up · a failed turn waits ⏸ and carries on +│/)
      && row(s, /┌─ log ─+ moves · questions · decisions · merge · release ─┐/)
      && row(s, /┌─ what the marks mean ─+┐/)
      && row(s, /│● ◉ ! ● ◐ ○ +stage pips: done, current, waits for you, failed,│/)
      && row(s, /│ {13}held, ahead · in · build · check · reviewers · +│/) // wrapped, not cut
      && row(s, /│j\/k ↑↓ move {2}shift\+↑↓ reorder the queue {2}enter inspect {2}→ read│/)
      && row(s, /│R resume providers {2}esc back +│/)
    )
  })
})

// DD-125, DD-142: enter on a ticket's row (or i) its inspector, a panel centred over the screen, esc on its title; enter
// again its row's actions; i or esc closes it. Below 100 a popup over the list. No filter here: letters are keys.
test("/factory: enter or i the selected row's inspector, a centred panel; enter again its actions; no filter", async () => {
  const wide = await line({ width: 230 })
  await wide.until('the line box beside', (s) => s.includes('line · host slots'))
  await wide.keys('j') // past its needs-you header
  await wide.keys('Enter')
  await wide.until(
    'the inspector over the screen',
    (s) =>
      /┌─ ENG-161 · fix it ─+ esc ─┐/.test(s)
      && /│ why +/.test(s)
      && /│ path +/.test(s)
      && s.includes('enter its actions')
      && s.includes('line · host slots'), // the column stays under it
  )
  await wide.keys('Enter')
  await wide.until('its actions', (s) => s.includes('q Queue again · p To PR · d Drop'))
  await wide.keys('Escape')
  const h = await line({ width: 140 })
  await h.type('i') // its needs-you header: no item, nothing to inspect
  expect(await h.settled()).not.toContain('esc ─┐')
  await h.keys('j')
  await h.type('i')
  await h.until('its panel', (s) => /ENG-161 · fix it ─+ esc ─┐/.test(s))
  await h.type('i')
  await h.until('closed', (s) => !/ENG-161 · fix it ─+ esc/.test(s))
  // k moves back up; letters are keys, never a filter
  await h.keys('k')
  await h.type('xyz')
  expect(await h.settled()).not.toContain('xyz')
  const small = await line({ width: 90 })
  await small.keys('Down', 'Enter')
  await small.until('its popup', (s) => s.includes('Inspector · ') && /│why +/.test(s))
})

// DD-129: L the legend, a panel centred over the screen (at 172+ it shows in its column too), else a popup over the
// list; L again hides it.
test('/factory: L the legend, over the screen or the list, and back', async () => {
  const wide = await line({ width: 230 })
  await wide.until('the line box beside', (s) => s.includes('line · host slots'))
  await wide.type('L')
  await wide.until(
    'the legend over it',
    (s) =>
      /┌─ What the marks mean ─+ esc ─┐/.test(s)
      && /│ ● ◉ ! ● ◐ ○ +stage pips/.test(s)
      && /│ ↺ ↺ ↺ +a step again/.test(s)
      && s.includes('L or esc close'),
  )
  await wide.type('L')
  await wide.until('the line box again', (s) => !s.includes('What the marks mean'))
  const h = await line({ width: 90 })
  await h.type('L')
  await h.until('its popup', (s) => s.includes('What the marks mean') && /⛔ +blocked on another ticket/.test(s))
  await h.type('L')
  await h.until('the line', (s) => !s.includes('What the marks mean') && /─ needs you/.test(s))
})

// DD-119, DD-140, DD-142: A halts the whole line (each project of each connected host), A again resumes it; stopped,
// the frame is red, the status row says halted and the andon's row is the red band: who, when and what the halt holds.
// R brings the out providers back (factory.providerResume).
test('/factory: A halts and resumes the whole line; stopped, a red frame and the band; R resumes a provider', async () => {
  mockOut.push({
    host: 'local',
    out: { key: 'claude:me', agent: 'claude', account: 'me', until: Date.now() + 600_000, reason: '529', waits: 1 },
  })
  try {
    const h = await line({ width: 100 })
    await h.until('the provider out', (s) => s.includes('⚠ claude me out on local until'))
    const red = async () =>
      (await h.spans()).lines[0]!.spans.some((c) => c.fg.toInts().slice(0, 3).join() === hex(C.err).join()) // the top border
    expect(await red()).toBe(false)
    const halts = () => h.calls.filter(([, m]) => m === 'factory.halt')
    const all = (on: boolean): [string, string, unknown][] => [
      ['local', 'factory.halt', { project: 'p1', on }],
      ['server-1', 'factory.halt', { project: 'p2', on }],
    ]
    await h.type('A')
    await h.until('the band', (s) => /■ halted │\n│ ■ LINE STOPPED by you \d\d:\d\d — no new starts/.test(s))
    expect(halts()).toEqual(all(true)) // each project of each host
    expect(await red()).toBe(true)
    await h.type('A')
    await h.until('running again', (s) => !s.includes('LINE STOPPED') && /● running │/.test(s))
    expect(halts().slice(2)).toEqual(all(false))
    expect(await red()).toBe(false)
    await h.type('R')
    await h.until('the provider back', (s) => !s.includes('⚠ claude me out'))
    expect(h.calls.filter(([, m]) => m === 'factory.providerResume')).toEqual([
      ['local', 'factory.providerResume', { key: 'claude:me' }],
    ])
  } finally {
    mockOut.length = 0
  }
})

// DD-142: a host's row in the line box opens its panel (as H), centred over the screen, its rows as the design.
test("/factory: H a host's panel, centred over the screen, esc on its title", async () => {
  const h = await line({ width: 140 })
  await h.type('H')
  await h.until(
    'its panel',
    (s) => /┌─ local ─+ esc ─┐/.test(s) && /│ slots +host 4\/– shared · demo 4\/1/.test(s), // its machine's rows: factory.test.ts hostPanel
  )
})
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
