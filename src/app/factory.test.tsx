import { afterEach, expect, test } from 'bun:test'

import { act, type ReactElement, type ReactNode } from 'react'

import { readFactory } from '../client/factory-reads.ts'
import { foremanOf } from '../client/foreman.ts'
import { bindHosts } from '../client/host-domain.ts'
import { factoryItem, lineProject, stand } from '../client/lane-fixture.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { scope } from '../client/scope.ts'
import { connect, loadTickets, resetStore, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import { because, type ActId, type Result, needOf, waitIdOf, placeOf } from '../protocol.ts'
import { DocCard, LineQuestion } from './chat-cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { EnqueueForm } from './factory-enqueue.tsx'
import { QuestionForm } from './factory-feed.tsx'
import { ForemanCard } from './factory-foreman.tsx'
import { all, html, key, label, mount } from './factory-harness.tsx'
import { Lessons } from './factory-lessons.tsx'
import type { FactoryCounts } from './factory.tsx'

// the project switch: All (''), or a project by its id
const pick = (
  m: { find: (f: (e: { props: Record<string, any> }) => boolean) => { props: Record<string, any> } | undefined },
  id: string,
) => {
  const sel = m.find((e) => e.props.label === t('factory.projects'))!
  const v = id ? sel.props.options.find((o: { value: string }) => o.value.endsWith(`/${id}`)).value : ''
  return sel.props.onChange(v)
}
import { Select } from './ui/menu.tsx'

// The station a ticket's chip stands at on the Floor.
const stationOf = (el: unknown, k: string) =>
  all(el as never).find(
    (e) =>
      e.props['data-station'] && all(e.props.children).some((x) => x.props['data-key'] === k && x.props['data-tok']),
  )?.props['data-station']

// A walk's step: a failure names it.
async function step(name: string, f: () => Promise<void>) {
  try {
    await f()
  } catch (e) {
    if (e instanceof Error) e.message = `${name}: ${e.message}`
    throw e
  }
}

// a test that binds the hosts domain to its mock leaves it unbound
afterEach(() => (bindHosts(undefined), resetStore()))
test('the screen on the mock: tickets at their stations; Drop a PR; halt all, resume; a ticket put on the line from its key', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const m = await mount(client, {
    extra: () =>
      EnqueueForm({ client, pre: { host: 'local', project: 'p1', key: 'ENG-142' }, lists: {}, setUp() {}, done() {} }),
  })
  expect(['ENG-160', 'ENG-161', 'ENG-162', 'ENG-169', 'FP-1'].map(m.stateOf)).toEqual([
    'merge',
    'hold',
    'queued',
    'review',
    'proposed',
  ])
  expect(['ENG-160', 'ENG-162', 'ENG-169', 'FP-1'].map((k) => stationOf(m.v.el, k))).toEqual([
    'MERGE',
    'QUEUE',
    'INSPECT',
    'GATE',
  ])
  // the release's run in its box, the failed one in the foot
  expect(all(m.find((e) => e.props['data-release'] === 'p1')).some((e) => e.props['data-key'] === 'ENG-158')).toBe(true)
  expect(all(m.find((e) => e.props['data-tray'])).some((e) => e.props['data-key'] === 'ENG-159')).toBe(true)

  await m.menu('ENG-160', 'Drop') // a pr item: its PR taken over outside the line
  expect(m.stateOf('ENG-160')).toBe('merge') // asked first
  await m.sure()
  expect(m.stateOf('ENG-160')).toBeUndefined() // dropped: off the line

  expect(await m.pause()).toBe('Pause')
  expect(m.find((e) => e.props['data-pause'])!.props.children).toBe('Resume')
  expect(await m.pause()).toBe('Resume')

  // pre: the card read ENG-142 by its host: its facts; Put on the line sends the key
  const form = () => m.v.extra
  const put = () => all(form()).find((e) => e.type === 'button' && e.props.children === 'Put on the line')!
  const facts = () => [...html(form()).matchAll(/data-fact="(\w+)" data-ok="(\w+)"/g)].map((x) => `${x[1]} ${x[2]}`)
  expect(all(form()).some((e) => e.type === 'textarea')).toBe(false)
  expect(facts()).toEqual([
    'tracker true',
    'factory true',
    'open true',
    'criteria true',
    'kind true',
    'blockers true',
    'line true',
    'epic true',
  ])
  expect(put().props.disabled).toBe(false)
  await act(async () => put().props.onClick())
  await m.settle()
  const on = (await mock.call('local', 'factory.list', { project: asProjectId('p1') })).items.find(
    (i) => i.key === 'ENG-142',
  )
  expect(facts()).toContain('line false') // read again: on the line now
  const type = async (value: string) => {
    await act(async () =>
      all(form())
        .find((e) => e.props['aria-label'] === 'Ticket key')!
        .props.onChange({ target: { value } }),
    )
    await m.settle()
  }
  const check = async () => {
    await act(async () =>
      all(form())
        .find((e) => e.type === 'form')!
        .props.onSubmit({ preventDefault() {} }),
    )
    await m.settle()
  }
  // a closed ticket with no Kind line: both red, the button off; another key: no card till it is read
  await type('ENG-137')
  expect(all(form()).some((e) => e.props['data-ready'])).toBe(false)
  await check()
  expect(facts()).toEqual([
    'tracker true',
    'factory true',
    'open false',
    'criteria false',
    'kind false',
    'blockers true',
    'line true',
    'epic true',
  ])
  expect(put().props.disabled).toBe(true)
  // ENG-151: blocked by an open ticket
  await type('ENG-151')
  await check()
  expect(facts()).toEqual([
    'tracker true',
    'factory true',
    'open true',
    'criteria true',
    'kind true',
    'blockers false',
    'line true',
    'epic true',
  ])
  expect(put().props.disabled).toBe(false) // taken in: it waits for them, queued
  // its host gone: the form keeps the project picked and enqueues nothing, never another project in its place
  state.hosts = state.hosts.map((h) => (h.name === 'local' ? { ...h, connected: false } : h))
  await act(async () => m.v.redraw())
  await m.settle()
  expect(all(form()).find((e) => e.type === Select)!.props.value).toBe('local/p1')
  expect([on && placeOf(on), on?.prompt.includes('deep link')]).toEqual(['queued', true])
  m.done()
})

