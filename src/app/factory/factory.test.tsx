import { afterEach, expect, test } from 'bun:test'

import { bindHosts } from '../../client/domains/host.ts'
import { fieldOf } from '../../client/factory/field.ts'
import { detailsOf } from '../../client/factory/page.ts'
import { createMockClient, mockTickets } from '../../client/mock.ts'
import { resetStore, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { Ask } from './ask.tsx'
import { Details } from './details.tsx'
import { OwnWords } from './foreman.tsx'
import { all, html, mount } from './harness.tsx'
import { WriteRows } from './writes.tsx'

// a test that binds the hosts domain to its mock leaves it unbound
afterEach(() => (bindHosts(undefined), resetStore()))

// The page on the mock; sent: what the human's presses sent to the line.
async function open(o: Parameters<typeof mount>[1] = {}, answer: (m: string, p: any) => unknown = () => undefined) {
  const mock = createMockClient(),
    sent: [string, any][] = []
  state.hosts = mock.hosts()
  const tickets = { ...mockTickets(), create: async () => ({ key: 'ENG-200' }) }
  const call = async (h: string, k: string, p: any) => {
    if (!/list|counts|chat_facts|factory\.chat$/.test(k)) sent.push([k, p.act ?? p])
    return (await answer(k, p)) ?? (mock.call as (...a: unknown[]) => Promise<unknown>)(h, k, p)
  }
  return { ...(await mount({ tickets, call, on: mock.on } as never, o)), sent, mock }
}
const status = (m: Awaited<ReturnType<typeof open>>) =>
  m.find((e) => e.props.className === 'fp-told ok')!.props.children

test('a press settles its question: an answer, an accept, a return with a note, a release', async () => {
  const m = await open()
  await m.press(t('factory.accept'), m.need('ENG-160'))
  expect([m.needs().includes('ENG-160'), status(m)]).toEqual([false, t('factory.page.did.sign')])
  // the foreman's ready answer, by its button
  await m.doing(() =>
    all(m.need('ENG-166'))
      .find((e) => e.type === 'button' && e.props.onClick)!
      .props.onClick(),
  )
  expect(m.needs()).not.toContain('ENG-166')
  await m.press(t('factory.page.ship'), m.need('local/p1/signoff'))
  expect(m.sent.map(([k, p]) => p.do ?? k)).toEqual(['sign', 'answer', 'factory.release_signoff'])
  m.done()

  // a return says what is wrong; refused, the card and its field stay
  let refuse = true
  const r = await open({}, (k) => {
    if (k === 'factory.act' && refuse) throw new Error('not now')
  })
  await r.press(t('factory.return'), r.need('ENG-160'))
  expect(r.sent).toEqual([])
  await r.say('no tests', r.need('ENG-160'))
  expect(html(r.find((e) => e.props.role === 'alert')!)).toContain('not now')
  refuse = false
  await r.say('no tests', r.need('ENG-160'))
  expect(r.sent.at(-1)![1]).toEqual({ do: 'return', note: 'no tests' })
  expect([r.needs().includes('ENG-160'), status(r)]).toEqual([false, t('factory.page.did.return')])
  r.done()
})

test("a task's menu: its places, then its acts; Remove asks first; its chat opens", async () => {
  const chats: string[] = []
  const m = await open({ openChat: (_, s) => chats.push(s.id) })
  const items = await m.menu(m.row('ENG-169'))
  expect(items.slice(-3)).toEqual([t('factory.page.defer'), t('factory.page.requeue'), t('factory.page.drop')])
  await m.press(t('work.openChat'), m.need('ENG-163'))
  expect(chats.length).toBe(1)
  await m.menu(m.row('ENG-169'), t('factory.page.drop'))
  expect(m.sent).toEqual([])
  await m.sure()
  expect([m.sent[0]![1], m.row('ENG-169')]).toEqual([{ do: 'drop' }, undefined])
  m.done()
})

test('the field: a ticket goes on, a task becomes a ticket first, a question starts no work; a project without a tracker refuses', async () => {
  const m = await open({ pre: { host: 'local', project: 'p1', key: 'ENG-142' } }, (k, p) =>
    k === 'factory.enqueue' && p.key === 'ENG-200' ? { items: [], skipped: [] } : undefined,
  )
  const ask = () => m.find((e) => e.type === Ask)!.props
  expect([ask().first, ask().projects.length]).toEqual(['ENG-142', 1])
  const give = (text: string, p = ask().projects[0]) =>
    m.doing(() =>
      ask()
        .give(fieldOf(text), p)
        .catch(() => {}),
    )
  await give('ENG-142')
  expect([m.sent.at(-1)![1].key, status(m)]).toEqual(['ENG-142', t('factory.page.took', { key: 'ENG-142' })])
  await give('Trim the log\nIt is long.')
  const key = m.sent.at(-1)![1].key
  expect([key, status(m)]).toEqual(['ENG-200', t('factory.page.took', { key })])
  const n = m.sent.length
  await give('Trim it', { ...ask().projects[0], origin: null })
  expect([m.sent.length, !!m.find((e) => e.props.role === 'alert')]).toEqual([n, true])
  await m.doing(() => ask().ask('What goes on?'))
  expect(m.sent.at(-1)![0]).toBe('factory.chat_ask')
  expect(html(m.v.el)).toContain('data-talk')
  m.done()
})

test('pause stops every project and says so; a link to a task opens it in its folded section', async () => {
  const m = await open({ item: 'local/p1/ENG-168' })
  expect(all(m.row('ENG-168')).find((e) => e.props['aria-expanded'])).toBeTruthy()
  const pause = () => m.find((e) => e.props['data-pause'])!
  await m.doing(() => pause().props.onClick())
  expect(html(m.v.el)).toContain(t('factory.page.paused'))
  await m.press(t('factory.page.resumeAll'))
  expect(html(m.v.el)).not.toContain(t('factory.page.paused'))
  expect(new Set(m.sent.map(([k, p]) => `${k} ${p.on}`))).toEqual(new Set(['factory.halt true', 'factory.halt false']))
  m.done()
})

test('a write batch goes with the rows that the human left checked', async () => {
  const writes = ['one', 'two'].map((text) => ({
    op: 'comment',
    args: { key: 'DD-70', text },
    why: 'no rule covers it',
  }))
  // the mock's builders propose no tracker writes: FP-1 gets a batch
  const list = createMockClient()
  const r = await list.call('local', 'factory.list', {})
  const batch = { ...r, items: r.items.map((i) => (i.key === 'FP-1' ? { ...i, writes } : i)) }
  const m = await open({}, (k) => (k === 'factory.list' ? batch : k === 'factory.act' ? {} : undefined))
  const rows = () => all(m.need('FP-1')).find((e) => e.type === WriteRows)!.props
  await m.doing(() => rows().toggle(0))
  expect(rows().off).toEqual([0])
  await m.press(t('factory.page.apply'), m.need('FP-1'))
  expect(m.sent.at(-1)![1]).toEqual({ do: 'go', rows: [1] })
  m.done()
})

test('what is typed for one question never goes to the next one; a card shows what it asks about', async () => {
  const list = await createMockClient().call('local', 'factory.list', {})
  let next = false
  const m = await open({}, (k) =>
    k === 'factory.list' && next
      ? {
          ...list,
          items: list.items.map((i) =>
            i.key === 'ENG-166' ? { ...i, waits: i.waits!.map((w) => ({ ...w, id: 'next' })) } : i,
          ),
        }
      : undefined,
  )
  const field = () => all(m.need('ENG-166')).find((e) => e.type === OwnWords)!
  const was = field()
  next = true
  await m.press(t('factory.page.requeue'), m.need('ENG-161')) // any press reads the list again
  expect([field().key === was.key, field().props.k === was.props.k]).toEqual([false, false])
  // an agent's proposal has no ticket to open: its words are on the page before the go
  await m.press(t('factory.page.details'), m.need('FP-1'))
  const d = all(m.need('FP-1')).find((e) => e.type === Details)!.props
  expect(detailsOf(d.x).brief).toBe(list.items.find((i) => i.key === 'FP-1')!.prompt)
  m.done()
})
