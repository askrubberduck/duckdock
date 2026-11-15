import { expect, test } from 'bun:test'

import { act, type ReactElement } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { asProjectId } from '../ids.ts'
import { DocCard, LineQuestion } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { EnqueueForm, WriteRows } from './factory-enqueue.tsx'
import { all, html, key, label, mount } from './factory-harness.tsx'
import { Lessons } from './factory-lessons.tsx'

test('the YOU strip: a waiting and an asking item, each with why; the question is answered through session.answer; Queue again; Stop on a running one', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: unknown[] = []
  const call = (h: string, m: string, a: any) =>
    m === 'session.answer' || m === 'factory.stop'
      ? (sent.push([m, a]), Promise.resolve({}))
      : mock.call(h, m as never, a as never)
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client)
  expect(await m.you()).toEqual(
    expect.arrayContaining(['ENG-161', 'ENG-163', 'ENG-164', 'ENG-166', 'ENG-167', 'ENG-168']),
  )
  const det = () => m.find((e) => e.props['data-need'])!
  await m.open('ENG-161')
  expect(html(det())).toContain('defect: no commits on the branch')
  await m.open('ENG-163')
  expect(html(det())).toContain('asks you · ')
  const card = all(det().props.children).find((e) => e.type === QuestionCard)!
  expect(card.props.q.questions[0].text).toBe('Keep the old /login route as a redirect?')
  await act(async () => card.props.answer([['Yes']]))
  expect(all(det()).some((e) => e.type === 'button' && e.props.children === 'Queue again')).toBe(false) // only a waiting item
  await m.open('ENG-161')
  await m.press('Queue again', det())
  expect(m.stateOf('ENG-161')).toBe('queued')
  await m.menu('ENG-163', 'Stop')
  expect(sent).toEqual([
    ['session.answer', { session: 'a3f9', id: 'q1', answers: [['Yes']] }],
    ['factory.stop', { project: 'p1', key: 'ENG-163' }],
  ])
  expect(await m.menu('ENG-161')).not.toContain('Stop')
  m.done()
})

test("⌘↵: the open card's primary act, never from a field outside the Factory; Esc closes the card", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const client = {
    tickets: mockTickets(),
    call: (h: string, m: string, p: any) => (
      calls.push([m, p]),
      (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
    ),
  } as never
  const m = await mount(client)
  await m.open('L3')
  // ⌘↵ in a field outside the Factory (a sidebar rename) is not the Factory's
  const outside = { tagName: 'INPUT', closest: () => null, matches: () => true }
  await act(
    async () =>
      void dispatchEvent(
        Object.defineProperty(Object.assign(new Event('keydown'), { key: 'Enter', metaKey: true }), 'target', {
          value: outside,
        }),
      ),
  )
  await m.settle()
  expect(calls.some(([x]) => x === 'factory.lesson')).toBe(false)
  ;(await key('Enter', { metaKey: true }), await m.settle())
  expect(calls.find(([x]) => x === 'factory.lesson')![1]).toEqual({ project: 'p1', id: 3, verdict: 'approve' })
  await m.open('ENG-161')
  expect(m.drawer()).toBeDefined()
  ;(await key('Escape'), await m.settle())
  expect(m.drawer()).toBeUndefined()
  m.done()
})

