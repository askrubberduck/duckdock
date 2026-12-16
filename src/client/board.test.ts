import { expect, test } from 'bun:test'

import { asChannelId, asProjectId, asSessionId } from '../ids.ts'
import type { AgentEvent, FactoryState, Post, SessionEvent } from '../protocol.ts'
import { boardPost as p } from './board-fixture.ts'
import {
  foldQuiet,
  tagName,
  boardRows,
  boardRuns,
  chatViewName,
  humanIn,
  who,
  labelsOf,
  lastAsk,
  pickedOf,
  readAll,
  sideOf,
  withTag,
  youOpen,
  postView,
  termPost,
  threadOf,
  threads,
  toastable,
  onTagged,
  NO_MARKS,
  viewKey,
  type BoardMarks,
} from './board.ts'
import { factoryItem } from './lane-fixture.ts'
import { live, noticeActs } from './notices.ts'
import { setPrefs } from './scope.ts'
import { resetStore } from './store.ts'
import type { ClientUpdate } from './types.ts'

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

test("all without the factory: not the factory's posts or its chats' (author line); a muted label's posts gone", () => {
  const chat = (line?: true) => ({
    author: { kind: 'chat' as const, id: asSessionId('s'), title: 'x', ...(line && { line }) },
  })
  const posts = [p('a', 1, chat(true)), p('b', 2, chat()), p('c', 3, { author: { kind: 'factory' } }), p('d', 4)]
  expect(ids(boardRows(posts, { k: 'all', bots: false }))).toEqual(['b', 'd'])
  const tk = (...refs: string[]) => ({ tags: refs.map((ref) => ({ kind: 'ticket' as const, ref })) })
  const ps = [p('a', 1, tk('DD-1')), p('b', 2, tk('DD-1', 'DD-2')), p('c', 3)]
  expect(ids(boardRows(ps, { k: 'all' }, ['DD-1']))).toEqual(['b', 'c']) // b has a label not muted
  expect(ids(boardRows(ps, { k: 'ticket', key: 'DD-1' }, ['DD-1']))).toEqual(['a', 'b']) // its own list keeps them
})

test('a ticket or a chat takes a thread whole when one of its posts matches; none: posts without a label', () => {
  const s = asSessionId('s1')
  const posts = [
    p('a', 1),
    p('b', 2, { parent: 'a', tags: [{ kind: 'ticket', ref: 'DD-1' }] }),
    p('c', 3, { parent: 'b' }),
    p('d', 4, { author: { kind: 'chat', id: s, title: 'x' } }),
    p('e', 5, { tags: [{ kind: 'chat', ref: s }] }),
    p('f', 6, { tags: [{ kind: 'ticket', ref: 'DD-2' }] }),
  ]
  expect(ids(boardRows(posts, { k: 'ticket', key: 'DD-1' }))).toEqual(['a', '↳b', '↳c'])
  expect(ids(boardRows(posts, { k: 'chat', id: s }))).toEqual(['d', 'e'])
  expect(ids(boardRows(posts, { k: 'none' }))).toEqual(['a', '↳c', 'd', 'e'])
})

test("labelsOf: a reply's label not named in its text is inherited; youOpen: till the human answers or hides it", () => {
  const tk = (ref: string) => ({ kind: 'ticket' as const, ref })
  expect(labelsOf(p('a', 1, { text: 'see #dd-1', tags: [tk('DD-1')] }))).toEqual([{ key: 'DD-1', inherited: false }])
  expect(labelsOf(p('b', 2, { parent: 'a', text: 'ok', tags: [tk('DD-1')] }))).toEqual([
    { key: 'DD-1', inherited: true },
  ])
  expect(labelsOf(p('c', 3, { text: 'mine', tags: [tk('DD-2')] }))).toEqual([{ key: 'DD-2', inherited: false }]) // a branch's
  const chat = { author: { kind: 'chat' as const, id: asSessionId('s'), title: 'x' } }
  const ask = p('q', 1, { ...chat, tags: [{ kind: 'human' }] })
  expect(youOpen(ask, [ask])).toBe(true)
  expect(youOpen(ask, [ask, p('r', 2, { ...chat, parent: 'q' })])).toBe(true) // an agent's reply
  expect(youOpen(ask, [ask, p('r', 2, { parent: 'q' })])).toBe(false) // the human's
  expect(youOpen({ ...ask, hidden: true }, [ask])).toBe(false)
  expect(ids(boardRows([ask, p('r', 2, { parent: 'q' })], { k: 'you' }))).toEqual([])
})

