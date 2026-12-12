import { expect, test } from 'bun:test'

import { appHarness, fresh } from './app-harness.tsx'
import { C } from './views.tsx'

// The TUI under the pointer in-process (app-harness.tsx): hover tints, clicks on rows, links and ticket keys.

const send = async (h: Awaited<ReturnType<typeof appHarness>>, text: string) => (await h.type(text), h.keys('Enter'))

// A row of the frame by its colours: whether a cell on it has bg (C.selBg) or fg (C.link halfway to white).
// From the palette, not literals: the tokens change with the design.
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const SEL = rgb(C.selBg),
  LIT = rgb(C.link).map((c) => Math.round((c + 255) / 2))
type H = Awaited<ReturnType<typeof appHarness>>
const tinted = async (h: H, y: number, what: 'bg' | 'fg', rgb: number[]) =>
  (await h.spans()).lines[y]!.spans.some((c) => c[what].toInts().slice(0, 3).join() === rgb.join())
// Waits (by frames, as until) for row y to take the tint or lose it.
async function tint(h: H, y: number, what: 'bg' | 'fg', rgb: number[], on = true) {
  for (const end = performance.now() + 2000; performance.now() < end; await Bun.sleep(10))
    if ((await tinted(h, y, what, rgb)) === on) return
  throw new Error(`row ${y} never ${on ? 'took' : 'lost'} ${what} ${rgb}:\n${await h.frame()}`)
}

// Hover: the pointer over a button gives it the selection tone, over a link brightens it; leaving takes both back.
test('the pointer over a button or a link highlights it until it leaves', async () => {
  const h = await appHarness()
  const s = await h.until(
    'the whole demo chat',
    (s) => s.includes('docs/api/http') && s.includes('e2e suite: 48 passed'),
  )
  const lines = s.split('\n')
  expect(await tinted(h, 0, 'bg', SEL)).toBe(false)
  await h.mouse.moveTo(lines[0]!.indexOf('│ + ') + 2, 0) // the tabs' +
  await tint(h, 0, 'bg', SEL)
  await h.mouse.moveTo(70, 3)
  await tint(h, 0, 'bg', SEL, false)

  const y = lines.findIndex((l) => l.includes('docs/api/http'))
  expect(await tinted(h, y, 'fg', LIT)).toBe(false)
  await h.mouse.moveTo(lines[y]!.indexOf('https') + 3, y)
  await tint(h, y, 'fg', LIT)
  await h.mouse.moveTo(70, 3)
  await tint(h, y, 'fg', LIT, false)
})

// Menus and lists by mouse: hovered rows take the selection tone; a click is selecting the row and its key (a slash
// command: tab, inserting it; a workspace row: enter, opening its chat).
test('a slash command and a workspace row highlight under the pointer and act on a click; a ticket key in its chat opens its popup', async () => {
  const h = await fresh() // the other chat's ask line first: arriving between a point and its click, it moves the rows
  const at = (s: string, what: string) => {
    const y = s.split('\n').findIndex((l) => l.includes(what))
    return [s.split('\n')[y]!.indexOf(what) + 2, y] as const
  }
  await h.type('/i') // /import first: the agent's commands come after duckdock's own
  const [sx, sy] = at(await h.until('the slash menu', (s) => /\/init\s+Write/.test(s)), '/init')
  expect(await tinted(h, sy, 'bg', SEL)).toBe(false) // the first command is the picked one
  await h.mouse.moveTo(sx, sy)
  await tint(h, sy, 'bg', SEL)
  await h.mouse.click(sx, sy)
  await h.until('/init in the composer', (s) => /› \/init\s/.test(s) && !/\/init\s+Write/.test(s))

  const [wx, wy] = at(await h.frame(), 'Fix the login redirect loop')
  expect(await tinted(h, wy, 'bg', SEL)).toBe(false)
  await h.mouse.moveTo(wx, wy)
  await tint(h, wy, 'bg', SEL)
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
  const h = await fresh({ speed: 3 }) // the rewound event lands before the Write the turn plays next
  await h.until('the chat', (s) => s.includes('✻ Thought'))
  const k = h.store.state.selected!,
    es = h.store.state.events.get(k)!
  const at = es.at(-1)!.seq + 1
  es.push({ type: 'rewound', to: 1, session: es[0]!.session, seq: at, ts: es.at(-1)!.ts })
  h.store.changed()
  await send(h, '/expand') // it unfolds a clear, not the rewound events: the line alone shows them
  await h.until('expanded', (s) => s.includes('⎿  File created'))
  const toggle = async (line: RegExp) => {
    const rows = (await h.frame()).split('\n'),
      y = rows.findIndex((l) => line.test(l))
    await h.mouse.click(rows[y]!.search(line) + 1, y)
  }
  await h.until('folded', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes('✻ Thought'))
  await toggle(/▸ \d+ rewound events — show/)
  await h.until('shown', (s) => /▾ \d+ rewound events — hide/.test(s) && s.includes('✻ Thought'))
  await toggle(/▾ \d+ rewound events — hide/)
  await h.until('hidden again', (s) => /▸ \d+ rewound events — show/.test(s) && !s.includes('✻ Thought'))
})
