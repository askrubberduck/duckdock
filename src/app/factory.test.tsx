import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { factoryItem, tk } from '../client/lane-fixture.ts'
import { factsOf, MERGE_FACTS } from '../client/lane.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { MOTION_MS, noteMotion } from '../client/motion.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { OFF_LINE, type FactoryDecision } from '../protocol.ts'
import { Facts } from './factory-board.tsx'
import { EnqueueForm } from './factory-enqueue.tsx'
import { all, html, key, mount } from './factory-harness.tsx'
import { Inspect, ReleaseInspect } from './factory-inspect.tsx'
import { Legend, Stages, Typed, typeFrames, WaysIn } from './factory-parts.tsx'
import type { FactoryCounts } from './factory.tsx'
import { Menu } from './ui/menu.tsx'

test('the line on the mock: rows by state; Drop a PR; halt all, resume each; a ticket put on the line from its key', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const m = await mount(client, {
    extra: () =>
      EnqueueForm({ client, pre: { host: 'local', project: 'p1', key: 'ENG-142' }, lists: {}, setUp() {}, done() {} }),
  })
  expect(['ENG-160', 'ENG-161', 'ENG-162', 'ENG-158'].map(m.stateOf)).toEqual([
    'pr',
    'waiting-human',
    'queued',
    'merged',
  ])
  expect(m.card('ENG-158')!.props['data-lane']).toBe('held')
  expect(html(m.card('ENG-158'))).toContain('data-pips="') // line 2: its stage pips
  expect(html(m.v.el)).toContain('https://github.com/me/demo/pull/48')
  expect(html(m.v.el)).toContain('7d: held 1/2 [9–91%] · $2.10/kept · 1 in window') // a sample of two: as wide as it is
  expect(m.stateOf('ENG-157')).toBe('kept')

  await m.menu('ENG-160', 'Drop') // a pr item: its PR taken over outside the line
  expect(m.stateOf('ENG-160')).toBeUndefined() // dropped: off the queue, in the log
  expect(m.log().replace(/<[^>]+>/g, '')).toContain('draft PR → dropped') // the log's words (factory-log.ts logLine)

  // the host board: its wip slots by project
  expect(html(m.find((e) => e.props['data-host'] === 'local'))).toMatch(/data-slots="true">host <b>\d+\/–<\/b>/)
  await m.lineMenu('Halt all')
  // Andon: its rows grey, the host's light stopped; what needs you stays answerable
  expect(m.card('ENG-162')!.props.className).toContain('andon')
  expect(m.find((e) => e.props['data-host'] === 'local')!.props['data-s']).toBe('stop')
  // the whole line stopped: the sign says who and when and what the halt holds, the pill red, the board in a red frame
  expect(html(m.find((e) => e.props['data-sign']))).toMatch(/line stopped · you · \d\d:\d\d<small>no new starts/)
  const pill = () => /class="(andon[^"]*)" data-andon="true">([^<]*)</.exec(html(m.v.el))!.slice(1)
  expect(pill()).toEqual(['andon stop', expect.stringMatching(/^line stopped · you · \d\d:\d\d$/)])
  expect(m.find((e) => e.props.className?.startsWith?.('fac-board'))!.props.className).toBe('fac-board stop')
  // each project's submenu: Resume, who halted it and when
  expect((await m.lineMenu()).at(-1)!.sub![0]).toMatchObject({
    label: 'Resume',
    hint: expect.stringMatching(/^you · \d\d:\d\d$/),
  })
  expect(await m.inspAct('ENG-161')).toContain('Answer') // in its inspector
  await m.lineMenu('Resume all')
  expect(m.card('ENG-162')!.props.className).not.toContain('andon')
  expect(pill()).toEqual(['andon', 'line running'])
  expect(m.find((e) => e.props.className?.startsWith?.('fac-board'))!.props.className).toBe('fac-board')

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

test('the queue: one row per ticket, needs you first, then running, queued, blocked, held, done; Answer opens its entry in place, answered it is gone everywhere', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const counts: FactoryCounts[] = []
  const opened: string[] = []
  const m = await mount(client, { onCounts: (n) => counts.push(n), openTicket: (k) => opened.push(k) })
  const rows = () =>
    all(m.v.el)
      .filter((e) => e.props['data-lane'])
      .map((e) => `${e.props['data-key']}:${e.props['data-lane']}`)
  expect(rows()).toEqual([
    'ENG-161:needs',
    'ENG-163:needs',
    'FP-1:queued', // the gate's proposals under the rows that proposed them, across lanes (nestOf across, the TUI's)
    'FP-2:queued',
    'ENG-164:needs',
    'ENG-166:needs',
    'FP-3:queued',
    'ENG-167:needs',
    'ENG-168:needs',
    'ENG-169:running',
    'ENG-162:queued',
    'ENG-165:blocked',
    'ENG-158:held', // the release candidate's run: under its card, at the top of held
    'ENG-160:held',
  ])
  // done: on the shelf in the right column, the newest first; the ways in over it, the legend under it
  expect(
    all(m.find((e) => e.props['data-shelf'] !== undefined))
      .filter((e) => e.props['data-key'])
      .map((e) => `${e.props['data-key']}:${e.props['data-state']}`),
  ).toEqual(['ENG-157:kept', 'ENG-159:escaped'])
  expect(html(m.find((e) => e.type === WaysIn)!)).toMatch(
    /Ways in.*<b>\d+<\/b>agent.*<b>\d+<\/b>chat.*<b>\d+<\/b>tracker.*<b>\d+<\/b>you queued.*\d+ at the gate/,
  )
  expect(m.find((e) => e.props['data-legend-box'] !== undefined)).toBeDefined()
  expect(html(m.card('ENG-169'))).toContain('↳ ENG-150 Webhooks you can trust') // its epic, key and title
  // the acts: in its inspector (a click on the card), the ticket and its chat after them; all of them in its menu
  expect(await m.inspAct('ENG-169')).toEqual(['Stop', 'Class: light', 'Class: standard', 'Class: deep', 'Open ticket'])
  expect(await m.menu('ENG-169')).toEqual([
    'Stop',
    'Class: light',
    'Class: standard',
    'Class: deep',
    'Inspect',
    'Open ticket',
  ])
  // Open ticket: the ticket page; a proposal's, the gate
  await m.inspAct('ENG-169', 'Open ticket')
  expect(opened).toEqual(['ENG-169'])
  // Answer, from its inspector: ENG-161's Needs you entry under its row, the inspector closed; Queue again there
  // clears it here and in Needs you
  const before = counts.at(-1)!.needs
  await m.inspAct('ENG-161', 'Answer')
  expect(m.find((e) => e.type === Inspect)).toBeUndefined()
  expect(m.find((e) => e.props['data-answer'] === 'ENG-161')).toBeDefined()
  await m.press(
    'Queue again',
    m.find((e) => e.props['data-answer'] === 'ENG-161'),
  )
  await act(async () => void (await Bun.sleep(3100))) // the screen's next poll
  await m.settle()
  expect(m.card('ENG-161')!.props['data-lane']).toBe('queued')
  expect(m.find((e) => e.props['data-answer'] === 'ENG-161')).toBeUndefined()
  expect(counts.at(-1)!.needs).toBe(before - 1)
  m.done()
}, 10_000)

