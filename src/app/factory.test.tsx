import { expect, test } from 'bun:test'

import { act } from 'react'

import { decision, factoryItem, unsureClass } from '../client/lane-fixture.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { MOTION_MS, noteMotion } from '../client/motion.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { because, type FactoryDecision, type Result } from '../protocol.ts'
import { EnqueueForm } from './factory-enqueue.tsx'
import { all, html, key, mount } from './factory-harness.tsx'
import { InspectBody } from './factory-inspect.tsx'
import { Stages } from './factory-parts.tsx'
import type { FactoryCounts } from './factory.tsx'

// The station a ticket's chip stands at on the Floor; the header's cells (* lit).
const stationOf = (el: unknown, k: string) =>
  all(el as never).find(
    (e) =>
      e.props['data-station'] && all(e.props.children).some((x) => x.props['data-key'] === k && x.props['data-tok']),
  )?.props['data-station']
const cells = (el: unknown) =>
  all(el as never)
    .filter((e) => e.props['data-cell'] && !e.props['data-cell'].includes('/'))
    .map((e) => `${[e.props.children].flat().join('')}${/\blit\b/.test(e.props.className) ? '*' : ''}`)

test('the screen on the mock: the board cells, tickets at their stations; Drop a PR; halt all, resume; a ticket put on the line from its key', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const m = await mount(client, {
    extra: () =>
      EnqueueForm({ client, pre: { host: 'local', project: 'p1', key: 'ENG-142' }, lists: {}, setUp() {}, done() {} }),
  })
  expect(['ENG-160', 'ENG-161', 'ENG-162', 'ENG-169', 'FP-1'].map(m.stateOf)).toEqual([
    'pr',
    'waiting-human',
    'queued',
    'reviewing',
    'proposed',
  ])
  expect(['ENG-160', 'ENG-162', 'ENG-169', 'FP-1'].map((k) => stationOf(m.v.el, k))).toEqual([
    'MERGE',
    'QUEUE',
    'INSPECT',
    'GATE',
  ])
  // the cells in their order, a zero dim; the release's run in its box, the failed one in the red tray
  expect(cells(m.v.el)).toEqual(['LINE RUN', 'WORK 4/–*', expect.stringMatching(/^YOU \d+\*$/), 'WAIT 1*', 'FAIL 1*'])
  expect(all(m.find((e) => e.props['data-release'] === 'p1')).some((e) => e.props['data-key'] === 'ENG-158')).toBe(true)
  expect(all(m.find((e) => e.props['data-tray'])).some((e) => e.props['data-key'] === 'ENG-159')).toBe(true)
  expect(html(m.card('ENG-162'))).toContain('#1 in queue')

  await m.menu('ENG-160', 'Drop') // a pr item: its PR taken over outside the line
  expect(m.stateOf('ENG-160')).toBeUndefined() // dropped: off the line

  await m.lineMenu('Halt all')
  expect(cells(m.v.el)[0]).toBe('LINE STOP*')
  expect(m.find((e) => e.props['data-station'] === 'QUEUE')!.props.className).toContain('halt')
  expect(html(m.card('ENG-162'))).toContain('STOP')
  expect((await m.lineMenu()).at(-1)!.sub![0]).toMatchObject({
    label: 'Resume',
    hint: expect.stringMatching(/^you · \d\d:\d\d$/),
  })
  await m.lineMenu('Resume all')
  expect(cells(m.v.el)[0]).toBe('LINE RUN')
  expect(m.find((e) => e.props['data-station'] === 'QUEUE')!.props.className).not.toContain('halt')

  // pre: the card read ENG-142 by its host: its facts, the brief the builder gets, the line; Put on the line sends the key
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
  expect(html(form())).toContain('from the tracker · read again at every run start')
  // the prompt in its order: the factory's block, labeled so, then the ticket's text
  expect(
    all(form())
      .filter((e) => e.props['data-block'])
      .map((e) => e.props['data-block']),
  ).toEqual(['instruction', 'brief'])
  expect(html(form())).toContain(
    `<span class="fac-own">the factory&#x27;s · the line&#x27;s instruction</span><pre>duckdock factory: do the task below`,
  )
  expect(all(form()).filter((e) => e.type === 'pre')[1]!.props.children).toContain('Users who sign in from a deep link')
  expect(html(form())).toContain('protected .github/**, .duckdock/** → your accept') // the line's globs
  expect(all(form()).find((e) => e.type === 'a')!.props.href).toBe('https://linear.app/acme/issue/eng-142')
  expect(html(form())).toContain('the gate decides: you')
  expect(html(form())).toContain('from [factory], not the ticket')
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
  // a closed ticket with no Kind line: both red, what to fix named, the button off; another key: no card till it is read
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
  expect(html(form())).toContain('the ticket is Done: only an open ticket goes on the line')
  expect(html(form())).not.toContain('Fix in the ticket')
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
  expect(html(form())).toContain(
    `data-wait="true"><b>⧗</b><span>Blockers closed</span><span class="dim">waits for ENG-142: it goes on the line and starts once they close`,
  ) // waited for, not a red fact to fix
  expect(html(form())).not.toContain('Fix in the ticket')
  expect(put().props.disabled).toBe(false) // taken in: it waits for them, queued
  // its host gone: the form keeps the project picked and enqueues nothing, never another project in its place
  state.hosts = state.hosts.map((h) => (h.name === 'local' ? { ...h, connected: false } : h))
  await act(async () => m.v.redraw())
  await m.settle()
  expect(all(form()).find((e) => e.type === 'select')!.props.value).toBe('local/p1')
  expect([on?.state, on?.prompt.includes('deep link')]).toEqual(['queued', true])
  m.done()
})