// The YOU strip's lifecycle on the mock: each thing owed enters it with its kind's card; an act from the card, its one
// button, its menu or ⌘↵ goes to the mock, which moves the item as hostd does; then it is gone from the strip, the
// card and the count. The client's calls are recorded, none stubbed. The other answers of each kind: the next test.
test('the YOU strip walk: each kind is acted on with its wait, and is gone everywhere', async () => {
  const mock = createMockClient()
  connect(mock) // its rows follow the mock's updates, as the app's
  // the demo's server-1 chat asks to run rm -rf build (2 s in, at the mock's speed 1): Needs you counts it, the strip
  // has no row for it
  const rmAsk = () => state.hosts.find((h) => h.name === 'server-1')!.sessions.find((x) => x.id === '7c21')!.status
  for (const end = performance.now() + 5000; rmAsk() !== 'needs-approval' && performance.now() < end;)
    await Bun.sleep(10)
  expect(rmAsk()).toBe('needs-approval')
  const calls: [string, any][] = []
  const call = (h: string, k: string, p: any) => (
    k !== 'factory.list' && calls.push([k, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, k, p)
  )
  const client = { tickets: mockTickets(), call } as never
  const counts: FactoryCounts[] = []
  const opened: string[] = []
  let tick = 0 // the lessons read again
  const m = await mount(client, {
    onCounts: (n) => counts.push(n),
    openTicket: (k) => opened.push(k),
    extra: () => [
      EnqueueForm({ client, lists: {}, setUp() {}, done() {} }),
      Lessons({ client, host: 'local', project: asProjectId('p1'), tick, act: (p) => p }),
    ],
  })
  const card = () => html(m.drawer())
  try {
    const sent = (k: string) => calls.filter(([x]) => x === k).map(([, p]) => p)
    const did = (...ids: ActId[]) => sent('factory.act').filter((p) => ids.includes(p.act.do))
    const need = (k: string) => m.find((e) => e.props['data-need'] === k)
    // the strip opened: every kind the mock's demo owes, and the count the page sends
    let yous = await m.you()
    expect(yous).toEqual(
      expect.arrayContaining([
        'ENG-160',
        'ENG-161',
        'v0.4.13',
        'ENG-163',
        'FP-1',
        'ENG-164',
        'ENG-166',
        'ENG-167',
        'ENG-168',
        'FP-2',
        'L3',
      ]),
    )
    expect(counts.at(-1)).toEqual({ needs: yous.length, gate: 3, first: { host: 'local', id: 'p1' } })
    const gone = async (...ks: string[]) => {
      const now = await m.you()
      expect(now.toSorted()).toEqual(yous.filter((k) => !ks.includes(k)).toSorted())
      // the count the page sends, once its effect ran on the list read again
      for (let end = performance.now() + 2000; counts.at(-1)!.needs !== now.length && performance.now() < end;)
        await m.settle()
      expect(counts.at(-1)!.needs).toBe(now.length)
      yous = now
    }
    // a waiting item (a failed review): its Limits; the foreman's advice as the one main button, its draft sent
    await step('a waiting item', async () => {
      await m.open('ENG-161')
      expect(card()).toContain('cost $3.1 of $10 · turns 12 of 30')
      expect(card()).toContain('The foreman advises: Rework')
      expect(card()).toContain('timed 1.8 s on the fixture')
      expect(card()).not.toContain('Queue again') // under Other
      // its word to the foreman: another act advised, and the draft gone with it
      const foreman = () => m.find((e) => e.type === ForemanCard, m.drawer())!.props
      await act(async () => foreman().ask('Why not accept it?'))
      await m.settle()
      expect(card()).toContain('The foreman is answering')
      await Bun.sleep(700) // the mock's answer; its push, read here by hand
      await act(async () => void (await readFactory(call as never, 'local')))
      await m.settle()
      expect(card()).toContain('does not touch the query')
      expect(card()).toContain('The foreman advises: Rework')
      await act(async () => foreman().go('rework')) // its main button's
      await m.settle()
      expect(sent('factory.act').at(-1)).toMatchObject({
        advice: 2,
        act: { do: 'rework', note: 'Read the rows in one query, then time the export on the 10k fixture.' },
      })
      expect(m.stateOf('ENG-161')).toBe('build')
      await gone('ENG-161')
    })

    // a builder's question in its chat (session.answer): no Queue again, it only waits; answered, it runs on, then Stop
    // parks it waiting for you
    await step("a chat's question", async () => {
      await m.open('ENG-163')
      const q = all(need('ENG-163')!.props.children).find((e) => e.type === QuestionCard)!
      expect(q.props.q.questions[0].text).toBe('Keep the old /login route as a redirect?')
      expect(all(need('ENG-163')).some((e) => e.type === 'button' && e.props.children === 'Queue again')).toBe(false)
      await act(async () => q.props.answer([['Yes']]))
      await m.settle()
      await gone('ENG-163')
      // a running one's acts: on its card (its class a select) and in its menu; Open ticket the ticket page
      expect(await m.acts('ENG-169')).toEqual(['Stop', 'Open ticket', 'Halt'])
      expect(await m.menu('ENG-169')).toEqual([
        'Stop',
        'Class: light',
        'Class: standard',
        'Class: deep',
        'Open ticket',
        'Halt',
        'Open card',
      ])
      await m.acts('ENG-169', 'Open ticket')
      expect(opened).toEqual(['ENG-169'])
      await m.menu('ENG-163', 'Stop')
      await m.sure()
      expect(sent('session.answer')).toEqual([{ session: 'a3f9', id: 'q1', answers: [['Yes']] }])
      expect(did('stop')).toEqual([{ project: 'p1', key: 'ENG-163', act: { do: 'stop' } }])
      expect(m.stateOf('ENG-163')).toBe('hold')
      yous = await m.you()
      expect(yous).toContain('ENG-163') // stopped: it waits for you again
    })

    // the Gate: Clarify needs a note; Defer; the class picked goes with its go
    await step('the Gate', async () => {
      await m.open('FP-1')
      const row = () => m.find((e) => e.props['data-gate'] === 'FP-1')
      const verdicts = () => all(m.find((e) => e.props['data-verdicts'], row())).filter((e) => e.type === 'button')
      expect(verdicts().map(label)).toEqual(['Kill', 'Defer', 'Clarify', 'Research first', 'Put on the line'])
      const gate = async (text: string) => (
        await act(async () =>
          verdicts()
            .find((b) => label(b) === text)!
            .props.onClick({ stopPropagation() {} }),
        ),
        await m.settle()
      )
      const write = async (value: string) => {
        const field = all(row()).find((e) => e.type === 'textarea')! // the foreman's draft in it
        await act(async () => field.props.onChange({ target: { value } }))
        await m.settle()
      }
      await write('')
      await gate('Clarify') // no note: refused, shown
      expect(html(m.v.el)).toContain('clarify needs a note')
      await write('which store?')
      await gate('Clarify')
      expect(html(m.v.el)).toContain('clarify: which store?') // why it is here
      await gate('Defer')
      expect(verdicts().map(label)).toEqual(['Kill', 'Research first', 'Put on the line']) // deferred: go later, research first, or kill
      const deep = () => all(row()).find((e) => e.props['data-class'] === 'deep')!
      await act(async () => deep().props.onClick())
      await m.settle()
      expect(deep().props['aria-pressed']).toBe(true)
      await gate('Put on the line')
      expect(did('go', 'defer', 'clarify')).toEqual([
        { project: 'p1', key: 'FP-1', wait: expect.any(String), advice: 4, act: { do: 'clarify' } },
        {
          project: 'p1',
          key: 'FP-1',
          wait: expect.any(String),
          advice: 4,
          act: { do: 'clarify', note: 'which store?' },
        },
        { project: 'p1', key: 'FP-1', wait: expect.any(String), act: { do: 'defer' } },
        { project: 'p1', key: 'FP-1', act: { do: 'go', class: 'deep' } },
      ])
      expect(row()).toBeUndefined() // off the gate: queued
      await gone('FP-1')
    })

    // a delivered document: its untrusted mark; Reject with the note sends it back to work
    await step('a document', async () => {
      await m.open('ENG-164')
      expect(html(need('ENG-164'))).toContain('untrusted text, shown, never run.')
      await act(async () =>
        all(need('ENG-164'))
          .find((e) => e.type === 'input')!
          .props.onChange({ target: { value: 'cite the profile' } }),
      )
      await m.settle()
      await m.press('Reject', need('ENG-164'))
      expect(did('choose', 'seen')).toEqual([
        {
          project: 'p1',
          key: 'ENG-164',
          wait: expect.any(String),
          act: { do: 'choose', outcome: 'reject', note: 'cite the profile' },
        },
      ])
      expect(m.stateOf('ENG-164')).toBe('build')
      await gone('ENG-164')
    })

    // a builder's question to the human: the chat's card, its answer field
    await step("a builder's question", async () => {
      await m.open('ENG-166')
      await act(async () =>
        all(need('ENG-166')!)
          .find((e) => e.type === LineQuestion)!
          .props.answer('Drop legacy_id.'),
      )
      await m.settle()
      expect(did('answer')).toEqual([
        {
          project: 'p1',
          key: 'ENG-166',
          wait: expect.any(String),
          advice: 3,
          act: { do: 'answer', text: 'Drop legacy_id.' },
        },
      ])
      expect(need('ENG-166')).toBeUndefined()
      await gone('ENG-166')
    })

    // a builder's dispute: its reason marked untrusted; Keep with a note
    await step('a dispute', async () => {
      await m.open('ENG-167')
      for (const x of [
        'the export runs under 1 s for 10k rows', // the criterion
        'The builder&#x27;s reason: untrusted text.',
        'speed is another ticket',
        'timed 1.8 s on the fixture', // the reviewer's evidence
      ])
        expect(html(need('ENG-167'))).toContain(x)
      await act(async () =>
        all(need('ENG-167')!)
          .find((e) => e.type === 'input')!
          .props.onChange({ target: { value: 'It is in the ticket.' } }),
      )
      await m.settle()
      await m.press('Keep', need('ENG-167'))
      expect(did('keep', 'dropCriterion')).toEqual([
        { project: 'p1', key: 'ENG-167', wait: expect.any(String), act: { do: 'keep', note: 'It is in the ticket.' } },
      ])
      expect(need('ENG-167')).toBeUndefined()
      await gone('ENG-167')
    })

    // a document a role accepted under role+report: Seen, then done by its role
    await step("a role's report", async () => {
      await m.open('ENG-168')
      expect(all(need('ENG-168')).some((e) => e.type === DocCard && e.props.doc?.includes('Add the v2 writer'))).toBe(
        true,
      )
      await m.press('Seen', need('ENG-168'))
      expect(did('choose', 'seen').at(-1)).toEqual({
        project: 'p1',
        key: 'ENG-168',
        wait: expect.any(String),
        act: { do: 'seen' },
      })
      expect(need('ENG-168')).toBeUndefined()
      await gone('ENG-168')
    })

    // a proposed lesson: ⌘↵ in a field outside the Factory is not its; the text edited, ⌘↵ approves it with the edit;
    // the other rejected; the project's Lessons by state
    await step('the lessons', async () => {
      const lesson = (id: number) =>
        m.find((e) => e.props['data-lesson'] === id && all(e.props.children).some((x) => x.type === 'input'))
      await m.open('L3')
      expect(html(lesson(3))).toContain('untrusted')
      const field = () => all(lesson(3)).find((e) => e.type === 'input')!
      expect(field().props.value).toBe(
        'Keep an old route as a 301 for one release before removing it: clients cache the old URL.',
      )
      await act(async () =>
        field().props.onChange({ target: { value: 'Keep an old route as a 301 for one release.' } }),
      )
      await m.settle()
      const outside = { tagName: 'INPUT', closest: () => null, matches: () => true } // a sidebar rename
      await act(
        async () =>
          void dispatchEvent(
            Object.defineProperty(Object.assign(new Event('keydown'), { key: 'Enter', metaKey: true }), 'target', {
              value: outside,
            }),
          ),
      )
      await m.settle()
      expect(sent('factory.lesson')).toEqual([])
      ;(await key('Enter', { metaKey: true }), await m.settle())
      expect(sent('factory.lesson')).toEqual([
        { project: 'p1', id: 3, verdict: 'approve', text: 'Keep an old route as a 301 for one release.' },
      ])
      await m.open('L4')
      await m.press('Reject', lesson(4))
      expect(sent('factory.lesson').at(-1)).toEqual({ project: 'p1', id: 4, verdict: 'reject' })
      expect([lesson(3), lesson(4)]).toEqual([undefined, undefined])
      await gone('L3', 'L4')
      await act(async () => (tick++, m.v.redraw()))
      await m.settle()
      const group = (st: string) => html(all(m.v.extra).find((e) => e.props['data-lessons'] === st))
      expect(group('active')).toContain('L3</b> Keep an old route as a 301 for one release.')
      expect(group('retired')).toContain('L2</b> Mock the session store in router tests.')
      expect(group('retired')).toContain('L4</b> Never touch the CSV export&#x27;s columns.')
    })

    // Esc closes the open card
    await step('Esc', async () => {
      await m.open('ENG-163')
      expect(m.drawer()).toBeDefined()
      ;(await key('Escape'), await m.settle())
      expect(m.drawer()).toBeUndefined()
    })

    // where they went: the gate's go queued on hostd's list; on the board, the seen
    // document done by its role
    await step('where they went', async () => {
      const { items } = await mock.call('local', 'factory.list', {})
      expect(items.filter((i) => i.key === 'FP-1').map(placeOf)).toEqual(['queued'])
      await m.view('board')
      expect(html(m.card('ENG-168'))).toContain('by architect')
    })

    // the form puts a ticket on the line by its key alone: the ticket's Kind is a fact, the form has none of its own
    await step('the enqueue form', async () => {
      const form = () => (m.v.extra as ReactNode[])[0]
      expect(all(form()).some((e) => e.props['aria-label'] === 'Kind')).toBe(false)
      await act(async () =>
        all(form())
          .find((e) => e.props['aria-label'] === 'Ticket key')!
          .props.onChange({ target: { value: 'ENG-142' } }),
      )
      await m.settle()
      await act(async () =>
        all(form())
          .find((e) => e.type === 'form')!
          .props.onSubmit({ preventDefault() {} }),
      )
      await m.settle()
      expect(html(form())).toContain('data-fact="kind" data-ok="true"')
      await m.press('Put on the line', form())
      expect(sent('factory.enqueue')).toEqual([{ project: 'p1', key: 'ENG-142' }])
    })
  } finally {
    m.done()
  }
}, 30_000)

// The other answer of each kind, on a fresh mock: a document accepted, a criterion dropped, an answer the builder
// got elsewhere first (the card's send refused, the error shown).
test("the YOU strip's other answers: Accept a document, Drop a criterion, an answer refused once it was answered elsewhere", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: [string, any][] = []
  const call = (h: string, k: string, p: any) => (
    k !== 'factory.list' && calls.push([k, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, k, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  try {
    const need = (k: string) => m.find((e) => e.props['data-need'] === k)
    await m.open('ENG-164')
    await m.press('Accept', need('ENG-164'))
    await m.open('ENG-167')
    await m.press('Drop the criterion', need('ENG-167'))
    expect(calls.filter(([k]) => k !== 'settings.get')).toEqual([
      [
        'factory.act',
        { project: 'p1', key: 'ENG-164', wait: expect.any(String), act: { do: 'choose', outcome: 'accept' } },
      ],
      [
        'factory.act',
        { project: 'p1', key: 'ENG-167', wait: expect.any(String), advice: 2, act: { do: 'dropCriterion' } },
      ],
    ])
    const { items } = await mock.call('local', 'factory.list', {})
    expect(['ENG-164', 'ENG-167'].map((k) => items.filter((i) => i.key === k).map(placeOf)[0])).toEqual([
      'accepted',
      'build',
    ])
    expect(await m.you()).not.toEqual(expect.arrayContaining(['ENG-164']))
    expect(await m.you()).not.toEqual(expect.arrayContaining(['ENG-167']))
    await m.open('ENG-166')
    const card = all(need('ENG-166')!).find((e) => e.type === LineQuestion)!
    // answered elsewhere: the card sends the id of the question that it shows, and says why it is refused
    const asked = {
      project: asProjectId('p1'),
      key: 'ENG-166',
      wait: waitIdOf(
        items.find((i) => i.key === 'ENG-166')!,
        'answer',
      ),
      advice: 3, // the foreman's
    }
    await mock.call('local', 'factory.act', { ...asked, act: { do: 'answer', text: 'from the chat' } })
    const stale = t('factory.stale', { key: 'ENG-166' })
    await act(async () => expect(card.props.answer('Drop legacy_id.')).rejects.toThrow(stale))
    await m.settle()
    expect(calls.at(-1)).toEqual(['factory.act', { ...asked, act: { do: 'answer', text: 'Drop legacy_id.' } }])
    expect(html(m.v.el)).toContain(stale)
  } finally {
    m.done()
  }
}, 30_000)

test('the views: Floor and Board by their tabs and F; the switcher filters the board and the strip to one project', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  expect(m.find((e) => e.props['data-floor'])).toBeDefined()
  await m.press('Board')
  expect(m.find((e) => e.props['data-board'])).toBeDefined()
  const lanes = () =>
    all(m.v.el)
      .filter((e) => e.props['data-lane'])
      .map((e) => e.props['data-lane'])
  expect(lanes()).toEqual(['p1', 'p2'])
  // one project: no row of another; the strip filtered to it
  await act(async () => pick(m, 'p2'))
  await m.settle()
  expect(lanes()).toEqual([])
  expect(await m.you()).toEqual([])
  expect(m.find((e) => e.props['data-you-more'])).toBeUndefined()
  await act(async () => pick(m, ''))
  await m.settle()
  ;(await key('f'), await m.settle())
  expect(m.find((e) => e.props['data-floor'])).toBeDefined()
  m.done()
})

test('Put a ticket on the line: the form under the bar from the menu, toggled by G; open by itself with pre', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const m = await mount(client)
  const form = () => m.find((e) => e.type === EnqueueForm)
  expect(form()).toBeUndefined()
  await m.lineMenu('Put on the gate…')
  expect(form()).toBeDefined()
  ;(await key('g'), await m.settle())
  expect(form()).toBeUndefined()
  m.done()
  const pre = await mount(client, { pre: { host: 'local', project: 'p1', key: 'ENG-142' } })
  expect(pre.find((e) => e.type === EnqueueForm)!.props.pre.key).toBe('ENG-142')
  pre.done()
})

test('no settings apply: the line names the projects whose items run without them; nothing on any line: the screen says so and opens the host settings', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const setUps: string[] = []
  for (const [h, p] of [
    ['local', asProjectId('p1')],
    ['server-1', asProjectId('p2')],
  ] as const)
    await mock.call(h, 'settings.setLocal', { project: p, patch: { factory: null } })
  const unset = await mount({ tickets: mockTickets(), call: mock.call } as never, {
    setUp: (h, p) => void setUps.push(`${h}/${p}`),
  })
  const out = html(unset.v.el)
  expect(out).not.toContain(t('factory.empty'))
  expect(out).toContain('no factory settings apply to')
  const btn = () => all(unset.v.el).filter((e) => e.type === 'button' && e.props.children === t('factory.settings'))
  expect(btn().length).toBe(1)
  btn()[0]!.props.onClick()
  expect(setUps).toEqual(['local/p1'])
  expect(unset.stateOf('ENG-160')).toBe('merge')
  unset.done()
  state.hosts = mock.hosts()

  const call = async (h: string, k: string, p: unknown) => {
    const r = await mock.call(h as never, k as never, p as never)
    return k === 'factory.list' ? { ...(r as object), items: [], projects: {} } : r
  }
  const none = await mount({ tickets: mockTickets(), call } as never, {
    setUp: (h, p) => void setUps.push(`${h}/${p}`),
  })
  expect(html(none.v.el)).toContain(t('factory.empty'))
  const go = all(none.v.el).filter((e) => e.type === 'button' && e.props.children === t('factory.settings'))
  expect(go.length).toBe(1)
  go[0]!.props.onClick()
  expect(setUps.at(-1)).toBe('local/undefined')
  none.done()
})