test('Put a ticket on the line: the form under the bar, open by itself with pre, toggled by the button and G; N goes to Needs you', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const counts: FactoryCounts[] = []
  const m = await mount(client, { onCounts: (n) => counts.push(n) })
  const form = () => m.find((e) => e.type === EnqueueForm)
  expect(form()).toBeUndefined()
  await m.lineMenu('Put on the gate…')
  expect(form()).toBeDefined()
  ;(await key('g'), await m.settle())
  expect(form()).toBeUndefined()
  expect(counts.at(-1)).toEqual({ needs: 10, gate: 3, first: { host: 'local', id: 'p1' } }) // the sidebar's rows
  ;(await key('n'), await m.settle())
  expect(m.find((e) => e.props.role === 'listbox')).toBeDefined()
  m.done()
  const pre = await mount(client, { pre: { host: 'local', project: 'p1', key: 'ENG-142' } })
  expect(pre.find((e) => e.type === EnqueueForm)!.props.pre.key).toBe('ENG-142')
  pre.done()
})

test('set up or not: a set-up line with nothing on it shows, a bare project offers its setup, none set up lists them all', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const setUps: string[] = []
  const lists = {
    local: await mock.call('local', 'factory.list', {}),
    'server-1': await mock.call('server-1', 'factory.list', {}),
  }
  const setUp = (h: string, p: string) => void setUps.push(`${h}/${p}`)
  const extra = () => EnqueueForm({ client, pre: { host: 'local', project: 'p4', key: '' }, lists, setUp, done() {} })
  const m = await mount(client, { setUp, extra })
  // server-1's app: set up, nothing on it; its summary under the line
  expect(html(m.v.el)).toContain('Line is empty. Put a ticket on it above.')
  expect(html(m.v.el)).toContain('wip 2 · 30 turns · $10 · codex')
  // legacy: not set up, marked in the form; Set up the line in place of Enqueue
  const form = m.v.extra
  const opts = all(form)
    .filter((e) => e.type === 'option')
    .map((e) => [e.props.children].flat().join(''))
  expect(opts.find((o) => o.startsWith('legacy'))).toContain('(not set up)')
  expect(opts.find((o) => o.startsWith('demo · local'))).not.toContain('(not set up)')
  const btn = all(form).find((e) => e.type === 'button' && e.props.children === 'Set up the line')!
  btn.props.onClick()
  expect(setUps).toEqual(['local/p4'])
  expect(all(form).some((e) => e.props.type === 'submit')).toBe(false)

  // nothing set up: the screen says so and lists the git projects to set up
  m.done()
  for (const [h, p] of [
    ['local', asProjectId('p1')],
    ['server-1', asProjectId('p2')],
  ] as const)
    await mock.call(h, 'settings.setLocal', { project: p, patch: { factory: null } })
  const none = await mount(client, { setUp, extra })
  expect(html(none.v.el)).toContain('No project runs a factory yet.')
  const ups = all(none.v.el).filter((e) => e.type === 'button' && e.props.children === 'Set up')
  expect(ups.length).toBe(4) // demo, legacy on local; app, demo on server-1 (notes is no git repo)
  ups[2]!.props.onClick()
  expect(setUps.at(-1)).toBe('server-1/p2')
  // the items already on the line stay on the conveyor, with their acts
  expect(none.stateOf('ENG-160')).toBe('pr')
  none.done()
})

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
  const settle = () =>
    act(async () => {
      await Bun.sleep(80)
      await s.renderOnce()
    })
  await settle()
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
  await settle()
  expect(sent).toEqual([
    { project: 'p1', key: 'ENG-142' },
    { project: 'p1', key: 'ENG-151' },
  ]) // the key alone: no prompt, no blockedBy
  const items = (await mock.call('local', 'factory.list', { project: asProjectId('p1') })).items
  expect([
    items.find((i) => i.key === 'ENG-142')?.parent,
    items.find((i) => i.key === 'ENG-151')?.blocked,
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

test('links: a ticket put on from its epic keeps the epic as parent; a blocked row names its open blockers in red', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  await mock.call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' })
  const m = await mount(client)
  const why = (k: string) =>
    renderToStaticMarkup(m.card(k))
      .match(/<div class="doing ([a-z]*)" title="[^"]*">([^<]*)</)!
      .slice(1)
      .join(' ')
  expect(why('ENG-165')).toBe('blocked ⛔ waits on ENG-160')
  expect(why('ENG-142')).toBe(' queued · position 1') // its priority 2 ranks it before ENG-162 (5); the gate's are not queued yet
  expect(renderToStaticMarkup(m.card('ENG-142'))).toContain('ENG-150 Webhooks you can trust')
  m.done()
})

test("no initiative: the line's chip counts its runs with no epic and their $, a click shows only them; Needs you says why each runs", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await mock.call('local', 'settings.setLocal', {
    project: asProjectId('p1'),
    patch: { factory: { product: { role: 'pm', goal: 'Fast, safe logins' } } },
  })
  // ENG-163 serves the epic too, as its ticket would say; ENG-998, a past run with no epic, is off the line
  const list = async (h: string) => {
    const r = await mock.call(h, 'factory.list', { project: asProjectId('p1') })
    const past = r.items
      .filter((i) => i.key === 'ENG-169')
      .map((i) => ({ ...i, key: 'ENG-998', state: 'kept' as const, parent: undefined, costUsd: 5 }))
    return {
      ...r,
      items: [
        ...r.items.map((i) =>
          i.key === 'ENG-163' ? { ...i, parent: 'ENG-150', parentTitle: 'Webhooks you can trust' } : i,
        ),
        ...past,
      ],
    }
  }
  const call = (h: string, m: string, a: unknown) =>
    m === 'factory.list' ? list(h) : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  const bare = (await list('local')).items.filter(
    (i) =>
      i.project === 'p1'
      && !i.parent
      && !OFF_LINE.includes(i.state)
      && !(i.key.startsWith('FP-') && (i.state === 'proposed' || i.state === 'deferred')),
  )
  const usd = bare.reduce((n, i) => n + i.costUsd, 0).toFixed(2)
  // the filter: in the project's submenu of the Line's menu, checked while on
  const item = `No initiative: ${bare.length} · $${usd}`,
    filter = async () =>
      (await m.lineMenu()).find((x) => x?.label === 'demo · local')!.sub!.find((x) => x?.label === item)
  expect(bare.length).toBeGreaterThan(0)
  expect((await filter())?.checked).toBe(false)
  const p1 = new Set((await list('local')).items.filter((i) => i.project === 'p1').map((i) => i.key))
  const rows = () =>
    all(m.v.el)
      .filter((e) => e.props['data-lane'] && p1.has(e.props['data-key']))
      .map((e) => e.props['data-key'])
  expect(rows()).toContain('ENG-169')
  await m.lineMenu(`demo · local › ${item}`)
  expect(rows().sort()).toEqual(bare.map((i) => i.key).sort()) // the epic's runs (ENG-163, ENG-169), the gate's FP-<n>, ENG-998 out
  expect(rows()).not.toContain('ENG-998')
  expect((await filter())?.checked).toBe(true)
  await m.lineMenu(`demo · local › ${item}`)
  expect(rows()).toContain('ENG-169')
  await m.view('needs')
  await m.pick('need:ENG-163')
  expect(html(m.v.el)).toContain('Why: ENG-163 → ENG-150: Webhooks you can trust → Fast, safe logins')
  await m.pick('need:ENG-161')
  expect(html(m.v.el)).toContain('Why: ENG-161 → no initiative → Fast, safe logins')
  m.done()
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
  const settle = () =>
    act(async () => {
      await Bun.sleep(80)
      await s.renderOnce()
    })
  await settle()
  // the old answer lands before React renders the switch
  await act(async () =>
    all(form)
      .find((e) => e.type === 'select')!
      .props.onChange({ target: { value: 'server-1/p2' } }),
  )
  release()
  await settle()
  expect(all(form).some((e) => e.props['data-ready'])).toBe(false)
  expect(sent).toEqual([])
  s.renderer.destroy()
})

