import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { asProjectId } from '../ids.ts'
import { DocCard, LineQuestion } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { Decisions } from './factory-decisions.tsx'
import { EnqueueForm, WriteRows } from './factory-enqueue.tsx'
import { all, html, key, label, mount } from './factory-harness.tsx'
import { Lessons } from './factory-lessons.tsx'

test('Needs you: a waiting and an asking item, each with why; the question is answered through session.answer; Queue again; Stop on a running one', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: unknown[] = []
  const call = (h: string, m: string, a: any) =>
    m === 'session.answer' || m === 'factory.stop'
      ? (sent.push([m, a]), Promise.resolve({}))
      : mock.call(h, m as never, a as never)
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client, { fv: 'needs' })
  const rows = () =>
    all(m.v.el)
      .filter((e) => e.props['data-row']?.startsWith('need:'))
      .map((e) => e.props['data-row'].slice(5))
  expect(rows()).toEqual(['ENG-161', 'ENG-163', 'ENG-164', 'ENG-166', 'ENG-167', 'ENG-168'])
  const det = () => m.find((e) => e.props['data-need'])!
  await m.pick('need:ENG-161')
  expect(html(det())).toContain('no commits after 2 retries')
  await m.pick('need:ENG-163')
  expect(html(det())).toContain('asks you · ')
  const card = all(det().props.children).find((e) => e.type === QuestionCard)!
  expect(card.props.q.questions[0].text).toBe('Keep the old /login route as a redirect?')
  await act(async () => card.props.answer([['Yes']]))
  expect(all(det()).some((e) => e.type === 'button' && e.props.children === 'Queue again')).toBe(false) // only a waiting item
  await m.pick('need:ENG-161')
  await m.press('Queue again', det())
  await m.view('line')
  expect(m.stateOf('ENG-161')).toBe('queued')
  const log = m.log().replace(/<[^>]+>/g, '') // the log's words (factory-log.ts logLine)
  expect(log.indexOf('↺ requeued')).toBeGreaterThan(-1)
  expect(log.indexOf('↺ requeued')).toBeLessThan(log.indexOf('in → draft PR')) // newest first
  await m.menu('ENG-163', 'Stop')
  expect(sent).toEqual([
    ['session.answer', { session: 'a3f9', id: 'q1', answers: [['Yes']] }],
    ['factory.stop', { project: 'p1', key: 'ENG-163' }],
  ])
  expect(await m.menu('ENG-161')).not.toContain('Stop')
  m.done()
})

test("Needs you's keys: J and K move the pick, ⌘↵ its primary act", async () => {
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
  const m = await mount(client, { fv: 'needs' })
  const picked = () => m.find((e) => e.props.role === 'option' && e.props['aria-selected'])!.props['data-row']
  expect(picked()).toBe('lesson:3')
  ;(await key('j'), await m.settle())
  expect(picked()).toBe('lesson:4')
  ;(await key('k'), await key('k'), await m.settle())
  expect(picked()).toBe('lesson:3') // the first stays the first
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
  const m = await mount(client, { fv: 'gate' })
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
  await m.view('line')
  expect(m.stateOf('FP-1')).toBe('queued')
  m.done()
})

test('the Gate: a write batch, an edit as its diff and the rest quoted, each row checked but a changed one; Apply checked sends the checked rows', async () => {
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
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'gate' })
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
    [false, true],
  ])
  expect(html(row())).toContain('Kind: code') // the edit's diff
  expect(html(row())).toContain('agent text · untrusted')
  expect(html(row())).toContain('The PR head moved.')
  expect(html(row())).toContain('can&#x27;t be applied')
  expect(html(row())).toContain('2 of 3 checked')
  await act(async () => boxes()[0]!.props.onChange())
  await m.settle()
  expect(html(row())).toContain('1 of 3 checked')
  await m.press('Apply checked', row())
  expect(sent).toEqual([{ project: 'p1', key: 'FP-1', verdict: 'go', rows: [1] }])
  m.done()
})

