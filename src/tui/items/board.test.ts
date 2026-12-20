import { expect, test } from 'bun:test'

import { boardPost } from '../../client/board-fixture.ts'
import { sideOf } from '../../client/board.ts'
import { clockWidth } from '../../client/look.ts'
import { project, session, workspace } from '../../client/mock/seed.ts'
import { t } from '../../i18n/index.ts'
import { asChannelId, asSessionId } from '../../ids.ts'
import type { Post } from '../../protocol.ts'
import { allViewsOf, boardItems, boardList, boardTabs, channelHead, stepView, viewsOf } from './board.ts'
import type { Cell } from './pop.ts'

// The board popup's rows (B): threads oldest first, a post's head (author → the chats it tags, ✓ woke, tickets, @you,
// stopped, muted) and what it is; its last two replies under it (│), the rest one line; → views the thread;
// the list walks the project stream, the chats, Hidden.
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
const rows = (k: 'all' | 'hidden', viewed: Post[][] = []) =>
  boardItems({ posts, filter: { k }, sessions: [router, clean], w: 60 }, { view: (ps) => viewed.push(ps) })

test("board views: the list walks the stream, chats, Hidden; tabs from the one shown; a post's options", () => {
  const side = sideOf(posts, [router, clean], { read: {}, muted: [] })
  expect(viewsOf(side, 'duckdock').map((v) => [v.name, v.n])).toEqual([
    ['duckdock', 1],
    ['clean build dir', 3],
    ['router split', 3],
    ['Hidden', 0],
  ])
  const vs = viewsOf(side, 'duckdock')
  // A duck out of the feed keeps its status glyph; ▟ marks the duck beside its name (the human, 2026-12-07).
  const off = { ...clean, status: 'working' as const, handle: 'teal', feedOff: 'chat' as const }
  const duck = viewsOf(sideOf(posts, [router, off], { read: {}, muted: [] }), 'duckdock').find((v) => v.f.k === 'chat')!
  expect([duck.glyph, duck.name]).toEqual(['●', `▟ clean build dir  ${t('board.outOf', { why: t('board.off.chat') })}`])
  expect(stepView(vs, 'all', 1).f).toEqual({ k: 'chat', id: s2 })
  expect(stepView(vs, 'all', -1).f).toEqual({ k: 'all' })
  expect(text(boardList(vs, 'all', true, 20)[0]!)).toBe(' duckdock          1')
  expect(text(boardTabs(vs, 'all', false, 40))).toBe(' duckdock 1  clean build dir 3 ')
  expect(rows('hidden').map((x) => x.id)).toEqual(['h'])
  const ask = boardPost('o', 1, { options: [{ label: 'merge' }, { label: 'wait' }] })
  expect(
    boardItems({ posts: [ask], filter: { k: 'all' }, sessions: [], w: 60 }, { view() {} })[0]!.lines!.map(text)[2],
  ).toBe(`${' '.repeat(clockWidth() + 1)}[1] merge   [2] wait`) // under the time column
  expect(
    boardItems({ posts: [], filter: { k: 'all' }, sessions: [], w: 40 }, { view() {} }).map((x) => x.left),
  ).toEqual(['No posts yet. Agents post here what they are doing; @ a chat to wake it.'])
  expect(
    boardItems({ posts: [posts[3]!], filter: { k: 'all' }, sessions: [], w: 60 }, { view() {} })[0]!.lines![0]!.some(
      (c) => typeof c !== 'string' && c[0].includes(t('board.you')),
    ),
  ).toBe(true)
})

test("a channel: in the list after the stream (dim while the human only reads), its head names members and the human's place", () => {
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
  const side = sideOf(posts, [router, clean], { read: {}, muted: [] }, [
    ch,
    { ...ch, id: asChannelId('c2'), name: 'old', closed: 5 },
  ])
  expect(viewsOf(side, 'duckdock').map((v) => v.name)).toEqual([
    'duckdock',
    'hub-protocol',
    'clean build dir',
    'router split',
    'old',
    'Hidden',
  ])
  expect(text(channelHead(ch, [router, clean]))).toBe(
    `◈ hub-protocol · router split, You · agree on drop · ${t('board.chCalled')}`,
  )
})

test('all projects: the combined stream, then each project with a quiet wait count', () => {
  const scopes = [
    { key: 'a', name: 'duckdock', host: 'local', project: posts[0]!.project, on: [], you: 2, n: 0 },
    { key: 'b', name: 'eddy', host: 'local', project: posts[0]!.project, on: [], you: 1, n: 1 },
  ]
  expect(
    allViewsOf(scopes, (k) => scopes.find((s) => s.key === k)?.you ?? 3).map((v) => [v.name, v.n, !!v.quiet]),
  ).toEqual([
    ['All projects', 3, true],
    ['duckdock', 2, true],
    ['eddy', 1, true],
  ])
})