test('sideOf: labels in work by freshness, muted last, landed ones done; unread per view since its read', () => {
  const tk = (...refs: string[]) => ({
    tags: refs.map((ref) => ({ kind: 'ticket' as const, ref })),
    author: { kind: 'chat' as const, id: asSessionId('s1'), title: 'x' },
  })
  const posts = [p('a', 1, tk('DD-1')), p('b', 2, tk('DD-2')), p('c', 3, tk('DD-3')), p('d', 4, tk('DD-1')), p('e', 5)]
  const item = (key: string, state: FactoryState) => factoryItem(asProjectId('p1'), key, state, 0)
  const chats = [{ id: asSessionId('s1'), title: 'Chat', status: 'idle' as const, agent: 'claude' as const }]
  const side = sideOf(posts, [item('DD-3', 'merged'), item('DD-2', 'working')], chats, {
    read: { 't:DD-1': 1 },
    muted: ['DD-2'],
  })
  expect(side.labels.map((l) => [l.key, l.unread, l.muted, l.state])).toEqual([
    ['DD-1', 1, false, undefined],
    ['DD-2', 1, true, 'working'],
  ])
  expect(side.done.map((l) => l.key)).toEqual(['DD-3'])
  expect(side.chats.map((c) => [c.id, c.unread])).toEqual([[asSessionId('s1'), 4]])
  expect(readAll(posts, { k: 'ticket', key: 'DD-1' }, { read: {}, muted: [] }).read).toEqual({ 't:DD-1': 4 })
})

test('chatViewName: the title, or the duck when the title is empty', () => {
  expect(chatViewName({ id: 's1', title: 'Router', handle: 'teal' })).toBe('Router')
  expect(chatViewName({ id: 's1', title: '  ', handle: 'teal' })).toBe('Teal')
  expect(chatViewName({ id: 's1', title: '' })).toBe('s1')
})

test('who names a chat by its title, not its duck', () => {
  const id = asSessionId('s1')
  const a = { kind: 'chat' as const, id, title: 'Old title', handle: 'teal' }
  expect(who(a, [{ id, title: 'Router', handle: 'teal' }])).toBe('Router')
  expect(who(a)).toBe('Old title')
  expect(who({ ...a, title: '' })).toBe('Teal')
  expect(who({ kind: 'remote', who: 'chat', host: 'other', title: 'Router', handle: 'teal' })).toBe('Router on other')
})

test('sideOf orders chats: unread first, then the latest post, silent last', () => {
  const s1 = asSessionId('s1'),
    s2 = asSessionId('s2'),
    s3 = asSessionId('s3')
  const chat = (id: typeof s1) => ({ id, title: id, status: 'idle' as const, agent: 'claude' as const })
  const posts = [
    p('old', 1, { author: { kind: 'chat', id: s1, title: 'old' } }),
    p('tag', 4, { tags: [{ kind: 'chat', ref: s3 }] }),
    p('new', 10, { author: { kind: 'chat', id: s2, title: 'new' } }),
  ]
  const chats = [chat(s3), chat(s2), chat(s1)]
  const read = { [`c:${s1}`]: 1, [`c:${s2}`]: 10, [`c:${s3}`]: 4 }
  expect(sideOf(posts, [], chats, { read, muted: [] }).chats.map((c) => c.id)).toEqual([s2, s3, s1])
  expect(
    sideOf(posts, [], chats, { read: { [`c:${s2}`]: 10, [`c:${s3}`]: 4 }, muted: [] }).chats.map((c) => c.id),
  ).toEqual([s1, s2, s3])
})

