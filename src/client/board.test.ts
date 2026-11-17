import { expect, test } from 'bun:test'

import { boardPost as p } from './board-fixture.ts'
import {
  boardRows,
  groupHead,
  merged,
  postView,
  termPost,
  termText,
  threadOf,
  threads,
  ticketsOf,
  toastable,
  withPost,
} from './board.ts'

const ids = (rows: ReturnType<typeof boardRows>) => rows.map((r) => `${r.reply ? '↳' : ''}${r.post.id}`)

test('oldest first; a reply, and a reply to it, sit under their top post in time order', () => {
  const posts = [p('c', 3, { parent: 'a' }), p('a', 1), p('b', 2), p('d', 4, { parent: 'c' }), p('e', 5)]
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a', '↳c', '↳d', 'b', 'e'])
})

test('filters: @you, a ticket, hidden; a reply whose post is filtered out stands alone', () => {
  const you = { tags: [{ kind: 'human' as const }] },
    tk = { tags: [{ kind: 'ticket' as const, ref: 'DD-1' }] }
  const posts = [p('a', 1), p('b', 2, { ...you, parent: 'a' }), p('c', 3, tk), p('d', 4, { hidden: true, ...you })]
  expect(ids(boardRows(posts, { k: 'you' }))).toEqual(['b'])
  expect(ids(boardRows(posts, { k: 'ticket', key: 'DD-1' }))).toEqual(['c'])
  expect(ids(boardRows(posts, { k: 'hidden' }))).toEqual(['d'])
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a', '↳b', 'c'])
})

test('ticketsOf: most tagged first; withPost replaces a copy or appends', () => {
  const t = (ref: string) => ({ kind: 'ticket' as const, ref })
  expect(ticketsOf([p('a', 1, { tags: [t('X-1')] }), p('b', 2, { tags: [t('X-2'), t('X-1')] })])).toEqual([
    'X-1',
    'X-2',
  ])
  const a = p('a', 1)
  expect(withPost([a], { ...a, hidden: true })).toEqual([{ ...a, hidden: true }])
  expect(withPost([a], p('b', 2)).map((x) => x.id)).toEqual(['a', 'b'])
})

test("toastable: a new post tagging @human, the human's own too; not a rebroadcast, not hidden", () => {
  const you = p('a', 1, { tags: [{ kind: 'human' }] })
  expect([toastable(you, true), toastable(you, false), toastable(p('b', 2), true)]).toEqual([true, false, false])
  expect(toastable({ ...you, hidden: true }, true)).toBe(false)
  expect(toastable({ ...you, author: { kind: 'human' } }, true)).toBe(true)
})

test('merged: a live copy wins over the list; termText strips escapes and control characters, keeps lines', () => {
  const a = p('a', 1)
  expect(merged([a], [{ ...a, hidden: true }, p('b', 2)]).map((x) => [x.id, x.hidden])).toEqual([
    ['a', true],
    ['b', false],
  ])
  expect(termText('ok\x1b]0;pwned\x07\x1b[2J\x1b]52;c;ZXZpbA==\x07 a\x07b\nnext')).toBe('ok a b\nnext')
})

test('threads: replies under their post; a reply whose post is filtered out is its own thread', () => {
  const posts = [p('a', 1), p('b', 2, { parent: 'a' }), p('c', 3, { parent: 'b' }), p('d', 4)]
  expect(threads(posts, { k: 'all' }).map((x) => [x.post.id, x.replies.map((r) => r.id)])).toEqual([
    ['a', ['b', 'c']],
    ['d', []],
  ])
  const you = { tags: [{ kind: 'human' as const }] }
  expect(threads([p('a', 1), p('b', 2, { ...you, parent: 'a' })], { k: 'you' }).map((x) => x.post.id)).toEqual(['b'])
})

test('groupHead: a new author or five minutes apart', () => {
  const chat = (id: string) => ({ author: { kind: 'chat' as const, id: id as never, title: id } })
  expect(groupHead(undefined, p('a', 0))).toBe(true)
  expect(groupHead(p('a', 0, chat('x')), p('b', 60_000, chat('x')))).toBe(false)
  expect(groupHead(p('a', 0, chat('x')), p('b', 60_000, chat('y')))).toBe(true)
  expect(groupHead(p('a', 0), p('b', 6 * 60_000))).toBe(true)
})

test('postView: a verdict call is its card, another call its fields; a factory note folds; a reminder is quiet', () => {
  const criteria = [{ id: 'c1', pass: true, evidence: 'ran it' }]
  const v = postView(p('a', 1, { call: { method: 'factory.verdict', args: { criteria, notes: 'ok' } } }))
  expect(v.kind === 'call' && v.verdict).toEqual({ criteria, notes: 'ok' })
  const d = postView(p('b', 1, { call: { method: 'factory.dispute_open', args: { criterion: 'c2', why: 'no' } } }))
  expect(d.kind === 'call' && d.dispute).toEqual({ criterion: 'c2', why: 'no' })
  const ask = postView(p('c', 1, { call: { method: 'factory.ask', args: { to: 'architect', n: 2 } } }))
  expect(ask.kind === 'call' && ask.fields).toEqual([
    ['to', 'architect'],
    ['n', '2'],
  ])
  const brief = postView(p('d', 1, { note: 'review', text: 'duckdock factory: review the work' }))
  expect(brief).toMatchObject({ kind: 'note', body: 'review the work', quiet: false })
  expect(postView(p('e', 1, { note: 'remind' }))).toMatchObject({ quiet: true })
  expect(postView(p('f', 1))).toEqual({ kind: 'text', text: 'post f' })
})

test("threadOf: from its post or any reply, hidden posts too; termPost cleans the call's strings too", () => {
  const posts = [p('a', 1, { hidden: true }), p('b', 2, { parent: 'a' }), p('c', 3, { parent: 'b' }), p('d', 4)]
  const ids = (id: string) => ((x) => x && [x.post.id, ...x.replies.map((r) => r.id)])(threadOf(posts, id))
  expect([ids('a'), ids('c'), ids('d'), ids('zz')]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c'], ['d'], undefined])
  const bad = 'q\x1b]52;c;ZXZpbA==\x07'
  const t = termPost(p('e', 1, { call: { method: 'factory.ask', args: { question: bad, list: [{ x: bad }], n: 1 } } }))
  expect(t.call).toEqual({ method: 'factory.ask', args: { question: 'q', list: [{ x: 'q' }], n: 1 } })
})

test('taggable: a chat of the project, outside an archived workspace, not a line chat', async () => {
  const { taggable } = await import('../protocol.ts')
  const { asProjectId } = await import('../ids.ts')
  const p1 = asProjectId('p1'),
    s = (o: object = {}, ws: object = {}) => ({ ...o, workspace: { projectId: p1, ...ws } })
  expect([taggable(s(), p1), taggable(s(), asProjectId('p2'))]).toEqual([true, false])
  expect([taggable(s({ line: true }), p1), taggable(s({}, { archivedAt: 1 }), p1)]).toEqual([false, false])
})
