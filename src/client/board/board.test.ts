import { expect, test } from 'bun:test'

import type { Post } from '../../protocol.ts'
import { asChannelId, asProjectId, asSessionId } from '../../protocol/ids.ts'
import { live, noticeActs } from '../notices.ts'
import { setPrefs } from '../scope.ts'
import { resetStore } from '../store.ts'
import type { ClientUpdate } from '../types.ts'
import {
  boardRows,
  lastAsk,
  pickedOf,
  readAll,
  sideOf,
  withTag,
  waitingOf,
  youOpen,
  postView,
  termPost,
  threadOf,
  onTagged,
  NO_MARKS,
  viewKey,
  type BoardMarks,
} from './board.ts'
import { boardPost as p } from './fixture.ts'

const ids = (rows: ReturnType<typeof boardRows>) => rows.map((r) => `${r.reply ? '↳' : ''}${r.post.id}`)

test('oldest first; a reply, and a reply to it, sit under their top post in time order', () => {
  const posts = [p('c', 3, { parent: 'a' }), p('a', 1), p('b', 2), p('d', 4, { parent: 'c' }), p('e', 5)]
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a', '↳c', '↳d', 'b', 'e'])
})

test('filters: hidden; a reply whose post is filtered out stands alone', () => {
  const you = { tags: [{ kind: 'human' as const }] },
    tk = { tags: [{ kind: 'ticket' as const, ref: 'DD-1' }] }
  const posts = [p('a', 1), p('b', 2, { ...you, parent: 'a' }), p('c', 3, tk), p('d', 4, { hidden: true, ...you })]
  expect(ids(boardRows(posts, { k: 'hidden' }))).toEqual(['d'])
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a', '↳b', 'c'])
  expect(waitingOf(posts).map((x) => x.id)).toEqual(['b'])
})

test("a muted label's posts stay out of the stream", () => {
  const tk = (...refs: string[]) => ({ tags: refs.map((ref) => ({ kind: 'ticket' as const, ref })) })
  const ps = [p('a', 1, tk('DD-1')), p('b', 2, tk('DD-1', 'DD-2')), p('c', 3)]
  expect(ids(boardRows(ps, { k: 'all' }, ['DD-1']))).toEqual(['b', 'c']) // b has a label not muted
})

test('a chat takes a thread whole when one of its posts matches', () => {
  const s = asSessionId('s1')
  const posts = [
    p('a', 1),
    p('b', 2, { parent: 'a', tags: [{ kind: 'ticket', ref: 'DD-1' }] }),
    p('c', 3, { parent: 'b' }),
    p('d', 4, { author: { kind: 'chat', id: s, title: 'x' } }),
    p('e', 5, { tags: [{ kind: 'chat', ref: s }] }),
    p('f', 6, { tags: [{ kind: 'ticket', ref: 'DD-2' }] }),
  ]
  expect(ids(boardRows(posts, { k: 'chat', id: s }))).toEqual(['d', 'e'])
})

test('youOpen: till the human answers or hides it', () => {
  const chat = { author: { kind: 'chat' as const, id: asSessionId('s'), title: 'x' } }
  const ask = p('q', 1, { ...chat, tags: [{ kind: 'human' }] })
  expect(youOpen(ask, [ask])).toBe(true)
  expect(youOpen(ask, [ask, p('r', 2, { ...chat, parent: 'q' })])).toBe(true) // an agent's reply
  expect(youOpen(ask, [ask, p('r', 2, { parent: 'q' })])).toBe(false) // the human's
  expect(youOpen({ ...ask, hidden: true }, [ask])).toBe(false)
  expect(waitingOf([ask, p('r', 2, { parent: 'q' })]).map((x) => x.id)).toEqual([])
})