test('the YOU strip: one entry each thing owed, one button; its card opens with the form on top; answered, it is gone everywhere', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const counts: FactoryCounts[] = []
  const opened: string[] = []
  const m = await mount(client, { onCounts: (n) => counts.push(n), openTicket: (k) => opened.push(k) })
  const yous = await m.you()
  expect(yous).toEqual(
    expect.arrayContaining([
      'ENG-160',
      'ENG-161',
      'ENG-158',
      'ENG-163',
      'FP-1',
      'ENG-164',
      'ENG-166',
      'ENG-167',
      'ENG-168',
      'L3',
    ]),
  )
  expect(counts.at(-1)).toEqual({ needs: yous.length, gate: 3, first: { host: 'local', id: 'p1' } })
  // each entry: its key, YOU and the action, a line of question, one button
  const entry = (k: string) => html(m.find((e) => e.props['data-you'] === k)!)
  expect(entry('FP-1')).toMatch(
    /<span class="an YOU">YOU<\/span><span>put on line\?<\/span>.*Put on the line<\/button>/,
  )
  expect(entry('ENG-161')).toContain('defect: no commits on the branch')
  expect(entry('ENG-161')).toContain('>Answer</button>')
  // the card: key · project · kind, the title, PHASE COND DETAIL, the answer form on top, its acts, its history
  await m.open('ENG-161')
  const card = () => html(m.drawer())
  expect(card()).toContain('ENG-161 · demo · code')
  expect(card()).toMatch(
    /<span class="an ph INSPECT">INSPECT<\/span><span class="an YOU">YOU<\/span><span class="dt">resolve<\/span>/,
  )
  expect(card()).toContain('data-need="ENG-161"')
  expect(card()).toContain('verdict 4/5')
  expect(card()).toContain('<ol class="story"')
  await m.press('Queue again', m.drawer())
  expect(m.stateOf('ENG-161')).toBe('queued')
  expect(await m.you()).not.toContain('ENG-161')
  expect(counts.at(-1)!.needs).toBe(yous.length - 1)
  // a running one's acts: on its card and in its menu; Open ticket the ticket page
  expect(await m.acts('ENG-169')).toEqual(['Stop', 'Class: light', 'Class: standard', 'Class: deep', 'Open ticket'])
  expect(await m.menu('ENG-169')).toEqual([
    'Stop',
    'Class: light',
    'Class: standard',
    'Class: deep',
    'Open ticket',
    'Open card',
  ])
  await m.acts('ENG-169', 'Open ticket')
  expect(opened).toEqual(['ENG-169'])
  m.done()
})

