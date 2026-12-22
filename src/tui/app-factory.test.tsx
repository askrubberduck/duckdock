import { expect, test } from 'bun:test'

import { mockOut } from '../client/mock.ts'
import { appHarness } from './app-harness.tsx'

// /factory in-process (app-harness.tsx), its lab on: the demo's line (mock: local's and server-1's demo projects) as
// the design-factory-floor §6 screen; a ticket's card and its acts; a ticket's readiness card. The layout and the acts
// themselves: items/factory.test.ts.
type H = Awaited<ReturnType<typeof appHarness>>
async function line() {
  const h = await appHarness({ width: 160, height: 48, prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until(
    'the feed',
    (s) => /LINE RUN · WORK \d/.test(s) && s.includes('ENG-16') && s.includes('The foreman leads'),
  )
  await h.keys('Tab')
  await h.until('the line', (s) => /QUEUE \d/.test(s))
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

// The line's counts on top, the YOU strip's first three and +N, the Floor's stations.
test('/factory: the counts of the line, the YOU strip capped, the stations', async () => {
  const h = await line()
  const s = await h.until('the strip', (x) => /\+\d+ more/.test(x))
  expect(s).toMatch(/YOU \d+ · WAIT \d+ · FAIL \d+/)
  expect(s.split('\n').filter((l) => /^│ [› ]YOU /.test(l))).toHaveLength(3)
  for (const x of ['GATE', 'QUEUE', 'BUILD', 'CHECK', 'INSPECT', 'REVIEW', 'MERGE', 'HELD', 'RELEASE'])
    expect(s).toMatch(new RegExp(`${x} \\d+`))
})

// m: the numbers over the screen, read only while they show (factory.metrics); esc closes them.
test('/factory: m reads the numbers and shows them; esc closes them', async () => {
  const h = await line()
  const read = () => h.calls.filter(([, m]) => m === 'factory.metrics').length
  expect(read()).toBe(0)
  await h.keys('m')
  await h.until('the numbers', (x) => x.includes('OUTCOMES') && /CPU\s+\d+%/.test(x))
  expect(read()).toBeGreaterThan(0)
  await h.keys('Escape')
  await h.until('closed', (x) => !x.includes('OUTCOMES') && x.includes('LINE RUN'))
})

// A: the whole line halted (each project of each connected host) and LINE STOP; A again resumes it. R
// brings the out providers back (factory.providerResume); out, the board says it.
test('/factory: A halts and resumes the whole line; R resumes a provider', async () => {
  mockOut.push({
    host: 'local',
    out: { key: 'claude:me', agent: 'claude', account: 'me', until: Date.now() + 600_000, reason: '529', waits: 1 },
  })
  try {
    const h = await line()
    await h.until('the provider out', (s) => s.includes('· CLAUDE OUT'))
    const halts = () => h.calls.filter(([, m]) => m === 'factory.halt')
    const all = (on: boolean): [string, string, unknown][] => [
      ['local', 'factory.halt', { project: 'p1', on }],
      ['server-1', 'factory.halt', { project: 'p2', on }],
    ]
    await h.type('A')
    await h.until('stopped', (s) => s.includes('LINE STOP ·'))
    expect(halts()).toEqual(all(true))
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
  await h.until("the foreman's draft", (s) => s.includes('Put `legacy_id` last.'))
  await h.keys('C-u')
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

// f on a ticket: its readiness card, as the app's; p puts a ready one on the line by key, open blockers alone still
// offer p (it waits for them, queued).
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
    (s) => s.includes('waits for ENG-142') && s.includes('p put on the line'),
  )
  await h.keys('Escape') // the card nests under the ticket's page
  await h.until('the page again', (s) => !s.includes('p put on the line') && s.includes('ENG-151 · Todo'))
  h.later(1100) // not an esc esc
  await h.keys('Escape', 'Escape') // esc esc: all closed
  await h.until('all closed', (s) => !s.includes('ENG-151 · Todo') && !s.includes('ENG-151 Rate-limit'))
  await h.keys('T')
  await h.until('the tickets list', (s) => s.includes('ENG-142 Fix the login redirect loop'))
  await h.keys('Right')
  await h.until('the ticket', (s) => s.includes('ENG-142 · In Progress'))
  h.later(400)
  await h.keys('f')
  await h.until('its card', (s) => s.includes('p put on the line'))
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
