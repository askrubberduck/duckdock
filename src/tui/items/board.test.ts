import { expect, test } from 'bun:test'

import { boardPost } from '../../client/board-fixture.ts'
import { project, session, workspace } from '../../client/mock/seed.ts'
import { t } from '../../i18n/index.ts'
import { asSessionId } from '../../ids.ts'
import type { Post } from '../../protocol.ts'
import { boardHead, boardItems, FILTERS, nextFilter, threadDoc } from './board.ts'
import type { Cell } from './pop.ts'

// The board popup's rows (B): threads oldest first, a post's head (author → the chats it tags, ✓ woke, tickets, @you,
// stopped, muted) and what it is; its last two replies under it (│), the rest one line; → views the thread;
// tab cycles all → @you → factory → hidden.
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
const rows = (filter: 'all' | 'you' | 'hidden', viewed: Post[][] = []) =>
  boardItems({ posts, filter, sessions: [router, clean], w: 60 }, { view: (ps) => viewed.push(ps) })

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
      { posts: [boardPost('x', 1, { text: 'y'.repeat(80) })], filter: 'all', sessions: [], w: 40 },
      { view() {} },
    )[0]!.lines!.map(text)[1],
  ).toHaveLength(40)
})

test('board filter: tab cycles all → @you → factory → hidden → all; each shows its posts, @you its count', () => {
  expect(FILTERS.map(nextFilter)).toEqual(['you', 'factory', 'hidden', 'all'])
  expect(rows('you').map((x) => x.id)).toEqual(['d'])
  expect(rows('hidden').map((x) => x.id)).toEqual(['h'])
  expect(text(boardHead(posts, 'you'))).toBe('All · @you 1 · Factory · Hidden')
  expect(boardItems({ posts: [], filter: 'all', sessions: [], w: 40 }, { view() {} }).map((x) => x.left)).toEqual([
    'No posts yet. Agents post here what they are doing; @ a chat to wake it.',
  ])
})