test('the views: Floor and Board by their tabs and F; the board a column a phase group, a row a project in All, a cell four and +N; the switcher filters all', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  expect(m.find((e) => e.props['data-floor'])).toBeDefined()
  await m.press('Board')
  expect(m.find((e) => e.props['data-board'])).toBeDefined()
  const heads = all(m.v.el)
    .filter((e) => e.props.className === 'bh')
    .map((e) => e.props['data-col'])
  expect(heads).toEqual(['BACKLOG', 'GATE', 'QUEUE', 'WORK', 'REVIEW', 'MERGE', 'HELD', 'END'])
  const lanes = () =>
    all(m.v.el)
      .filter((e) => e.props.className === 'lane-h')
      .map((e) => e.props['data-lane'])
  expect(lanes()).toEqual(['p1', 'p2'])
  const cell = (c: string) => m.find((e) => e.props['data-cell'] === `local/p1/${c}`)!
  const keys = (c: string) =>
    all(cell(c))
      .filter((e) => e.props['data-tok'])
      .map((e) => e.props['data-key'])
  expect(keys('WORK')).toHaveLength(4)
  expect(html(cell('WORK'))).toContain('+1</button>')
  expect(keys('END')).toContain('ENG-159')
  // a row folds by its head
  await act(async () => m.find((e) => e.props['data-lane'] === 'p1')!.props.onClick())
  await m.settle()
  expect(m.find((e) => e.props['data-cell'] === 'local/p1/WORK')).toBeUndefined()
  // one project: its row alone, no heads; the cells and the strip filtered to it
  await act(async () => m.find((e) => e.props['data-project'] === 'p2')!.props.onClick())
  await m.settle()
  expect(lanes()).toEqual([])
  expect(await m.you()).toEqual([])
  expect(cells(m.v.el)[2]).toBe('YOU 0')
  await act(async () => m.find((e) => e.props['data-project'] === '')!.props.onClick())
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
  expect(unset.stateOf('ENG-160')).toBe('pr')
  unset.done()

  const call = async (h: string, k: string, p: unknown) => {
    const r = await mock.call(h as never, k as never, p as never)
    return k === 'factory.list' ? { ...(r as object), items: [], configured: {}, halted: {}, paused: [] } : r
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
// page; the picked project its row alone; Needs you counts it once.
test('a broken settings file: its row under the bar opens the project settings; a project filter keeps its own row', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const opened: string[] = [],
    counts: FactoryCounts[] = []
  const call = async (h: string, k: string, p: unknown) => {
    const r = await mock.call(h as never, k as never, p as never)
    return k === 'factory.list' && h === 'local' ? { ...(r as object), settingsError: { p1: 'line 2: dup key' } } : r
  }
  const plain = await mount({ tickets: mockTickets(), call: mock.call } as never, {
    onCounts: (n) => counts.push(n),
  })
  const needs = counts.at(-1)!.needs
  plain.done()
  const m = await mount({ tickets: mockTickets(), call } as never, {
    openProject: (h, id) => void opened.push(`${h}/${id}`),
    onCounts: (n) => counts.push(n),
  })
  const rows = () => all(m.v.el).filter((e) => e.props['data-broken'])
  expect(rows().map((e) => e.props['data-broken'])).toEqual(['p1'])
  expect(html(rows()[0])).toContain(t('factory.settingsBroken', { error: 'line 2: dup key' }))
  expect(counts.at(-1)!.needs).toBe(needs + 1)
  await m.press(t('factory.settingsOpen'), rows()[0])
  expect(opened).toEqual(['local/p1'])
  await act(async () => m.find((e) => e.props['data-project'] === 'p2')!.props.onClick())
  await m.settle()
  expect(rows()).toEqual([])
  await act(async () => m.find((e) => e.props['data-project'] === 'p1')!.props.onClick())
  await m.settle()
  expect(rows()).toHaveLength(1)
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
  expect(html(m.find((e) => e.props['data-you'] === 'ENG-158')!)).toContain('Sign off release a81f3c9e5d2b')
  // the card's form: the merge's accept, its wait in words
  await m.open('ENG-160')
  expect(html(m.drawer())).toContain('Accept the merge at 7c41d0e2a9b8: M6: your accept on 7c41d0e2a9b8')
  await m.you('ENG-160')
  expect(await m.you()).not.toContain('ENG-160')
  await m.menu('ENG-159', 'Settle')
  expect(await m.menu('ENG-159')).not.toContain('Settle')
  const box = () => html(m.find((e) => e.props['data-release'] === 'p1')!)
  expect(box()).toContain('v0.4.13')
  expect(box()).toContain('sign off v0.4.13')
  await m.you('ENG-158')
  expect(await m.you()).not.toContain('ENG-158')
  expect(box()).toContain('v0.4.13 ready')
  expect(sent.filter(([k]) => k !== 'factory.ready' && k !== 'factory.reviews')).toEqual([
    ['factory.accept', { project: 'p1', key: 'ENG-160', verdict: 'accept' }],
    ['factory.settle', { project: 'p1', key: 'ENG-159' }],
    ['factory.release_signoff', { project: 'p1', sha: 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19' }],
  ])
  m.done()
})

test("a card's details: read only once opened (its facts, limits, prompt)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await m.open('ENG-160')
  expect(m.find((e) => e.type === InspectBody)).toBeUndefined()
  await act(async () =>
    all(m.drawer())
      .find((e) => e.type === 'details')!
      .props.onToggle({ currentTarget: { open: true } }),
  )
  await m.settle()
  expect(m.find((e) => e.type === InspectBody)!.props.i.key).toBe('ENG-160')
  expect(html(m.drawer())).toContain('<pre>ENG-160: fix it</pre>')
  m.done()
})

test("item: the card of the ticket asked for opens once the line is read (the board's Open in factory)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, { item: 'local/p1/ENG-162' })
  expect(html(m.drawer())).toContain('ENG-162')
  m.done()
})

test("a card's limits, and Log and Diff with a workspace (M17)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await m.open('ENG-160')
  expect(html(m.drawer())).toContain('cost $1.84 of $')
  expect(html(m.drawer())).not.toContain('role="tab"') // no workspace: the Log alone
  await m.open('ENG-161')
  expect(html(m.drawer())).toMatch(/turns 12 of \d+ · without edits 0 of 3/)
  expect(html(m.drawer())).not.toContain('role="tab"') // its workspace not listed (gone): no Diff
  m.done()
  // listed, its folder there: Log and Diff
  const h = state.hosts.find((x) => x.name === 'local')!
  h.workspaces = [...h.workspaces, { ...h.workspaces[0]!, id: asWorkspaceId('w-eng-161') }]
  const n = await mount({ tickets: mockTickets(), call: mock.call } as never)
  await n.open('ENG-161')
  expect(html(n.drawer())).toContain('role="tab"')
  expect(html(n.drawer())).toContain('<ol class="story"')
  await n.press('Diff', n.drawer())
  expect(html(n.drawer())).not.toContain('<ol class="story"')
  n.done()
})

