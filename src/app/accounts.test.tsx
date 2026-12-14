import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { hideable, type AccountEntry } from '../client/accounts.ts'
import type { AgentUsage } from '../protocol.ts'
import { AccountRow } from './accounts.tsx'

const DAY = 86_400_000
const card = (account: NonNullable<AgentUsage['account']>) => {
  const e: AccountEntry = {
    key: `claude:${account.id}`,
    agent: 'claude',
    hosts: ['local'],
    u: { account, windows: [{ label: 'week', usedPercent: 11, resetsAt: null }], fetchedAt: Date.now() },
  }
  return renderToStaticMarkup(
    <AccountRow
      e={e}
      toHost={() => {}}
      onCharge={() => {}}
    />,
  )
}

test('an estimated charge shows its date once, tagged, with no date field until Change', () => {
  const html = card({
    id: 'me',
    kind: 'subscription',
    plan: 'Ultra',
    billing: { next: Date.now() + DAY, estimated: true },
  })
  expect(html.match(/≈ /g)?.length).toBe(1)
  expect(html).toContain('>estimate<')
  expect(html).toContain('>Change<')
  expect(html).not.toContain('<input')
  expect(html).not.toContain('>Reset<') // only a date the human set resets
  expect(html.match(/Ultra/g)?.length).toBe(1) // the plan once, as the badge
})

test('a paid-until date already past is a stale token: the next charge, unknown, to set', () => {
  const past = card({ id: 'me', kind: 'subscription', billing: { until: Date.now() - DAY } })
  const ahead = card({ id: 'me', kind: 'subscription', billing: { until: Date.now() + DAY } })
  expect(past).toContain('>Next charge<')
  expect(past).toContain('>date unknown<')
  expect(past).not.toContain('Paid until')
  expect(past).toContain('>Change<')
  expect(ahead).toContain('>Paid until<')
})

test('an account known by id offers Hide, a hidden one Show; one without an id offers neither', () => {
  const html = (account: NonNullable<AgentUsage['account']>, key = `claude:${account.id}`) =>
    renderToStaticMarkup(
      <AccountRow
        e={{ key, agent: 'claude', hosts: ['local'], u: { account, windows: [], fetchedAt: Date.now() } }}
        toHost={() => {}}
        onHide={
          hideable({ key, agent: 'claude', hosts: ['local'], u: { account, windows: [], fetchedAt: 0 } })
            ? () => {}
            : undefined
        }
      />,
    )
  expect(html({ id: 'me', kind: 'subscription' })).toContain('>Hide<')
  expect(html({ id: 'me', kind: 'subscription', hidden: true })).toContain('>Show<')
  const anon = html({ kind: 'subscription' }, 'local/claude')
  expect(anon).not.toContain('>Hide<')
  expect(anon).not.toContain('>Show<')
})
