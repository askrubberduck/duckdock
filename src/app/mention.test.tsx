/** @jsxImportSource react */
// The chat composer's @ completion on the mock, as App runs it (useSlash with its chat): `@ma` lists the project's chat
// under its group head, Enter puts `@mallard ` in the text, marked as a tag; `@src` lists the workspace's files
// (workspace.files). A new chat's composer, with no chat yet, lists the same.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactElement, type ReactNode } from 'react'

import { chatAt } from '../client/complete.ts'
import { createMockClient } from '../client/mock.ts'
import { connect, key, resetStore, rows } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { until } from '../test-hostd.ts'
import { all, html } from './factory-harness.tsx'
import { useSlash } from './slash.tsx'

afterEach(resetStore)

test('@ in a chat composer: grouped candidates, Enter inserts the tag and a space', async () => {
  const c = createMockClient()
  connect(c)
  const host = 'local',
    chat = () => rows().find((r) => r.key === key(host, 'b004'))?.session
  await until(() => !!chat())
  let popup: ReactNode = null,
    onKey: ReturnType<typeof useSlash>['onKey'] = () => false,
    marks: ReturnType<typeof useSlash>['marks'] = [],
    text = '',
    type: (s: string) => void = () => {}
  function Host() {
    const [v, setV] = useState('')
    ;((text = v), (type = setV))
    const s = useSlash(c.call, host, { session: chat()!.id }, v, setV, chatAt(chat()!))
    ;((popup = s.popup), (onKey = s.onKey), (marks = s.marks))
    return <text>composer</text>
  }
  const r = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  const draw = async () => void (await act(async () => void (await r.renderOnce())))
  const options = () => all(popup).filter((e: ReactElement<any>) => e.props.role === 'option')

  await act(async () => type('ask @ma'))
  await draw()
  expect(html(popup)).toContain(`<div class="rail-lbl">${t('mention.chats')}</div>`)
  expect(options().map((e) => html(e.props.children))).toEqual([expect.stringContaining('@mallard')])
  const key_ = (k: string) => ({ key: k, shiftKey: false, nativeEvent: {}, preventDefault() {}, stopPropagation() {} })
  await act(async () => void onKey(key_('Enter') as never))
  await draw()
  expect(text).toBe('ask @mallard ')
  expect(marks).toEqual([[4, 12]])
  expect(popup).toBeFalsy()

  await act(async () => type('@src/l'))
  await until(async () => (await draw(), options().length > 0))
  expect(html(popup)).toContain(`<div class="rail-lbl">${t('mention.files')}</div>`)
  expect(options().map((e) => html(e.props.children))).toEqual([
    expect.stringContaining('@src/log.ts'),
    expect.stringContaining('@src/lib/util.ts'),
  ])
  r.renderer.destroy()
})

test("@ in a new chat's composer: no chat yet, its workspace's chats and files", async () => {
  const c = createMockClient()
  connect(c)
  const host = 'local',
    chat = () => rows().find((r) => r.key === key(host, 'b004'))?.session
  await until(() => !!chat())
  const { projectId: project, id: ws } = chat()!.workspace
  let popup: ReactNode = null,
    type: (s: string) => void = () => {}
  function Host() {
    const [v, setV] = useState('')
    type = setV
    popup = useSlash(c.call, host, { agent: 'claude', project }, v, setV, { project, ws }).popup
    return <text>composer</text>
  }
  const r = await act(() => testRender(<Host />, { width: 20, height: 2 }))
  const draw = async () => void (await act(async () => void (await r.renderOnce())))
  const options = () => all(popup).filter((e: ReactElement<any>) => e.props.role === 'option')

  await act(async () => type('ask @a'))
  await draw()
  expect(
    options()
      .map((e) => html(e.props.children))
      .slice(0, 2),
  ).toEqual([
    expect.stringContaining('@teal'), // the workspace's chat: no chat of its own to leave out
    expect.stringContaining('@mallard'),
  ])
  await act(async () => type('@src/l'))
  await until(async () => (await draw(), options().length > 0))
  expect(html(popup)).toContain(`<div class="rail-lbl">${t('mention.files')}</div>`)
  r.renderer.destroy()
})