test('Watch and Decide pickers write factory.<k>.model to the local settings', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await mock.call('local', 'settings.setHost', { patch: { typesafe: { model: 'jev-9' } } })
  const calls: [string, any][] = []
  const call = (h: string, m: string, p: any) => (
    h === 'local' && m === 'settings.setLocal' && calls.push([m, p]),
    (mock.call as (h: string, m: string, p: unknown) => Promise<unknown>)(h, m, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const picker = async (k: 'Watch' | 'Decide') =>
    (await m.lineMenu()).find((x) => x?.label === 'demo · local')!.sub!.find((x) => x?.label === k)!.sub!
  const set = async (k: 'Watch' | 'Decide') => (await picker(k)).find((x) => x?.checked)!.label
  expect((await picker('Watch')).map((x) => x!.label)).toEqual([
    'Off',
    'TypeSafe (jev-9)',
    ...['opus', 'sonnet', 'haiku'].map((x) => `claude ${x}`),
  ])
  await m.lineMenu('demo · local › Decide › TypeSafe (jev-9)')
  expect(await set('Decide')).toBe('TypeSafe (jev-9)')
  await m.lineMenu('demo · local › Watch › claude haiku')
  await m.lineMenu('demo · local › Decide › Off')
  expect(calls).toEqual([
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: { agent: 'typesafe' } } } } }],
    [
      'settings.setLocal',
      { project: 'p1', patch: { factory: { watch: { model: { agent: 'claude', model: 'haiku' } } } } },
    ],
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: false } } } }],
  ])
  expect([await set('Watch'), await set('Decide')]).toEqual(['claude haiku', 'Off'])
  m.done()
})