test("the outcomes line and the line's numbers: no kept yet, no dollars per kept (never $0.00)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const call = (h: string, m: string, a: any) =>
    m === 'factory.metrics'
      ? Promise.resolve([
          {
            project: 'p1',
            days: 7,
            closed: { kept: 0, escaped: 1, closed: 0, dropped: 0 },
            held: { k: 0, n: 1, lo: 0, hi: 0.79 },
            usdPerKept: null,
            fpy: { k: 0, n: 1 },
            limited: { k: 0, n: 1 },
            humanMin: 0,
            inWindow: 0,
            daily: [
              { kept: 0, usd: 0, fpy: { k: 0, n: 0 }, humanMin: 4 },
              { kept: 0, usd: 1, fpy: { k: 0, n: 1 }, humanMin: 0 },
            ],
          },
        ])
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  expect(html(m.v.el)).toContain('7d: held 0/1 [0–79%] · —/kept · 0 in window')
  // the line's numbers in the bar: none kept, no $; fpy 0 of 1
  expect(html(m.v.el)).toMatch(/fac-hdr[^]*\$\/result <b>—<\/b>[^]*fpy <b>0%<\/b>/)
  m.done()
})

test('the router: each project shows its router line', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const opus = { agent: 'claude', model: 'opus', k: 4, n: 5, lo: 0.38, hi: 0.96, usdPerOk: 1.25 }
  const route = {
    project: 'p1',
    days: 30,
    minN: 5,
    auto: true,
    kinds: [
      {
        kind: 'code',
        models: [{ agent: 'codex', model: null, k: 1, n: 2, lo: 0.09, hi: 0.91, usdPerOk: null }],
        best: null,
      },
      { kind: 'security-review', models: [opus], best: opus },
    ],
  }
  const call = (h: string, m: string, a: any) =>
    m === 'factory.route' ? Promise.resolve(h === 'local' ? [route] : []) : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  expect(html(m.find((e) => e.props['data-route'] !== undefined)!)).toContain(
    'router, 30 days · auto: code: codex default 1/2 (9–91%) — → no best yet (n &lt; 5) · security-review: claude opus 4/5 (38–96%) $1.25 → claude opus',
  )
  m.done()
})

test('the line moves on a change, not on the first read (DD-130): a new step stamps in, a verdict flashes its row', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const r = await mock.call('local', 'factory.list', {})
  // the last read had it building, with no verdict: now reviewing with one
  const was = {
    ...r,
    items: r.items.map((i) => (i.key === 'ENG-169' ? { ...i, state: 'working' as const, verdict: undefined } : i)),
  }
  let m = await mount(client)
  try {
    expect(m.card('ENG-169')!.props.className).toBe('fac-row')
    expect(html(m.card('ENG-169'))).not.toContain('enter')
    m.done()
    noteMotion('local', was, r)
    m = await mount(client)
    expect(m.card('ENG-169')!.props.className).toBe('fac-row fac-flash')
    expect(html(m.card('ENG-169'))).toMatch(
      /<span class="fac-st work a-codex cur enter"[^>]* data-crits="true" data-pass="true"><span class="agent-glyph a-codex">◆codex/,
    )
  } finally {
    m.done()
    noteMotion('local', was, r, Date.now() - MOTION_MS) // over, for the next tests: as noted long ago
  }
})

test('a reviewing item shows its latest verdict: the score, its reviewer, each criterion with its evidence; To PR overrides it', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  const m = await mount(client)
  expect(m.stateOf('ENG-169')).toBe('reviewing')
  expect(m.card('ENG-169')!.props['data-lane']).toBe('running')
  // its path passed, then the current inspection's criteria one by one
  expect(html(m.card('ENG-169'))).toMatch(
    /data-crits="true" data-pass="true"><span class="agent-glyph a-codex">◆codex<\/span> <span class="fac-crit pass" title="the export writes the v1 CSV columns">✓<\/span><span class="fac-crit fail" title="the export runs under 1 s for 10k rows">✗<\/span>/,
  )
  expect(html(m.card('ENG-169'))).toContain('data-pips="') // line 2
  // who reviews it, in its colour, and the seat's first that was out (DD-122); a build waiting at its provider: ⏸
  expect(html(m.card('ENG-169'))).toContain('<span class="chip">fallback · claude unavailable</span>')
  expect(html(m.card('ENG-167'))).toMatch(
    /<span class="fac-st work paused a-claude cur" data-step="\d+" data-now="true"><span class="agent-glyph a-claude">◆claude<\/span> · waits until \d\d:\d\d<\/span>/,
  ) // its provider out: dashed, the time it waits till

  await m.view('needs')
  await m.pick('need:ENG-161')
  const h = html(m.v.el)
  expect(h).toContain('verdict 4/5')
  expect(h).toMatch(/reviewer codex \S/)
  expect(h).toContain(
    '<li data-pass="false"><b class="err">✗</b> the export runs under 1 s for 10k rows<pre>timed 1.8 s on the fixture</pre></li>',
  )
  expect(h).toContain(
    '<b class="ok">✓</b> the export writes the v1 CSV columns<pre>bun test src/export.test.ts: 12 pass</pre>',
  )
  expect(h).toContain('Fine apart from the export&#x27;s speed.')

  await m.view('needs')
  await m.pick('need:ENG-161')
  expect(html(m.v.el)).toContain('<details class="fac-verdict" data-verdict="4/5" data-pass="false" open=""><summary>') // open in its detail
  await m.press('To PR')
  expect(
    (await mock.call('local', 'factory.list', { project: asProjectId('p1') })).items.find((i) => i.key === 'ENG-161')
      ?.state,
  ).toBe('pr')
  m.done()
})

