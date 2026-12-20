import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { boardPost } from '../client/board-fixture.ts'
import type { Client } from '../client/types.ts'
import { asChannelId, asSessionId } from '../ids.ts'
import { appHarness, onPr42, PREFS_DIR } from './app-harness.tsx'

// B on a workspaces row opens its project's board (seen on open); typing goes to its prompt, enter posts with
// board.say; r on the selected post (nothing typed) replies to it; h hides it, the list's Hidden view (tab, ↓) shows it.
test('the board: B opens it, enter posts, r replies, h hides, the list shows Hidden', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  // its posts loaded: the mock seeds this project's board, and board.list answers after the first frame
  await h.until('the board', (s) => /Feed · \S+/.test(s) && s.includes('Option 2 breaks') && s.includes('post: '))
  const says = () => h.calls.filter(([, m]) => m === 'board.say').map(([, , p]) => p)
  expect(h.calls.some(([, m]) => m === 'board.seen')).toBe(true)
  await h.type('posting here') // no empty-prompt key (1-9, r, h, x, m) first: the board has posts to act on
  await h.keys('Enter')
  await h.until('the post', (s) => /\d{1,2}:\d\d\s[AP]M +You/.test(s) && s.includes('posting here'))
  expect(says()).toEqual([expect.objectContaining({ text: 'posting here' })])
  expect(says()[0]).not.toHaveProperty('parent')
  await h.keys('r')
  await h.until('replying', (s) => /replying to You · \d{1,2}:\d\d\s[AP]M/.test(s))
  await h.type('a reply')
  await h.keys('Enter')
  await h.until('the reply', (s) => s.includes('│ You') && s.includes('a reply'))
  const first = (await h.idle(), says())
  expect(first[1]).toMatchObject({ text: 'a reply', parent: expect.any(String) })
  await h.keys('h') // the newest, the reply, selected
  await h.until('hidden', (s) => !s.includes('a reply') && s.includes('posting here'))
  await h.keys('Tab', ...Array(12).fill('Down')) // the list of views, down to Hidden, its last
  await h.until('the hidden view', (s) => s.includes('a reply') && !s.includes('posting here'))
})

// A label muted (in the app, or before the TUI's m went to chats) could not come back here: its posts stayed hidden.
test('a muted label is the last row of the list; u unmutes it', async () => {
  const h = await onPr42('B', { labs: ['board'], board: { 'local/p1': { read: {}, muted: ['ENG-7'] } } })
  await h.until('its row', (s) => s.includes('ENG-7 · u unmute'))
  await h.keys('Tab', ...Array(15).fill('Down'), 'u')
  await h.until('no row', (s) => !s.includes('ENG-7'))
  expect(JSON.parse(readFileSync(join(PREFS_DIR, 'prefs.json'), 'utf8')).board['local/p1'].muted).toEqual([])
})

test('a paste goes to the board prompt, its lines as one line, and posts with enter', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  await h.until('the board', (s) => s.includes('post: '))
  await h.paste('pasted\r\nlines\r\x07')
  await h.until('the pasted text', (s) => s.includes('post: pasted lines '))
  await h.keys('Enter')
  await h.until('posted', (s) => /\d{1,2}:\d\d\s[AP]M +You/.test(s))
  expect(h.calls.filter(([, m]) => m === 'board.say').map(([, , p]) => p)).toEqual([
    expect.objectContaining({ text: 'pasted lines' }), // trimmed by enter
  ])
})