test("a ticket's class: its menu sets another (factory.class)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  expect(await m.menu('ENG-162')).toEqual(expect.arrayContaining(['Class: light', 'Class: deep']))
  await m.menu('ENG-162', 'Class: deep')
  expect(await m.menu('ENG-162')).not.toContain('Class: deep')
  m.done()
})

test('the vocabulary: ? opens every code and what it means', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  ;(await key('?'), await m.settle())
  const codes = all(m.v.el)
    .filter((e) => e.props['data-code'])
    .map((e) => e.props['data-code'])
  expect(codes).toEqual([
    ...['BACKLOG', 'GATE', 'QUEUE', 'BUILD', 'CHECK', 'INSPECT', 'REVIEW', 'MERGE', 'HELD', 'RELEASE', 'KEPT', 'DONE'],
    ...['FAILED', 'FAIL', 'YOU', 'STOP', 'WAIT'],
  ])
  expect(html(m.v.el)).toContain(t('factory.vocab.YOU'))
  m.done()
})

test('⚙ the numbers: read while open, a row a project, the router and hosts factory-wide, settings; Esc and M close', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const calls: string[] = [],
    set: string[] = []
  const call = (h: string, method: string, p: never) => (calls.push(method), mock.call(h, method as never, p))
  const m = await mount({ tickets: mockTickets(), call } as never, { setUp: (h, p) => set.push(`${h}/${p}`) })
  const panel = () => m.find((e) => e.props['data-metrics'])
  expect(calls).not.toContain('factory.metrics') // read only while open
  await act(async () => m.find((e) => e.props['data-met-open'])!.props.onClick())
  await m.settle()
  expect(calls).toEqual(expect.arrayContaining(['factory.metrics', 'factory.route', 'host.system']))
  const secs = all(panel())
    .filter((e) => e.props['data-sec'])
    .map((e) => e.props['data-sec'])
  expect(secs).toEqual(['out', 'usd', 'q', 'auto', 'rt', 'host'])
  const text = html(panel())
  expect(text).toContain(t('factory.met.out'))
  expect(text).toMatch(/kept<\/span><b>\d+\/\d+<\/b>/) // k/n, never a bare percent
  expect(text).not.toContain('class="mr tot"') // one project shown: no all row
  expect(text).not.toContain('gpu') // the mock's host has none
  expect(text).not.toContain('var(--accent)')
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

test('the motion: a change moves, not a first read; a YOU just raised lifts its chip; a ticket dropped outside says so', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const r = await mock.call('local', 'factory.list', {})
  const was = { ...r, items: r.items.map((i) => (i.key === 'ENG-166' ? { ...i, asking: null } : i)) }
  let m = await mount(client)
  try {
    expect(m.card('ENG-166')!.props.className).not.toContain('lift')
    m.done()
    noteMotion('local', was, r)
    m = await mount(client)
    expect(m.card('ENG-166')!.props.className).toContain('lift')
  } finally {
    m.done()
    noteMotion('local', was, r, Date.now() - MOTION_MS)
  }
  // a queued ticket the line dropped by itself between two reads: its toast
  let n = 0
  const call = (h: string, k: string, p: any) =>
    (mock.call as any)(h, k, p).then((x: any) =>
      k === 'factory.list' && h === 'local' && n++ > 0
        ? {
            ...x,
            items: x.items.map((i: any) =>
              i.key === 'ENG-162' ? { ...i, state: 'dropped', why: because('outside', { how: 'done' }) } : i,
            ),
          }
        : x,
    )
  const t2 = await mount({ tickets: mockTickets(), call } as never)
  await t2.lineMenu('Halt all') // any act reads the list again
  expect(html(t2.find((e) => e.props.role === 'status')!)).toContain('ENG-162 done in the tracker: off the line')
  t2.done()
})