test("merge and release by rule: Accept on a pr row's sha, Settle an escaped one blocking the release, Sign off the candidate", async () => {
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
  expect(html(m.card('ENG-160'))).toContain('merge waits for M6 (the human&#x27;s accept on 7c41d0e2a9b8)')
  expect(html(m.card('ENG-160'))).toContain('<span class="fac-fact c" data-role="accent" title="M6">✋</span>') // the human's fact
  expect(html(m.card('ENG-158'))).toContain('release waits for R5 (the human&#x27;s sign-off on a81f3c9e5d2b)')
  await m.inspAct('ENG-160', 'Accept 7c41d0e2a9b8') // from its inspector
  expect(html(m.card('ENG-160'))).toContain('accepted at 7c41d0e2a9b8')
  expect(await m.inspAct('ENG-160')).not.toContain('Accept 7c41d0e2a9b8')
  await m.menu('ENG-159', 'Settle')
  expect(await m.menu('ENG-159')).not.toContain('Settle')
  // the release card in held: the tag its candidate gets, its stamp, R1–R5 as stations, R5 (the human's sign-off)
  // orange till signed; its runs' cards under it, out of their lanes; the last tags on the shelf, the tickets each shipped
  const rel = () => m.find((e) => e.props['data-release'] !== undefined)!
  expect(rel().props.className).toBe('fac-relrow hu')
  expect(html(rel())).toContain('<span class="stamp">◉ v0.4.13</span>')
  expect(html(rel())).toContain('<span class="kind">release candidate</span>')
  expect([...html(rel()).matchAll(/data-fact="(R\d)">/g)].map((x) => x[1])).toEqual(['R1', 'R2', 'R3', 'R4', 'R5'])
  expect(html(rel())).toContain('<span class="fac-st cur hu" data-fact="R5">R5 ✋</span>')
  const joined = m.find((e) => e.props['data-joined'] !== undefined)!
  expect([joined.props.className, all(joined).some((e) => e.props['data-key'] === 'ENG-158')]).toEqual([
    'fac-q fac-relg',
    true,
  ])
  expect(html(m.find((e) => e.props['data-tag'] === 'v0.4.12')!)).toContain(
    '● v0.4.12 tagged</span><span class="o">1 ticket · 9c4e2a7f1b3d',
  )
  await m.press('Sign off release a81f3c9e5d2b')
  expect(rel().props.className).toBe('fac-relrow')
  expect(m.find((e) => e.type === 'button' && e.props.children === 'Sign off release a81f3c9e5d2b')).toBeUndefined()
  expect(html(m.card('ENG-158'))).toContain('release ready at a81f3c9e5d2b')
  expect(sent.filter(([k]) => k !== 'factory.metrics' && k !== 'factory.route')).toEqual([
    ['factory.accept', { project: 'p1', key: 'ENG-160', verdict: 'accept' }],
    ['factory.settle', { project: 'p1', key: 'ENG-159' }],
    ['factory.release_signoff', { project: 'p1', sha: 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19' }],
  ])
  m.done()
})

// DD-125: a row's key (or its menu's Inspect) opens its inspector, the row ringed; read on open: ENG-160's M6 the
// human's (✋), its PR's two review rounds.
test("a row's key opens its inspector: ENG-160's merge waits on M6 ✋, its two review rounds", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  expect(await m.menu('ENG-160')).toContain('Inspect')
  await act(async () => m.find((e) => e.props['data-inspect'] === 'local/p1/ENG-160')!.props.onClick({ target: {} }))
  await m.settle()
  expect(m.card('ENG-160')!.props.className).toContain('sel')
  const el = m.find((e) => e.type === Inspect)!
  // its body, rendered with its reads (factory.ready, factory.reviews)
  let tree: ReactNode = null
  function Probe() {
    tree = Inspect(el.props)
    return <text>i</text>
  }
  const s = await act(() => testRender(<Probe />, { width: 20, height: 2 }))
  for (let n = 0; n < 40 && !html(tree).includes('data-sec="reviews"'); n++) await act(() => Bun.sleep(25))
  const out = html(tree)
  expect(out).toContain('role="dialog"')
  expect(out).toContain('merge waits for M6')
  expect(out).toMatch(/<span class="ok">✓ M5<\/span><span class="accent">✋ M6<\/span>/)
  expect(out).toMatch(/r1<\/span><span>codex-reviewer · a1b2c3d/)
  expect(out).toContain('r2</span>')
  s.renderer.destroy()
  m.done()
})

// A project's Watch and Decide pickers: Off, TypeSafe with the host's model, the loadout's claude models (none: the aliases);
// a pick is the local setting (settings.setLocal), Off clears it; the host's model read again with each poll.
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
  // in the project's submenu of the Line's menu: each a submenu of its options, the one set checked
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
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: 'typesafe' } } } }],
    ['settings.setLocal', { project: 'p1', patch: { factory: { watch: { model: 'claude:haiku' } } } }],
    ['settings.setLocal', { project: 'p1', patch: { factory: { decide: { model: 'off' } } } }],
  ])
  expect([await set('Watch'), await set('Decide')]).toEqual(['claude haiku', 'Off'])
  // the host's TypeSafe model changed in Settings › Agents: the next poll (here an act's) shows it
  await mock.call('local', 'settings.setHost', { patch: { typesafe: { model: 'jev-10' } } })
  await m.lineMenu('demo · local › Watch › TypeSafe (jev-9)')
  expect((await picker('Watch'))[1]!.label).toBe('TypeSafe (jev-10)')
  m.done()
})

test("a row's class: its chip with its limits as the tip; the row's menu sets another (factory.class)", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never)
  const chip = () => html(m.card('ENG-162'))
  expect(chip()).toContain('title="standard (default): up to $10 and 30 turns, 1 reviewer(s)">standard</span>') // line 2
  expect(await m.menu('ENG-162')).toEqual(expect.arrayContaining(['Class: light', 'Class: deep']))
  await m.menu('ENG-162', 'Class: deep')
  expect(chip()).toContain('title="deep (yours): up to $25 and 60 turns, 3 reviewer(s)">deep</span>')
  m.done()
})

test("the line in sections, a header each (name · rows · note); queued and blocked rows compact; done on the shelf; the backlog from the project's tickets", async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts().map((h) => ({
    ...h,
    projects: h.projects.map((p) => (p.id === 'p1' ? { ...p, origin: 'o' } : p)),
  }))
  state.tickets.set('o', {
    fetchedAt: 0,
    tickets: [
      { ...tk('ENG-162', 'on the line', 'To Do', 'todo') },
      { ...tk('ENG-301', 'next up', 'To Do', 'todo'), createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
    ],
  })
  const opened: string[] = []
  const m = await mount({ tickets: mockTickets(), call: mock.call } as never, { openTicket: (k) => opened.push(k) })
  expect(
    all(m.v.el)
      .filter((e) => e.props['data-sec'])
      .map((e) =>
        html(e)
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      ),
  ).toEqual([
    'needs you 9', // the rows drawn there: FP-1..3 under the rows that proposed them, as the TUI counts
    'running 1',
    'queued · gate · queue 1', // ENG-162 alone: none to rerank
    'blocked 1 · waits on open blockers, holds no WIP place',
    'held · pr · merge · window 2 · merge queue: demo: 1 ENG-160', // each project's queue, named; ENG-158 under the release card, counted
  ]) // done: on the shelf, in the right column
  expect(html(m.find((e) => e.props['data-shelf'] !== undefined)!)).toContain('Done · kept · documents · releases · 2')
  expect(m.card('ENG-162')!.props.className).toContain('compact')
  expect(html(m.card('ENG-169'))).toContain('fac-sts') // a full row: its path
  expect(html(m.card('ENG-162'))).toContain('>queue · demo #1</span>') // a compact one keeps its stations
  // the backlog: a pool at the top of the list, its tracker's open tickets not on the line as chips, how they came
  const bl = m.find((e) => e.props['data-pool'] !== undefined)!
  expect(html(bl).replace(/<[^>]+>/g, '|')).toMatch(/Backlog · tracker\|\|1 open\|/)
  expect(html(bl)).toMatch(
    /you queued → queue \d+ · intake → gate \d+<\/span><span>chat → gate \d+ · not ready \d+<\/span><span>↩ clarify \d+</,
  )
  expect(
    all(bl)
      .filter((e) => e.type === 'button')
      .map((e) => [e.props['data-key'], e.props.className, e.props.draggable]),
  ).toEqual([['ENG-301', 'bk', true]]) // ENG-162 on the line
  await act(async () =>
    all(bl)
      .find((e) => e.type === 'button')!
      .props.onClick(),
  )
  expect(opened).toEqual(['ENG-301'])
  state.tickets.delete('o')
  state.hosts = was
  m.done()
})

