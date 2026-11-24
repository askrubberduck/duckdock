import { expect, test } from 'bun:test'

import { boardPost } from '../../client/board-fixture.ts'
import { sideOf } from '../../client/board.ts'
import { project, session, workspace } from '../../client/mock/seed.ts'
import { t } from '../../i18n/index.ts'
import { asChannelId, asSessionId } from '../../ids.ts'
import type { Post } from '../../protocol.ts'
import { boardItems, boardList, boardTabs, channelHead, stepView, threadDoc, viewsOf } from './board.ts'
import type { Cell } from './pop.ts'

// The board popup's rows (B): threads oldest first, a post's head (author → the chats it tags, ✓ woke, tickets, @you,
// stopped, muted) and what it is; its last two replies under it (│), the rest one line; → views the thread;
// the list walks @you, All, No label, the labels, the chats, Hidden.
const ws = workspace('w1', project('p1', '/src/dd'), 'main')
const router = { ...session('s1', 'claude', 'idle', 'router split', ws), muted: true },
  clean = session('s2', 'claude', 'idle', 'clean build dir', ws)
const s1 = asSessionId('s1'),
  s2 = asSessionId('s2')
const criteria = [
  { id: 'c1', pass: true, evidence: 'ran' },
  { id: 'c2', pass: false, evidence: '' },
]
const posts: Post[] = [
  boardPost('c', 3000, { author: { kind: 'chat', id: s1, title: 'old title' }, parent: 'a' }),
  boardPost('a', 1000, {
    author: { kind: 'chat', id: s1, title: 'router split' },
    tags: [{ kind: 'ticket', ref: 'DD-148' }],
  }),
  boardPost('b', 2000, {
    author: { kind: 'chat', id: s2, title: 'clean build dir' },
    text: 'is build/ read?\nmore',
    tags: [{ kind: 'chat', ref: s1 }],
    woke: [s1],
  }),
  boardPost('d', 4000, { tags: [{ kind: 'human' }], stopped: true }),
  boardPost('h', 5000, { hidden: true, author: { kind: 'factory' } }),
  boardPost('v', 6000, {
    author: { kind: 'chat', id: s2, title: 'clean build dir' },
    call: { method: 'factory.verdict', args: { criteria, notes: '' } },
  }),
  ...[7, 8, 9].map((n) => boardPost(`r${n}`, n * 1000, { parent: 'v' })),
  boardPost('f', 10_000, { author: { kind: 'factory' }, tags: [{ kind: 'chat', ref: s2 }], note: 'remind' }),
]
const text = (l: Cell[]) => l.map((c) => (typeof c === 'string' ? '' : c[0])).join('')
const rows = (k: 'all' | 'you' | 'hidden', viewed: Post[][] = []) =>
  boardItems({ posts, filter: { k }, sessions: [router, clean], w: 60 }, { view: (ps) => viewed.push(ps) })

test('board rows: threads, heads with recipients, what a post is, two replies and the rest in one line', () => {
  const xs = rows('all')
  expect(xs.map((x) => x.id)).toEqual(['a', 'c', 'b', 'd', 'v', 'v+', 'r8', 'r9', 'f'])
  const line = (id: string) => xs.find((x) => x.id === id)!.lines!.map(text)
  expect(line('a')[0]).toMatch(/^\d\d:\d\d router split muted DD-148$/)
  expect(line('c')[0]).toMatch(/^\d\d:\d\d │ router split muted$/) // the chat's title now
  expect(line('b')).toEqual([expect.stringMatching(/clean build dir → router split ✓$/), '      is build/ read?'])
  expect(line('d')[0]).toMatch(/^\d\d:\d\d You @you {2}chain stopped$/)
  expect(line('v')[1]).toBe(`      ${t('factory.verdict', { k: 1, n: 2 })}`)
  expect(line('v+')).toEqual([`      │ ${t('board.replies', { n: 1 })}`])
  expect(line('f')).toEqual([expect.stringMatching(/factory → clean build dir · reminded: no answer yet$/)])
  // → on a post or its "more" line: the whole thread; on a reply: the reply
  const viewed: Post[][] = []
  const vs = rows('all', viewed)
  vs.find((x) => x.id === 'v+')!.view!()
  vs.find((x) => x.id === 'r9')!.view!()
  expect(viewed.map((ps) => ps.map((p) => p.id))).toEqual([['v', 'r7', 'r8', 'r9'], ['r9']])
  expect(threadDoc([posts[5]!], [clean])).toContain('- ✗ c2: ')
  expect(
    boardItems(
      { posts: [boardPost('x', 1, { text: 'y'.repeat(80) })], filter: { k: 'all' }, sessions: [], w: 40 },
      { view() {} },
    )[0]!.lines!.map(text)[1],
  ).toHaveLength(40)
})

test("board views: the list walks @you, All, No label, labels, chats, Hidden; tabs from the one shown; a post's options", () => {
  const side = sideOf(posts, [], [router, clean], { read: {}, muted: [] })
  expect(viewsOf(side).map((v) => [v.name, v.n])).toEqual([
    ['@you', 1],
    ['All', 0],
    ['No label', 0],
    ['DD-148', 2],
    ['s1 router split', 3],
    ['s2 clean build dir', 3],
    ['Hidden', 0],
  ])
  expect(stepView(side, { k: 'all' }, 1)).toEqual({ k: 'none' })
  expect(stepView(side, { k: 'you' }, -1)).toEqual({ k: 'you' })
  expect(text(boardList(side, { k: 'ticket', key: 'DD-148' }, true, 20)[3]!)).toBe('# DD-148           2')
  expect(text(boardTabs(side, { k: 'ticket', key: 'DD-148' }, false, 40))).toBe(' DD-148 2  s1 router split 3 ')
  expect(rows('you').map((x) => x.id)).toEqual(['d'])
  expect(rows('hidden').map((x) => x.id)).toEqual(['h'])
  const ask = boardPost('o', 1, { options: [{ label: 'merge' }, { label: 'wait' }] })
  expect(
    boardItems({ posts: [ask], filter: { k: 'all' }, sessions: [], w: 60 }, { view() {} })[0]!.lines!.map(text)[2],
  ).toBe('      [1] merge   [2] wait')
  expect(
    boardItems({ posts: [], filter: { k: 'all' }, sessions: [], w: 40 }, { view() {} }).map((x) => x.left),
  ).toEqual(['No posts yet. Agents post here what they are doing; @ a chat to wake it.'])
})

test("a channel: in the list after No label (dim while the human only reads), its head names members and the human's place", () => {
  const ch = {
    id: asChannelId('c1'),
    project: posts[0]!.project,
    name: 'hub-protocol',
    purpose: 'agree on drop',
    by: s1,
    ts: 0,
    members: [
      { member: s1, ts: 0 },
      { member: s2, ts: 0, left: 1 },
      { member: 'human' as const, ts: 0 },
    ],
  }
  const side = sideOf(posts, [], [router, clean], { read: {}, muted: [] }, [
    ch,
    { ...ch, id: asChannelId('c2'), name: 'old', closed: 5 },
  ])
  expect(viewsOf(side).map((v) => v.name)).toEqual([
    '@you',
    'All',
    'No label',
    'hub-protocol',
    'DD-148',
    's1 router split',
    's2 clean build dir',
    'old',
    'Hidden',
  ])
  expect(text(channelHead(ch, [router, clean]))).toBe(
    `◈ hub-protocol · router split, You · agree on drop · ${t('board.chCalled')}`,
  )
})
