import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import type { UsageReport } from '../protocol.ts'
import { Accounts, planSummary } from './accounts.tsx'
import type { WsClient } from './app-types.ts'
import { fakeDocument } from './fake-dom.ts'
import { days, periods, Report, series } from './report.tsx'
import { UsagePage, type UsageTab } from './usage-page.tsx'

fakeDocument()
// The report's calendar and sums, one table each: periods cover the range (empty ones too); days are calendar days
// across DST; series stacks by project per period (an unpriced row adds its priced part), by model, account and
// provider; the plan summary is each account's fullest window, by its agent.
test("the report's periods, days across DST, series and plan summary", () => {
  expect(periods(Date.parse('2026-10-26T00:00:00Z'), Date.parse('2026-11-03T00:00:00Z'), 'week', 'UTC')).toEqual([
    '2026-10-26',
    '2026-11-02',
  ])
  expect(periods(Date.parse('2026-10-27T00:00:00Z'), Date.parse('2026-10-30T00:00:00Z'), 'day', 'UTC')).toEqual([
    '2026-10-27',
    '2026-10-28',
    '2026-10-29',
  ])
  // days: a 25-hour day and a 23-hour one in America/New_York
  const tz = process.env.TZ
  process.env.TZ = 'America/New_York'
  try {
    const nov1 = new Date(2026, 10, 1).getTime() // a 25-hour day
    expect(new Date(days(nov1, 1)).toISOString()).toBe('2026-11-02T05:00:00.000Z')
    expect(new Date(days(new Date(2026, 2, 8).getTime(), 1)).toISOString()).toBe('2026-03-09T04:00:00.000Z') // a 23-hour one
    expect(new Date(days(nov1, -29)).toISOString()).toBe('2026-10-03T04:00:00.000Z')
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
  const r = (period: string, name: string, cost: number | null) =>
    ({
      host: 'local',
      period,
      project: { id: name, name, path: null },
      agent: 'claude',
      account: 'a',
      model: 'm',
      state: 'live',
      sessions: 1,
      sessionIds: ['s'],
      messages: 1,
      tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 },
      costUsd: cost ?? 0,
      unpriced: cost === null,
      estimated: true,
      assumed: false,
    }) as any
  const s = series(
    [r('2026-10-26', 'duck', 1), r('2026-10-26', 'goose', 2), r('2026-10-26', 'duck', null)],
    'project',
    'cost',
  )
  expect(s).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'goose', value: 2 },
        { key: 'duck', value: 1 },
      ],
    },
  ])
  const rs = [
    { ...r('2026-10-26', 'duck', 1), model: 'opus', messages: 3 },
    { ...r('2026-10-26', 'goose', 1), model: 'opus', messages: 2 },
    { ...r('2026-10-26', 'duck', 1), model: 'haiku', messages: 7 },
  ]
  expect(series(rs, 'model', 'messages')).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'haiku', value: 7 },
        { key: 'opus', value: 5 },
      ],
    },
  ])
  expect(series(rs, 'account', 'tokens')).toEqual([{ period: '2026-10-26', parts: [{ key: 'claude:a', value: 6 }] }])
  expect(series([...rs, { ...rs[0], agent: 'codex', messages: 9 }], 'provider', 'messages')).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'codex', value: 9 },
        { key: 'claude', value: 12 },
      ].sort((a, b) => b.value - a.value),
    },
  ])
  const u = (...ws: [string, number | null][]) => ({
    windows: ws.map(([label, usedPercent]) => ({ label, usedPercent, resetsAt: null })),
    fetchedAt: 0,
  })
  expect(
    planSummary([
      { key: 'c', agent: 'claude', u: u(['5h', 78], ['week', 40]) },
      { key: 'o', agent: 'opencode', u: null },
      { key: 'x', agent: 'codex', u: u(['week', 92], ['5h', null]) },
    ]).map(({ agent, w }) => `${agent} ${w.usedPercent}%`),
  ).toEqual(['claude 78%', 'codex 92%'])
  expect(planSummary([{ key: 'x', agent: 'codex', u: u(['5h', null]) }])).toEqual([])
})

