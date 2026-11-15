/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { boardPost } from '../client/board-fixture.ts'
import { state } from '../client/store.ts'
import type { ClientUpdate } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import type { Post } from '../protocol.ts'
import { Board, complete } from './board.tsx'
import { all } from './factory-harness.tsx'

const s1 = asSessionId('s1'),
  s2 = asSessionId('s2'),
  p1 = asProjectId('p1')
const chat = (id: typeof s1, title: string) => ({ author: { kind: 'chat', id, title } }) as const

test('complete: @ offers the project chats by id or title and inserts the id; # the loaded tickets', () => {
  const chats = [
    { id: s1, title: 'router split' },
    { id: s2, title: 'clean build' },
  ]
  expect(complete('hi @rou', 7, chats, [])).toEqual({ from: 3, items: [{ label: 'router split · s1', insert: '@s1' }] })
  expect(complete('@', 1, chats, [])?.items.map((x) => x.insert)).toEqual(['@s1', '@s2'])
  expect(complete('see #dd', 7, chats, ['DD-148', 'XY-1'])).toEqual({
    from: 4,
    items: [{ label: '#DD-148', insert: '#DD-148' }],
  })
  expect(complete('a@b', 3, chats, [])).toBeNull() // an address, not a tag
  expect(complete('@zz', 3, chats, [])).toBeNull()
})

test('the board: rows with a reply under its post, chips, the foot, hidden only under Hidden, the composer says', async () => {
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
  const posts: Post[] = [
    boardPost('g', 1, { ...chat(s2, 'clean build'), hidden: true, text: 'ok' }),
    boardPost('a', 2, { ...chat(s1, 'router split'), tags: [{ kind: 'ticket', ref: 'DD-148' }] }),
    boardPost('b', 3, { ...chat(s2, 'clean build'), tags: [{ kind: 'chat', ref: s1 }], woke: [s1] }),
    boardPost('c', 4, {
      ...chat(s1, 'router split'),
      parent: 'a',
      tags: [{ kind: 'ticket', ref: 'DD-148' }],
      woke: [s2],
      depth: 1,
    }),
    boardPost('d', 5, { author: { kind: 'factory' }, tags: [{ kind: 'ticket', ref: 'DD-150' }] }),
    boardPost('e', 6, { ...chat(s1, 'router split'), tags: [{ kind: 'human' }] }),
    boardPost('f', 7, { stopped: true }),
  ]
  const calls: [string, unknown][] = []
  let push: (u: ClientUpdate) => void = () => {}
  const client = {
    call: async (_h: string, m: string, p: any) => {
      calls.push([m, p])
      if (m === 'board.list') return posts.toReversed()
      if (m === 'board.say') return boardPost('n', 9, { text: p.text, parent: p.parent ?? null })
      return {}
    },
    on: (fn: (u: ClientUpdate) => void) => ((push = fn), () => {}),
  } as never

  let el: ReactNode
  function Host() {
    el = Board({ client, host: 'local', project: p1, close() {} })
    return <text>board</text>
  }
  const s = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  const settle = () =>
    act(async () => {
      await Bun.sleep(10)
      await s.renderOnce()
    })
  await settle()
  const els = () => all(el)
  const shown = () =>
    els()
      .filter((e) => e.props['data-post'])
      .map((e) => `${e.props['data-post']}${/ reply/.test(e.props.className) ? '>' : ''}`)
  const post = (id: string) => els().find((e) => e.props['data-post'] === id)!
  const text = (e: ReactElement<any>) =>
    all(e)
      .flatMap((x) => [x.props.children].flat())
      .filter((x) => typeof x === 'string' || typeof x === 'number')
      .join(' ')
  const button = (label: string, scope?: ReactElement<any>) =>
    all(scope ?? el).find((e) => e.type === 'button' && text(e).includes(label))!
  const press = async (label: string, scope?: ReactElement<any>) => (
    await act(async () => button(label, scope).props.onClick()),
    await settle()
  )

  expect(calls.map((c) => c[0])).toEqual(['board.list', 'board.seen'])
  expect(shown()).toEqual(['a', 'c>', 'b', 'd', 'e', 'f'])
  // chips: All, @you with its count, the tickets, Hidden
  const chips = els().filter((e) => e.type === 'button' && 'aria-pressed' in e.props)
  expect(chips.map(text)).toEqual(['All', '@you 1', '#DD-148', '#DD-150', 'Hidden'])
  expect(post('e').props.className).toContain(' you')
  expect(post('f').props.className).toContain(' me')
  // authors, tags as chips, the foot
  expect(text(post('b'))).toContain('@router split')
  expect(text(post('b'))).toContain(t('board.muted'))
  expect(text(post('b'))).toContain(t('board.unmute'))
  expect(text(post('c'))).toContain(t('board.woke', { who: 'clean build' }))
  expect(text(post('c'))).toContain(t('board.depth', { n: 1 }))
  expect(text(post('d'))).toContain(t('board.factory'))
  expect(text(post('f'))).toContain(t('board.me'))
  expect(text(post('f'))).toContain(t('board.stopped'))

  await press('#DD-148')
  expect(shown()).toEqual(['a', 'c>'])
  await press('@you')
  expect(shown()).toEqual(['e'])
  await press('Hidden')
  expect(shown()).toEqual(['g'])
  expect(post('g').props.className).toContain(' hid')
  await press(t('board.show'), post('g'))
  expect(calls.at(-1)).toEqual(['board.hide', { id: 'g', hidden: false }])
  await press('All')

  // the composer: a reply to b, posted; the new post joins the feed
  await press(t('board.reply'), post('b'))
  expect(text(els().find((e) => e.props.className === 'bd-re')!)).toContain(
    t('board.replying', { who: 'clean build', at: '' }).split(' · ')[0]!,
  )
  const box = () => els().find((e) => e.type === 'textarea')!
  await act(async () => box().props.onChange({ target: { value: 'keep it @s1', selectionStart: 11 } }))
  await settle()
  await press(t('board.post'))
  expect(calls.find((c) => c[0] === 'board.say')).toEqual([
    'board.say',
    { project: p1, text: 'keep it @s1', parent: 'b' },
  ])
  expect(shown()).toContain('n>')
  expect(box().props.value).toBe('')
  expect(els().some((e) => e.props.className === 'bd-re')).toBe(false)

  // a new live post tagging the human: in the feed, and the board seen again; its rebroadcast (woke) is not new
  const l = boardPost('l', 10, { tags: [{ kind: 'human' }] })
  await act(async () => push({ type: 'post', host: 'local', ...l, new: true }))
  await settle()
  expect(shown().at(-1)).toBe('l')
  expect(calls.at(-1)?.[0]).toBe('board.seen')
  const n = calls.length
  await act(async () => push({ type: 'post', host: 'local', ...l, woke: [asSessionId('s1')] }))
  await settle()
  expect(calls.length).toBe(n)
  act(() => s.renderer.destroy())
})