// The human's decisions O4 and O5 (2026-11-23): a row a project whose settings do not read, its button its settings
// page.
test('a broken settings file: its row under the bar opens the project settings', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const opened: string[] = []
  const broke = (r: Result<'factory.list'>) => {
    const p1 = asProjectId('p1')
    return { ...r, projects: { ...r.projects, [p1]: { ...r.projects[p1]!, settingsError: 'line 2: dup key' } } }
  }
  const call = async (h: string, k: string, p: unknown) => {
    const r = await mock.call(h as never, k as never, p as never)
    return k === 'factory.list' && h === 'local' ? broke(r as Result<'factory.list'>) : r
  }
  const m = await mount({ tickets: mockTickets(), call } as never, {
    openProject: (h, id) => void opened.push(`${h}/${id}`),
  })
  const rows = () => all(m.v.el).filter((e) => e.props['data-broken'])
  expect(rows().map((e) => e.props['data-broken'])).toEqual(['p1'])
  expect(html(rows()[0])).toContain(t('factory.settingsBroken', { error: 'line 2: dup key' }))
  await m.press(t('factory.settingsOpen'), rows()[0])
  expect(opened).toEqual(['local/p1'])
  m.done()
})

test("merge and release by rule: the strip's Accept on a pr item's sha (M6), Settle an escaped one blocking the release, Sign off the candidate (R5)", async () => {
  const mock = createMockClient(),
    sent: [string, unknown][] = []
  state.hosts = mock.hosts()
  const client = {
    tickets: mockTickets(),
    call: (h: string, k: string, p: any) => (
      k.startsWith('factory.') && k !== 'factory.list' && sent.push([k, p]),
      (mock.call as any)(h, k, p)
    ),
  } as never
  const m = await mount(client)
  expect(html(m.card('ENG-160'))).toContain('merge #48?')
  await m.you() // the strip opened past its first three
  expect(html(m.find((e) => e.props['data-you'] === 'v0.4.13')!)).toContain('Sign off release a81f3c9e5d2b')
  expect(await m.you()).not.toContain('ENG-158') // its tickets wait for the project's sign-off
  // the card's form: the merge's accept, its wait in words
  await m.open('ENG-160')
  expect(html(m.drawer())).toContain('Accept the merge at 7c41d0e2a9b8: M6: your accept on 7c41d0e2a9b8')
  await m.you('ENG-160')
  expect(await m.you()).not.toContain('ENG-160')
  await m.menu('ENG-159', 'Settle')
  expect(await m.menu('ENG-159')).not.toContain('Settle')
  const box = () => html(m.find((e) => e.props['data-release'] === 'p1')!)
  expect(box()).toContain('v0.4.13')
  expect(box()).toContain('R5 v0.4.13')
  await m.you('v0.4.13')
  expect(await m.you()).not.toContain('v0.4.13')
  expect(box()).toContain('v0.4.13 ready')
  expect(sent.filter(([k]) => k !== 'factory.ready' && k !== 'factory.reviews')).toEqual([
    [
      'factory.act',
      { project: 'p1', key: 'ENG-160', wait: expect.stringMatching(/^7c41d0e2a9b8/), act: { do: 'sign' } },
    ],
    ['factory.act', { project: 'p1', key: 'ENG-159', act: { do: 'settle' } }],
    ['factory.release_signoff', { project: 'p1', sha: 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19' }],
  ])
  m.done()
})

test("item: the card of the ticket asked for opens once the line is read (the board's Open in factory)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, { item: 'local/p1/ENG-162' })
  expect(html(m.drawer())).toContain('ENG-162')
  m.done()
})

test("a card's Log and Diff, only with its workspace listed (M17)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await m.open('ENG-160')
  expect(html(m.drawer())).not.toContain('role="tab"') // no workspace: the Log alone
  await m.open('ENG-161')
  expect(html(m.drawer())).not.toContain('role="tab"') // its workspace not listed (gone): no Diff
  m.done()
  // listed, its folder there: Log and Diff
  state.hosts = state.hosts.map((h) =>
    h.name === 'local'
      ? { ...h, workspaces: [...h.workspaces, { ...h.workspaces[0]!, id: asWorkspaceId('w-eng-161') }] }
      : h,
  )
  const n = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await n.open('ENG-161')
  expect(html(n.drawer())).toContain('role="tab"')
  expect(html(n.drawer())).toContain('role="list" aria-label="History"')
  await n.press('Diff', n.drawer())
  expect(html(n.drawer())).not.toContain('role="list" aria-label="History"')
  n.done()
})

