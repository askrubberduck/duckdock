import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { waitOf } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { EnqueueForm } from './factory-enqueue.tsx'
import { all, html, settle } from './factory-harness.tsx'
import { Select } from './ui/menu.tsx'

// The readiness card (EnqueueForm, factory.ready): an epic's tickets, an unreadable ticket, a project switched mid-read.

test('an epic lists its open tickets, each with its facts; one button puts the ready ones on the line, each by its key alone', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: any[] = []
  const call = (h: string, m: string, a: any) => (
    m === 'factory.enqueue' && sent.push(a),
    mock.call(h, m as never, a as never)
  )
  const client = { tickets: mockTickets(), call } as never
  let form: ReactNode,
    finished = 0
  function Host() {
    form = EnqueueForm({
      client,
      pre: { host: 'local', project: 'p1', key: 'ENG-150' },
      lists: {},
      setUp() {},
      done: () => finished++,
    })
    return <text>form</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await settle(s, 80)
  const rows = () =>
    all(form)
      .filter((e) => e.props['data-row'])
      .map((e) => `${e.props['data-row']} ${e.props['data-ready']}`)
  expect(rows()).toEqual(['ENG-142 true', 'ENG-151 true']) // open blockers only: taken in, it waits for them
  const row = (k: string) => html(all(form).find((e) => e.props['data-row'] === k)!)
  expect(row('ENG-151')).toContain('data-fact="blockers" data-ok="false"')
  expect(row('ENG-151')).toContain('waits for ENG-142')
  expect(row('ENG-142')).not.toContain('data-ok="false"')
  const btn = all(form).find(
    (e) => e.type === 'button' && String([e.props.children].flat().join('')) === 'Put 2 ready on the line',
  )!
  await act(async () => btn.props.onClick())
  await settle(s, 80)
  expect(sent).toEqual([
    { project: 'p1', key: 'ENG-142' },
    { project: 'p1', key: 'ENG-151' },
  ]) // the key alone: no prompt, no blockedBy
  const items = (await mock.call('local', 'factory.list', { project: asProjectId('p1') })).items
  expect([
    items.find((i) => i.key === 'ENG-142')?.parent,
    !!waitOf(
      items.find((i) => i.key === 'ENG-151')!,
      'blockers',
    ),
    finished,
  ]).toEqual(['ENG-150', true, 1])
  expect(rows()).toEqual(['ENG-142 false', 'ENG-151 false']) // read again: ENG-142 is on the line
  s.renderer.destroy()
})

// E1, E8: the card still shows, their rows red with hostd's why; nothing is ready, the button off.
test("a ticket the tracker can't read, a line not set up: red rows of the card, never a refused card", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const card = await mock.call('local', 'factory.ready', { project: asProjectId('p1'), key: 'ENG-142' })
  const unread = {
    ...card,
    title: '',
    rows: [
      {
        key: 'ENG-404',
        title: '',
        url: '',
        kind: null,
        brief: '',
        blocks: [],
        ready: false,
        facts: [
          { id: 'tracker' as const, ok: false, detail: "ENG-404 is no ticket of this repo's mapped tracker here" },
          {
            id: 'factory' as const,
            ok: false,
            detail: 'project demo has no factory settings ([factory] in its settings)',
          },
        ],
      },
    ],
  }
  const call = async (h: string, m: string, a: any) =>
    m === 'factory.ready' ? unread : mock.call(h, m as never, a as never)
  const client = { tickets: mockTickets(), call } as never
  let form: ReactNode
  function Host() {
    form = EnqueueForm({
      client,
      pre: { host: 'local', project: 'p1', key: 'ENG-404' },
      lists: {},
      setUp() {},
      done() {},
    })
    return <text>form</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(80)
    await s.renderOnce()
  })
  const h = html(form)
  expect([...h.matchAll(/data-fact="(\w+)" data-ok="(\w+)"/g)].map((x) => `${x[1]} ${x[2]}`)).toEqual([
    'tracker false',
    'factory false',
  ])
  expect(h).toContain(
    'ENG-404 is no ticket of this repo&#x27;s mapped tracker here; project demo has no factory settings',
  )
  expect(h).not.toContain('Fix in the ticket')
  expect(all(form).find((e) => e.type === 'button' && e.props.children === 'Put on the line')!.props.disabled).toBe(
    true,
  )
  s.renderer.destroy()
})

test('the project switched while a card loads: the late card for the old one never shows, nothing is sent', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  const sent: string[] = []
  const call = async (h: string, m: string, a: any) => {
    if (m === 'factory.enqueue') sent.push(`${h}/${a.project}/${a.key}`)
    if (m === 'factory.ready') await held
    return mock.call(h, m as never, a as never)
  }
  const client = { tickets: mockTickets(), call } as never
  let form: ReactNode
  function Host() {
    form = EnqueueForm({
      client,
      pre: { host: 'local', project: 'p1', key: 'ENG-150' },
      lists: {},
      setUp() {},
      done() {},
    })
    return <text>form</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await settle(s, 80)
  // the old answer lands before React renders the switch
  await act(async () =>
    all(form)
      .find((e) => e.type === Select)!
      .props.onChange('server-1/p2'),
  )
  release()
  await settle(s, 80)
  expect(all(form).some((e) => e.props['data-ready'])).toBe(false)
  expect(sent).toEqual([])
  s.renderer.destroy()
})