test("Needs you: a delivered document, rendered as markdown; Accept and Reject (with the note) call factory.accept; a kind chip; the form's kind is the ticket's", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) =>
    m === 'factory.accept' || m === 'factory.enqueue'
      ? (sent.push([m, a]), Promise.resolve(m === 'factory.enqueue' ? { items: [], skipped: [] } : {}))
      : mock.call(h, m as never, a as never)
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client, {
    fv: 'needs',
    extra: () => EnqueueForm({ client, lists: {}, setUp() {}, done() {} }),
  })
  await m.pick('need:ENG-164')
  const need = () => m.find((e) => e.props['data-need'] === 'ENG-164')!
  const h = html(need())
  expect(h).toContain('<strong>twice</strong>') // markdown, as a chat renders it
  expect(h).toContain('research')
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
  await m.view('line')
  expect(html(m.card('ENG-164'))).toContain('<span class="kind">research</span>') // line 1: its kind, faint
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

test("a builder's question to the human waits in Needs you with an answer field (factory.answer); a role's Q and A are in the log", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) => (
    m === 'factory.answer' && sent.push([m, a]),
    mock.call(h, m as never, a as never)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  expect(html(m.card('ENG-166'))).toContain('asks you')
  await m.view('needs')
  await m.pick('need:ENG-166')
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
  await m.view('line')
  expect(m.log()).toContain('asked architect: Keep the old /login route')
  expect(m.log()).toContain('answered by architect after 3m: Keep it one release')
  expect(m.log()).toContain('answered by human after')
  m.done()
})

test("a refused answer: the card's send fails (its text stays), the error shown", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.answer'
      ? Promise.reject(new Error('ENG-166 asks the human nothing now'))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'needs' })
  await m.pick('need:ENG-166')
  const card = all(m.find((e) => e.props['data-need'] === 'ENG-166')!).find((e) => e.type === LineQuestion)!
  await act(async () => expect(card.props.answer('Drop legacy_id.')).rejects.toThrow('asks the human nothing now'))
  await m.settle()
  expect(html(m.v.el)).toContain('asks the human nothing now')
  m.done()
})

test('answered, not yet with the builder (its turn still runs): off Needs you and its count', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.list'
      ? Promise.resolve(mock.call(h, m as never, a as never)).then((r: any) => ({
          ...r,
          items: r.items.map((i: any) => (i.key === 'ENG-166' ? { ...i, asking: { ...i.asking, answered: true } } : i)),
        }))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'needs' })
  expect(m.find((e) => String(e.props['data-row']).startsWith('need:'))).toBeDefined() // the other needs stay
  expect(m.find((e) => e.props['data-row'] === 'need:ENG-166')).toBeUndefined()
  expect(html(m.v.el)).not.toContain('answer sent')
  m.done()
})

test("a builder's dispute waits in Needs you with the criterion, its why and the evidence; Keep with a note, or Drop (factory.dispute)", async () => {
  for (const v of ['keep', 'drop'] as const) {
    const mock = createMockClient()
    state.hosts = mock.hosts()
    const sent: [string, any][] = []
    const call = (h: string, m: string, a: any) => (
      m === 'factory.dispute' && sent.push([m, a]),
      mock.call(h, m as never, a as never)
    )
    const m = await mount({ tickets: mockTickets(), call } as never)
    expect(html(m.card('ENG-167'))).toContain('disputes c2')
    await m.view('needs')
    await m.pick('need:ENG-167')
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
    await m.view('line')
    expect(m.log()).toContain(
      v === 'keep' ? 'dispute kept by the human: It is in the ticket.' : 'criterion dropped: the export runs under 1 s',
    )
    m.done()
  }
})