test('the Decide picker writes factory.decide.model to the local settings', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await mock.call('local', 'settings.setHost', { patch: { typesafe: { model: 'jev-9' } } })
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    h === 'local' && m === 'settings.setLocal' && calls.push([m, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const picker = async () =>
    (await m.lineMenu()).find((x) => x?.label === 'demo · local')!.sub!.find((x) => x?.label === 'Decide')!.sub!
  const set = async () => (await picker()).find((x) => x?.checked)!.label
  expect((await picker()).map((x) => x!.label)).toEqual([
    'Off',
    'TypeSafe (jev-9)',
    ...['opus', 'sonnet', 'haiku'].map((x) => `Claude Code ${x}`),
  ])
  for (const x of ['TypeSafe (jev-9)', 'Claude Code haiku', 'Off']) {
    await m.lineMenu(`demo · local › Decide › ${x}`)
    expect(await set()).toBe(x)
  }
  expect(calls).toEqual(
    [{ agent: 'typesafe' }, { agent: 'claude', model: 'haiku' }, false].map((model) => [
      'settings.setLocal',
      { project: 'p1', patch: { factory: { decide: { model } } } },
    ]),
  )
  m.done()
})

test("a ticket's class: its menu sets another", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  expect(await m.menu('ENG-162')).toEqual(expect.arrayContaining(['Class: light', 'Class: deep']))
  await m.menu('ENG-162', 'Class: deep')
  expect(await m.menu('ENG-162')).not.toContain('Class: deep')
  m.done()
})