test('the Gate: a proposal with its source, its text and why it waits; Put on the line, Clarify, Defer and Kill call factory.gate', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const client = {
    tickets: mockTickets(),
    call: (h: string, m: string, p: any) => (
      calls.push([m, p]),
      (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
    ),
  } as never
  const m = await mount(client)
  await m.open('FP-1')
  const row = () => m.find((e) => e.props['data-gate'] === 'FP-1')
  for (const x of [
    'from ENG-163',
    'no auto rule matches',
    'The /login fix needs the session store out of the router first.',
    'Read it before you put it on the line',
  ])
    expect(html(m.v.el)).toContain(x)
  const buttons = () => all(m.find((e) => e.props['data-verdicts'], row())).filter((e) => e.type === 'button')
  expect(buttons().map(label)).toEqual(['Kill', 'Defer', 'Clarify', 'Research first', 'Put on the line'])
  const press = async (text: string) => (
    await act(async () =>
      buttons()
        .find((b) => label(b) === text)!
        .props.onClick(),
    ),
    await m.settle()
  )
  const gates = () => calls.filter(([x]) => x === 'factory.gate').map(([, p]) => p)
  await press('Clarify') // no note: refused, shown
  expect(html(m.v.el)).toContain('clarify needs a note')
  await act(async () =>
    all(row())
      .find((e) => e.type === 'input')!
      .props.onChange({ target: { value: 'which store?' } }),
  )
  await m.settle()
  await press('Clarify')
  expect(html(m.v.el)).toContain('clarify: which store?') // why it is here
  await press('Defer')
  expect(buttons().map(label)).toEqual(['Kill', 'Research first', 'Put on the line']) // deferred: go later, research first, or kill
  await press('Put on the line')
  expect(gates()).toEqual([
    { project: 'p1', key: 'FP-1', verdict: 'clarify' },
    { project: 'p1', key: 'FP-1', verdict: 'clarify', note: 'which store?' },
    { project: 'p1', key: 'FP-1', verdict: 'defer' },
    { project: 'p1', key: 'FP-1', verdict: 'go' },
  ])
  expect(row()).toBeUndefined() // off the gate: queued
  await m.view('board') // the queue's cards all there (the floor's a stack)
  expect(m.stateOf('FP-1')).toBe('queued')
  m.done()
})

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
    m === 'factory.gate'
      ? (sent.push(p), Promise.resolve({}))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<any>)(h, m, p).then((r) =>
          m === 'factory.list'
            ? { ...r, items: r.items.map((i: any) => (i.key === 'FP-1' ? { ...i, writes } : i)) }
            : r,
        )
  const m = await mount({ tickets: mockTickets(), call } as never)
  await m.open('FP-1')
  const row = () => m.find((e) => e.props['data-gate'] === 'FP-1')
  expect(
    all(m.find((e) => e.props['data-verdicts'], row()))
      .filter((e) => e.type === 'button')
      .map(label),
  ).toEqual(['Kill', 'Defer', 'Clarify', 'Apply checked'])
  expect(html(row())).not.toContain('fac-choices')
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
  expect(sent).toEqual([{ project: 'p1', key: 'FP-1', verdict: 'go', rows: [1, 2] }])
  m.done()
})

test("the YOU strip: a delivered document, rendered as markdown; Accept and Reject (with the note) call factory.accept; the card names its kind; the form's kind is the ticket's", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) =>
    m === 'factory.accept' || m === 'factory.enqueue'
      ? (sent.push([m, a]), Promise.resolve(m === 'factory.enqueue' ? { items: [], skipped: [] } : {}))
      : mock.call(h, m as never, a as never)
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client, {
    extra: () => EnqueueForm({ client, lists: {}, setUp() {}, done() {} }),
  })
  await m.open('ENG-164')
  const need = () => m.find((e) => e.props['data-need'] === 'ENG-164')!
  const h = html(need())
  expect(h).toContain('<strong>twice</strong>') // markdown, as a chat renders it
  expect(html(m.drawer())).toContain('ENG-164 · demo · research') // its card's head: key, project, kind
  expect(h).toContain('untrusted text')
  await m.press('Accept', need())
  await act(async () =>
    all(need())
      .find((e) => e.type === 'input')!
      .props.onChange({ target: { value: 'cite the profile' } }),
  )
  await m.settle()
  await m.press('Reject', need())
  expect(sent).toEqual([
    ['factory.accept', { project: 'p1', key: 'ENG-164', verdict: 'accept' }],
    ['factory.accept', { project: 'p1', key: 'ENG-164', verdict: 'reject', note: 'cite the profile' }],
  ])
  // the card: the ticket's Kind line is a fact, the form has no kind of its own; its key alone goes
  const form = () => m.v.extra
  const change = async (f: (e: ReactElement<any>) => boolean, value: string) => {
    await act(async () => all(form()).find(f)!.props.onChange({ target: { value } }))
    await m.settle()
  }
  expect(all(form()).some((e) => e.props['aria-label'] === 'Kind')).toBe(false)
  await change((e) => e.props['aria-label'] === 'Ticket key', 'ENG-142')
  await act(async () =>
    all(form())
      .find((e) => e.type === 'form')!
      .props.onSubmit({ preventDefault() {} }),
  )
  await m.settle()
  expect(html(form())).toMatch(
    /data-fact="kind" data-ok="true"><b>✓<\/b><span>Kind known<\/span><span class="dim">code<\/span>/,
  )
  await m.press('Put on the line', form())
  expect(sent.at(-1)).toEqual(['factory.enqueue', { project: 'p1', key: 'ENG-142' }])
  m.done()
})

