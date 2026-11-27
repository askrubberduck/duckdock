import { expect, test } from 'bun:test'

import { locale, setLang } from '../i18n/index.ts'
import { asChannelId, asProjectId, asSessionId } from '../ids.ts'
import type { AgentEvent, FactoryState, Project, SessionEvent } from '../protocol.ts'
import { boardPost as p } from './board-fixture.ts'
import {
  boardRows,
  boardRuns,
  feedScopes,
  humanIn,
  labelsOf,
  lastAsk,
  pickedOf,
  readAll,
  sideOf,
  withTag,
  youOpen,
  groupHead,
  merged,
  postView,
  termPost,
  termText,
  threadOf,
  threads,
  ticketsOf,
  toastable,
  who,
  withPost,
} from './board.ts'
import { duckLabel } from './ducks.ts'
import { factoryItem } from './lane-fixture.ts'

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
  expect(side.none).toBe(1)
  expect(side.chats.map((c) => [c.id, c.unread])).toEqual([[asSessionId('s1'), 4]])
  expect(readAll(posts, { k: 'ticket', key: 'DD-1' }, { read: {}, muted: [] }).read).toEqual({ 't:DD-1': 4 })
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

test("who: a chat by its duck's name (its handle's breed, or the handle itself), else by its title", () => {
  const a = { kind: 'chat' as const, id: asSessionId('s1'), title: 'Fix it' }
  expect(who(a)).toBe('Fix it')
  expect(who({ ...a, handle: 'sly-teal' })).toBe('Sly teal')
  expect(who({ ...a, handle: 'teal-2' })).toBe('Teal 2')
  expect(who({ ...a, handle: 'sly-pekin' })).toBe('Sly Pekin')
  expect(who({ ...a, handle: 'zloy-teal' })).toBe('zloy-teal')
  expect(who(a, [{ id: asSessionId('s1'), title: 'Now', handle: 'zloy' }])).toBe('zloy')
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

test("duckLabel in Russian: the epithet agrees with the breed's gender", () => {
  const was = locale()
  setLang('ru')
  try {
    expect([duckLabel('sly-teal'), duckLabel('sly-eider'), duckLabel('brave-gadwall')]).toEqual([
      'Хитрый чирок',
      'Хитрая гага',
      'Храбрая серая утка',
    ])
  } finally {
    setLang(was)
  }
})

test("feedScopes: a copy whose host's feed is its own leaves its origin's scope for one of its own", () => {
  const proj = (feed?: 'local'): Project => ({
    id: asProjectId('p'),
    path: '/a/web',
    name: 'web',
    git: true,
    createdAt: 0,
    trustMode: 'ask',
    trustColor: 'grey',
    origin: 'git@github.com:o/web.git',
    approvedOrigin: 'git@github.com:o/web.git',
    layout: 'workspaces',
    ...(feed && { feed }),
  })
  const h = (name: string, p: Project) => ({ name, connected: true, projects: [p], workspaces: [], sessions: [] })
  const scopes = feedScopes([h('a', proj('local')), h('b', proj()), h('c', proj())])
  expect(scopes.map((s) => [s.host, s.on.map((x) => x.host), !!s.local])).toEqual([
    ['b', ['b', 'c'], false],
    ['a', ['a'], true],
  ])
})