test("toastable: a new post tagging @human, the human's own too; not a rebroadcast, not hidden", () => {
  const you = p('a', 1, { tags: [{ kind: 'human' }] })
  expect([toastable(you, true), toastable(you, false), toastable(p('b', 2), true)]).toEqual([true, false, false])
  expect(toastable({ ...you, hidden: true }, true)).toBe(false)
  expect(toastable({ ...you, author: { kind: 'human' } }, true)).toBe(true)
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

test('postView: a verdict call is its card, another call its fields; a factory note folds; a reminder is quiet', () => {
  const criteria = [{ id: 'c1', pass: true, evidence: 'ran it' }]
  const v = postView(p('a', 1, { call: { method: 'factory.verdict', args: { criteria, notes: 'ok' } } }))
  expect(v.kind === 'call' && v.verdict).toEqual({ criteria, notes: 'ok' })
  expect(v.kind === 'call' && v.score).toEqual({ k: 1, n: 1 })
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

// DD-178: a run of posts and wakes with one chat; a failed post is none and ends nothing; another chat's message ends it.
test('boardRuns: a failed post neither counts nor breaks a run; a received message ends it', () => {
  const o = asSessionId('o')
  const wake = (post: string): AgentEvent => ({
    type: 'user',
    text: post,
    origin: { kind: 'board', post, author: { kind: 'chat', id: o, title: 'Other' }, why: 'reply', body: post },
  })
  const post = (id: string, parent: string, isError = false): AgentEvent[] => [
    { type: 'tool_call', id, name: 'mcp__duckdock__feed_post', input: { text: `re ${parent}`, parent } },
    { type: 'tool_result', id, output: isError ? 'no' : 'Posted.', isError },
  ]
  const msg: AgentEvent = { type: 'message', id: 'm', from: o, fromTitle: 'Other', workspace: 'w', text: 'hi' }
  const evs = (...es: AgentEvent[]) =>
    es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: i + 1 }) as SessionEvent)
  const run = boardRuns(evs(wake('p1'), ...post('a', 'p1'), ...post('b', 'p1', true), wake('p2')))
  expect([...new Set(run.values())].map((r) => [r.chat.title, r.seqs, r.last])).toEqual([['Other', [1, 2, 6], 'p2']])
  expect(boardRuns(evs(wake('p1'), ...post('a', 'p1'), msg, wake('p2'))).size).toBe(0)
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

test('a channel: its posts in its view and @you alone; the list keeps it open or archived, and the human in it', () => {
  const tk = { tags: [{ kind: 'ticket' as const, ref: 'DD-1' }] }
  const posts = [
    p('a', 1, tk),
    p('b', 2, { ...tk, channel: asChannelId('c1') }),
    p('c', 3, { channel: asChannelId('c1'), tags: [{ kind: 'human' }] }),
  ]
  expect(ids(boardRows(posts, { k: 'all' }))).toEqual(['a'])
  expect(ids(boardRows(posts, { k: 'ticket', key: 'DD-1' }))).toEqual(['a'])
  expect(ids(boardRows(posts, { k: 'channel', id: asChannelId('c1') }))).toEqual(['b', 'c'])
  expect(ids(boardRows(posts, { k: 'you' }))).toEqual(['c'])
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
  const side = sideOf(posts, [], [], { read: {}, muted: [] }, [
    ch(asChannelId('c1'), { members: [{ member: 'human', ts: 0 }] }),
    ch(asChannelId('c2'), { closed: 5 }),
  ])
  expect(side.channels.map((c) => [c.id, c.unread, c.human])).toEqual([[asChannelId('c1'), 0, 'called']])
  expect(side.archived.map((c) => c.id)).toEqual([asChannelId('c2')])
  expect(side.labels.map((l) => l.key)).toEqual(['DD-1'])
  expect([humanIn({ members: [] }), humanIn({ members: [{ member: 'human', ts: 0, joined: true }] })]).toEqual([
    'reads',
    'in',
  ])
})

test("foldQuiet: 3+ chat notes in a row fold; a reply, another note, project or a gap breaks the run; tagName keeps a gone chat's title", () => {
  const f = { author: { kind: 'factory' as const }, tags: [{ kind: 'chat' as const, ref: asSessionId('c1') }] }
  const gone = (id: string, ts: number, o: Partial<Post> = {}) =>
    p(id, ts, { ...f, note: 'gone', text: `chat ${id}`, ...o })
  const shape = (posts: Post[]) =>
    foldQuiet(threads(posts, { k: 'all' })).map((x) =>
      'note' in x ? `${x.note}:${x.posts.map((y) => y.id).join('')}` : x.post.id,
    )
  const m = 60_000
  for (const [posts, want] of [
    [
      [gone('a', 1), gone('b', 2)],
      ['a', 'b'],
    ],
    [
      [gone('a', 1), gone('b', 2), gone('c', 3), p('d', 4)],
      ['gone:abc', 'd'],
    ],
    [
      [gone('a', 1), gone('b', 2), p('r', 3, { parent: 'b' }), gone('c', 4), gone('d', 5)],
      ['a', 'b', 'c', 'd'],
    ],
    [
      [gone('a', 1), gone('b', 2), gone('c', 3, { note: 'hatch' }), gone('d', 4)],
      ['a', 'b', 'c', 'd'],
    ],
    [
      [gone('a', 1), gone('b', 2), gone('c', 3, { project: asProjectId('p2') })],
      ['a', 'b', 'c'],
    ],
    [
      [gone('a', 0), gone('b', 5 * m), gone('c', 11 * m)],
      ['a', 'b', 'c'],
    ],
  ] as const)
    expect(shape([...posts])).toEqual([...want])
  expect(tagName(gone('a', 1), 'c1')).toBe('chat a')
  expect(tagName(gone('a', 1), 'c1', 'Live title')).toBe('Live title')
  expect(tagName(p('x', 1), 'c1')).toBe('c1')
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