test("a builder's question to the human waits in the YOU strip, its card an answer field (factory.answer)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) => (
    m === 'factory.answer' && sent.push([m, a]),
    mock.call(h, m as never, a as never)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  expect(html(m.card('ENG-166'))).toContain('answer')
  await m.open('ENG-166')
  const need = () => m.find((e) => e.props['data-need'] === 'ENG-166')
  const h = html(need()!)
  expect(h).toContain('asks you · ')
  expect(h).toContain('Should the export keep the v1 CSV columns')
  expect(h).toContain('untrusted text')
  expect(h).toContain('architect gave no answer')
  expect(h).toContain('line-q') // the chat's card (line-ask.test: its field sends the text)
  const card = all(need()!).find((e) => e.type === LineQuestion)!
  await act(async () => card.props.answer('Drop legacy_id.'))
  await m.settle()
  expect(sent).toEqual([['factory.answer', { project: 'p1', key: 'ENG-166', text: 'Drop legacy_id.' }]])
  expect(need()).toBeUndefined() // answered: it needs the human no more
  expect(await m.you()).not.toContain('ENG-166')
  m.done()
})

test("a refused answer: the card's send fails (its text stays), the error shown", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.answer'
      ? Promise.reject(new Error('ENG-166 asks the human nothing now'))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  await m.open('ENG-166')
  const card = all(m.find((e) => e.props['data-need'] === 'ENG-166')!).find((e) => e.type === LineQuestion)!
  await act(async () => expect(card.props.answer('Drop legacy_id.')).rejects.toThrow('asks the human nothing now'))
  await m.settle()
  expect(html(m.v.el)).toContain('asks the human nothing now')
  m.done()
})

test('answered, not yet with the builder (its turn still runs): off the YOU strip and its count', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.list'
      ? Promise.resolve(mock.call(h, m as never, a as never)).then((r: any) => ({
          ...r,
          items: r.items.map((i: any) => (i.key === 'ENG-166' ? { ...i, asking: { ...i.asking, answered: true } } : i)),
        }))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  expect(await m.you()).toContain('ENG-161') // the other needs stay
  expect(await m.you()).not.toContain('ENG-166')
  expect(html(m.v.el)).not.toContain('answer sent')
  m.done()
})

test("a builder's dispute waits in the YOU strip with the criterion, its why and the evidence; Keep with a note, or Drop (factory.dispute)", async () => {
  for (const v of ['keep', 'drop'] as const) {
    const mock = createMockClient()
    state.hosts = mock.hosts()
    const sent: [string, any][] = []
    const call = (h: string, m: string, a: any) => (
      m === 'factory.dispute' && sent.push([m, a]),
      mock.call(h, m as never, a as never)
    )
    const m = await mount({ tickets: mockTickets(), call } as never)
    expect(html(m.card('ENG-167'))).toContain('keep c2?')
    await m.open('ENG-167')
    const need = () => m.find((e) => e.props['data-need'] === 'ENG-167')
    const h = html(need()!)
    expect(h).toContain('disputes c2')
    expect(h).toContain('the export runs under 1 s for 10k rows')
    expect(h).toContain('speed is another ticket')
    expect(h).toContain('timed 1.8 s on the fixture')
    expect(h).toContain('untrusted')
    if (v === 'keep') {
      await act(async () =>
        all(need()!)
          .find((e) => e.type === 'input')!
          .props.onChange({ target: { value: 'It is in the ticket.' } }),
      )
      await m.settle()
    }
    await m.press(v === 'keep' ? 'Keep' : 'Drop the criterion', need())
    expect(sent).toEqual([
      [
        'factory.dispute',
        { project: 'p1', key: 'ENG-167', verdict: v, ...(v === 'keep' && { note: 'It is in the ticket.' }) },
      ],
    ])
    expect(need()).toBeUndefined()
    expect(await m.you()).not.toContain('ENG-167')
    m.done()
  }
})