test('⚙ the numbers: read only while open; its settings entry; Esc and M close', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: string[] = [],
    set: string[] = []
  const call = (h: string, method: string, p: never) => (calls.push(method), mock.call(h, method as never, p))
  // the hosts domain reads a host's load through the store's client, as connect() binds it
  bindHosts(call as never)
  const m = await mount({ tickets: mockTickets(), call } as never, { setUp: (h, p) => set.push(`${h}/${p}`) })
  const panel = () => m.find((e) => e.props['data-metrics'])
  expect(calls).not.toContain('factory.metrics') // read only while open
  await act(async () => m.find((e) => e.props['data-met-open'])!.props.onClick())
  await m.settle()
  expect(calls).toEqual(expect.arrayContaining(['factory.metrics', 'factory.route', 'host.system']))
  await m.press(t('factory.settings'), panel())
  expect(set).toHaveLength(1)
  ;(await key('Escape'), await m.settle())
  expect(panel()).toBeUndefined()
  ;(await key('m'), await m.settle())
  expect(panel()).toBeDefined()
  ;(await key('m'), await m.settle())
  expect(panel()).toBeUndefined()
  m.done()
})

test('a queued ticket the line dropped by itself is told', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  // dropped between two reads: its toast
  let n = 0
  const call = (h: string, k: string, p: any) =>
    (mock.call as any)(h, k, p).then((x: any) =>
      k === 'factory.list' && h === 'local' && n++ > 0
        ? {
            ...x,
            items: x.items.map((i: any) =>
              i.key === 'ENG-162' ? { ...i, ...stand('dropped'), why: because('outside', { how: 'done' }) } : i,
            ),
          }
        : x,
    )
  state.hosts = mock.hosts()
  const t2 = await mount({ tickets: mockTickets(), call } as never)
  await t2.pause() // any act reads the list again
  expect(html(t2.find((e) => e.props.role === 'status')!)).toContain('ENG-162 done in the tracker: off the line')
  t2.done()
})