test('a document a role accepted under role+report waits in Needs you with it till Seen; its card says who accepted it', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, m: string, a: any) => (
    m === 'factory.accept' && sent.push([m, a]),
    mock.call(h, m as never, a as never)
  )
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'needs' })
  await m.pick('need:ENG-168')
  const need = () => m.find((e) => e.props['data-need'] === 'ENG-168')
  expect(html(need()!)).toContain('Accepted by architect: take a look')
  expect(all(need()!).some((e) => e.type === DocCard && e.props.doc?.includes('Add the v2 writer'))).toBe(true) // the document, DocCard's (facts.test)
  await m.press('Seen', need())
  expect(sent).toEqual([['factory.accept', { project: 'p1', key: 'ENG-168', verdict: 'seen' }]])
  expect(need()).toBeUndefined()
  await m.view('line')
  expect(html(m.card('ENG-168'))).toContain('✓ architect') // its shelf line
  m.done()
})

test('the product: its decision to confirm and one the watch blocked wait in Needs you (factory.confirm); a paused autopass resumes', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'factory.list'
      ? mock.call(h, m as never, p as never).then((r: any) => ({ ...r, paused: h === 'local' ? ['p1'] : [] }))
      : (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'needs' })
  const rows = () => all(m.v.el).filter((e) => e.props['data-row']?.startsWith('decision:'))
  expect(rows().map((e) => html(e))).toEqual([
    expect.stringContaining('pm suggests go: confirm?'),
    expect.stringContaining('the watch blocked pm&#x27;s go'),
  ])
  const det = () => m.find((e) => e.props['data-decision'])!
  await m.pick(rows()[1]!.props['data-row'])
  expect(html(det())).toContain('watch: no (96%) on the journal: FP-0, the same task, was killed as done in ENG-164')
  await m.pick(rows()[0]!.props['data-row'])
  await m.press('Confirm', det())
  expect(calls.find(([x]) => x === 'factory.confirm')![1]).toEqual({ project: 'p1', decision: 3, ok: true })
  expect(rows()).toHaveLength(1) // confirmed: off Needs you
  await m.pick(rows()[0]!.props['data-row'])
  await m.press('No', det())
  expect(rows()).toHaveLength(0)
  await m.view('line')
  expect(m.stateOf('FP-2')).toBe('queued')
  // the paused autopass: its badge and Resume in its project's submenu of the Line's menu
  expect((await m.lineMenu()).find((x) => x?.label === 'demo · local')!.hint).toBe('autopass paused')
  await m.lineMenu('demo · local › Resume autopass')
  expect(calls.some(([x, p]) => x === 'factory.resume' && p.project === 'p1')).toBe(true)
  m.done()
})