test('a document a role accepted under role+report waits in the YOU strip till Seen; then done, by its role', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) => (
    m === 'factory.accept' && sent.push([m, a]),
    mock.call(h, m as never, a as never)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  await m.open('ENG-168')
  const need = () => m.find((e) => e.props['data-need'] === 'ENG-168')
  expect(html(need()!)).toContain('Accepted by architect: take a look')
  expect(all(need()!).some((e) => e.type === DocCard && e.props.doc?.includes('Add the v2 writer'))).toBe(true) // the document, DocCard's (facts.test)
  await m.press('Seen', need())
  expect(sent).toEqual([['factory.accept', { project: 'p1', key: 'ENG-168', verdict: 'seen' }]])
  expect(need()).toBeUndefined()
  await m.view('board') // done: at the board's end
  expect(html(m.card('ENG-168'))).toContain('by architect')
  m.done()
})

test('the product: its decision to confirm and one the watch blocked wait in the YOU strip (factory.confirm); a paused autopass resumes', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'factory.list'
      ? mock.call(h, m as never, p as never).then((r: any) => ({ ...r, paused: h === 'local' ? ['p1'] : [] }))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const entry = (k: string) => html(m.find((e) => e.props['data-you'] === k)!)
  await m.you() // the strip opened past its first three
  expect(entry('FP-2')).toContain('confirm')
  expect(entry('FP-2')).toContain('>Confirm</button>')
  // its card: the decision's form (factory.confirm) with the gate's
  const det = () => m.find((e) => e.props['data-decision'])!
  await m.open('FP-3')
  expect(html(det())).toContain('the watch blocked pm&#x27;s go')
  expect(html(det())).toContain('watch: no (96%) on the journal: FP-0, the same task, was killed as done in ENG-164')
  await m.press('No', det())
  await m.you('FP-2') // the strip's one button: Confirm
  expect(calls.filter(([x]) => x === 'factory.confirm').map(([, p]) => p)).toEqual([
    { project: 'p1', decision: 4, ok: false },
    { project: 'p1', decision: 3, ok: true },
  ])
  await m.view('board')
  expect(m.stateOf('FP-2')).toBe('queued')
  // the paused autopass: its badge and Resume in its project's submenu of the menu
  expect((await m.lineMenu()).find((x) => x?.label === 'demo · local')!.hint).toBe('autopass paused')
  await m.lineMenu('demo · local › Resume autopass')
  expect(calls.some(([x, p]) => x === 'factory.resume' && p.project === 'p1')).toBe(true)
  m.done()
})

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
          admission:
            h === 'local'
              ? {
                  p1: {
                    ...r.admission.p1,
                    admitted: false,
                    lost: true,
                    eval: { ...r.admission.p1.eval, agree: 7, weekly: true },
                  },
                }
              : {},
        }))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client)
  // its badge: on the Watch item of its project's submenu of the Line's menu
  const watch = async () =>
    (await m.lineMenu()).find((x) => x?.label === 'demo · local')!.sub!.find((x) => x?.label === 'Watch')!.hint
  expect(await watch()).toContain('admitted 9/10')
  lost = true
  await m.lineMenu('Halt all') // any act reads the list again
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
  m.done()
})

