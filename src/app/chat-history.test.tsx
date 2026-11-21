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
  const past = { agent: 'claude', agentSessionId: 'c1', title: 'mine', at: 2, kind: 'chat' },
    built = { agent: 'claude', agentSessionId: 'c2', title: 'built', at: 1, kind: 'builder' }
  await act(async () => pending.get('claude')!([past, built]))
  await settle()
  expect(labels()).toEqual(['mine', 'built', t('history.loading')])
  // one line: its kind, agent and age at the end; the human's own chat has no kind word
  const asides = (all(el).find((e) => Array.isArray(e.props.items))!.props.items as { aside?: string }[]).map((x) =>
    x.aside?.split(' · ').slice(0, -1),
  )
  expect(asides).toEqual([['claude'], [t('history.kind.builder'), 'claude'], undefined])
  for (const [a, ok] of pending) if (a !== 'claude') await act(async () => ok([]))
  await settle()
  expect(labels()).toEqual(['mine', 'built'])
})
