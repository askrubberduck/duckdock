/** @jsxImportSource react */
// The chat composer's @ completion on the mock, as App runs it (useSlash with its chat): `@ma` lists the project's chat,
// Enter puts `@mallard ` in the text, marked as a tag; `@src` lists the workspace's files
// (workspace.files). A new chat's composer, with no chat yet, lists the same.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactElement, type ReactNode } from 'react'

import { chatAt } from '../../client/chat/complete.ts'
import { createMockClient } from '../../client/mock.ts'
import { connect, key, resetStore, rows } from '../../client/store.ts'
import { until } from '../../test-hostd.ts'
import { all, html } from '../factory/harness.tsx'
import { useSlash } from './slash.tsx'

afterEach(resetStore)

test('@ in a chat composer: candidates, Enter inserts the tag and a space; a new chat, with no chat yet, lists the same', async () => {
  const c = createMockClient()
  connect(c)
  const host = 'local',
    chat = () => rows().find((r) => r.key === key(host, 'b004'))?.session
  await until(() => !!chat())
  let popup: ReactNode = null,
    fresh = false, // a new chat's composer: its workspace alone
    onKey: ReturnType<typeof useSlash>['onKey'] = () => false,
    marks: ReturnType<typeof useSlash>['marks'] = [],
    text = '',
    type: (s: string) => void = () => {}
  function Host() {
    const [v, setV] = useState('')
    ;((text = v), (type = setV))
    const { projectId: project, id: ws } = chat()!.workspace
    const s = useSlash(
      c.call,
      host,
      fresh ? { agent: 'claude', project } : { session: chat()!.id },
      v,
      setV,
      fresh ? { project, ws } : chatAt(chat()!),
    )
    ;((popup = s.popup), (onKey = s.onKey), (marks = s.marks))
    return <text>composer</text>
  }
  const r = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  const draw = async () => void (await act(async () => void (await r.renderOnce())))
  const options = () => all(popup).filter((e: ReactElement<any>) => e.props.role === 'option')

  await act(async () => type('ask @ma'))
  await draw()
  expect(options().map((e) => html(e.props.children))).toEqual([expect.stringContaining('@mallard')])
  const key_ = (k: string) => ({ key: k, shiftKey: false, nativeEvent: {}, preventDefault() {}, stopPropagation() {} })
  await act(async () => void onKey(key_('Enter') as never))
  await draw()
  expect(text).toBe('ask @mallard ')
  expect(marks).toEqual([[4, 12]])
  expect(popup).toBeFalsy()

  await act(async () => type('@src/l'))
  await until(async () => (await draw(), options().length > 0))
  expect(options().map((e) => html(e.props.children))).toEqual([
    expect.stringContaining('@src/log.ts'),
    expect.stringContaining('@src/lib/util.ts'),
  ])

  fresh = true
  await act(async () => type('ask @a'))
  await draw()
  const chats = options().map((e) => html(e.props.children))
  expect(chats).toContainEqual(expect.stringContaining('@teal')) // the workspace's chat: no chat of its own to leave out
  expect(chats).toContainEqual(expect.stringContaining('@mallard'))
  await act(async () => type('@src/l'))
  await until(async () => (await draw(), options().some((e) => html(e.props.children).includes('@src/log.ts'))))
  r.renderer.destroy()
})
