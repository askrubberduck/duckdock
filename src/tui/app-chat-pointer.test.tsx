import { expect, test } from 'bun:test'

import { appHarness, fresh } from './app-harness.tsx'

// The TUI under the pointer in-process (app-harness.tsx): clicks on rows, links and ticket keys.

const send = async (h: Awaited<ReturnType<typeof appHarness>>, text: string) => (await h.type(text), h.keys('Enter'))

// Menus and lists by mouse: a click is selecting the row and its key (a slash
// command: tab, inserting it; a workspace row: enter, opening its chat).
test('a slash command and a workspace row act on a click; a ticket key in its chat opens its popup', async () => {
  const h = await fresh() // the other chat's ask line first: arriving between a point and its click, it moves the rows
  const at = (s: string, what: string) => {
    const y = s.split('\n').findIndex((l) => l.includes(what))
    return [s.split('\n')[y]!.indexOf(what) + 2, y] as const
  }
  await h.type('/i') // /import first: the agent's commands come after duckdock's own
  const [sx, sy] = at(await h.until('the slash menu', (s) => /\/init\s+Write/.test(s)), '/init')
  await h.mouse.click(sx, sy)
  await h.until('/init in the composer', (s) => /› \/init\s/.test(s) && !/\/init\s+Write/.test(s))

  const [wx, wy] = at(await h.frame(), 'Fix the login redirect loop')
  await h.mouse.click(wx, wy)
  await h.until(
    'its chat open',
    (s) => /»\s+1\s+\S?\s*Fix the login redirect loop │/.test(s) && /│›\s+\S?\s*Fix the login redirect loop/.test(s),
  )

  // DD-177: a known ticket key in its chat is a link; a click on it opens the ticket's popup. SHA-256 stays text.
  await h.keys('Tab') // the click left the workspaces list focused: its composer
  await send(h, 'see ENG-142 and SHA-256')
  // Where the key is now (the agent's reply moves the rows): a click there, again till its popup shows.
  const key = (s: string, word: string) => {
    const y = s.split('\n').findIndex((l) => l.includes('❯ see ENG-142'))
    return [s.split('\n')[y]!.indexOf(word) + 2, y] as const
  }
  const s = await h.until('the message', (s) => s.includes('❯ see ENG-142 and SHA-256'))
  if (s.includes('ENG-142 · In Progress')) throw new Error(`the ticket popup before any click:\n${s}`)
  for (let i = 0; i < 20 && !(await h.frame()).includes('ENG-142 · In Progress'); i++) {
    const f = await h.until('the message', (s) => s.includes('❯ see ENG-142'))
    await h.mouse.click(...key(f, 'ENG-142'))
    await h.until('the ticket popup', (s) => s.includes('ENG-142 · In Progress'), 100).catch(() => {})
  }
  await h.until('the ticket popup', (s) => s.includes('ENG-142 · In Progress'))
})

// A popup owns the mouse: a click on a row behind it neither selects that row nor presses the popup's enter
// (the new-chat form, its host choice focused, would send itself).
test('a click behind the new-chat form leaves the form and the selection alone', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Fix the login redirect loop'))
  await h.type('/new')
  await h.keys('Enter')
  const f = await h.until('the new-chat form', (s) => s.includes('─new chat─') && /│\s+host\s/.test(s))
  await h.mouse.click(
    65,
    f.split('\n').findIndex((l) => /│\s+host\s/.test(l)),
  )
  const s0 = await h.until('its host choice focused', (s) => /›\s+host\s/.test(s))
  const y = s0.split('\n').findIndex((l) => l.includes('Fix the login redirect loop'))
  await h.mouse.click(s0.split('\n')[y]!.indexOf('Fix') + 2, y)
  const s = await h.settled()
  expect(s).toContain('─new chat─') // not sent
  expect(s).not.toMatch(/│›\s+Fix the login redirect loop/) // not selected
  expect(h.calls.some(([, m]) => m === 'session.create')).toBe(false)
})

// DD-88: after a reset, the rewound events' line shows them and hides them again, a click each; /expand too.
test("a reset chat: the rewound events' line shows them, then hides them again", async () => {
  const { createMockClient, mockLimits } = await import('../client/mock.ts')
  mockLimits.speed = 10
  const client = createMockClient()
  const h = await fresh({ client })
  const reply = 'See Bun.serve'
  await h.until('the completed turn', (s) => s.includes(reply) && s.includes('turn 1 done'))
  const first = h.store.state.events.get(h.store.state.selected!)![0]!
  await client.call('local', 'session.rewind', { session: first.session, seq: first.seq })
  await send(h, '/expand') // it unfolds a clear, not the rewound events: the line alone shows them
  const toggle = async (line: RegExp) => {
    const rows = (await h.frame()).split('\n'),
      y = rows.findIndex((l) => line.test(l))
    await h.mouse.click(rows[y]!.search(line) + 1, y)
  }
  await h.until('folded', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes(reply))
  await toggle(/▸ \d+ rewound events — show/)
  await h.until('shown', (s) => s.includes(reply))
  await send(h, '/top')
  await h.until('the hide control', (s) => /▾ \d+ rewound events — hide/.test(s))
  await toggle(/▾ \d+ rewound events — hide/)
  await h.until('hidden again', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes(reply))
})