test("a fact scale's colours are factRole's, as the TUI's: met ok, the current the human's accent or else err, ahead none", () => {
  const out = renderToStaticMarkup(<Facts facts={factsOf('waits for M3 (CI red)', MERGE_FACTS)} />)
  expect(out).toContain('<span class="fac-fact d" data-role="ok" title="M2">✓</span>')
  expect(out).toContain('<span class="fac-fact c" data-role="err" title="M3">✗</span>')
  expect(out).toContain('<span class="fac-fact" data-role="dim" title="M4">·</span>')
})

test("the legend: each mark in its table's glyph and role (legend.ts), then the view's keys", () => {
  const out = renderToStaticMarkup(<Legend close={() => {}} />)
  expect(out).toContain('<h3>What the marks mean</h3>')
  expect(out).toMatch(
    /data-legend="pips"><span class="fac-key-m"><b class="ok" data-role="ok">●<\/b><b class="text" data-role="text">◉<\/b><b class="accent" data-role="accent">!<\/b><b class="err" data-role="err">●<\/b><b class="dim" data-role="dim">[^<]<\/b><b class="dim" data-role="dim">[^<]<\/b>/,
  )
  expect(out).toContain('data-legend="held"><span class="fac-key-m"><b class="dim" data-role="dim">◐</b>') // DD-139: held muted
  expect(out).toContain('<b class="accent" data-role="accent">✋</b>') // the human's fact
  expect(out).toContain('<b class="err" data-role="err">↺</b><b class="warn" data-role="warn">↺</b>')
  expect(out).toContain('<b class="err" data-role="err">⛔</b>')
  expect(out).toContain('<kbd>J</kbd><kbd>K</kbd>')
})

// DD-135: the Line's frame as the design (factory-motion/2-line.html): the header's numbers in the bar with the Andon
// pill, the board's sign, one list of every project's rows by lane, the right column (ways in, shelf, legend).
test("the Line's frame: one list across two projects, the bar's numbers, the Andon sign, the right column", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const p2 = asProjectId('p2')
  const call = (h: string, m: string, a: any) =>
    m === 'factory.list' && h === 'server-1'
      ? mock.call(h, m, a).then((r) => ({
          ...r,
          items: [factoryItem(p2, 'APP-7', 'queued', Date.now())],
          slots: { wip: 2, held: {} },
        }))
      : mock.call(h, m as never, a as never)
  const m = await mount({ tickets: mockTickets(), call } as never)
  // one table of sections; the queued section holds both projects' rows, each row naming its project
  expect(
    all(m.v.el).filter((e) => e.props.className === 'fac-q' && all(e).some((x) => x.props['data-sec'])).length,
  ).toBe(1)
  // a release candidate's runs right under its project's release row
  const order = all(m.v.el)
    .filter((e) => e.props['data-release'] !== undefined || e.props['data-joined'] !== undefined)
    .map((e) => (e.props['data-release'] !== undefined ? 'release' : `joined:${e.props['data-joined']}`))
  expect(order).toEqual(['joined:p1', 'release']) // the group, its card first in it
  const queued = all(m.v.el).find(
    (e) => e.props.className === 'fac-lane' && all(e).some((x) => x.props['data-sec'] === 'queued'),
  )!
  const keys = all(queued)
    .filter((e) => e.props['data-key'] && e.props['data-lane'])
    .map((e) => e.props['data-key'])
  expect(keys).toEqual(expect.arrayContaining(['ENG-162', 'APP-7']))
  expect(html(m.card('APP-7'))).toContain('<span>app · server-1</span>') // line 2: its project and host
  expect(html(m.card('ENG-162'))).toContain('<span>demo · local</span>')
  // the bar: Line, the projects, WIP, $/result, fpy, autonomy, decided by, merged · kept, blocked and needs you lit
  const bar = html(m.v.el)
    .match(/<div class="fac-hdr">.*?<\/div>/)![0]
    .replace(/<[^>]+>/g, '|')
  expect(bar.split('|').filter(Boolean)).toEqual([
    'Line',
    'all projects ',
    '2',
    'wip ',
    '4/–', // local's host has no cap: no sum of caps
    '$/result ',
    '$2.10',
    'fpy ',
    '50%',
    'autonomy ',
    '—', // nothing decided in the days
    'decided by ',
    'decide 0 · product 0 · you 0',
    'merged · kept ',
    '1 · 1 · ✕1',
    'blocked ',
    '1',
    'Needs you ',
    '10',
    'line running',
  ])
  expect(html(m.v.el)).toContain('<span class="m blk on">')
  // the Andon board: its label, a light a host, the sign with the next start and its host
  const board = m.find((e) => e.props.className?.startsWith?.('fac-board'))!
  expect(board.props.style.gridTemplateColumns).toBe('64px repeat(2, minmax(0, 268px)) minmax(0, 1fr)')
  expect(html(m.find((e) => e.props['data-sign']))).toMatch(
    /^<div class="fac-sign" data-sign="true">line running · \d+ running<small>next start ENG-162 \(demo\) → local · /,
  )
  expect(html(m.find((e) => e.props['data-host'] === 'local'))).toContain('<span class="bulb">')
  // the right column: the ways in, the done shelf, the legend with its motion and keys
  const right = all(m.v.el).find((e) => e.type === 'aside' && e.props.className === 'fac-right')!
  expect(
    all(right).filter((e) => e.props['data-shelf'] !== undefined || e.props['data-legend-box'] !== undefined),
  ).toHaveLength(2)
  expect(all(right).some((e) => e.type === WaysIn)).toBe(true)
  expect(all(right).filter((e) => e.props['data-motion']).length).toBe(10)
  expect(html(right)).toContain('<kbd>G</kbd></span><span>Put on the gate…</span>')
  // a shelf line's acts by its ⋯ too (a phone has no right-click): an escaped run's Settle
  const dots = all(m.find((e) => e.props['data-key'] === 'ENG-159' && e.props['data-state'])).find(
    (e) => e.props.icon === 'more',
  )!
  await act(async () => dots.props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } }))
  await m.settle()
  expect(m.find((e) => e.type === Menu)!.props.items.map((x: { label: string } | null) => x?.label)).toEqual([
    'Settle',
    undefined,
    'Inspect',
  ])
  m.done()
})

