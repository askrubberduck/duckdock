import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import type { UsageReport } from '../protocol.ts'
import type { Client } from './modals.tsx'
import { Report } from './report.tsx'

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
  } as unknown as Client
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
