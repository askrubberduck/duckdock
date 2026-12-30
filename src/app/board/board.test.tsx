/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { boardPost } from '../../client/board/fixture.ts'
import { stand } from '../../client/factory/lane-fixture.ts'
import { scope } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { ClientUpdate } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Post } from '../../protocol.ts'
import { asChannelId, asProjectId, asSessionId } from '../../protocol/ids.ts'
import { all, settle } from '../factory/harness.tsx'
import { BoardAll } from './all.tsx'
import { Board } from './board.tsx'

const s1 = asSessionId('s1'),
  s2 = asSessionId('s2'),
  p1 = asProjectId('p1')
const chat = (id: typeof s1, title: string) => ({ author: { kind: 'chat', id, title } }) as const

// each test's boards from scratch: the board domain keeps a page across mounts (a reopen shows the last one)
afterEach(() => void scope.emit('board.reset'))
test('the board: threads, the stream, hidden only under Hidden, what a post is, options, the thread aside, the composer', async () => {
  state.hosts = [
    {
      name: 'local',
      projects: [{ id: p1, name: 'duck' }],
      sessions: [
        { id: s1, title: 'router split', agent: 'claude', workspace: { projectId: p1 } },
        { id: s2, title: 'clean build', agent: 'codex', muted: true, workspace: { projectId: p1 } },
      ],
    },
  ] as never
  const criteria = [{ id: 'c1', pass: true, evidence: 'ran it' }]
  const posts: Post[] = [
    boardPost('g', 1, { ...chat(s2, 'clean build'), hidden: true, text: 'ok' }),
    boardPost('a', 2, { ...chat(s1, 'router split'), tags: [{ kind: 'ticket', ref: 'DD-148' }] }),
    boardPost('b', 3, { ...chat(s2, 'clean build'), tags: [{ kind: 'chat', ref: s1 }], woke: [s1] }),
    boardPost('c', 4, { ...chat(s1, 'router split'), parent: 'a', tags: [{ kind: 'ticket', ref: 'DD-148' }] }),
    boardPost('d', 5, {
      author: { kind: 'factory' },
      tags: [
        { kind: 'chat', ref: s1 },
        { kind: 'ticket', ref: 'DD-150' },
      ],
      note: 'review',
      text: 'duckdock factory: review the work',
    }),
    boardPost('e', 6, { ...chat(s1, 'router split'), tags: [{ kind: 'human' }] }),
    boardPost('f', 7, { stopped: true }),
    boardPost('v', 8, {
      ...chat(s1, 'router split'),
      call: { method: 'factory.verdict', args: { criteria, notes: '' } },
    }),
    boardPost('r', 9, { author: { kind: 'factory' }, tags: [{ kind: 'chat', ref: s1 }], note: 'remind' }),
    boardPost('o', 9.5, {
      ...chat(s1, 'router split'),
      tags: [{ kind: 'human' }],
      text: 'merge now?',
      options: [{ label: 'merge' }, { label: 'wait', description: 'till CI' }],
    }),
    ...['x', 'y', 'z'].map((id, i) => boardPost(id, 10 + i, { parent: 'v' })),
  ]
  const calls: [string, unknown][] = []
  const subs: ((u: ClientUpdate) => void)[] = []
  const push = (u: ClientUpdate) => subs.forEach((f) => f(u))
  const client = {
    call: async (_h: string, m: string, p: any) => {
      calls.push([m, p])
      if (m === 'board.list') return posts.toReversed()
      if (m === 'board.say') return boardPost('n', 20, { text: p.text, parent: p.parent ?? null })
      if (m === 'factory.list')
        return {
          items: [{ key: 'DD-148', ...stand('build'), chats: [], prompt: 'DD-148: split' }],
          projects: {},
          causes: [],
          offers: [],
        }
      if (m === 'channel.list') return []
      return {}
    },
    on: (fn: (u: ClientUpdate) => void) => (subs.push(fn), () => {}),
  } as never

  let el: ReactNode
  const opened: string[] = []
  function Host() {
    el = Board({
      client,
      host: 'local',
      project: p1,
      close() {},
      go() {},
      openTicket: (k) => opened.push(k),
    })
    return <text>board</text>
  }
  const s = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  await settle(s, 10)
  const els = () => all(el)
  const shown = (scope?: ReactElement<any>) =>
    all(scope ?? els().find((e) => e.props.className === 'feed-stream')!)
      .map((e) => e.props['data-post'])
      .filter(Boolean)
  const post = (id: string) => els().find((e) => e.props['data-post'] === id)!
  const text = (e: ReactElement<any>) =>
    all(e)
      .flatMap((x) => [x.props.children].flat())
      .filter((x) => typeof x === 'string' || typeof x === 'number')
      .join(' ')
  // a button by its text, or an IconButton by its label
  const button = (label: string, scope?: ReactElement<any>) =>
    all(scope ?? el).find((e) => e.props.label === label || (e.type === 'button' && text(e).includes(label)))!
  const press = async (label: string, scope?: ReactElement<any>) => (
    await act(async () => button(label, scope).props.onClick()),
    await settle(s, 10)
  )

  expect(calls.map((c) => c[0])).toEqual(['board.list', 'factory.list', 'board.seen', 'channel.list'])
  // a thread: c under a; v's last two replies under it, the third behind "1 more"
  expect(shown()).toEqual(['a', 'c', 'b', 'd', 'e', 'f', 'v', 'y', 'z', 'r', 'o'])
  const under = (id: string) => shown(all(post(id)).find((e) => e.props.className === 'thread'))
  expect(under('a')).toEqual(['c'])
  expect(under('v')).toEqual(['y', 'z'])
  // the views beside the feed: the project stream, the chats, Hidden
  const views = () =>
    els().filter(
      (e) =>
        e.type === 'button'
        && String(e.props.className).split(' ').includes('nav-it')
        && e.props['aria-current'] !== undefined,
    )
  const view = async (name: string) => (
    await act(async () =>
      views()
        .find((e) => text(e).includes(name))!
        .props.onClick(),
    ),
    await settle(s, 10)
  )
  expect(button(t('board.unmute'), post('b'))).toBeDefined()
  expect(all(post('a')).find((e) => e.props.k === 'DD-148')?.props.state).toBe('build')
  // what a post is: a verdict its card, a factory brief folded
  expect(all(post('v')).find((e) => e.props.criteria)?.props.criteria).toEqual(criteria)
  expect(all(post('d')).find((e) => e.type === 'details')).toBeDefined()

  await act(async () =>
    els()
      .find((e) => e.props.k === 'DD-148')!
      .props.open(),
  )
  expect(opened).toEqual(['DD-148'])
  expect(shown()).toEqual(['a', 'c', 'b', 'd', 'e', 'f', 'v', 'y', 'z', 'r', 'o'])
  await view('router split')
  expect(shown()).toContain('a')
  await view('duck')
  expect(shown()).toEqual(['a', 'c', 'b', 'd', 'e', 'f', 'v', 'y', 'z', 'r', 'o'])
  // a post's options: a pick is the human's reply with its label (a click, or its number)
  const group = all(post('o')).find((e) => e.props.role === 'radiogroup')!
  await act(async () => group.props.onKeyDown({ key: '2', preventDefault() {} }))
  expect(calls.at(-1)).toEqual(['board.say', { project: p1, text: 'wait', parent: 'o' }])
  await settle(s, 10)
  expect(shown()).toContain('o')
  await view(t('board.hidden'))
  expect(shown()).toEqual(['g'])
  await press(t('board.show'), post('g'))
  expect(calls.at(-1)).toEqual(['board.hide', { id: 'g', hidden: false }])
  await view('duck')

  // "1 more" opens the thread aside, whole; the composer replies into it
  await press(t('board.replies', { n: 1 }))
  const side = () => els().find((e) => e.type === 'aside')
  expect(shown(side())).toEqual(['v', 'x', 'y', 'z'])
  await press(t('settings.close'), side())
  expect(side()).toBeUndefined()

  // the composer: a reply to b, posted; the new post joins the feed under b
  await press(t('board.reply'), post('b'))
  const box = () => els().find((e) => e.type === 'textarea')!
  await act(async () => box().props.onChange({ target: { value: 'keep it @s1', selectionStart: 11 } }))
  await settle(s, 10)
  await press(t('board.post'))
  expect(calls.filter((c) => c[0] === 'board.say').at(-1)).toEqual([
    'board.say',
    { project: p1, text: 'keep it @s1', parent: 'b' },
  ])
  expect(under('b')).toEqual(['n'])
  // in a chat's view the composer puts its tag in front, till the human takes it off
  await view('router split')
  await act(async () => box().props.onChange({ target: { value: 'next', selectionStart: 4 } }))
  await press(t('board.post'))
  expect(calls.filter((c) => c[0] === 'board.say').at(-1)).toEqual(['board.say', { project: p1, text: `@${s1} next` }])
  await view('duck')
  expect(box().props.value).toBe('')

  // a new live post tagging the human: in the feed, and the board seen again; its rebroadcast (woke) is not new
  const l = boardPost('l', 30, { tags: [{ kind: 'human' }] })
  await act(async () => push({ type: 'post', host: 'local', ...l, new: true }))
  await settle(s, 10)
  expect(shown().at(-1)).toBe('l')
  expect(calls.at(-1)?.[0]).toBe('board.seen')
  const n = calls.length
  await act(async () => push({ type: 'post', host: 'local', ...l, woke: [asSessionId('s1')] }))
  await settle(s, 10)
  expect(calls.length).toBe(n)
  act(() => s.renderer.destroy())
})

