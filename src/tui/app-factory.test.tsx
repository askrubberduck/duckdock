import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { mockOut } from '../client/mock.ts'
import { appHarness, PREFS_DIR } from './app-harness.tsx'
import { C } from './views.tsx'

// /factory in-process (app-harness.tsx), its lab on: the demo's line (mock: local's and server-1's demo projects) as
// the design-factory-floor §6 screen; a ticket's card and its acts; a ticket's readiness card. The layout and the acts
// themselves: items/factory.test.ts.
type H = Awaited<ReturnType<typeof appHarness>>
async function line(o: { width?: number; height?: number; labs?: string[] } = {}) {
  const h = await appHarness({ width: o.width ?? 160, height: o.height ?? 48, prefs: { labs: o.labs ?? ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until('the line', (s) => /LINE RUN · WORK \d/.test(s) && s.includes('ENG-16'))
  return h
}
// j down to the ticket the pattern finds selected (›), then its card.
async function to(h: H, re: RegExp) {
  for (let i = 0; i < 40 && !re.test(await h.frame()); i++) await h.keys('j')
  await h.until('its ticket picked', (s) => re.test(s))
  await h.keys('Enter')
  await h.until('its card', (s) => s.includes('i details ›'))
}
// A choice's letter right after it opened is ignored (CONFIRM_DELAY): pressed then, nothing changes and no factory
// action is called; then it counts. Only factory.* writes: the live demo's reads go on.
const acts = (h: H) => h.calls.filter(([, m]) => m.startsWith('factory.') && !/^factory\.(list|ready|reviews)$/.test(m))
async function pick(h: H, key: string, still: string) {
  await h.idle()
  const n = acts(h).length
  await h.keys(key)
  expect(await h.settled()).toContain(still)
  expect(acts(h).slice(n)).toEqual([])
  h.later(400)
  await h.keys(key)
}
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))

// The board line on top (zero cells dim, never hidden), the YOU strip's first three and +N, the Floor's stations as
// columns at 160; the same text at 100 a list by station. Saved as the design's snapshots.
test('/factory: the board line, the YOU strip capped, the Floor as columns at 160 and a list at 100', async () => {
  const h = await line()
  const s = await h.until('the strip', (x) => /\+\d+ more/.test(x))
  const ls = s.split('\n')
  expect(ls[1]).toMatch(/^│ LINE RUN · WORK \d+\/\S+ · YOU \d+ · WAIT \d+ · FAIL \d+ +│$/)
  expect(ls.filter((l) => /^│ [› ]YOU [A-Z]+-\d+ · /.test(l))).toHaveLength(2)
  expect(ls.filter((l) => /^│ [› ]YOU v[\d.]+ · sign off /.test(l))).toHaveLength(1) // its project's, over the +N
  expect(s).toMatch(
    /GATE \d+ +QUEUE \d+ +BUILD \d+ +CHECK \d+ +INSPECT \d+ +REVIEW \d+ +MERGE \d+ +HELD \d+ +RELEASE \d+/,
  )
  expect(s).toMatch(/KEPT \d+ · FAILED \d+/)
  expect(s).toContain('[Floor]  Board')
  expect(s).toMatch(/\n│ j\/k ↑↓ move  .*  esc back +│\n└/) // tui.factoryKeys on the frame's last line (M42)
  writeFileSync('/tmp/dd144-tui-160x48.txt', s)
  const n = await line({ width: 100, height: 40 })
  const x = await n.until('the list', (y) => /\n│ QUEUE +│/.test(y) && /\n│ {4}ENG-162 +#\d in queue/.test(y))
  expect(x).toMatch(/\n│ CHECK +idle/)
  expect(x).toMatch(/\n│ j\/k ↑↓ move  .*│\n└/) // the keys cut to the narrower frame, still its last line
  writeFileSync('/tmp/dd144-tui-100x40.txt', x)
})

// tab (or v) the Board: the phase columns; tab again the Floor; j/k move, enter a card.
test('/factory: tab the Board, its phase columns; v the Floor again', async () => {
  const h = await line()
  await h.keys('Tab')
  const s = await h.until('the board', (x) => x.includes(' Floor  [Board]'))
  expect(s).toMatch(/BACKLOG \d+ +GATE \d+ +QUEUE \d+ +WORK \d+ +REVIEW \d+ +MERGE \d+ +HELD \d+ +END \d+/)
  writeFileSync('/tmp/dd144-tui-160x48-board.txt', s)
  await h.keys('v')
  await h.until('the floor', (x) => x.includes('[Floor]  Board'))
})

// ?: the vocabulary, over the screen; ? or esc closes it, esc again leaves the screen.
test('/factory: ? the legend of the vocabulary, esc closes it', async () => {
  const h = await line({ width: 100, height: 40 })
  await h.keys('?')
  await h.until(
    'the legend',
    (s) =>
      /What the marks mean ─+ esc/.test(s)
      && /GATE +waits for a verdict/.test(s)
      && /YOU +waits for you/.test(s)
      && /h +Open card › Halt · Resume/.test(s),
  )
  await h.keys('Escape')
  await h.until('closed', (s) => !s.includes('What the marks mean') && s.includes('LINE RUN'))
})

// m: the numbers over the screen, read only while they show (factory.metrics, factory.route, host.system), the same
// sections and codes as the app's ⚙; esc closes them. Saved as the design's snapshot.
test('/factory: m the numbers, the sections in their order; esc closes them', async () => {
  const h = await line({ width: 160, height: 48 })
  const read = () => h.calls.filter(([, m]) => m === 'factory.metrics').length
  expect(read()).toBe(0)
  await h.keys('m')
  const s = await h.until(
    'the numbers',
    (x) => /Factory ─+ esc/.test(x) && x.includes('HOSTS') && /CPU\s+\d+%\s+\d+%/.test(x),
  )
  expect(read()).toBeGreaterThan(0)
  const at = (w: string) => s.indexOf(w)
  expect(['OUTCOMES', 'SPEND', 'QUALITY', 'AUTONOMY', 'ROUTER', 'HOSTS'].map(at)).toEqual(
    ['OUTCOMES', 'SPEND', 'QUALITY', 'AUTONOMY', 'ROUTER', 'HOSTS'].map(at).sort((a, b) => a - b),
  )
  expect(s).toMatch(/kept \d+\/\d+ · \d+–\d+%/) // k/n and its interval, never a bare percent
  expect(s).toMatch(/week \$[\d.]+ \/ \$[\d.]+ [█░]+/)
  expect(s).not.toContain('gpu') // the mock's host has none
  writeFileSync('/tmp/metrics-tui.txt', s)
  await h.keys('Escape')
  await h.until('closed', (x) => !x.includes('OUTCOMES') && x.includes('LINE RUN'))
})

// A: the whole line halted (each project of each connected host), the frame red and LINE STOP; A again resumes it. R
// brings the out providers back (factory.providerResume); out, the board says it.
test('/factory: A halts and resumes the whole line, a red frame; R resumes a provider', async () => {
  mockOut.push({
    host: 'local',
    out: { key: 'claude:me', agent: 'claude', account: 'me', until: Date.now() + 600_000, reason: '529', waits: 1 },
  })
  try {
    const h = await line({ width: 100, height: 40 })
    await h.until('the provider out', (s) => s.includes('· CLAUDE OUT'))
    const red = async () =>
      (await h.spans()).lines[0]!.spans.some((c) => c.fg.toInts().slice(0, 3).join() === hex(C.err).join()) // the top border
    expect(await red()).toBe(false)
    const halts = () => h.calls.filter(([, m]) => m === 'factory.halt')
    const all = (on: boolean): [string, string, unknown][] => [
      ['local', 'factory.halt', { project: 'p1', on }],
      ['server-1', 'factory.halt', { project: 'p2', on }],
    ]
    await h.type('A')
    await h.until('stopped', (s) => s.includes('LINE STOP ·'))
    expect(halts()).toEqual(all(true))
    expect(await red()).toBe(true)
    await h.type('A')
    await h.until('running again', (s) => s.includes('LINE RUN ·'))
    expect(halts().slice(2)).toEqual(all(false))
    await h.type('R')
    await h.until('the provider back', (s) => !s.includes('CLAUDE OUT'))
    expect(h.calls.filter(([, m]) => m === 'factory.providerResume')).toEqual([
      ['local', 'factory.providerResume', { key: 'claude:me' }],
    ])
  } finally {
    mockOut.length = 0
  }
})

// A strip entry's card: KEY · project · kind, its title, PHASE COND DETAIL, its history; esc back to the screen.
test('/factory: enter on a strip entry its card, the head, PHASE COND DETAIL and history; esc back', async () => {
  const h = await line()
  await h.until('the first entry picked', (s) => /│ ›YOU [A-Z]+-\d+ · /.test(s))
  await h.keys('Enter')
  const s = await h.until('its card', (x) => x.includes('History'))
  expect(s).toMatch(/palette › Factory › [A-Z]+-\d+ · demo · \w+/)
  expect(s).toMatch(/│(INSPECT|BUILD|REVIEW|GATE|MERGE|RELEASE) +YOU {2}\S/)
  expect(s).toContain('i details ›')
  writeFileSync('/tmp/dd144-tui-160x48-card.txt', s)
  await h.keys('Escape')
  await h.until('the screen', (x) => !x.includes('i details ›') && x.includes('LINE RUN'))
})

// The strip folded to its first entries: enter on +N unfolds it in place, on fewer it folds again.
test('/factory: enter on +N unfolds the strip, the screen stays', async () => {
  const h = await line()
  const strip = (s: string) => s.split('\n').filter((l) => /^│ [› ]YOU /.test(l)).length
  expect(strip(await h.until('the strip', (s) => /\+\d+ more/.test(s)))).toBe(3)
  for (let i = 0; i < 3; i++) await h.keys('j')
  await h.keys('Enter')
  const s = await h.until('unfolded', (x) => x.includes('fewer ‹') && x.includes('LINE RUN'))
  expect(strip(s)).toBe(Number(/YOU (\d+) ·/.exec(s)![1])) // as many as it counts
  await h.keys('Enter')
  await h.until('folded', (x) => /\+\d+ more/.test(x) && strip(x) === 3)
})

// A ticket's card and its act, one card after another on one screen. A dispute's facts (criterion, the builder's why, the reviewer's evidence), k keeps it; a delivered
// document in the approval block, a accepts it; a gate proposal, g lets it go; a PR's accept on its sha (M6); the
// release candidate's sign-off (R5); a builder's question, a answers it; c sets a queued ticket's
// class; h halts its project alone, last.
test("/factory: a card's act each: keep a dispute, accept a document and a PR, go, sign off, answer, class, halt", async () => {
  const h = await line()
  const back = () => h.until('back to the screen', (s) => !s.includes('i details ›') && s.includes('LINE RUN'))
  // the screen again (a card the act left open closed), k up to the ticket, else j down to it (to), its card
  const card = async (re: RegExp) => {
    if ((await h.settled()).includes('i details ›')) (await h.keys('Escape'), await back())
    for (let i = 0; i < 40 && !re.test(await h.frame()); i++) await h.keys('k')
    await to(h, re)
  }
  const did = (p: object) => expect(acts(h)).toContainEqual(['local', 'factory.act', expect.objectContaining(p)])

  await to(h, /›(YOU )?ENG-167/)
  await h.until(
    "the dispute's facts",
    (s) =>
      s.includes('⚖ The builder disputes c2')
      && s.includes('the export runs under 1 s for 10k rows')
      && s.includes('speed is another ticket')
      && s.includes("The reviewer's evidence")
      && s.includes('timed 1.8 s on the fixture')
      && s.includes('k Keep · d Drop the criterion'),
  )
  await pick(h, 'k', 'k Keep')
  await back()
  did({ key: 'ENG-167', act: { do: 'keep' } })

  await card(/›(YOU )?ENG-164/)
  await h.until(
    'its document',
    (s) =>
      s.includes('│ why are logins slow?')
      && s.includes('Cache the lookup per request.')
      && s.includes('a Accept · r Reject'),
  )
  await pick(h, 'a', 'a Accept · r Reject')
  await h.until('back to the screen', (s) => !s.includes('a Accept · r Reject') && s.includes('LINE RUN'))
  did({ key: 'ENG-164', act: { do: 'choose', outcome: 'accept' } })

  await card(/›(YOU )?FP-1\b/)
  await h.until('its acts', (s) => s.includes('g Go') || s.includes('g Let it go'))
  await pick(h, 'g', 'k ')
  await h.until('back to the screen', (s) => !s.includes('i details ›'))
  did({ key: 'FP-1', act: { do: 'go' } })

  await card(/›(YOU )?ENG-160/)
  await h.until('its accept', (s) => /a Accept [0-9a-f]{12}/.test(s))
  await pick(h, 'a', 'a Accept')
  await back()
  did({ key: 'ENG-160', act: { do: 'sign' } })

  await card(/›(YOU )?ENG-158/)
  await h.until('its sign-off', (s) => s.includes('l Sign off release'))
  await pick(h, 'l', 'l Sign off')
  await back()
  expect(acts(h)).toContainEqual(['local', 'factory.release_signoff', expect.objectContaining({ project: 'p1' })])

  await card(/›(YOU )?ENG-166/)
  await h.until('its question', (s) => s.includes('a Answer'))
  await pick(h, 'a', 'a Answer')
  await h.until('the answer line', (s) => s.includes('enter save'))
  await h.type('keep them')
  await h.keys('Enter')
  await h.until('answered', (s) => !s.includes('enter save'))
  did({ key: 'ENG-166', act: { do: 'answer', text: 'keep them' } })

  await card(/›ENG-162/)
  await pick(h, 'c', 'c Class: standard')
  await h.until('its classes', (s) => s.includes('1 light · 2 standard · 3 deep'))
  h.later(400)
  await h.keys('3')
  await h.until('back to its card', (s) => !s.includes('1 light · 2 standard') && s.includes('i details ›'))
  expect(h.calls).toContainEqual([
    'local',
    'factory.act',
    expect.objectContaining({ key: 'ENG-162', act: { do: 'class', class: 'deep' } }),
  ])
  await card(/›ENG-162/) // opened again: its choices new, a letter right after ignored
  await pick(h, 'h', 'h Halt')
  await h.until('back to the screen', (s) => !s.includes('i details ›'))
  expect(h.calls.filter(([, m]) => m === 'factory.halt')).toEqual([
    ['local', 'factory.halt', { project: 'p1', on: true }],
  ])
}, 30_000)

// Its lab turned off elsewhere (the app writes the same prefs file): the open screen closes.
test('/factory closes once its lab is turned off elsewhere', async () => {
  const h = await line()
  writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ labs: [] }))
  await h.until('closed', (s) => !s.includes('LINE RUN'))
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

// The host popup's factory settings (its lab on), as the app's page: a host group's slots, set on each of its hosts.
test("factory settings from the host popup: the policy rows, then a group's slots on its hosts", async () => {
  const h = await appHarness({ prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('Tab', 'H')
  await h.until('the host popup', (s) => s.includes('Factory settings'))
  await h.type('Factory settings')
  await h.keys('Enter')
  await h.until('its rows', (s) => s.includes('Factory settings · local') && s.includes('Builder model'))
  await h.type('Main · 2')
  await h.keys('Enter')
  await h.until('its choice', (s) => s.includes('a By project'))
  h.later(400)
  await h.keys('3')
  await h.until('the slots', () => h.calls.some(([, m]) => m === 'settings.setHost'))
  expect(h.calls.filter(([, m]) => m === 'settings.setHost').map(([host, , p]) => [host, p])).toEqual([
    ['local', { patch: { factory: { wip: 3 } } }],
    ['server-1', { patch: { factory: { wip: 3 } } }],
  ])
})