test("the strip's tail: the product deciding, the human's answer, settled with its verdict and who", () => {
  const d = (o: Partial<FactoryDecision>): FactoryDecision => ({
    id: 1,
    project: asProjectId('p1'),
    key: 'FP-9',
    run: 1,
    subject: 'gate',
    matter: 'm',
    verdict: 'go',
    reason: null,
    text: null,
    by: 'product:pm',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    ...o,
  })
  const tail = (o: Partial<FactoryDecision>) =>
    /data-tail="true">([^<]*)</.exec(
      html(
        <Stages
          s={{ fast: [], product: d(o) }}
          config={undefined}
          tail
        />,
      ),
    )![1]
  expect(tail({ outcome: 'asked', verdict: null })).toBe('→ product…')
  expect(tail({ outcome: 'confirmed' })).toBe(`→ you «${t('factory.outcome.confirmed')}»`)
  expect(tail({})).toMatch(/^settled · go · /)
})

test('the board: a queued card drags to a new place (factory.rank before), a backlog ticket into its tracker’s queue (factory.enqueue)', async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts().map((h) => ({
    ...h,
    projects: h.projects.map((p) => (p.id === 'p1' ? { ...p, origin: 'o', approvedOrigin: 'o' } : p)),
  }))
  state.tickets.set('o', {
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
  } as never)
  const sent: [string, unknown][] = []
  const call = (h: string, k: string, p: any) => (
    (k === 'factory.rank' || k === 'factory.enqueue') && sent.push([k, p]),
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
      ['factory.rank', { project: 'p1', key: 'ENG-162', before: 'ENG-142' }],
      ['factory.enqueue', { project: 'p1', key: 'ENG-200', before: null }],
    ])
  } finally {
    m.done()
    state.hosts = was
    state.tickets.delete('o')
  }
})

test('the YOU strip capped: its first three (a failure first, then the oldest), then +N more expanding it in place and back', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  const shown = () =>
    all(m.v.el)
      .filter((e) => e.props['data-you'])
      .map((e) => e.props['data-you'])
  const more = () => m.find((e) => e.props['data-you-more'])!
  expect(shown()).toHaveLength(3)
  expect(shown()[0]).toBe('ENG-161') // waiting on a failed review
  const n = (await m.you()).length // opened
  expect(shown()).toHaveLength(n)
  expect(more().props['aria-expanded']).toBe(true)
  expect(html(more())).toContain('fewer')
  await act(async () => more().props.onClick())
  await m.settle()
  expect(shown()).toHaveLength(3)
  expect(html(more())).toContain(`+${n - 3} more ›`)
  expect(html(more())).toContain(`+${n - 1} more ›`) // a phone's: one entry, the rest under it
  m.done()
})

