import { expect, test } from 'bun:test'

import { boardPost as p } from './board-fixture.ts'
import { boardRows, merged, termText, ticketsOf, toastable, withPost } from './board.ts'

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
