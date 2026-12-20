/** @jsxImportSource react */
// The ticket page's Edit (DD-77): the form's parts, the readiness facts following it, Save's writes, and the stop on a
// ticket changed in the tracker since the page read it. As phone.test: hooks in OpenTUI's test renderer.
import { expect, test } from 'bun:test'

import { act } from 'react'

import { mockTickets } from '../client/mock.ts'
import { t } from '../i18n/index.ts'
import type { TicketView } from '../tickets.ts'
import { board, host, text, mockClient } from './phone-harness.tsx'
import { Select } from './ui/menu.tsx'
import { TicketEdit } from './work-ticket.tsx'
import { WorkspaceTicketDialog } from './workspace-ticket.tsx'

const BODY = 'Kind: code\n\nUsers land on `/login` again.\n\n## Acceptance criteria\n- a deep link lands back'
const read = (over: Partial<TicketView> = {}): TicketView => ({
  ticket: {
    key: 'ENG-142',
    title: 'Fix the loop',
    state: 'In Progress',
    category: 'started',
    url: '',
    tracker: 'linear',
    updatedAt: '',
  } as never,
  body: BODY,
  comments: [],
  fetchedAt: 1,
  ...over,
})

async function form(now: TicketView, v = read(), others: Record<string, TicketView> = {}) {
  const calls: unknown[][] = []
  const spy =
    (op: string, r: unknown = {}) =>
    async (...a: unknown[]) => (calls.push([op, ...a]), r)
  const client = {
    tickets: {
      ...mockTickets(),
      view: async (k: string, ...a: unknown[]) => (calls.push(['view', k, ...a]), others[k] ?? now),
      edit: spy('edit'),
      move: spy('move', { state: 'Done' }),
      link: spy('link'),
    },
  } as never
  let done = 0
  const w = await host(() =>
    TicketEdit({ client, v, kinds: ['code', 'research'], onLine: '', close() {}, done: () => void done++ }),
  )
  const field = (label: string) =>
    w.find(
      (e) =>
        (['input', 'textarea'].includes(e.type as string) && e.props['aria-label'] === label)
        || (e.type === Select && e.props.label === label),
    )[0]!
  const set = (label: string, value: string) => {
    const f = field(label)
    return act(async () => f.props.onChange(f.type === Select ? value : { target: { value } }))
  }
  const button = (label: string) => w.find((e) => e.type === 'button' && text(e.props.children).startsWith(label))[0]!
  const fact = (id: string) => w.find((e) => e.props['data-fact'] === id)[0]!.props['data-ok']
  return { w, calls, field, set, button, fact, done: () => done }
}

test('Edit: title, Kind, criteria, description, status, links; the readiness facts follow; Save writes each part once', async () => {
  const f = await form(read({ fetchedAt: 2 }))
  expect(f.field(t('ticket.kind')).props.value).toBe('code')
  expect(f.field(t('ticket.criterion', { n: 1 })).props.value).toBe('a deep link lands back')
  expect(f.field(t('ticket.newBody')).props.value).toBe('Users land on `/login` again.') // the rest alone
  expect([f.fact('kind'), f.fact('criteria')]).toEqual([true, true])
  await f.set(t('ticket.kind'), '')
  await act(async () => f.w.find((e) => e.props.label === t('ticket.remove'))[0]!.props.onClick())
  await f.w.settle()
  expect([f.fact('kind'), f.fact('criteria')]).toEqual([false, false]) // before any save
  await f.set(t('ticket.kind'), 'research')
  await act(async () => f.button(`+ ${t('ticket.addCriterion')}`).props.onClick())
  await f.w.settle()
  await f.set(t('ticket.criterion', { n: 1 }), 'it lands back')
  await f.set(t('ticket.newTitle'), 'Fix the redirect loop')
  await f.set(t('ticket.linkKey'), 'eng-151')
  await f.w.settle()
  await act(async () => f.button(t('ticket.addLink')).props.onClick())
  await f.w.settle()
  expect([f.fact('kind'), f.fact('criteria'), f.fact('blockers')]).toEqual([true, true, false]) // the new blocker: open till read
  await act(async () => f.button(t('ticket.save')).props.onClick())
  await f.w.settle()
  expect(f.calls).toEqual([
    ['view', 'ENG-151', undefined, false, 'linear'], // the new blocker, for its state
    ['view', 'ENG-142', undefined, true, 'linear'],
    [
      'edit',
      'ENG-142',
      {
        title: 'Fix the redirect loop',
        body: 'Kind: research\n\nUsers land on `/login` again.\n\n## Acceptance criteria\n- it lands back',
      },
      undefined,
      { title: 'Fix the loop', body: BODY },
      'linear',
    ],
    ['link', 'ENG-142', { blockedBy: ['ENG-151'], relates: [], unlink: [] }, undefined, 'linear'],
  ])
  expect(f.done()).toBe(1)
  f.w.done()
})