test('the board: a queued card drags to a new place (the act rank, before), a backlog ticket into its tracker’s queue (factory.enqueue)', async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts().map((h) => ({
    ...h,
    projects: h.projects.map((p) => (p.id === 'p1' ? { ...p, origin: 'o', approvedOrigin: 'o' } : p)),
  }))
  await loadTickets(
    async () =>
      ({
        fetchedAt: 0,
        tickets: [
          {
            key: 'ENG-200',
            title: 'Rate-limit the webhook endpoint',
            url: '',
            tracker: 'jira',
            state: 'To Do',
            category: 'todo',
            updatedAt: '2026-11-01T00:00:00Z',
          },
        ],
      }) as never,
    'o',
  )
  const sent: [string, unknown][] = []
  const call = (h: string, k: string, p: any) => (
    (k === 'factory.act' || k === 'factory.enqueue') && sent.push([k, p]),
    (mock.call as any)(h, k, p)
  )
  await mock.call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' })
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'board' })
  try {
    const card = (k: string) => m.find((e) => e.props['data-key'] === k && e.props['data-tok'])!
    const ev = (y: number) => ({
      preventDefault() {},
      stopPropagation() {},
      clientY: y,
      currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 10 }) },
      dataTransfer: { setData() {}, effectAllowed: '' },
    })
    // ENG-162 dropped on ENG-142's top half: before it
    await act(async () => card('ENG-162').props.onDragStart(ev(0)))
    await m.settle()
    await act(async () => card('ENG-142').props.onDrop(ev(1)))
    await m.settle()
    // the backlog ticket into p1's queue: last
    await act(async () => m.find((e) => e.props['data-backlog'] === 'ENG-200')!.props.onDragStart(ev(0)))
    await m.settle()
    await act(async () => m.find((e) => e.props['data-cell'] === 'local/p1/QUEUE')!.props.onDrop(ev(0)))
    await m.settle()
    expect(sent).toEqual([
      ['factory.act', { project: 'p1', key: 'ENG-162', act: { do: 'rank', before: 'ENG-142' } }],
      ['factory.enqueue', { project: 'p1', key: 'ENG-200', before: null }],
    ])
  } finally {
    m.done()
    state.hosts = was
    scope.emit('lists.reset').catch(() => {})
  }
})

test('review fixes: a not-ready proposal offers no go; a To PR under way waits for its PR, its card without acts', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, k: string, p: any) =>
    (mock.call as any)(h, k, p).then((r: any) => {
      if (k !== 'factory.list' || h !== 'local') return r
      return {
        ...r,
        items: r.items.map((i: any) =>
          i.key === 'FP-1'
            ? {
                ...i,
                waits: [{ kind: 'go', by: 'ticket', id: '1' }],
                why: because('notReady', { fact: 'criteria', text: 'add them' }),
              }
            : i.key === 'ENG-161'
              ? { ...i, waits: [{ kind: 'push', by: 'line', id: '1' }] }
              : i,
        ),
      }
    })
  const m = await mount({ tickets: mockTickets(), call } as never)
  const yous = await m.you()
  expect(yous).not.toContain('FP-1')
  expect(html(m.card('FP-1'))).toContain('wait author')
  expect(yous).not.toContain('ENG-161')
  expect(html(m.card('ENG-161'))).toContain('wait PR')
  await m.open('ENG-161')
  const labels = all(m.drawer())
    .filter((e) => e.type === 'button')
    .map((e) => [e.props.children].flat().join(''))
  expect(labels).not.toEqual(expect.arrayContaining(['Queue again']))
  expect(labels.some((l) => l === 'To PR' || l === 'Drop')).toBe(false)
  expect(html(m.drawer())).toContain(t('page.need.push'))
  m.done()
})