// DD-136: a row is a card (factory-motion/2-line.html .row): line 1 its key, kind and title, line 2 its pips, who builds
// and inspects it, host, class and epic; the doing line under its stations; a click or Enter its inspector, fixed at the
// top right, with its facts and its acts; the release row's inspector its R1–R5 and runs.
test("a row is a card, its inspector its facts and acts; the release row's inspector R1–R5 and its runs", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, unknown][] = []
  // ENG-160 (a PR, held) a follow-up of ENG-169 (reviewing, running): nested under it across lanes, as the TUI's
  const call = (h: string, k: string, p: any) => (
    k.startsWith('factory.') && !['factory.list', 'factory.metrics', 'factory.route'].includes(k) && sent.push([k, p]),
    k === 'factory.list'
      ? mock.call(h, k, p).then((r) => ({
          ...r,
          items: r.items.map((i) => (i.key === 'ENG-160' ? { ...i, spawnedFrom: 'ENG-169' } : i)),
        }))
      : (mock.call as any)(h, k, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const card = m.card('ENG-169')!
  expect([card.type, card.props.className, card.props.role]).toEqual(['div', 'fac-row', 'group'])
  const out = html(card)
  expect(out).toMatch(
    /<div class="t1"><span class="key">ENG-169<\/span><span class="kind">code<\/span><button class="ttl" aria-haspopup="dialog" aria-expanded="false">/, // its title: the card's one button to its inspector
  )
  expect(out).toMatch(
    /<div class="t2"><span class="pips"[^>]*data-pips="dddc----">.*?<\/span><span class="agent-glyph a-codex">◆codex<\/span><span>→ codex<\/span><span>demo · local<\/span><span>↳ ENG-150 Webhooks you can trust<\/span><\/div>/,
  )
  expect(html(m.card('ENG-162'))).toMatch(
    /<span data-class="standard" title="standard \(default\)[^"]*">standard<\/span>/,
  )
  expect(out).toMatch(/<div class="doing " title="reviewers reading/) // under the stations, no column of its own
  expect(html(m.card('ENG-161'))).toMatch(/^<div class="fac-row need[ "]/) // needs you: the card in the accent
  expect(html(m.card('ENG-161'))).toContain('<div class="doing need"')
  expect(html(m.card('ENG-165'))).toContain('<div class="doing blocked"')
  // ENG-160 right under ENG-169, a child card, not in held
  const keys = all(m.v.el)
    .filter((e) => e.props['data-lane'])
    .map((e) => e.props['data-key'])
  expect(keys.slice(keys.indexOf('ENG-169'), keys.indexOf('ENG-169') + 2)).toEqual(['ENG-169', 'ENG-160'])
  expect(m.card('ENG-160')!.props.className).toContain('child')
  // its title's button opens its inspector, ringed; its head, why it exists and its facts
  await act(async () =>
    all(card)
      .find((e) => e.type === 'button' && e.props.className === 'ttl')!
      .props.onClick(),
  )
  await m.settle()
  expect(m.card('ENG-169')!.props.className).toContain('sel')
  const el = m.find((e) => e.type === Inspect)!
  expect(el.props.acts.map((x: { label: string }) => x.label)).toContain('Stop')
  let tree: ReactNode = null
  function Probe() {
    tree = Inspect(el.props)
    return <text>i</text>
  }
  const s = await act(() => testRender(<Probe />, { width: 20, height: 2 }))
  const insp = html(tree)
  expect(insp).toContain('<button class="fac-insp-x mono" aria-label="Close">esc</button>')
  expect(insp).toMatch(/<div class="mono dim small">ENG-169 · code → reviewing · [^<]+<\/div>/)
  expect(insp).toContain('why it exists: ENG-150 Webhooks you can trust')
  expect([...insp.matchAll(/<span class="dim">([^<]+)<\/span><span/g)].map((x) => x[1]).slice(0, 9)).toEqual([
    'now',
    'class',
    'agent',
    'inspector',
    'reviewer', // its seat's fallback
    'project · host',
    'attempts · $',
    'came from',
    'acceptor',
  ])
  expect(insp).toContain('demo · local')
  expect(insp).toMatch(
    /<div class="fac-insp-acts" role="group" aria-label="acts" data-acts="true"><button class="sm">Stop<\/button>/,
  ) // Stop is quiet: no act waits on it
  s.renderer.destroy()
  // the release row: a click opens its inspector, its R1–R5 and the runs it joins; Sign off from it
  await act(async () => m.find((e) => e.props['data-release'] !== undefined)!.props.onClick({ target: {} }))
  await m.settle()
  const rel = m.find((e) => e.type === ReleaseInspect)!
  const r = html(ReleaseInspect(rel.props))
  expect([...r.matchAll(/<b>.<\/b><span>(R\d)<\/span>/g)].map((x) => x[1])).toEqual(['R1', 'R2', 'R3', 'R4', 'R5'])
  expect(r).toMatch(/<span class="dim">ENG-158<\/span><span>[^<]+ · merged<\/span>/)
  await act(async () => void rel.props.acts[0].act())
  await m.settle()
  expect(sent.filter(([k]) => k === 'factory.release_signoff')).toEqual([
    ['factory.release_signoff', { project: 'p1', sha: 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19' }],
  ])
  m.done()
})

// DD-137: the path as the design (factory-motion/2-line.html .sts): the origin dashed, the stations linked, lowercase,
// the current one always drawn; the decision stages a strip in the card's track, its tail where the matter goes on.
test("a card's path: origin, linked stations, the current one always; the matter's strip in its track", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const at = Date.now() - 3_600_000
  const row = (key: string, from: string | null, to: string, n: number, o: object = {}) => ({
    project: asProjectId('p1'),
    key,
    run: 1,
    ts: at + n * 1000,
    from,
    to,
    reason: null,
    by: null,
    p: null,
    ...o,
  })
  const mine = ['ENG-162', 'ENG-160', 'FP-1']
  const call = (h: string, k: string, p: any) =>
    k === 'factory.list' && h === 'local'
      ? mock.call(h, k, p).then((r) => ({
          ...r,
          items: r.items.map((i) =>
            i.key === 'ENG-165' ? { ...i, notReady: true as const, reason: 'not ready: criteria: add one' } : i,
          ),
          log: [
            ...r.log.filter((l) => !mine.includes(l.key)),
            row('ENG-162', null, 'proposed', 1),
            row('ENG-162', 'proposed', 'queued', 2, { by: 'decide:typesafe', p: 0.96 }),
            row('ENG-160', null, 'queued', 1),
            row('ENG-160', 'queued', 'working', 2),
            row('ENG-160', 'working', 'claimed', 3),
            row('ENG-160', 'claimed', 'reviewing', 4),
            row('ENG-160', 'reviewing', 'pr', 5, { reason: 'https://github.com/me/demo/pull/48' }),
            row('FP-1', null, 'proposed', 1),
            row('FP-1', 'proposed', 'deferred', 2, { by: 'the human' }),
            row('FP-1', 'deferred', 'proposed', 3),
          ],
        }))
      : (mock.call as any)(h, k, p)
  const m = await mount({ tickets: mockTickets(), call } as never)
  // a station's words, in order, a link between two
  const sts = (k: string) => {
    const x = /<div class="fac-sts[^"]*">(.*?)<\/div>/.exec(html(m.card(k)))![1]!
    expect(x.split('<i class="link"></i>').length).toBe(x.split('class="fac-st').length - 1) // one between two
    return [...x.matchAll(/<span class="fac-st([^"]*)"[^>]*>(.*?)<\/span>(?=<i class="link">|$)/g)].map(
      (y) => `${y[1]!.trim()}: ${y[2]!.replace(/<[^>]+>/g, '')}`,
    )
  }
  // the gate one step (who decided, its p, the class and who set it), then the queue with its place
  expect(sts('ENG-162')).toEqual(['origin: you', ': gate · go · decide .96standard · default', 'cur: queue · demo #1'])
  // blocked: red; a fact of its ticket failed: not ready, hostd's reason as it is
  expect(sts('ENG-165')).toEqual(['origin: you', 'bad: not ready: criteria: add one', 'blk cur: ⛔ blocked'])
  // a PR's path: its builder, the check, the reviewers ✓, the draft PR and its merge, its place in the merge queue
  expect(sts('ENG-160')).toEqual([
    'origin: you',
    ': ◆claude',
    ': check',
    ': review ✓',
    'ok: draft PR #48',
    'hu cur: merge ✓✓✓✓✓✋··· · next',
  ])
  // a proposal: its origin the item that proposed it; deferred by you, then at the gate again, waiting for you
  expect(sts('FP-1')[0]).toBe('origin: ↳ ENG-163')
  expect(sts('FP-1')[1]).toBe(': gate · defer · you')
  // the build: its builder, asks you (accent); a held merge with its days left; a needs-you question
  expect(sts('ENG-163').at(-1)).toBe('work hu a-claude cur: ◆claude · asks you')
  expect(sts('ENG-158')).toContain(': ◐ held 7d left')
  expect(sts('ENG-161').at(-1)).toBe('hu cur: you · waits for you')
  // the strip: in the track, its bars at the pass, a shadow answer a ghost; its tail the human's, in the accent
  const strip = (k: string) =>
    /<div class="fac-stages-in strip"[^>]*>(.*?)<\/div><div class="doing/.exec(html(m.card(k)))
  expect(strip('ENG-162')).toBeNull() // no matter live
  const fp3 = strip('FP-3')![1]!
  expect(fp3).toMatch(/<span class="fac-stage shadow" data-q="duplicate">/)
  expect(fp3).toMatch(
    /<span class="fac-lb fac-pb"><i style="width:96%;animation-delay:0ms"><\/i><b style="left:\d+%"><\/b><\/span>/,
  )
  expect(fp3).toMatch(/<span class="hu" data-tail="true">→ you: Cache the session lookup<\/span>$/)
  m.done()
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