test('sideOf: wait count, unread per chat since its read; readAll reads the view', () => {
  const tk = (...refs: string[]) => ({
    tags: refs.map((ref) => ({ kind: 'ticket' as const, ref })),
    author: { kind: 'chat' as const, id: asSessionId('s1'), title: 'x' },
  })
  const posts = [
    p('a', 1, tk('DD-1')),
    p('b', 2, { tags: [{ kind: 'human' }] }),
    p('c', 3, { hidden: true }),
    p('d', 4, tk('DD-1')),
    p('e', 5),
  ]
  const chats = [{ id: asSessionId('s1'), title: 'Chat', status: 'idle' as const, agent: 'claude' as const }]
  const side = sideOf(posts, chats, { read: {}, muted: ['DD-1'] })
  expect(side.you).toBe(1)
  expect(side.chats.map((c) => [c.id, c.unread])).toEqual([[asSessionId('s1'), 2]])
  expect(readAll(posts, { k: 'all' }, { read: {}, muted: [] }).read).toEqual({ all: 5 })
})

test('postView: a verdict call is its card, a dispute its own', () => {
  const criteria = [{ id: 'c1', pass: true, evidence: 'ran it' }]
  const v = postView(p('a', 1, { call: { method: 'factory.verdict', args: { criteria, notes: 'ok' } } }))
  expect(v.kind === 'call' && v.verdict).toEqual({ criteria, notes: 'ok' })
  expect(v.kind === 'call' && v.score).toEqual({ k: 1, n: 1 })
  const d = postView(p('b', 1, { call: { method: 'factory.dispute_open', args: { criterion: 'c2', why: 'no' } } }))
  expect(d.kind === 'call' && d.dispute).toEqual({ criterion: 'c2', why: 'no' })
})