// As devices.test: Report's hooks run in OpenTUI's test renderer; its tree is read without a DOM.
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

test('a refetch shows a loading cue over the old numbers; a filter keeps each key its colour', async () => {
  const today = new Date()
  const period = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const row = (name: string, host: string, costUsd: number) => ({
    period,
    project: { id: null, name, path: null },
    agent: 'claude' as const,
    account: 'a',
    model: 'm',
    state: 'live' as const,
    projectState: 'live' as const,
    sessions: 1,
    sessionIds: [name],
    messages: 1,
    tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 },
    costUsd,
    unpriced: false,
    estimated: false,
    assumed: false,
  })
  const report: UsageReport = {
    rows: [row('duck', 'local', 3), row('goose', 'local', 1)],
    accounts: [],
    missing: 0,
    scanning: false,
  }
  let answer: (r: UsageReport) => void = () => {}
  const client = {
    hosts: () => [{ name: 'local', connected: true }],
    call: () => new Promise<UsageReport>((res) => (answer = res)),
  } as unknown as WsClient
  let el: ReactNode,
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    el = Report({ client, close: () => {} })
    return <text>x</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      redraw()
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).filter(f)
  const loading = () => find((e) => e.props.role === 'status').length
  const select = (label: string) => find((e) => e.type === 'select' && e.props['aria-label'] === label)[0]!
  // the legend's colour of a key: its swatch's series slot
  const colour = (key: string) => {
    const b = all(find((e) => e.props.className === 'report-legend')[0]!.props.children).find(
      (e) => e.type === 'button' && [e.props.children].flat().includes(key),
    )
    return b && all(b.props.children).find((e) => e.type === 'i')!.props.style.background
  }
  try {
    await settle()
    await act(async () => answer(report))
    await settle()
    expect(loading()).toBe(0)
    const goose = colour('goose')
    expect(goose).toBe('var(--series-2)')
    await act(async () => select('Project').props.onChange({ target: { value: 'goose' } }))
    await settle()
    expect(colour('goose')).toBe(goose) // goose alone ranks first, yet keeps its slot
    expect(colour('duck')).toBeUndefined() // filtered out of the legend
    await act(async () => select('Range').props.onChange({ target: { value: '7' } }))
    await settle()
    expect(loading()).toBe(1)
    expect(find((e) => e.props.className === 'work report stale').length).toBe(1)
    await act(async () => answer(report))
    await settle()
    expect(loading()).toBe(0)
  } finally {
    r.renderer.destroy()
  }
})

test('the Usage page keeps the report mounted behind the accounts tab, and mounts it only once asked for', async () => {
  let el: ReactNode,
    setTab = (_: UsageTab) => {}
  const went: string[] = []
  function Host({ first }: { first: UsageTab }) {
    const [tab, set] = useState(first)
    setTab = set
    el = UsagePage({
      client: {} as WsClient,
      tab,
      setTab: set,
      close: () => {},
      toHost: (agent, host) => void went.push(`${agent}@${host}`),
    })
    return <text>x</text>
  }
  // the report's place: shown, hidden (its filters live on), or none
  const report = () => {
    const x = all(el).find((e) => e.type === Report)
    return x && (x.props.hidden ? 'hidden' : 'shown')
  }
  const accounts = () => all(el).find((e) => e.type === Accounts)
  for (const [first, at] of [
    ['report', ['shown', 'hidden', 'shown']],
    ['accounts', [undefined, 'shown', 'hidden']],
  ] as const) {
    const r = await testRender(<Host first={first} />, { width: 20, height: 2 })
    try {
      const seen = [report()]
      const other = first === 'report' ? 'accounts' : 'report'
      for (const tab of [other, first] as const) {
        await act(async () => setTab(tab))
        seen.push(report())
        expect(!!accounts()).toBe(tab === 'accounts')
      }
      expect(seen).toEqual([...at])
    } finally {
      r.renderer.destroy()
    }
  }
  accounts()!.props.toHost('codex', 'duck')
  expect(went).toEqual(['codex@duck'])
})