test('Save on a ticket changed in the tracker since the page read it writes nothing and shows what changed', async () => {
  const f = await form(read({ ticket: { ...read().ticket, title: "Someone else's" }, body: `${BODY}\n- theirs` }))
  await f.set(t('ticket.newTitle'), 'Mine')
  await act(async () => f.button(t('ticket.save')).props.onClick())
  await f.w.settle()
  expect(f.calls.map((c) => c[0])).toEqual(['view'])
  expect(f.w.find((e) => e.props['data-changed'])[0]!.props['data-changed']).toBe('title body')
  expect(f.done()).toBe(0)
  f.w.done()
})

test('a blocker added is read for the readiness facts: a done one holds nothing', async () => {
  const done = read({ ticket: { ...read().ticket, key: 'ENG-151', state: 'Done', category: 'done' } })
  const f = await form(read(), read(), { 'ENG-151': done })
  await f.set(t('ticket.linkKey'), 'ENG-151')
  await act(async () => f.button(t('ticket.addLink')).props.onClick())
  await f.w.settle()
  expect(f.calls).toEqual([['view', 'ENG-151', undefined, false, 'linear']])
  expect(f.fact('blockers')).toBe(true)
  f.w.done()
})

test('removing one of two relations to a ticket keeps the other', async () => {
  const other = { ...read().ticket, key: 'ENG-9' },
    two = read({ blockedBy: [other], related: [other] })
  const f = await form(two, two)
  await act(async () => f.w.find((e) => e.props['data-elink'] === 'blockedBy ENG-9')[0]!.props.onClick())
  await f.w.settle()
  await act(async () => f.button(t('ticket.save')).props.onClick())
  await f.w.settle()
  expect(f.calls.slice(1)).toEqual([
    ['link', 'ENG-142', { blockedBy: [], relates: [], unlink: ['ENG-9'] }, undefined, 'linear'],
    ['link', 'ENG-142', { blockedBy: [], relates: ['ENG-9'], unlink: [] }, undefined, 'linear'],
  ])
  f.w.done()
})

test("the ticket page's Edit turns its task into the form", async () => {
  const w = await board('ENG-142', { view: async () => read({ parent: 'API-88' }) })
  await act(async () => w.find((e) => e.props['data-edit'])[0]!.props.onClick())
  await w.settle()
  expect(w.find((e) => e.type === TicketEdit).length).toBe(1)
  // another ticket opened from here came up in edit too, with this one's text in its form
  await act(async () => w.find((e) => e.type === 'button' && e.props.children === 'API-88')[0]!.props.onClick())
  await w.settle()
  expect(w.find((e) => e.type === TicketEdit).length).toBe(0)
  w.done()
})

test('replace a linked workspace ticket only after showing both keys', async () => {
  const client = mockClient()
  const list = () => client.call('local', 'workspace.list', {})
  const ws = (await list()).find((w) => w.ticket?.key === 'ENG-142')!
  const w = await host(() => (
    <WorkspaceTicketDialog
      k="workspaceTicket"
      host="local"
      ws={ws}
      client={client}
      detach={false}
      close={() => {}}
    />
  ))
  try {
    const click = (label: string) =>
      act(async () => {
        await w.find((e) => e.type === 'button' && text(e.props.children).includes(label))[0]!.props.onClick()
      })
    await click('ENG-151')
    await w.settle()
    expect(text(w.el())).toContain('ENG-142 → ENG-151')
    expect((await list()).find((x) => x.id === ws.id)?.ticket?.key).toBe('ENG-142')
    await click(t('ticket.replace'))
    await w.settle()
    expect((await list()).find((x) => x.id === ws.id)?.ticket?.key).toBe('ENG-151')
  } finally {
    w.done()
  }
})