test("threadOf: from its post or any reply, hidden posts too; termPost cleans the call's strings too", () => {
  const posts = [p('a', 1, { hidden: true }), p('b', 2, { parent: 'a' }), p('c', 3, { parent: 'b' }), p('d', 4)]
  const ids = (id: string) => ((x) => x && [x.post.id, ...x.replies.map((r) => r.id)])(threadOf(posts, id))
  expect([ids('a'), ids('c'), ids('d'), ids('zz')]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c'], ['d'], undefined])
  const bad = 'q\x1b]52;c;ZXZpbA==\x07'
  const t = termPost(p('e', 1, { call: { method: 'factory.ask', args: { question: bad, list: [{ x: bad }], n: 1 } } }))
  expect(t.call).toEqual({ method: 'factory.ask', args: { question: 'q', list: [{ x: 'q' }], n: 1 } })
})

test("withTag: the view's tag in front unless the text names it whole; pickedOf: the human's reply with a label", () => {
  expect(withTag('see #dd-1', '#DD-1')).toBe('see #dd-1')
  expect(withTag('see #DD-12', '#DD-1')).toBe('#DD-1 see #DD-12')
  expect(withTag('ask @s12', '@s1')).toBe('@s1 ask @s12')
  expect(withTag('ask @S1', '@s1')).toBe('@s1 ask @S1') // hostd reads a chat's id as it is
  expect(withTag('x', null)).toBe('x')
  const ask = p('q', 1, { options: [{ label: 'merge' }, { label: 'wait' }] })
  expect(pickedOf(ask, [ask, p('r', 2, { parent: 'q', text: 'later' })])).toBeUndefined()
  expect(pickedOf(ask, [ask, p('r', 2, { parent: 'q', text: 'wait ' })])).toBe('wait')
  // lastAsk: the newest shown ask still open; an answered one, or one not shown, is not it
  const older = p('o', 0, { options: [{ label: 'go' }] }),
    answered = [older, ask, p('r', 2, { parent: 'q', text: 'wait' })]
  expect(lastAsk([older, ask], [older, ask])?.id).toBe('q')
  expect(lastAsk([older, ask], answered)?.id).toBe('o')
  expect(lastAsk([p('x', 3)], answered)).toBeUndefined()
})

test('a channel: its posts in its view alone; the list keeps it open or archived', () => {
  const tk = { tags: [{ kind: 'ticket' as const, ref: 'DD-1' }] }
  const posts = [
    p('a', 1, tk),
    p('b', 2, { ...tk, channel: asChannelId('c1') }),
    p('c', 3, { channel: asChannelId('c1'), tags: [{ kind: 'human' }] }),
  ]
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a'])
  expect(ids(boardRows(posts, { k: 'channel', id: asChannelId('c1') }))).toEqual(['b', 'c'])
  expect(waitingOf(posts).map((x) => x.id)).toEqual(['c'])
  const ch = (id: string, o: object = {}) =>
    ({
      id,
      project: asProjectId('p1'),
      name: id,
      purpose: '',
      by: asSessionId('s1'),
      ts: 0,
      members: [],
      ...o,
    }) as never
  const side = sideOf(posts, [], { read: {}, muted: [] }, [ch(asChannelId('c1')), ch(asChannelId('c2'), { closed: 5 })])
  expect(side.channels.map((c) => [c.id, c.unread])).toEqual([[asChannelId('c1'), 0]])
  expect(side.archived.map((c) => c.id)).toEqual([asChannelId('c2')])
})

// The tag toast, one rule for the app and the TUI: a fresh post tagging the human, its board not shown, its labels not
// all muted, the board lab on; its text's first line cut to 120; Open shows the board at the post, in its channel's view
// when it has one.
test('a post tagging the human: when it toasts, what it says, what Open opens', () => {
  const you = { tags: [{ kind: 'human' as const }] },
    tk = { tags: [{ kind: 'human' as const }, { kind: 'ticket' as const, ref: 'DD-1' }] },
    long = `${'x'.repeat(130)}\nsecond line`
  const cases: [string, Post, { fresh?: boolean; shown?: boolean; muted?: string[]; lab?: false }, string | null][] = [
    ['fresh, tagging', p('a', 1, you), {}, 'a'],
    ['not fresh', p('b', 1, you), { fresh: false }, null],
    ['no tag of the human', p('c', 1), {}, null],
    ['hidden', p('d', 1, { ...you, hidden: true }), {}, null],
    ['its board shown', p('e', 1, you), { shown: true }, null],
    ['its labels muted', p('f', 1, tk), { muted: ['DD-1'] }, null],
    ['another label muted', p('g', 1, tk), { muted: ['DD-2'] }, 'g'],
    ['lab off', p('h', 1, you), { lab: false }, null],
    ['long text: first line, cut', p('i', 1, { ...you, text: long }), {}, 'i'],
    ['in a private channel', p('j', 1, { ...you, channel: asChannelId('c1') }), {}, 'j'],
  ]
  for (const [name, post, o, want] of cases) {
    resetStore()
    setPrefs({ labs: o.lab === false ? [] : ['board'] })
    let on: ((u: ClientUpdate) => void) | undefined
    const opened: string[] = []
    const marks: BoardMarks = { ...NO_MARKS, muted: o.muted ?? [] }
    onTagged(
      { on: (f) => ((on = f), () => {}) },
      {
        store: { load: () => marks, save: () => {} },
        shown: () => !!o.shown,
        open: (host, project, at, view) => opened.push(`${host}/${project}/${at}/${viewKey(view)}`),
      },
    )
    on!({ type: 'post', host: 'local', ...(o.fresh !== false && { new: true as const }), ...post })
    const n = live().at(-1)
    expect([name, n ? post.id : null]).toEqual([name, want])
    if (!n) continue
    expect([name, n.text.includes('second line'), n.text.includes('x'.repeat(121))]).toEqual([name, false, false])
    noticeActs.get(n.id)!()
    expect([name, opened]).toEqual([name, [`local/p1/${post.id}/${post.channel ? `ch:${post.channel}` : 'all'}`]])
  }
})
