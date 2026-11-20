import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode } from 'react'

import { t } from '../i18n/index.ts'
import { asWorkspaceId } from '../ids.ts'
import { ChatHistory } from './chat-history.tsx'

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

// Regression: the menu waited for every agent's list, and codex's takes seconds; claude's rows show at once.
test("history: each agent's list shows as it comes, the loading row stays while one is out", async () => {
  const pending = new Map<string, (xs: unknown[]) => void>()
  const call = ((_h: string, _m: string, p: { agent: string }) =>
    new Promise((ok) => pending.set(p.agent, ok))) as never
  let el: ReactNode
  function Host() {
    el = ChatHistory({ call, host: 'h', ws: asWorkspaceId('w'), done: () => {} })
    return <text>h</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  await settle()
  const labels = () =>
    (all(el).find((e) => Array.isArray(e.props.items))!.props.items as { label: string }[]).map((x) => x.label)
  const button = all(el).find((e) => e.type === 'button')!
  await act(async () => button.props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } }))
  await settle()
  expect(labels()).toEqual([t('history.loading')])
  const past = { agent: 'claude', agentSessionId: 'c1', title: 'mine', at: 1, kind: 'chat' }
  await act(async () => pending.get('claude')!([past]))
  await settle()
  expect(labels()).toEqual(['mine', t('history.loading')])
  // Regression: the kind was a class, and "chat" took the chat pane's .chat (its flex, padding, mask).
  const kinds = all(el)
    .flatMap((e) => (Array.isArray(e.props.items) ? e.props.items : []))
    .flatMap((x: { glyph?: ReactNode; note?: ReactNode } | null) => (x ? [...all(x.glyph), ...all(x.note)] : []))
    .filter((e) => e.props.className === 'hist-kind')
  expect(kinds.map((e) => e.props['data-kind'])).toEqual(['chat', 'chat'])
  for (const [a, ok] of pending) if (a !== 'claude') await act(async () => ok([]))
  await settle()
  expect(labels()).toEqual(['mine'])
})