test("lessons: a proposed one waits in the YOU strip, edited and approved or rejected (factory.lesson); the project's Lessons show them by state with their counts", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client, {
    extra: () => Lessons({ client, host: 'local', project: asProjectId('p1'), tick: 0, act: (p) => p }),
  })
  const need = (id: number) =>
    m.find((e) => e.props['data-lesson'] === id && all(e.props.children).some((x) => x.type === 'input'))
  await m.open('L3')
  expect(html(need(3))).toContain(
    'lesson proposed from ENG-157: a model&#x27;s wording of agents&#x27; evidence, untrusted',
  )
  // the text edited, then Approve: the edit goes with it
  const field = () => all(need(3)).find((e) => e.type === 'input')!
  expect(field().props.value).toBe(
    'Keep an old route as a 301 for one release before removing it: clients cache the old URL.',
  )
  await act(async () => field().props.onChange({ target: { value: 'Keep an old route as a 301 for one release.' } }))
  await m.settle()
  await m.press('Approve', need(3))
  expect(calls.find(([x]) => x === 'factory.lesson')![1]).toEqual({
    project: 'p1',
    id: 3,
    verdict: 'approve',
    text: 'Keep an old route as a 301 for one release.',
  })
  await m.open('L4')
  await m.press('Reject', need(4))
  expect(calls.filter(([x]) => x === 'factory.lesson').at(-1)![1]).toEqual({ project: 'p1', id: 4, verdict: 'reject' })
  expect([need(3), need(4)]).toEqual([undefined, undefined])
  expect(await m.you()).not.toContain('L3') // off the strip
  // the project's Lessons, read once open
  const sec = () => m.v.extra
  expect(calls.some(([x]) => x === 'factory.lessons')).toBe(false)
  await act(async () =>
    all(sec())
      .find((e) => e.type === 'details')!
      .props.onToggle({ target: { open: true } }),
  )
  await m.settle()
  const group = (st: string) => html(all(sec()).find((e) => e.props['data-lessons'] === st))
  expect(group('active')).toContain(
    'L1</b> Run the login e2e suite before committing a router change: unit tests miss redirects. <span class="dim">helped 3 · harmed 0</span>',
  )
  expect(group('active')).toContain('L3</b> Keep an old route as a 301 for one release.')
  expect(group('retired')).toContain('L2</b> Mock the session store in router tests.')
  expect(group('retired')).toContain('L4</b> Never touch the CSV export&#x27;s columns.')
  m.done()
})

test("the Gate: the proposal's class picked goes with its go (factory.gate class)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: any[] = []
  const call = (h: string, m: string, p: any) =>
    m === 'factory.gate'
      ? (sent.push(p), Promise.resolve({}))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<any>)(h, m, p)
  const m = await mount({ tickets: mockTickets(), call } as never)
  await m.open('FP-1')
  const row = () => m.find((e) => e.props['data-gate'] === 'FP-1')
  const deep = () => all(row()).find((e) => e.props['data-class'] === 'deep')!
  await act(async () => deep().props.onClick())
  await m.settle()
  expect(deep().props['aria-pressed']).toBe(true)
  await act(async () =>
    all(row())
      .find((e) => e.type === 'button' && label(e) === 'Put on the line')!
      .props.onClick({ stopPropagation() {} }),
  )
  expect(sent[0]).toMatchObject({ key: 'FP-1', verdict: 'go', class: 'deep' })
  m.done()
})

test('an out provider: its cell CLAUDE OUT, its next probe the tip; a click brings it back (factory.providerResume)', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const until = new Date(2026, 0, 1, 14, 5).getTime()
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'factory.list'
      ? mock.call(h, m as never, p as never).then((r: any) => ({
          ...r,
          providers:
            h === 'local' && !calls.some(([x]) => x === 'factory.providerResume')
              ? [
                  {
                    key: 'claude:me@x.io',
                    agent: 'claude',
                    account: 'me@x.io',
                    until,
                    reason: '529 overloaded',
                    waits: 2,
                  },
                ]
              : [],
        }))
      : m === 'factory.providerResume'
        ? Promise.resolve({})
        : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const cell = () => m.find((e) => e.props['data-cell'] === 'out')
  expect(label(cell()!)).toBe('CLAUDE OUT')
  expect(cell()!.props.title).toContain('claude me@x.io out · next probe')
  await act(async () => cell()!.props.onClick())
  await m.settle()
  expect(cell()).toBeUndefined()
  expect(calls.find(([x]) => x === 'factory.providerResume')![1]).toEqual({ key: 'claude:me@x.io' })
  m.done()
})