test("the strip's button answers what it shows: a project's step after the PR signs no commit", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const p1 = asProjectId('p1'),
    sent: [string, any][] = []
  // its PR waits for CI, and the human may accept its sha; the project's own step asks first
  const own = factoryItem(p1, 'DD-1', 'pr', 0, {
    sha: 'abc1234',
    merges: true,
    mergeWhy: because('M3none', { sha: 'abc1234' }),
  })
  own.waits = [
    { kind: 'step', by: 'human', id: '1', question: 'Is the design right?', outcomes: ['ok', 'redo'] },
    ...own.waits,
  ]
  const call = (async (h: string, m: string, a: any) => {
    if (m === 'factory.act') return void sent.push([m, a])
    const r = await mock.call(h as never, m as never, a as never)
    if (m !== 'factory.list' || h !== 'local') return r
    return {
      ...(r as Result<'factory.list'>),
      items: [own],
      projects: { [p1]: lineProject() },
      lessons: [],
    }
  }) as never
  const counts: FactoryCounts[] = []
  const m = await mount({ tickets: mockTickets(), call } as never, { onCounts: (n) => counts.push(n) })
  expect(await m.you()).toEqual(['DD-1'])
  expect(counts.at(-1)!.needs).toBe(1)
  const entries = all(m.v.el).filter((e) => !!e.props['data-you']),
    button = (e: ReactElement<any>) => all(e).find((x) => x.type === 'button' && /btn accent/.test(x.props.className))!
  const step = entries.find((e) => e.props['data-you'] === 'DD-1')!
  expect(html(step)).toContain('Is the design right?')
  expect(button(step).props.children).toBe('Answer')
  await act(async () => button(step).props.onClick())
  await m.settle()
  expect(html(m.drawer())).not.toContain('Accept the merge at')
  expect(sent).toEqual([])
  m.done()
})

test("the foreman's feed: one card open with its form, kept as another comes; the ticket card takes the form; the next once answered", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const p1 = asProjectId('p1'),
    sent: any[] = [],
    queued: string[] = []
  const ask = (key: string, ts: number) =>
    factoryItem(p1, key, 'build', ts, { asking: { to: 'human', question: `${key}?`, ts } })
  const others = ['DD-7', 'DD-8'].map((k) => factoryItem(p1, k, 'window', 1, { prompt: `${k} done` }))
  let items = [
    ask('DD-1', 5),
    ask('DD-2', 6),
    factoryItem(p1, 'DD-6', 'build', 1, { prompt: 'DD-6 goes on' }),
    factoryItem(p1, 'DD-9', 'queued', 1, {
      blocked: true,
      blockedBy: ['DD-6', 'DD-20', 'DD-21'],
      why: because('blockers', { keys: 'DD-6 (build), DD-20 (Backlog), DD-21 (Backlog)', off: 'DD-6, DD-20, DD-21' }),
    }),
    ...others,
  ]
  const row = (key: string, o: object) => ({ project: p1, key, run: 1, ts: 1, from: 'build', to: 'check', ...o })
  const call = (async (h: string, m: string, a: any) => {
    if (m === 'factory.act') return void sent.push(a)
    if (m === 'factory.enqueue') {
      queued.push(a.key)
      const why = because('notReady', { fact: 'criteria', text: 'none' })
      return { items: [factoryItem(p1, a.key, 'proposed', 1, a.key === 'DD-21' ? { why } : {})], skipped: [] }
    }
    const r = await mock.call(h as never, m as never, a as never)
    if (m !== 'factory.list') return r
    return {
      ...(r as Result<'factory.list'>),
      ...(h === 'local' ? { items } : { items: [] }),
      projects: h === 'local' ? { [p1]: lineProject() } : {},
      log: [
        row('DD-7', { from: 'merge', to: 'window', ts: Date.now() }),
        row('DD-8', { from: 'merge', to: 'window' }), // long ago
      ],
      events: [],
      lessons: [],
      decisions: [],
    }
  }) as never
  const m = await mount({ tickets: mockTickets(), call } as never, { fv: 'feed' })
  const again = async () => {
    await act(async () => void (await readFactory(call, 'local')))
    await m.settle()
  }
  const forms = () =>
    all(m.v.el)
      .filter((e) => e.type === LineQuestion)
      .map((e) => e.props.question)
  const card = (k: string) => m.find((e) => e.props['data-you'] === k)
  const feed = html(m.find((e) => 'data-feed' in e.props))
  expect(feed).toContain('Waiting for you · 2')
  // tickets that hold the queue and nobody put on the line: one press queues them (DD-6 is on it by now)
  const off = m.find((e) => e.props['data-off'] === 'DD-20 DD-21')
  await act(
    async () =>
      void (await all(off)
        .find((e) => e.type === 'button')!
        .props.onClick()),
  )
  expect(queued).toEqual(['DD-20', 'DD-21'])
  await m.settle()
  expect(html(m.v.el)).toContain('DD-21: ') // not ready: told, never silent
  // what goes on without the human, and what got done today alone
  expect(['DD-6 goes on', 'DD-7 done', 'DD-8 done'].filter((k) => feed.includes(k))).toEqual([
    'DD-6 goes on',
    'DD-7 done',
  ])
  expect(forms()).toEqual(['DD-1?'])
  // an older one comes first; the open card stays the one the human reads
  items = [ask('DD-0', 1), ...items]
  await again()
  expect(forms()).toEqual(['DD-1?'])
  // the ticket card has the one form of the screen
  await m.open('DD-2')
  expect(forms()).toEqual(['DD-2?'])
  expect(m.drawer()).toBeDefined()
  await act(async () =>
    all(card('DD-2'))
      .find((e) => e.props['aria-expanded'] === false)!
      .props.onClick(),
  )
  await m.settle()
  expect(m.drawer()).toBeUndefined()
  expect(forms()).toEqual(['DD-2?'])
  await act(async () =>
    all(card('DD-2'))
      .find((e) => e.type === LineQuestion)!
      .props.answer('yes'),
  )
  expect(sent).toEqual([{ project: p1, key: 'DD-2', wait: expect.any(String), act: { do: 'answer', text: 'yes' } }])
  items = items.filter((i) => i.key !== 'DD-2')
  await again()
  expect(forms()).toEqual(['DD-0?'])
  // the foreman's question: its answers alone, each with what it does; a press sends the act with the words shown
  const park = {
    why: because('reviewFailed', { ids: 'c1' }),
    session: asSessionId('s1'),
    workspace: asWorkspaceId('w1'),
  }
  items = [
    factoryItem(p1, 'DD-4', 'hold', 9, {
      ...park,
      advice: {
        id: 7,
        wait: needOf(factoryItem(p1, 'DD-4', 'hold', 9, park))!.id,
        state: 'ready',
        act: 'toPr',
        reason: 'The page is lost after a login.',
        quotes: [],
        say: {
          question: 'May the login lose the page?',
          label: 'Yes, accept it',
          other: { act: 'rework', label: 'No, keep it', note: 'Keep the page.' },
        },
      },
    }),
  ]
  await again()
  sent.length = 0
  expect(html(card('DD-4'))).toMatch(
    /<h3>May the login lose the page\?<.*Yes, accept it.*You accept the work over the review.*No, keep it.*Keep the page\./,
  )
  const { plain, send } = all(card('DD-4')).find((e) => e.type === QuestionForm)!.props
  await act(async () => send(plain.answers[1]))
  expect(sent).toMatchObject([{ key: 'DD-4', act: { do: 'rework', note: 'Keep the page.' } }])
  // protected files: hostd names them over the model's words, and a note of another builder's goes with its press
  const paths = { ...park, why: because('protected', { paths: '.github/ci.yml' }) }
  const advised = (at: typeof park | typeof paths, act: 'toPr' | 'swap') =>
    factoryItem(p1, 'DD-4', 'hold', 9, {
      ...at,
      advice: {
        id: 8,
        wait: needOf(factoryItem(p1, 'DD-4', 'hold', 9, at))!.id,
        state: 'ready',
        act,
        reason: 'The build is faster.',
        quotes: [],
        note: 'Use one query.',
        say: { question: 'Is the faster build ready?', label: 'Yes' },
      },
    })
  expect(foremanOf(advised(paths, 'toPr'))).toMatchObject({
    guard: expect.stringContaining('.github/ci.yml'),
    plain: { answers: [{ does: expect.stringContaining('protected files'), send: { do: 'toPr' } }] },
  })
  expect(foremanOf(advised(park, 'swap'))!.plain!.answers).toMatchObject([
    { words: 'Use one query.', send: { do: 'swap', note: 'Use one query.' } },
  ])
  // a verdict's key acts on the open card from the page, never from another control (the enqueue form)
  items = [factoryItem(p1, 'DD-5', 'proposed', 9)]
  await again()
  sent.length = 0
  const control = {
    tagName: 'BUTTON',
    closest: (q: string) => (q.includes('.factory') ? {} : null),
    matches: () => false,
  }
  await act(async () => {
    const e = Object.assign(new Event('keydown'), { key: 'd', code: 'KeyD' })
    dispatchEvent(Object.defineProperty(e, 'target', { value: control }))
  })
  expect(sent).toEqual([])
  await key('d', { repeat: true }) // held since the last card
  expect(sent).toEqual([])
  await key('d')
  expect(sent).toMatchObject([{ key: 'DD-5', act: { do: 'defer' } }])
  m.done()
})

