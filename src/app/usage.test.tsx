import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { creditsText, primaryWindows, windowGrid, windowLabel, windowPace } from '../client/models.ts'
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

test('the ring opens a strip of Context, Usage and Limits: their gauges, the rest in hints', async () => {
  const html = await strip('a', usage('subscription'), session)
  expect(cells(html)).toEqual(['context', 'usage', 'limits'])
  expect(html).toContain('98k until auto-compact') // the context's hint
  expect(html).toContain('aria-valuenow="31"') // the context's gauge
  expect(html).toContain('aria-valuenow="62"') // the 5-hour window's
  // the account and the credits went into the limits' hint
  expect(html).toContain('vk@example.com')
  expect(html).toContain(creditsText(usage('subscription').credits!))
})

test('a new chat has no Usage and no context yet; an API key has no plan limits', async () => {
  const html = await strip('b', usage('apiKey'))
  expect(cells(html)).toEqual(['context', 'limits'])
  expect(html).toContain('No context reported yet')
  expect(html).toContain('Per token')
})

test("an API key's limits cell shows its 30 days' spend, the 24 hours' under it", async () => {
  const html = await strip('c', { ...usage('apiKey'), spent: { day: 1.2, month: 34.1, unpriced: false } })
  expect(html).toContain('$34.10')
  expect(html).toContain('$1.20 in 24 h')
})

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

test('scoped 5h and week windows localize, grid and pace like bare windows; strip shows first two', async () => {
  const now = Date.parse('2026-11-26T12:00:00Z')
  const w5 = { label: '5h:Gemini', usedPercent: 26, resetsAt: now + 2 * 3_600_000 }
  const ww = { label: 'week:Gemini', usedPercent: 6, resetsAt: now + 5 * 86_400_000 }
  const w3 = { label: '5h:Claude and GPT', usedPercent: 10, resetsAt: null }
  expect(windowLabel('5h:Gemini')).toBe('5-hour · Gemini')
  expect(windowLabel('5h:Gemini', true)).toBe('5h · Gemini')
  expect(windowGrid('5h:Gemini')).toEqual({ groups: 5, per: 3 })
  expect(windowPace(w5, now)).toBeCloseTo(0.6, 5)
  expect(creditsText({ balance: '42', source: 'antigravity' })).toContain('42')
  expect(primaryWindows([w5, ww, w3])).toEqual([w5, ww])
  const html = await strip('e', {
    account: { kind: 'subscription' },
    windows: [w5, ww, w3],
    fetchedAt: now,
  })
  expect(html).toContain('5-hour · Gemini')
  expect(html).toContain('Week · Gemini')
  expect(html).toContain('5-hour · Claude and GPT: 10%')
})