// DD-138: a backlog chip dragged into a queue of its tracker's project: the drop line over the half it is on, dropped
// there (factory.enqueue before: this card, or the next one, or last); a project of another tracker takes none. A
// queued card dragged: the same line, factory.rank.
test('a backlog chip drops into its tracker’s queue at the line; another tracker’s queue takes none; a rerank shows the line', async () => {
  const mock = createMockClient(),
    was = state.hosts
  state.hosts = mock.hosts().map((h) => ({
    ...h,
    projects: h.projects.map((p) =>
      p.id === 'p1' ? { ...p, origin: 'o' } : p.id === 'p2' ? { ...p, origin: 'o2' } : p,
    ),
  }))
  state.tickets.set('o', { fetchedAt: 0, tickets: [{ ...tk('ENG-301', 'next up', 'To Do', 'todo') }] })
  const sent: [string, unknown][] = []
  const call = (h: string, k: string, p: any) => (
    (k === 'factory.enqueue' || k === 'factory.rank') && sent.push([k, p]),
    k === 'factory.list' && h === 'server-1'
      ? mock
          .call(h, k, p)
          .then((r) => ({ ...r, items: [factoryItem(asProjectId('p2'), 'APP-7', 'queued', Date.now())] }))
      : k === 'factory.enqueue' || k === 'factory.rank'
        ? Promise.resolve({
            items: [],
            skipped: [],
            notes: [{ key: 'ENG-301', why: 'gate' }],
          })
        : (mock.call as any)(h, k, p)
  )
  const m = await mount({ tickets: mockTickets(), call } as never)
  const chip = () => m.find((e) => e.type === 'button' && e.props['data-key'] === 'ENG-301')!
  const ev = (y: number) => ({
    preventDefault() {
      ev.prevented = true
    },
    clientY: y,
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 20 }), contains: () => false },
    relatedTarget: null,
    dataTransfer: { setData() {}, effectAllowed: '' },
  })
  ev.prevented = false
  await act(async () => chip().props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5))) // its drag set after dragstart
  await m.settle()
  // over ENG-162's bottom half: the line after it; APP-7 (another tracker's project) takes no drop
  await act(async () => m.card('ENG-162')!.props.onDragOver(ev(15)))
  await m.settle()
  expect(m.card('ENG-162')!.props.className).toContain('drop-after')
  ev.prevented = false
  m.card('APP-7')!.props.onDragOver(ev(5))
  expect(ev.prevented).toBe(false)
  await act(async () => m.card('ENG-162')!.props.onDrop(ev(5))) // its top half: before it
  await m.settle()
  expect(sent).toEqual([['factory.enqueue', { project: 'p1', key: 'ENG-301', before: 'ENG-162' }]])
  // the place it did not take: said in the UI's words (the result's notes, a notice)
  expect(state.notices.at(-1)?.text).toBe('ENG-301 waits at the gate; place not kept')
  // its menu (right-click, ⋯ on a phone): last in the queue of each project of its tracker
  const wrap = m.find((e) => e.props.className === 'bkw')!
  await act(async () => wrap.props.onContextMenu({ preventDefault() {}, clientX: 0, clientY: 0 }))
  await m.settle()
  const items = m.find((e) => e.type === Menu)!.props.items
  expect(items.map((x: { label: string }) => x.label)).toEqual(["Put in demo's queue"])
  sent.length = 0
  await act(async () => items[0].act())
  expect(sent).toEqual([['factory.enqueue', { project: 'p1', key: 'ENG-301', before: null }]])
  expect(m.card('ENG-162')!.props.className).not.toContain('drop-')
  // while it is dragged: a zone at the foot of the queued section for each project of its tracker (not APP-7's)
  expect(m.find((e) => e.props['data-drop'])).toBeUndefined() // no drag
  await act(async () => chip().props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5)))
  await m.settle()
  expect(
    all(m.v.el)
      .filter((e) => e.props['data-drop'])
      .map((e) => e.props['data-drop']),
  ).toEqual(['p1'])
  m.done()
  // a project of its tracker with an empty queue: its zone takes it, last (before null)
  state.hosts = state.hosts.map((h) => ({
    ...h,
    projects: h.projects.map((p) => (p.id === 'p2' ? { ...p, origin: 'o' } : p)),
  }))
  sent.length = 0
  const call2 = (h: string, k: string, p: any) =>
    k === 'factory.list' && h === 'server-1' ? mock.call(h, k, p).then((r) => ({ ...r, items: [] })) : call(h, k, p)
  const e = await mount({ tickets: mockTickets(), call: call2 } as never)
  const chip2 = () => e.find((x) => x.type === 'button' && x.props['data-key'] === 'ENG-301')!
  await act(async () => chip2().props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5)))
  await e.settle()
  const zone = () => e.find((x) => x.props['data-drop'] === 'p2')!
  expect(html(zone())).toContain('drop ENG-301 here: last in the app queue')
  await act(async () => zone().props.onDragOver(ev(5)))
  await e.settle()
  expect(zone().props.className).toBe('fac-drop over')
  await act(async () => zone().props.onDrop(ev(5)))
  await e.settle()
  expect(sent).toEqual([['factory.enqueue', { project: 'p2', key: 'ENG-301', before: null }]])
  expect(e.find((x) => x.props['data-drop'])).toBeUndefined() // the drag over
  state.tickets.delete('o')
  state.hosts = was
  e.done()
})

