import { expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// The chats layout (Project.layout) in the projects panel: notes (no git) lists its chats, demo (git) its workspaces;
// n starts a chat by the layout and by git, through startChat.
type H = Awaited<ReturnType<typeof appHarness>>
const created = (h: H, m: string) => h.calls.filter(([, x]) => x === m).map(([, , p]) => p)
// The panel focused, its cursor walked down (or up) to the row matching re.
async function to(h: H, re: RegExp, key = 'Down', tab = true) {
  if (tab) await h.keys('Tab')
  for (let i = 0; i < 16 && !re.test(await h.frame()); i++) await h.keys(key)
  expect(await h.frame()).toMatch(re)
}

test('a chats-layout project lists its chats, a workspaces one its workspaces; enter opens the chat', async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('Request logging') && s.includes('summarise meeting notes'))
  await h.idle()
  const f = await h.frame()
  expect(f).not.toContain('explain build') // demo's chats stay in its workspaces' tabs
  await to(h, /│›[^│]*summarise meeting notes/)
  await h.keys('d') // a chat's row archives its chat, not its workspace
  await h.until('its confirm', (s) => s.includes('archive chat summarise meeting notes?'))
  await h.keys('Escape')
  await h.keys('Enter')
  await h.until('its head: project › title, no tabs', (s) => /notes › summarise meeting notes/.test(s))
})

test('n in a project without git: the new-chat form in its folder at once, sent through startChat', async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('summarise meeting notes'))
  await h.idle()
  await to(h, /│›[^│]*summarise meeting notes/)
  await h.keys('n')
  await h.until('the form, at the folder', (s) => s.includes('─new chat─') && s.includes('Project folder'))
  expect(await h.frame()).not.toContain('Where') // no picker outside git
  await h.type('hello')
  await h.keys('Enter')
  await h.until('sent', () => created(h, 'session.create').length > 0)
  expect(created(h, 'session.create')[0]).toMatchObject({ workspace: 'n001', prompt: 'hello' })
  expect(created(h, 'workspace.create')).toEqual([]) // the folder workspace there already
})

test('v turns demo to the chats layout; n there asks where: a workspace picked, or a new one made with the chat', async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('Request logging'))
  await h.idle()
  await to(h, /│›[^│]*▾ demo/, 'Up') // local's
  await h.keys('v')
  await h.until('demo lists its chats', (s) => s.includes('explain build') && s.includes('dd/a3f9'))
  expect(created(h, 'settings.setLocal').at(-1)).toMatchObject({ patch: { layout: 'chats' } })
  await h.keys('n')
  await h.until('where', (s) => s.includes('New chat · demo') && s.includes('Workspace…'))
  await h.keys('Down', 'Enter')
  await h.until('the workspaces', (s) => s.includes('Request logging') && s.includes('dd/a3f9'))
  await h.type('Request')
  await h.keys('Enter')
  await h.until('the form there', (s) => s.includes('› new chat') && s.includes('[Request logging]'))
  await h.keys('Enter')
  await h.until('sent there', () => created(h, 'session.create').length === 1)
  expect(created(h, 'session.create')[0]).toMatchObject({ workspace: 'a3f9' })
  await h.until('the chat open', (s) => /demo › a3f9/.test(s)) // titled by its id till its first send
  await h.keys('Tab', 'n', 'Down', 'Down', 'Enter')
  await h.until('new workspace', (s) => s.includes('[New branch]'))
  await h.type('tidy')
  await h.keys('Enter')
  await h.until('the form', (s) => s.includes('› new chat') && s.includes('[New workspace tidy]'))
  expect(created(h, 'workspace.create')).toEqual([]) // made as the chat starts
  await h.type('go')
  await h.keys('Enter')
  await h.until('sent', () => created(h, 'session.create').length === 2)
  expect(created(h, 'workspace.create')).toEqual([expect.objectContaining({ mode: 'worktree', name: 'tidy' })])
  await h.until('its row, branch dim at its end', (s) => /go\s.*tidy/.test(s))
}, 20_000)

