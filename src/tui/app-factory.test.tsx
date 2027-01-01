import { expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

async function page() {
  const h = await appHarness({ width: 150, height: 48, prefs: { labs: ['factory'] } })
  await h.until('the workspaces', (s) => s.includes('Request loggin'))
  await h.keys('C-k')
  await h.type('factory')
  await h.until('the palette row', (s) => s.includes('/factory'))
  await h.keys('Enter')
  await h.until('the page', (s) => s.includes('Needs you') && s.includes('ENG-16'))
  return h
}
type H = Awaited<ReturnType<typeof page>>
const sent = (h: H) => h.calls.filter(([, m]) => /^factory\.(act|enqueue)$/.test(m)).map(([, m, p]) => [m, p])
// The selected need is the one unfolded: its keys are on a line of its bar.
async function to(h: H, re: RegExp) {
  const at = (s: string) =>
    s.split('\n').some((l) => l.includes('▌') && re.test(l))
    || s.split('\n').some((l) => l.includes('› ') && re.test(l))
  for (let n = 0; n < 40 && !at(await h.frame()); n++) await h.keys('Down')
  await h.until('it is selected', at)
}

test('/factory: y accepts, b returns with a note, 1 answers, m drops after a yes', async () => {
  const h = await page()
  await h.until('the first need, unfolded', (s) => s.includes('y Accept') && s.includes('b Return'))
  await h.keys('b')
  await h.until('its note', (s) => s.includes('enter save'))
  await h.keys('Escape')
  await h.until('the page again', (s) => s.includes('y Accept'))
  await h.keys('y', 'y') // a second press sends nothing more
  await h.until('accepted', (s) => !s.includes('y Accept'))
  expect(sent(h)).toEqual([['factory.act', expect.objectContaining({ key: 'ENG-160', act: { do: 'sign' } })]])

  await to(h, /ENG-164/)
  await h.keys('b')
  await h.until('its note', (s) => s.includes('enter save'))
  await h.type('name the cache')
  await h.keys('Enter')
  await h.until('sent back', (s) => !s.includes('enter save'))
  expect(sent(h).at(-1)).toEqual(['factory.act', expect.objectContaining({ key: 'ENG-164' })])
  expect(JSON.stringify(sent(h).at(-1))).toContain('name the cache')

  await to(h, /ENG-166/)
  await h.keys('1')
  await h.until('answered', (s) => s.includes('Needs you') && !/▌.*ENG-166/.test(s))
  expect(sent(h).at(-1)).toEqual(['factory.act', expect.objectContaining({ key: 'ENG-166' })])

  const n = sent(h).length
  await to(h, /ENG-161/)
  await h.keys('m')
  await h.until('its menu', (s) => s.includes('Open ticket'))
  await h.type('Remove')
  await h.keys('Enter')
  await h.until('asked first', (s) => !s.includes('Open ticket') && s.includes('ENG-161'))
  expect(sent(h)).toHaveLength(n)
  h.later(400)
  await h.keys('y')
  await h.until('gone', (s) => s.includes('Needs you') && !/▌.*ENG-161/.test(s))
  expect(sent(h).at(-1)).toEqual(['factory.act', expect.objectContaining({ key: 'ENG-161', act: { do: 'drop' } })])
}, 30_000)

test('/factory: the field gives a ticket and asks the foreman; P pauses every project and resumes it', async () => {
  const h = await page()
  const field = async (text: string) => {
    await h.keys('/')
    await h.until('the field', (s) => s.includes('enter save'))
    await h.type(text)
    await h.keys('Enter')
    await h.until('sent', (s) => !s.includes('enter save'))
  }
  await field('ENG-142')
  await h.until('whose project', (s) => s.includes('1 demo · 2 app'))
  h.later(400)
  await h.keys('1')
  await h.until('given', (s) => s.includes('ENG-142') && s.includes('All projects'))
  expect(sent(h).at(-1)).toEqual(['factory.enqueue', expect.objectContaining({ key: 'ENG-142' })])
  await field('What goes on?')
  await h.until('the question under the field', (s) => /│ What goes on\?/.test(s))
  expect(h.calls.some(([, m]) => m === 'factory.chat_ask')).toBe(true)

  const halts = () => h.calls.filter(([, m]) => m === 'factory.halt').map(([host, , p]) => [host, p])
  const all = (on: boolean) => [
    ['local', { project: 'p1', on }],
    ['server-1', { project: 'p2', on }],
  ]
  await h.type('P')
  await h.until('paused', (s) => s.includes('The factory is paused'))
  expect(halts()).toEqual(all(true))
  await h.type('P')
  await h.until('on again', (s) => !s.includes('The factory is paused'))
  expect(halts().slice(2)).toEqual(all(false))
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