test('review fixes: a not-ready proposal offers no go; a To PR under way waits for GitHub, its card without acts; a pending decision on a running ticket is confirmed from its card', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, any][] = []
  const call = (h: string, k: string, p: any) => (
    k === 'factory.confirm' && sent.push([k, p]),
    (mock.call as any)(h, k, p).then((r: any) => {
      if (k !== 'factory.list' || h !== 'local') return r
      const fp2 = r.decisions.find((d: any) => d.key === 'FP-2')
      const run = r.items.find((i: any) => i.key === 'ENG-169').run
      return {
        ...r,
        items: r.items.map((i: any) =>
          i.key === 'FP-1'
            ? { ...i, notReady: true, why: because('notReady', { fact: 'criteria', text: 'add them' }) }
            : i.key === 'ENG-161'
              ? { ...i, busy: 'pr' }
              : i,
        ),
        decisions: [...r.decisions, { ...fp2, id: 99, key: 'ENG-169', run, subject: 'pass' }],
      }
    })
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const yous = await m.you()
  expect(yous).not.toContain('FP-1')
  expect(html(m.card('FP-1'))).toContain('WAIT author')
  expect(yous).not.toContain('ENG-161')
  expect(html(m.card('ENG-161'))).toContain('WAIT GitHub')
  await m.open('ENG-161')
  const labels = all(m.drawer())
    .filter((e) => e.type === 'button')
    .map((e) => [e.props.children].flat().join(''))
  expect(labels).not.toEqual(expect.arrayContaining(['Queue again']))
  expect(labels.some((l) => l === 'To PR' || l === 'Drop')).toBe(false)
  expect(html(m.drawer())).toContain(t('page.need.busy'))
  // ENG-169 is reviewing: its decision's Confirm on its card
  expect(yous).toContain('ENG-169')
  await m.open('ENG-169')
  const dec = m.find((e) => e.props['data-decision'] === 99)!
  await m.press('Confirm', dec)
  expect(sent).toEqual([['factory.confirm', { project: 'p1', decision: 99, ok: true }]])
  m.done()
})

test("DD-165: a proposal decide was unsure of is the human's go, counted for the sidebar; one the product decides is not", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const p1 = asProjectId('p1')
  const call = (async (h: string, m: string, a: unknown) => {
    const r = await mock.call(h as never, m as never, a as never)
    if (m !== 'factory.list' || h !== 'local') return r
    const l = r as Result<'factory.list'>
    return {
      ...l,
      items: [factoryItem(p1, 'DD-1', 'proposed', 0), factoryItem(p1, 'DD-2', 'proposed', 0)],
      admission: {},
      lessons: [],
      decisions: [
        unsureClass(),
        unsureClass({ id: 2, key: 'DD-2' }),
        decision({ id: 3, key: 'DD-2', outcome: 'asked' }),
      ],
    }
  }) as never
  const counts: FactoryCounts[] = []
  const m = await mount({ tickets: mockTickets(), call } as never, { onCounts: (n) => counts.push(n) })
  expect(await m.you()).toEqual(['DD-1'])
  expect(counts.at(-1)).toMatchObject({ needs: 1, gate: 2 })
  m.done()
})

// The YOU cell and the count the page sends are needsYou's (lane.ts), as the badge's and the TUI's: a lost admission
// and a chat awaiting an approval count beside the waiting item, whatever rows the strip shows.
test("the page's YOU cell and its count: needsYou's number", async () => {
  const mock = createMockClient()
  const p1 = asProjectId('p1')
  state.hosts = mock
    .hosts()
    .map((h) =>
      h.name === 'local'
        ? { ...h, sessions: [{ id: 'c1', status: 'needs-approval', workspace: { projectId: p1 } }] as never }
        : h,
    )
  const call = (async (h: string, m: string, a: unknown) => {
    const r = await mock.call(h as never, m as never, a as never)
    if (m !== 'factory.list' || h !== 'local') return r
    const l = r as Result<'factory.list'>
    return {
      ...l,
      items: [factoryItem(p1, 'DD-1', 'waiting-human', 0)],
      admission: { [p1]: { lost: true } } as never,
      lessons: [],
      decisions: [],
    }
  }) as never
  const counts: FactoryCounts[] = []
  const m = await mount({ tickets: mockTickets(), call } as never, { onCounts: (n) => counts.push(n) })
  await m.you()
  expect(counts.at(-1)).toMatchObject({ needs: 3 })
  expect(cells(m.v.el)[2]).toMatch(/^YOU 3\b/)
  m.done()
})