// R1-1: a workspace opened from the palette in the chats layout has no row: the row that shows it (nav.ts shownRow),
// here the empty project's, so the next keys act on it, not on the chat open before.
test("a chats-layout project's workspace picked in the palette selects its row: n then acts there", async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('summarise meeting notes'))
  await h.idle()
  await to(h, /│›[^│]*summarise meeting notes/)
  await h.keys('d')
  await h.until('its confirm', (s) => s.includes('archive chat summarise meeting notes?'))
  h.later(400)
  await h.keys('y')
  await h.until('notes empty', (s) => s.includes('No chats · n new chat'))
  // the archived chat stays open, its row in Archived: back to the panel, then up to demo's
  for (let i = 0; i < 4 && !(await h.frame()).includes('» workspaces'); i++) await h.keys('Tab')
  await to(h, /│›[^│]*Request logging/, 'Up', false)
  await h.keys('C-k')
  await h.type('notes')
  await h.until('its workspace in the palette', (s) => /workspace\s*│/.test(s) && s.includes('notes'))
  await h.keys('Enter')
  await h.until('the notes row', (s) => /│›[^│]*▸? ?notes/.test(s) && !s.includes('palette'))
  await h.keys('n')
  await h.until('the form, at notes', (s) => s.includes('new chat─') && s.includes('[Project folder]'))
  expect(await h.frame()).not.toContain('New workspace in demo')
}, 20_000)

// R1-2: ← → and M-1…9 step through the project's chats in panel order (chatRows), not the one row's chat.
test('in the chats layout ← → and M-digit walk the project chats', async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('Request logging'))
  await h.idle()
  await to(h, /│›[^│]*▾ demo/, 'Up')
  await h.keys('v')
  await h.until('demo lists its chats', (s) => s.includes('explain build'))
  // demo's chats in panel order (nav.ts chatsIn, the panel's own rule) read right before each key: a working chat's
  // activity moves the rows
  const [{ state }, { chatsIn }] = await Promise.all([import('../client/store.ts'), import('./nav.ts')])
  const order = () => {
    const l = state.hosts.find((x) => x.name === 'local')!
    return chatsIn(
      l,
      l.projects.find((p) => p.name === 'demo')!,
    ).map((r) => r.key)
  }
  await h.keys('Down')
  await h.until('a chat row', () => order().includes(state.selected ?? ''))
  for (const [k, d] of [
    ['Right', 1],
    ['Left', -1],
    ['Left', -1],
  ] as const) {
    await h.idle()
    const o = order(),
      want = o[(o.indexOf(state.selected!) + d + o.length) % o.length]
    await h.keys(k)
    await h.until(`${k}: the ${d > 0 ? 'next' : 'previous'} chat in panel order`, () => state.selected === want)
  }
  await h.keys('Enter') // the composer: M-3 the third
  await h.idle()
  const third = order()[2]
  await h.keys('M-3')
  await h.until('the third chat open', () => state.selected === third)
}, 20_000)

// R1-3: n's footer word follows the row's project: new workspace, or in the chats layout new chat.
test("n's footer word: new workspace, or new chat in the chats layout", async () => {
  const h = await appHarness({ width: 200 })
  await h.until('the panel', (s) => s.includes('Request logging'))
  await h.idle()
  await to(h, /│›[^│]*Request logging/, 'Up')
  await h.until('a workspace row', (s) => s.includes('n new workspace') && !s.includes('n new chat'))
  await to(h, /│›[^│]*summarise meeting notes/, 'Down', false)
  await h.until('a chat row', (s) => s.includes('n new chat') && !s.includes('n new workspace'))
})

// DD-158: a factory chat (Session.kind not 'chat') carries ⚙ after its branch, in both layouts; the human's chat none.
test('⚙ marks a factory chat’s row: the workspace of builders, then each builder’s chat row', async () => {
  const h = await appHarness()
  await h.until('the panel', (s) => s.includes('Request logging'))
  await h.idle()
  const rows = (f: string, re: RegExp) => f.split('\n').filter((l) => re.test(l))
  expect(rows(await h.frame(), /Fix the login redirect loop/)[0]).toContain('⚙') // f00d: f00e and f00f are builders
  expect(rows(await h.frame(), /Request logging/)[0]).not.toContain('⚙')
  await to(h, /│›[^│]*▾ demo/, 'Up')
  await h.keys('v')
  await h.until('demo lists its chats', (s) => s.includes('explain build') && s.includes('CSV speed'))
  const f = await h.frame()
  expect(rows(f, /CSV speed/)[0]).toMatch(/eng-142-fix-log…\s+⚙/)
  expect(rows(f, /Fix the login redi/)[0]).not.toContain('⚙') // f00d: the human's
  expect(rows(f, /explain build/)[0]).not.toContain('⚙')
})