// A private channel (DD-224): in the list, its posts in its view alone; the human reads it, joins a chat's call from
// the read-only strip or the call's post, then posts there; a live update moves it.
test('a channel: listed, read only till the human joins, then the composer posts into it', async () => {
  state.hosts = [
    {
      name: 'local',
      projects: [{ id: p1, name: 'duck' }],
      sessions: [{ id: s1, title: 'router split', agent: 'claude', handle: 'teal', workspace: { projectId: p1 } }],
    },
  ] as never
  const ch = {
    id: asChannelId('c1'),
    project: p1,
    name: 'hub-protocol',
    purpose: 'agree on op drop',
    by: s1,
    ts: 1,
    members: [
      { member: s1, ts: 1 },
      { member: 'human', ts: 1 },
    ],
  }
  const posts = [
    boardPost('a', 1, { ...chat(s1, 'router split') }),
    boardPost('k', 2, {
      ...chat(s1, 'router split'),
      channel: asChannelId('c1'),
      tags: [{ kind: 'human' }],
      text: 'Channel hub',
    }),
  ]
  const calls: [string, any][] = []
  const subs: ((u: ClientUpdate) => void)[] = []
  const client = {
    call: async (_h: string, m: string, p: any) => {
      calls.push([m, p])
      if (m === 'board.list') return posts.toReversed()
      if (m === 'channel.list') return [ch]
      if (m === 'factory.list') return { items: [], projects: {}, causes: [], offers: [] }
      if (m === 'board.say') return boardPost('n', 20, { text: p.text, channel: p.channel })
      if (m === 'channel.join') return { ...ch, members: [ch.members[0]!, { member: 'human', ts: 1, joined: true }] }
      return {}
    },
    on: (fn: (u: ClientUpdate) => void) => (subs.push(fn), () => {}),
  } as never
  let el: ReactNode
  function Host() {
    el = Board({ client, host: 'local', project: p1, close() {}, go() {} })
    return <text>board</text>
  }
  const s = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  await settle(s, 10)
  const els = () => all(el)
  const text = (e: ReactElement<any>) =>
    all(e)
      .flatMap((x) => [x.props.children].flat())
      .filter((x) => typeof x === 'string')
      .join(' ')
  const feed = () =>
    all(els().find((e) => e.props.className === 'feed-stream')!)
      .map((e) => e.props['data-post'])
      .filter(Boolean)
  const btn = (label: string) => els().find((e) => e.type === 'button' && text(e).includes(label))!
  const press = async (label: string) => (await act(async () => btn(label).props.onClick()), await settle(s, 10))
  expect(feed()).toEqual(['a']) // the stream keeps the channel out
  const wait = () =>
    els().find((e) => e.type === 'button' && e.props.children === 1 && String(e.props.className).includes('chip'))
  expect(wait()).toBeDefined()
  await act(async () => wait()!.props.onClick())
  await settle(s, 10)
  expect(feed()).toEqual(['k'])
  const view = async (name: string) => (
    await act(async () =>
      els()
        .find(
          (e) =>
            e.type === 'button' && String(e.props.className).split(' ').includes('nav-it') && text(e).includes(name),
        )!
        .props.onClick(),
    ),
    await settle(s, 10)
  )
  await view('duck')
  expect(feed()).toEqual(['a'])
  await view('hub-protocol')
  expect(feed()).toEqual(['k'])
  expect(els().some((e) => e.type === 'textarea')).toBe(false) // read only: called, not joined
  expect(text(els().find((e) => e.props.className === 'info-strip')!)).toContain(t('board.chCalled'))
  await press(t('board.join'))
  expect(calls.at(-1)).toEqual(['channel.join', { project: p1, channel: asChannelId('c1') }])
  // its answer puts the human in: the composer comes
  const box = els().find((e) => e.type === 'textarea')!
  await act(async () => box.props.onChange({ target: { value: 'release at once', selectionStart: 15 } }))
  await settle(s, 10)
  await press(t('board.post'))
  expect(calls.filter((c) => c[0] === 'board.say').at(-1)).toEqual([
    'board.say',
    { project: p1, text: 'release at once', channel: asChannelId('c1') },
  ])
  act(() => s.renderer.destroy())
})

