import { expect, test } from 'bun:test'

import { act } from 'react'

import { createMockClient, mockOut, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { WriteRows } from './factory-enqueue.tsx'
import { all, html, label, mount } from './factory-harness.tsx'

// The mock's builders propose no tracker writes: factory.list's FP-1 gets a write batch.
test('the Gate: a write batch, an edit as its diff and the rest quoted, each row checked but a changed one, which the human may check; Apply checked sends the checked rows', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const writes = [
    {
      op: 'edit',
      args: { key: 'DD-74', body: 'Kind: code\n\nWhen a PR opens' },
      was: { at: 't', title: 'T', body: 'When a PR opens' },
      parts: ['kind'],
      why: "no rule covers edit of kind on DD-74 (not DD-70's own)",
    },
    { op: 'comment', args: { key: 'DD-70', text: 'The PR head moved.' }, why: 'no [[factory.writes]] rule' },
    { op: 'link', args: { key: 'DD-70', relates: ['DD-74'] }, why: 'no [[factory.writes]] rule', changed: true },
  ]
  const sent: unknown[] = []
  const call = (h: string, m: string, p: any) =>
    m === 'factory.act'
      ? (sent.push(p), Promise.resolve({}))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<any>)(h, m, p).then((r) =>
          m === 'factory.list'
            ? { ...r, items: r.items.map((i: any) => (i.key === 'FP-1' ? { ...i, writes } : i)) }
            : r,
        )
  const m = await mount({ tickets: mockTickets(), call } as never)
  try {
    await m.open('FP-1')
    const row = () => m.find((e) => e.props['data-gate'] === 'FP-1')
    expect(
      all(m.find((e) => e.props['data-verdicts'], row()))
        .filter((e) => e.type === 'button')
        .map(label),
    ).toEqual(['Kill', 'Defer', 'Clarify', 'Apply checked'])
    expect(html(row())).not.toContain('data-choices')
    const boxes = () =>
      all(WriteRows(all(row()).find((e) => e.type === WriteRows)!.props)).filter(
        (e) => e.type === 'input' && e.props.type === 'checkbox',
      ) // its rows, rendered
    expect(boxes().map((b) => [b.props.checked, !!b.props.disabled])).toEqual([
      [true, false],
      [true, false],
      [false, false],
    ])
    expect(html(row())).toContain('Kind: code') // the edit's diff
    expect(html(row())).toContain('agent text · untrusted')
    expect(html(row())).toContain('The PR head moved.')
    expect(html(row())).toContain('confirmed again, it applies to the ticket as it is now')
    expect(html(row())).toContain('2 of 3 checked')
    await act(async () => boxes()[0]!.props.onChange())
    await m.settle()
    expect(html(row())).toContain('1 of 3 checked')
    await act(async () => boxes()[2]!.props.onChange()) // the changed row, checked again
    await m.settle()
    expect(html(row())).toContain('2 of 3 checked')
    await m.press('Apply checked', row())
    expect(sent).toEqual([{ project: 'p1', key: 'FP-1', wait: expect.any(String), act: { do: 'go', rows: [1, 2] } }])
  } finally {
    m.done()
  }
})

// The mock's act answer hands the answer over at once: factory.list's ENG-166 is stubbed answered, not yet
// with the builder.
test('answered, not yet with the builder (its turn still runs): off the YOU strip and its count', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.list'
      ? Promise.resolve(mock.call(h, m as never, a as never)).then((r: any) => ({
          ...r,
          items: r.items.map((i: any) =>
            i.key === 'ENG-166'
              ? { ...i, waits: i.waits.map((w: any) => (w.kind === 'question' ? { ...w, by: 'line' } : w)) }
              : i,
          ),
        }))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  try {
    expect(await m.you()).toContain('ENG-161') // the other needs stay
    expect(await m.you()).not.toContain('ENG-166')
    expect(html(m.v.el)).not.toContain('answer sent')
  } finally {
    m.done()
  }
})

// The mock never pauses autopass (hostd does on a defect it let through): factory.list's paused is stubbed.
test("a paused autopass: its badge in its project's submenu of the menu, and Resume (factory.resume)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'factory.list'
      ? mock.call(h, m as never, p as never).then((r: any) => ({
          ...r,
          projects: h === 'local' ? { ...r.projects, p1: { ...r.projects.p1, paused: true } } : r.projects,
        }))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  try {
    expect((await m.lineMenu()).find((x) => x?.label === 'demo · local')!.hint).toBe('autopass paused')
    await m.lineMenu('demo · local › Resume autopass')
    expect(calls.some(([x, p]) => x === 'factory.resume' && p.project === 'p1')).toBe(true)
  } finally {
    m.done()
  }
})

// The mock's watch never loses its admission (a weekly run does on hostd): factory.list's admission is stubbed lost.
test("the watch's admission on its project (admitted k/n, else shadow); one a weekly run took waits in the YOU strip", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  let lost = false
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'factory.list' && lost
      ? mock.call(h, m as never, p as never).then((r: any) => ({
          ...r,
          projects:
            h === 'local'
              ? {
                  ...r.projects,
                  p1: {
                    ...r.projects.p1,
                    admission: {
                      ...r.projects.p1.admission,
                      admitted: false,
                      lost: true,
                      eval: { ...r.projects.p1.admission.eval, agree: 7, weekly: true },
                    },
                  },
                }
              : r.projects,
        }))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client)
  try {
    // its badge: on the Watch item of its project's submenu of the Line's menu
    const watch = async () =>
      (await m.lineMenu()).find((x) => x?.label === 'demo · local')!.sub!.find((x) => x?.label === 'Watch')!.hint
    expect(await watch()).toContain('admitted 9/10')
    lost = true
    await m.pause() // any act reads the list again
    expect(await watch()).toContain('shadow')
    await m.open('demo')
    const notice = m.find((e) => e.props['data-admission'] === 'p1')!
    expect(html(notice)).toContain('the weekly run took the watch&#x27;s admission: 7/10 with you')
    await act(async () =>
      all(notice)
        .find((e) => e.type === 'button')!
        .props.onClick(),
    )
    expect(calls.find(([x]) => x === 'factory.watch_eval')![1]).toEqual({ project: 'p1' })
  } finally {
    m.done()
  }
})

test('an out provider: its cell CLAUDE OUT, its next probe the tip; a click brings it back (factory.providerResume)', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const until = new Date(2026, 0, 1, 14, 5).getTime()
  mockOut.push({
    host: 'local',
    out: { key: 'claude:me@x.io', agent: 'claude', account: 'me@x.io', until, reason: '529 overloaded', waits: 2 },
  })
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  try {
    const cell = () => m.find((e) => e.props['data-cell'] === 'out')
    expect(label(cell()!)).toBe('CLAUDE OUT')
    expect(cell()!.props.title).toContain('Claude Code me@x.io out · next probe')
    await act(async () => cell()!.props.onClick())
    await m.settle()
    expect(cell()).toBeUndefined()
    expect(calls.find(([x]) => x === 'factory.providerResume')![1]).toEqual({ key: 'claude:me@x.io' })
  } finally {
    m.done()
    mockOut.length = 0
  }
})