test('the strip: an approval opens its chat, broken settings open their project', async () => {
  const mock = createMockClient()
  const p1 = asProjectId('p1')
  state.hosts = mock.hosts().map((h) =>
    h.name === 'local'
      ? {
          ...h,
          sessions: [{ id: 'c1', title: 'fix it', status: 'needs-approval', workspace: { projectId: p1 } }] as never,
        }
      : h,
  )
  const call = (async (h: string, m: string, a: unknown) => {
    const r = await mock.call(h as never, m as never, a as never)
    if (m !== 'factory.list' || h !== 'local') return r
    const l = r as Result<'factory.list'>
    return {
      ...l,
      items: [],
      projects: { [p1]: lineProject({ settingsError: 'line 2: dup key' }) },
      lessons: [],
      decisions: [],
    }
  }) as never
  const opened: string[] = []
  const m = await mount({ tickets: mockTickets(), call } as never, {
    openChat: (h, s) => void opened.push(`${h}/${s.id}`),
    openProject: (h, id) => void opened.push(`${h}/${id}`),
  })
  await m.you()
  const entries = all(m.v.el).filter((e) => e.props['data-you'])
  await m.press(
    t('work.openChat'),
    entries.find((e) => html(e).includes('approval'))!,
  )
  await m.press(
    t('factory.settingsOpen'),
    entries.find((e) => html(e).includes('settings'))!,
  )
  expect(opened).toEqual(['local/c1', 'local/p1'])
  m.done()
})

test('a note begun before its item moved is not sent on the new wait: refused once, the text stays', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await m.open('FP-1')
  const row = () => m.find((e) => e.props['data-gate'] === 'FP-1'),
    note = () => all(row()).find((e) => e.type === 'textarea' || e.props.className === 'input')!.props
  const go = async () => {
    const b = all(m.find((e) => e.props['data-verdicts'], row())).find((e) => label(e) === 'Put on the line')!
    await act(async () => b.props.onClick({ stopPropagation() {} }))
    await m.settle()
  }
  await act(async () => note().onChange({ target: { value: 'as it reads now' } }))
  await m.settle()
  const i = (await mock.call('local', 'factory.list', {})).items.find((x) => x.key === 'FP-1')!
  await mock.call('local', 'factory.act', {
    project: i.project,
    key: i.key,
    wait: waitIdOf(i, 'defer'),
    act: { do: 'defer' },
  })
  await go()
  expect(html(m.v.el)).toContain('FP-1 changed after you opened it')
  expect(note().value).toBe('as it reads now')
  await go()
  const its = (await mock.call('local', 'factory.list', {})).items
  expect(its.find((x) => x.key === 'FP-1')).toMatchObject({
    phase: 'queued',
    why: { args: { text: 'as it reads now' } },
  })
})