test('all projects: every project once (one origin on two hosts), posts in time order, a post to the picked one', async () => {
  const p2 = asProjectId('p2'),
    p3 = asProjectId('p3')
  const git = (id: typeof p1, name: string, origin: string | null) => ({
    id,
    name,
    git: true,
    path: `/r/${name}`,
    origin,
    approvedOrigin: origin,
  })
  state.hosts = [
    { name: 'local', connected: true, projects: [git(p1, 'duck', 'https://x/duck')], sessions: [] },
    {
      name: 'vps',
      connected: true,
      projects: [git(p2, 'duck', 'https://x/duck'), git(p3, 'site', 'https://x/site')],
      sessions: [],
    },
  ] as never
  const pages: Record<string, Post[]> = {
    'local/p1': [boardPost('a', 1, { project: p1 }), boardPost('c', 3, { project: p1 })],
    'vps/p3': [boardPost('b', 2, { project: p3, author: { kind: 'human' } })],
    // the vps copy of duck: a post of its own (no hub relayed it) and a's relayed copy, shown once
    'vps/p2': [boardPost('a', 1, { project: p2 }), boardPost('d', 4, { project: p2 })],
  }
  const calls: [string, string, unknown][] = []
  const client = {
    call: async (h: string, m: string, p: any) => {
      calls.push([h, m, p])
      if (m === 'board.list') return pages[`${h}/${p.project}`] ?? []
      if (m === 'board.say') return boardPost('n', 20, { text: p.text })
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = BoardAll({ client, host: 'vps', project: p3, close() {}, go() {} })
    return <text>board</text>
  }
  const s = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  await settle(s, 10)
  const els = () => all(el)
  const text = (e: ReactElement<any>) =>
    all(e)
      .flatMap((x) => [x.props.children].flat())
      .filter((x) => typeof x === 'string')
      .join(' ')
  // each copy read: duck's on local and vps, site on vps
  expect(calls.filter((c) => c[1] === 'board.list').map((c) => `${c[0]}/${(c[2] as any).project}`)).toEqual([
    'local/p1',
    'vps/p2',
    'vps/p3',
  ])
  expect(calls.filter((c) => c[1] === 'board.seen').map((c) => `${c[0]}/${(c[2] as any).project}`)).toEqual([
    'local/p1',
    'vps/p2',
    'vps/p3',
  ])
  const feed = els().find((e) => e.props.className === 'feed-stream')!
  expect(
    all(feed)
      .map((e) => e.props['data-post'])
      .filter(Boolean),
  ).toEqual(['a', 'b', 'c', 'd'])
  const views = () =>
    els().filter(
      (e) =>
        e.type === 'button'
        && String(e.props.className).split(' ').includes('nav-it')
        && e.props['aria-current'] !== undefined,
    )
  expect(views().map(text)).toEqual([t('board.allProjects'), 'duck', 'site'])
  // the open project is where a post goes
  const box = els().find((e) => e.type === 'textarea')!
  await act(async () => box.props.onChange({ target: { value: 'ship it', selectionStart: 7 } }))
  await settle(s, 10)
  await act(async () =>
    els()
      .find((e) => e.type === 'button' && text(e).includes(t('board.post')))!
      .props.onClick(),
  )
  await settle(s, 10)
  expect(calls.filter((c) => c[1] === 'board.say')).toEqual([['vps', 'board.say', { project: p3, text: 'ship it' }]])
  await act(async () =>
    views()
      .find((e) => text(e).includes('duck'))!
      .props.onClick(),
  )
  await settle(s, 10)
  expect(
    all(els().find((e) => e.props.className === 'feed-stream')!)
      .map((e) => e.props['data-post'])
      .filter(Boolean),
  ).toEqual(['a', 'c', 'd'])
  await act(async () =>
    views()
      .find((e) => text(e).includes(t('board.allProjects')))!
      .props.onClick(),
  )
  await settle(s, 10)
  expect(
    all(els().find((e) => e.props.className === 'feed-stream')!)
      .map((e) => e.props['data-post'])
      .filter(Boolean),
  ).toEqual(['a', 'b', 'c', 'd', 'n'])
  act(() => s.renderer.destroy())
})
