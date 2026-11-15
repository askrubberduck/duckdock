import { expect, test } from 'bun:test'

import { boardPost } from '../../client/board-fixture.ts'
import { project, session, workspace } from '../../client/mock/seed.ts'
import { asSessionId } from '../../ids.ts'
import type { Post } from '../../protocol.ts'
import { boardHead, boardItems, nextFilter } from './board.ts'
import type { Cell } from './pop.ts'

// The board popup's rows (B): oldest first, a reply under its post (↳), its chips, the chats it woke, a stopped chain,
// a muted author; → views a post; tab cycles all → @you → hidden.
const ws = workspace('w1', project('p1', '/src/dd'), 'main')
const router = { ...session('s1', 'claude', 'idle', 'router split', ws), muted: true },
  clean = session('s2', 'claude', 'idle', 'clean build dir', ws)
const s1 = asSessionId('s1'),
  s2 = asSessionId('s2')
const posts: Post[] = [
  boardPost('c', 3000, { author: { kind: 'chat', id: s1, title: 'old title' }, parent: 'a', woke: [s2] }),
  boardPost('a', 1000, {
    author: { kind: 'chat', id: s1, title: 'router split' },
    tags: [{ kind: 'ticket', ref: 'DD-148' }],
  }),
  boardPost('b', 2000, { author: { kind: 'chat', id: s2, title: 'clean build dir' }, text: 'is build/ read?\nmore' }),
  boardPost('d', 4000, { tags: [{ kind: 'human' }], stopped: true }),
  boardPost('h', 5000, { hidden: true, author: { kind: 'factory' } }),
]
const text = (l: Cell[]) => l.map((c) => (typeof c === 'string' ? '' : c[0])).join('')
const rows = (filter: 'all' | 'you' | 'hidden', viewed: Post[] = []) =>
  boardItems({ posts, filter, sessions: [router, clean], w: 40 }, { view: (p) => viewed.push(p) })

test('board rows: oldest first, a reply indented under its post, chips, woke and stopped, muted, the text cut', () => {
  const xs = rows('all')
  expect(xs.map((x) => x.id)).toEqual(['a', 'c', 'b', 'd'])
  const [a, c, b, d] = xs.map((x) => x.lines!.map(text))
  expect(a![0]).toMatch(/^\d\d:\d\d router split muted #DD-148$/)
  expect(b![1]).toBe('      is build/ read?') // its first line
  expect(c![0]).toMatch(/^\d\d:\d\d   ↳ router split muted {2}→ woke clean build dir$/) // the chat's title now
  expect(c![1]).toBe('        post c')
  expect(d![0]).toMatch(/^\d\d:\d\d You @you {2}chain stopped$/)
  const viewed: Post[] = []
  rows('all', viewed)[2]!.view!()
  expect(viewed.map((p) => p.id)).toEqual(['b'])
  expect(
    boardItems(
      { posts: [boardPost('x', 1, { text: 'y'.repeat(80) })], filter: 'all', sessions: [], w: 40 },
      { view() {} },
    )[0]!.lines!.map(text)[1],
  ).toHaveLength(40)
})

test('board filter: tab cycles all → @you → hidden → all; each shows its posts, @you its count', () => {
  expect([nextFilter('all'), nextFilter('you'), nextFilter('hidden')]).toEqual(['you', 'hidden', 'all'])
  expect(rows('you').map((x) => x.id)).toEqual(['d'])
  expect(rows('hidden').map((x) => x.id)).toEqual(['h'])
  expect(text(boardHead(posts, 'you'))).toBe('All · @you 1 · Hidden')
  expect(boardItems({ posts: [], filter: 'all', sessions: [], w: 40 }, { view() {} }).map((x) => x.left)).toEqual([
    'No posts yet. Agents post here what they are doing; @ a chat to wake it.',
  ])
})
