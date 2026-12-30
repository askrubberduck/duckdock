import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentUsage, Session } from '../../protocol.ts'
import { ContextChip } from './usage.tsx'

// The chip's hooks run in OpenTUI's test renderer (as strip.test's): its usage fetch lands, then its tree is rendered to
// HTML. document: the popover's outside-press listener only.
;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }
const usage = (kind: 'subscription' | 'apiKey'): AgentUsage => ({
  account: { kind, plan: 'Max', email: 'vk@example.com' },
  windows: kind === 'apiKey' ? [] : [{ label: '5h', usedPercent: 62, resetsAt: Date.now() + 3_600_000 }],
  ...(kind === 'subscription' && { credits: { balance: '12.50', currency: 'USD', source: 'codex' as const } }),
  fetchedAt: Date.now(),
})

async function strip(host: string, u: AgentUsage, chat?: Session) {
  const client = { call: async () => u, on: () => () => {} } as never
  let el: ReactNode
  function Host() {
    el = ContextChip({
      client,
      host,
      agent: 'claude',
      session: chat,
      open: true,
      setOpen() {},
      keyHint: '⌘U',
      details() {},
      report() {},
      cost: chat && 0.61,
      used: chat && 744_000,
    })
    return <text>chip</text>
  }
  let s!: Awaited<ReturnType<typeof testRender>>
  await act(async () => {
    s = await testRender(<Host />, { width: 20, height: 2 })
    await Bun.sleep(0)
    await s.renderOnce()
  })
  const html = renderToStaticMarkup(el as ReactElement)
  s.renderer.destroy()
  return html
}

test("a host's login switched from a subscription to a key: the key's reading replaces the kept one", async () => {
  const sub = usage('subscription'),
    key = usage('apiKey')
  await strip('d', { ...sub, account: { ...sub.account!, id: 'me@x' } })
  const html = await strip('d', {
    ...key,
    windows: [],
    credits: undefined,
    account: { ...key.account!, id: 'k1' },
    spent: { day: 1.2, month: 34.1, unpriced: false },
  })
  expect(html).toContain('$34.10')
})