test('Decisions: the journal, newest first, with who, why and the watch; the search and the project filter go to factory.decisions', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: any[] = []
  const call = (h: string, m: string, p: any) => (
    m === 'factory.decisions' && calls.push([h, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const client = { tickets: mockTickets(), call } as never
  let el: ReactNode
  function Host() {
    el = Decisions({
      client,
      projects: [
        { host: 'local', id: 'p1', name: 'demo' },
        { host: 'server-1', id: 'p2', name: 'app' },
      ],
      tick: 0,
    })
    return <text>decisions</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  // A 200ms debounce, then the replies: wait for the effect, not a fixed time (a loaded machine runs late).
  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 60 && !done(); i++)
      await act(async () => {
        await Bun.sleep(50)
        await s.renderOnce()
      })
  }
  await settle(() => calls.length >= 2 && all(el).some((e) => e.props['data-journal']))
  expect(calls.map(([h]) => h).sort()).toEqual(['local', 'server-1'])
  const rows = () =>
    all(el)
      .filter((e) => e.props['data-journal'])
      .map((e) => renderToStaticMarkup(e))
  expect(rows()).toHaveLength(8) // FP-3 has three of decide's answers too
  expect(rows()[0]).toContain('FP-3')
  expect(rows().find((r) => r.includes('>FP-0<') && r.includes('<b>kill</b>'))).toContain(
    'watch: ok (97%) on a loop of spawned work',
  )
  expect(rows().find((r) => r.includes('>ENG-150<'))).toContain('you')
  calls.length = 0
  await act(async () =>
    all(el)
      .find((e) => e.type === 'input')!
      .props.onChange({ target: { value: 'duplicate' } }),
  )
  await act(async () =>
    all(el)
      .find((e) => e.type === 'select')!
      .props.onChange({ target: { value: 'local/p1' } }),
  )
  await settle(() => calls.at(-1)?.[1]?.project === 'p1' && !all(el).some((e) => e.props['data-journal']))
  expect(calls.at(-1)).toEqual(['local', { query: 'duplicate', project: 'p1' }])
  expect(calls.every(([h]) => h === 'local')).toBe(true)
  expect(rows()).toEqual([])
  expect(renderToStaticMarkup(el as ReactElement)).toContain('No decisions yet.')
  s.renderer.destroy()
})

test("the watch's admission on its project (admitted k/n, else shadow); one a weekly run took waits in Needs you; a revision links the decision it revises", async () => {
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
  await m.view('needs')
  await m.pick('admission:p1')
  const notice = m.find((e) => e.props['data-admission'] === 'p1')!
  expect(html(notice)).toContain('the weekly run took the watch&#x27;s admission: 7/10 with you')
  await act(async () =>
    all(notice)
      .find((e) => e.type === 'button')!
      .props.onClick(),
  )
  expect(calls.find(([x]) => x === 'factory.watch_eval')![1]).toEqual({ project: 'p1' })
  m.done()
  // the journal: the revision's link to the decision it revises
  let el: ReactNode
  function Journal() {
    el = Decisions({ client, projects: [{ host: 'local', id: 'p1', name: 'demo' }], tick: 0 })
    return <text>decisions</text>
  }
  const j = await testRender(<Journal />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(300)
    await j.renderOnce()
  })
  const rev = all(el).find((e) => e.props['data-journal'] === 5)!,
    link = all(rev).find((e) => e.type === 'a')!
  expect(link.props.href).toBe('#fac-dec-local-1')
  expect(html(link)).toContain('revises #1')
  expect(all(el).find((e) => e.props.id === 'fac-dec-local-1')!.props['data-journal']).toBe(1)
  j.renderer.destroy()
})

test("lessons: a proposed one waits in Needs you, edited and approved or rejected (factory.lesson); the project's Lessons show them by state with their counts", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    calls.push([m, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const client = { tickets: mockTickets(), call } as never
  const m = await mount(client, {
    fv: 'needs',
    extra: () => Lessons({ client, host: 'local', project: asProjectId('p1'), tick: 0, act: (p) => p }),
  })
  const need = (id: number) =>
    m.find((e) => e.props['data-lesson'] === id && all(e.props.children).some((x) => x.type === 'input'))
  await m.pick('lesson:3')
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
  await m.pick('lesson:4')
  await m.press('Reject', need(4))
  expect(calls.filter(([x]) => x === 'factory.lesson').at(-1)![1]).toEqual({ project: 'p1', id: 4, verdict: 'reject' })
  expect([need(3), need(4), m.find((e) => e.props['data-row']?.startsWith('lesson:'))]).toEqual([
    undefined,
    undefined,
    undefined,
  ]) // off Needs you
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
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'gate' })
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

test("an out provider shows in the line's strip, till when; Resume brings it back (factory.providerResume)", async () => {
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
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'line' })
  const strip = () => m.find((e) => e.props['data-provider'] === 'claude:me@x.io')
  expect(html(strip()!)).toContain('claude me@x.io out · next probe')
  expect(all(strip()).find((e) => e.props['data-probes'])!.props['data-probes']).toBe(1) // a dashed tick a probe
  await m.press('Resume', strip())
  expect(calls.find(([x]) => x === 'factory.providerResume')![1]).toEqual({ key: 'claude:me@x.io' })
  m.done()
})