// DD-138: a queued card dragged within its project's queue: over a card's top half the line before it, its bottom half
// after it; dropped, factory.rank before that card, or before the next one (null: last).
test('a rerank: the drop line by half, factory.rank before the card or the next one', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const sent: [string, unknown][] = []
  const p1 = asProjectId('p1'),
    at = Date.now()
  const call = (h: string, k: string, p: any) =>
    k === 'factory.rank'
      ? (sent.push([k, p]), Promise.resolve({}))
      : k === 'factory.list' && h === 'local'
        ? mock.call(h, k, p).then((r) => ({
            ...r,
            items: [
              ...r.items.filter((i) => i.state !== 'queued' || i.blocked),
              factoryItem(p1, 'ENG-171', 'queued', at, { rank: 1 }),
              factoryItem(p1, 'ENG-172', 'queued', at, { rank: 2 }),
              factoryItem(p1, 'ENG-173', 'queued', at, { rank: 3 }),
            ],
          }))
        : (mock.call as any)(h, k, p)
  const m = await mount({ tickets: mockTickets(), call } as never)
  const ev = (y: number) => ({
    preventDefault() {},
    clientY: y,
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 20 }), contains: () => false },
    relatedTarget: null,
    dataTransfer: { setData() {}, effectAllowed: '' },
  })
  await act(async () => m.card('ENG-173')!.props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5)))
  await m.settle()
  expect(m.card('ENG-173')!.props.className).toContain('dragging')
  expect(m.card('ENG-171')!.props.className).toContain('drop-ok') // a place it can go
  await act(async () => m.card('ENG-171')!.props.onDragOver(ev(5)))
  await m.settle()
  expect(m.card('ENG-171')!.props.className).toContain('drop-before')
  await act(async () => m.card('ENG-171')!.props.onDragOver(ev(15)))
  await m.settle()
  expect(m.card('ENG-171')!.props.className).toContain('drop-after')
  await act(async () => m.card('ENG-171')!.props.onDrop(ev(15))) // its bottom half: before the next one
  await act(async () => m.card('ENG-173')!.props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5)))
  await m.settle()
  await act(async () => m.card('ENG-172')!.props.onDrop(ev(5))) // its top half: before it
  await act(async () => m.card('ENG-171')!.props.onDragStart(ev(0)))
  await act(async () => void (await Bun.sleep(5)))
  await m.settle()
  await act(async () => m.card('ENG-173')!.props.onDrop(ev(15))) // the last one's bottom half: last
  expect(sent).toEqual([
    ['factory.rank', { project: 'p1', key: 'ENG-173', before: 'ENG-172' }],
    ['factory.rank', { project: 'p1', key: 'ENG-173', before: 'ENG-172' }],
    ['factory.rank', { project: 'p1', key: 'ENG-171', before: null }],
  ])
  m.done()
})

// DD-139: the line's motion as the design: nothing plays on the first read; the andon's band holds while the line is
// stopped, sweeps in as it stops and out on resume; the belt stays (easing to a stop) while the whole line is halted;
// the current station says finishing or held then; the doing line types in; a just-done run slides onto the shelf; a
// tag cut stamps onto its release card.
test('the motion: band in, held, out; the belt and the stations while halted; a tag stamped; nothing on the first read', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const r = await mock.call('local', 'factory.list', {})
  const at = Date.now(),
    p1 = asProjectId('p1')
  const working = factoryItem(p1, 'ENG-180', 'working', at, { agent: 'claude', turns: 3 })
  let halted: typeof r.halted = {},
    released = false // ENG-158 released: no candidate left, the tag its
  const call = (h: string, k: string, p: any) =>
    k === 'factory.list'
      ? mock.call(h, k, p).then((x) =>
          h === 'local'
            ? {
                ...x,
                items: [
                  ...x.items.map((i) =>
                    released && i.key === 'ENG-158' ? { ...i, state: 'kept' as const, releaseWait: null } : i,
                  ),
                  working,
                ],
                halted,
                ...(released && { signoff: {} }),
              }
            : {
                ...x,
                halted: Object.fromEntries(Object.keys(x.configured).map((id) => [id, { at, by: 'the human' }])),
              },
        )
      : (mock.call as any)(h, k, p)
  // running: no band, its belt on
  let m = await mount({ tickets: mockTickets(), call } as never)
  const band = () => m.find((e) => e.props.className === 'fac-listw')!.props['data-band']
  expect(band()).toBeUndefined()
  expect(m.card('ENG-180')!.props['data-belt']).toBe(true)
  m.done()
  // the whole line halted, read first so: the band holds, no sweep; the belt stays (it eases to a stop); its station
  // says finishing
  halted = { [p1]: { at, by: 'the human' } }
  m = await mount({ tickets: mockTickets(), call } as never)
  expect(band()).toBe('on')
  expect(m.card('ENG-180')!.props['data-belt']).toBe(true)
  expect(html(m.card('ENG-180'))).toMatch(/◆claude<\/span> · t3 · finishing<\/span>/)
  m.done()
  // it just stopped (motion.ts flash): the band sweeps in; resumed (motion.ts resume): it sweeps out
  noteMotion('local', { ...r, halted: {} }, { ...r, halted: { [p1]: { at, by: 'the human' } } })
  m = await mount({ tickets: mockTickets(), call } as never)
  expect(band()).toBe('in')
  // resumed here (the line went from stopped to running while shown): it sweeps out; a first read running shows none
  halted = {}
  await m.lineMenu('Resume all') // any act reads the list again
  expect(band()).toBe('out')
  m.done()
  m = await mount({ tickets: mockTickets(), call } as never)
  expect(band()).toBeUndefined()
  m.done()
  // a tag cut (motion.ts tag): its release card stays, stamped; ENG-157 just done (step): it slides onto the shelf
  released = true
  const rel = r.releases[p1]!
  const before = { ...r, releases: { [p1]: { ...rel, tags: rel.tags.slice(1) } } }
  noteMotion('local', before, r)
  noteMotion(
    'local',
    { ...r, items: r.items.map((i) => (i.key === 'ENG-157' ? { ...i, state: 'merged' as const } : i)) },
    r,
  )
  m = await mount({ tickets: mockTickets(), call } as never)
  expect(html(m.find((e) => e.props['data-release'] !== undefined)!)).toContain(
    `<span class="stamp tagged enter">● ${rel.tags[0]!.tag} tagged</span>`,
  )
  expect(m.find((e) => e.props['data-key'] === 'ENG-157' && e.props['data-state'])!.props.className).toContain('enter')
  m.done()
  noteMotion('local', before, r, Date.now() - MOTION_MS) // over, for the next tests
})

test('the doing line types in from where the old one and the new part; reduced motion or a first read: at once', () => {
  expect(typeFrames('queued · position 2', 'queued · position 1')).toEqual(['queued · position 1'])
  const f = typeFrames('', 'building · turn 3 · 2m')
  expect([f.length <= 14, f.at(-1), f[0]!.length < f.at(-1)!.length]).toEqual([true, 'building · turn 3 · 2m', true])
  // the first read: the whole text, nothing typed
  expect(
    html(
      <Typed
        k="local/p1/ENG-1"
        text="check running · 1m"
        fresh
      />,
    ),
  ).toBe('check running · 1m')
})

test('reduced motion: the doing line changes at once, no typing', async () => {
  const was = globalThis.matchMedia
  const frames = async (calm: boolean) => {
    globalThis.matchMedia = ((q: string) => ({ matches: calm && q.includes('reduce') })) as never
    let set: (t: string) => void = () => {}
    const seen: string[] = []
    function Probe() {
      const [text, setText] = useState('queued · position 1')
      set = setText
      return (
        <text>
          <Typed
            k={`local/p1/${calm ? 'A' : 'B'}`}
            text={text}
            fresh
          />
        </text>
      )
    }
    const s = await testRender(<Probe />, { width: 60, height: 2 })
    await act(async () => set('building · turn 1 · 0s on the export writer'))
    for (let n = 0; n < 6; n++) {
      await act(async () => void (await Bun.sleep(16)))
      await s.renderOnce()
      seen.push(s.captureCharFrame().split('\n')[0]!.trim())
    }
    s.renderer.destroy()
    return seen
  }
  const calm = await frames(true)
  expect(calm.every((x) => x === 'building · turn 1 · 0s on the export writer')).toBe(true)
  const moving = await frames(false)
  expect(moving[0]!.length).toBeLessThan('building · turn 1 · 0s on the export writer'.length) // typed in
  globalThis.matchMedia = was
})
