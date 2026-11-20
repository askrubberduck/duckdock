import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { creditsText } from '../client/models.ts'
import type { AgentUsage, Session } from '../protocol.ts'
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
const session = {
  id: 's',
  status: 'idle',
  createdAt: Date.now() - 3_600_000,
  context: { used: 62_000, window: 200_000, compactAt: 160_000 },
} as Session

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
const cells = (html: string) => [...html.matchAll(/class="ctx-cell ctx-(\w+)/g)].map((m) => m[1])

test('the ring opens a strip of Context, Usage, Limits and Auth: the chat, its spend, the plan and the sign-in', async () => {
  const html = await strip('a', usage('subscription'), session)
  expect(cells(html)).toEqual(['context', 'usage', 'limits', 'auth'])
  expect(html).toContain('31%')
  expect(html).toContain('62k<small class="dim">/ 200k</small>')
  expect(html).toContain('98k until auto-compact')
  expect(html).toContain('$0.61')
  expect(html).toContain('744k tokens')
  expect(html).toContain('aria-valuenow="62"')
  // the strip hides only the reset column (meter-reset), never the credits' balance
  expect(html).toContain(`<span>${creditsText(usage('subscription').credits!)}</span>`)
  expect(html).toContain('meter-reset')
  expect(html).toContain('Max plan')
  expect(html).toContain('vk@example.com')
})

test('a new chat has no Usage and no context yet; an API key has no plan limits', async () => {
  const html = await strip('b', usage('apiKey'))
  expect(cells(html)).toEqual(['context', 'limits', 'auth'])
  expect(html).toContain('No context reported yet')
  expect(html).toContain('Per token')
  expect(html).toContain('API key')
})