// The list's All projects row (DD-239): every project's posts, each its project's; the prompt names where a post goes,
// ctrl+p cycles it, and enter posts to that project alone.
test('all projects: the list row opens them, the prompt names its project, ctrl+p picks another, enter posts there', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  await h.until('the board', (s) => s.includes('post: '))
  await h.keys('Tab', 'Up') // the project stream, then All projects
  const to = (s: string) => /to (\S+)› /.exec(s)?.[1]
  const first = to(await h.until('all projects', (s) => s.includes('Feed · All projects') && !!to(s)))
  await h.keys('Tab', 'C-p')
  await h.until('another project', (s) => !!to(s) && to(s) !== first)
  await h.type('to the other')
  await h.keys('Enter')
  await h.until('posted', (s) => s.includes('to the other'))
  const says = h.calls.filter(([, m]) => m === 'board.say')
  expect(says).toHaveLength(1)
  // a project's row filters to it (the others' boards are empty in the mock); Up goes back to All
  await h.keys('Tab', 'Down', 'Down', 'Down')
  await h.until('one project', (s) => !s.includes('to the other') && s.includes('No posts yet'))
  await h.keys('Up', 'Up', 'Up')
  await h.until('all again', (s) => s.includes('to the other'))
  // a reply begun in All still posts once a project row hides its post
  await h.keys('Tab', 'r')
  await h.until('replying', (s) => /replying to You/.test(s))
  await h.keys('Tab', 'Down', 'Down', 'Down', 'Tab')
  await h.until('filtered', (s) => !s.includes('to the other'))
  await h.type('late reply')
  await h.keys('Enter')
  await h.until('replied', () => h.calls.filter(([, m]) => m === 'board.say').length === 2)
  expect(h.calls.filter(([, m]) => m === 'board.say').at(-1)![2]).toMatchObject({
    text: 'late reply',
    parent: expect.any(String),
  })
  const [host, , p] = says[0]!
  const projects = h.calls.filter(([, m]) => m === 'board.list').map(([x, , q]) => `${x}/${(q as any).project}`)
  expect(projects).toContain(`${host}/${(p as any).project}`)
})

test('w jumps to the next wait from a read-only channel', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  await h.until('the board', (s) => s.includes('Release the hub claim') && s.includes('post: '))
  await h.keys('w')
  const first = await h.settled()
  if (!first.includes('A chat called you in')) {
    expect(first).toContain('Release the hub claim')
    await h.keys('w')
  }
  await h.until('read-only channel', (s) => s.includes('A chat called you in') && s.includes('agree on op drop'))
  await h.keys('w')
  await h.until('next wait', (s) => s.includes('Release the hub claim') && !s.includes('A chat called you in'))
})

// A reply folded under its thread; a private channel's post, which no row of the feed shows.
test.each(['reply', 'channel'])('all-projects w opens a waiting post that no row shows: %s', async (kind) => {
  const { createMockClient } = await import('../client/mock.ts')
  const base = createMockClient()
  let project: string | undefined
  const client: Client = {
    ...base,
    call: ((host, m, p) => {
      if (m !== 'board.list' || !('project' in p)) return base.call(host, m, p)
      const at = p.project
      if (!at) return Promise.resolve([])
      project ??= at
      if (at !== project) return Promise.resolve([])
      const author = { kind: 'chat' as const, id: asSessionId('s1'), title: 'reviewer' }
      return Promise.resolve([
        boardPost('root', 1, { project: at, text: 'ROOT_POST', author }),
        boardPost('ask', 2, {
          project: at,
          ...(kind === 'reply' ? { parent: 'root', depth: 1 } : { channel: asChannelId('c1') }),
          text: 'FOLDED_WAITING_ASK',
          author,
          tags: [{ kind: 'human' }],
        }),
        boardPost('r2', 3, { project: at, parent: 'root', depth: 1, text: 'SECOND_REPLY', author }),
        boardPost('r3', 4, { project: at, parent: 'root', depth: 1, text: 'THIRD_REPLY', author }),
      ])
    }) as Client['call'],
  }
  const all = await appHarness({ client, prefs: { labs: ['board'] } })
  await all.until('workspaces', (s) => s.includes('Request logging'))
  await all.idle()
  await all.keys('Tab', 'B')
  await all.until('project feed', (s) => s.includes('ROOT_POST'))
  expect(await all.frame()).not.toContain('FOLDED_WAITING_ASK')
  await all.keys('Tab', 'Up', 'Tab')
  await all.until('all feed', (s) => s.includes('Feed · All projects') && s.includes('ROOT_POST'))
  expect(await all.frame()).not.toContain('FOLDED_WAITING_ASK')
  await all.keys('w')
  await all.until('its thread', (s) => s.includes('FOLDED_WAITING_ASK'))
  await all.keys('Escape')
  await all.until('the feed behind it', (s) => s.includes('Feed · All projects') && s.includes('ROOT_POST'))
})
