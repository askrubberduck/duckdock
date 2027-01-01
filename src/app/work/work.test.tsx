import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactNode } from 'react'

import { item, log, view } from '../../client/factory/lane-fixture.ts'
import { readFactory } from '../../client/factory/reads.ts'
import { createMockClient, mockTickets } from '../../client/mock.ts'
import { scope, typeNote } from '../../client/scope.ts'
import { key, loadPrs, loadTickets, select, state } from '../../client/store.ts'
import { type Need, needOf, waitIdOf } from '../../protocol.ts'
import { asProjectId, asWorkspaceId } from '../../protocol/ids.ts'
import { Dispute, LineQuestion } from '../chat/cards.tsx'
import { Answer } from '../factory/answer.tsx'
import { all } from '../factory/harness.tsx'
import { setLinks } from '../shared-prefs.ts'
import { Select } from '../ui/menu.tsx'
import { TicketTalk } from './ticket-talk.tsx'
import { Work } from './work.tsx'

// The board's hooks run in OpenTUI's test renderer (as strip.test's); its tree is read, and its rows pressed, without a
// DOM. document: MenuButton's popover listeners only.
;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }

// The item's page is a component of its own (its hooks): rendered by Probe, its tree kept as the board's is.
function Probe({ f, p, keep }: { f: (p: object) => ReactNode; p: object; keep: (x: ReactNode) => void }) {
  keep(f(p))
  return <text>page</text>
}
const draw = (f: unknown, p: object, keep: (x: ReactNode) => void) =>
  testRender(<Probe {...{ f: f as never, p, keep }} />, { width: 20, height: 2 })
// App's confirm: what the board asked, a yes takes it
const asked: { label: string; act: () => Promise<unknown> }[] = []
const yes = (label: string) => {
  const q = asked.shift()!
  expect(q.label).toBe(label)
  return act(async () => void q.act())
}
const acts = {
  archive: async () => {},
  confirm: (_: string, label: string, act: () => Promise<unknown>) => void asked.push({ label, act }),
  menu: { on: (items: () => unknown) => ({ onContextMenu: items }), dots: () => null, at() {} },
}
const page = (w: ReactNode, keep: (x: ReactNode) => void) =>
  isValidElement(w) && typeof w.type === 'function' ? (
    <Probe
      f={w.type as never}
      p={w.props as object}
      keep={keep}
    />
  ) : (
    (keep(w), (<text>work</text>))
  )

test("the board on the mock: cards land in their columns; an item's chat row opens that chat", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await loadPrs(mock, 'local', asProjectId('p1'))
  const listed = await mockTickets().list()
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) await loadTickets(async () => listed, p.origin)
  const client = {
    tickets: { config: async () => ({ repos: {} }), view: mockTickets().view },
    call: mock.call,
  } as never

  let el: ReactNode
  function Host() {
    const [item, setItem] = useState<string>()
    return page(
      Work({
        client,
        item,
        setItem,
        close() {},
        openChat: (h, s) => select(key(h, s.id)),
        start() {},
        factory() {},
        ...acts,
      }),
      (x) => (el = x),
    )
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await act(async () => {
    await Bun.sleep(60)
    await s.renderOnce()
  }) // usage.byBranch landed (the mock answers in 30 ms)

  const cols = Object.fromEntries(
    all(el)
      .filter((e) => e.props['data-col'])
      .map((c) => [c.props['data-col'], all(c.props.children).flatMap((e) => e.props['data-key'] ?? [])]),
  )
  expect(cols.backlog).toEqual(['API-88'])
  expect(cols.progress).toContain('ENG-142') // two idle chats, no changes
  expect(cols.progress).toContain('ws:local/b004') // a workspace naming no ticket
  expect(cols.needs).toEqual(['API-91']) // server-1: idle with changes, no PR
  expect(cols.review).toEqual(expect.arrayContaining(['ws:local/a3f9', 'ENG-151', 'pr:o:github.com/me/demo#41'])) // #42's workspace; a PR without one
  expect(cols.merged).toEqual(['pr:o:github.com/me/demo#40', 'ENG-137'])
  await act(async () =>
    all(el)
      .find(
        (e) => e.props.className === 'wcard-title' && e.props.children.props.children === 'Fix the login redirect loop',
      )!
      .props.onClick(),
  )
  await frame()
  const rows = all(el).filter((e) => e.props.className === 'btn ghost chat-row')
  expect(rows.length).toBe(3)
  await act(async () => rows[1]!.props.onClick())
  expect(state.selected).toBe('local/f00e')
  expect(all(el).find((e) => e.props['data-item'])?.props['data-item']).toBe('ENG-142')

  // ENG-137 is done: no listing has it, its page still reads the ticket by the card's key
  await act(async () =>
    all(el)
      .find((e) => e.props.icon === 'arrowLeft')!
      .props.onClick(),
  )
  await frame()
  await act(async () =>
    all(el)
      .find(
        (e) =>
          e.props.className === 'wcard-title' && e.props.children.props.children === 'Harden the session cookie flags',
      )!
      .props.onClick(),
  )
  await frame()
  expect(all(el).find((e) => e.props['data-item'])?.props['data-item']).toBe('ENG-137')
  s.renderer.destroy()
})

test('a mapped project is in the filter with no cards; picking it shows its scope, and a press saves it and relists', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  const k = 'gitlab.com/me/legacy',
    saved: unknown[] = [],
    listed: string[] = []
  const client = {
    call: mock.call,
    tickets: {
      config: async () => ({ repos: { [k]: { tracker: 'jira', project: 'WKS' } } }),
      configure: async (p: unknown) => void saved.push(p),
      list: async (o: string) => (listed.push(o), { tickets: [], fetchedAt: 0 }),
    },
  } as never

  let el: ReactNode
  function Host() {
    el = Work({ client, item: undefined, setItem() {}, close() {}, openChat() {}, start() {}, factory() {}, ...acts })
    return <text>work</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await act(async () => {
    await Bun.sleep(60)
    await s.renderOnce()
  })
  expect(
    all(el)
      .find((e) => e.type === Select)!
      .props.options.map((o: { value: string }) => o.value),
  ).toContain(`o:${k}`)
  expect(all(el).some((e) => e.props.name === 'scope')).toBe(false)

  await act(async () =>
    all(el)
      .find((e) => e.type === Select)!
      .props.onChange(`o:${k}`),
  )
  await frame()
  const seg = all(el).find((e) => e.props.name === 'scope')!
  await act(async () => seg.props.onChange('all'))
  await frame()
  expect(saved).toEqual([{ repos: { [k]: { tracker: 'jira', project: 'WKS', scope: 'all' } } }])
  expect(listed).toEqual(['git@gitlab.com:me/legacy.git'])
  s.renderer.destroy()
})

test('the ticket page: an answer goes to the wait it shows, and the need goes with it; a blocker opens its page', async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadTickets(async () => ({ tickets: [], fetchedAt: 0 }), 'x') // a tracker set up
  let it = item()
  const asked = it
  const answered: unknown[] = [],
    opened: string[] = []
  const list = () => ({
    items: [it],
    log,
    projects: {},
    causes: [],
    offers: [],
  })
  const client = {
    tickets: { config: async () => ({ repos: {} }), view: async () => view },
    call: async (h: string, m: string, p: any) => {
      return m === 'factory.list'
        ? list()
        : m === 'factory.act'
          ? (answered.push(p), (it = item({ asking: null })))
          : (mock.call as any)(h, m, p)
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    const [k, setK] = useState<string | undefined>('DD-29')
    return page(
      Work({
        client,
        item: k,
        setItem: (x) => (x && opened.push(x), setK(x)),
        close() {},
        openChat() {},
        start() {},
        factory() {},
        ...acts,
      }),
      (x) => (el = x),
    )
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(20)
      await s.renderOnce()
    })
  await frame()
  const by = (k: string) => all(el).filter((e) => e.props[k] !== undefined)

  // needs you: the builder's question, answered in place; gone on the next read
  expect(by('data-need').map((e) => e.props['data-need'])).toEqual(['question'])
  // the question's own card (chat/cards.tsx LineQuestion, as Needs you's), its field and button
  let qel: ReactNode
  const q = await draw(LineQuestion, all(el).find((e) => e.type === LineQuestion)!.props, (x) => (qel = x))
  const qframe = () =>
    act(async () => {
      await Bun.sleep(20)
      await q.renderOnce()
    })
  const field = () => all(qel).find((e) => e.type === 'input')!,
    button = () => all(qel).find((e) => e.type === 'button')!
  await act(async () => field().props.onChange({ target: { value: 'fork it' } }))
  await qframe()
  await act(async () => button().props.onClick())
  await qframe()
  await frame()
  expect(answered).toEqual([
    { project: 'p1', key: 'DD-29', wait: waitIdOf(asked, 'answer'), act: { do: 'answer', text: 'fork it' } },
  ])
  q.renderer.destroy()
  expect(by('data-need')).toEqual([])

  // a dispute: the note begun on the Factory page stands here and goes with the answer
  const dispute = {
    kind: 'dispute',
    by: 'human',
    id: 'd1',
    criterion: 'c1',
    text: 'two runs green',
    why: 'one will do',
  }
  it = { ...item({ asking: null }), waits: [dispute as Need] }
  await typeNote('local/p1/DD-29/dispute', 'both runs count', 'd1')
  await act(async () => void (await readFactory((async () => list()) as never, 'local')))
  await frame()
  let form: ReactNode
  const d = await draw(
    Answer,
    all(all(el).find((e) => e.type === Dispute)!.props.foot).find((e) => e.type === Answer)!.props,
    (x) => (form = x),
  )
  expect(all(form).find((e) => e.type === 'input')!.props.value).toBe('both runs count')
  const keep = all(form).find((e) => e.type === 'button')!
  await act(async () => keep.props.onClick())
  await frame()
  expect(answered.at(-1)).toMatchObject({ wait: 'd1', act: { do: 'keep', note: 'both runs count' } })
  d.renderer.destroy()
  expect(by('data-need')).toEqual([])
  await act(async () => by('data-blocker')[0]!.props.onClick())
  await frame()
  expect(opened).toEqual(['DD-27'])
  expect(by('data-item')[0]!.props['data-item']).toBe('DD-27') // a key no card has: its page all the same
  s.renderer.destroy()
  setLinks({ labs: [] })
})

test('a drop on Merged asks, then merges the PR of that card', async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadPrs(mock, 'local', asProjectId('p1'))
  const listed = await mockTickets().list()
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) await loadTickets(async () => listed, p.origin)
  const calls: [string, unknown][] = []
  const client = {
    tickets: { config: async () => ({ repos: {} }) },
    call: (h: string, m: string, p: any) => (
      calls.push([m, p]),
      m === 'pr.merge' ? Promise.resolve({}) : (mock.call as any)(h, m, p)
    ),
  } as never // the mock's merge would stay merged for the next test
  let el: ReactNode
  function Host() {
    el = Work({ client, item: undefined, setItem() {}, close() {}, openChat() {}, start() {}, factory() {}, ...acts })
    return <text>work</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(10)
      await s.renderOnce()
    })
  await act(async () => {
    await Bun.sleep(60)
    await s.renderOnce()
  })
  const cardOf = (k: string) => all(el).find((e) => e.type === 'article' && e.props['data-key'] === k)!
  const colOf = (k: string) => all(el).find((e) => e.props['data-col'] === k)!
  // drag ENG-151: the merged column accepts
  await act(async () => cardOf('ENG-151').props.onDragStart({ dataTransfer: { setData() {} } }))
  await frame()
  let prevented = false
  await act(async () => colOf('merged').props.onDragOver({ preventDefault: () => (prevented = true) }))
  await frame()
  expect(prevented).toBe(true)
  await act(async () => colOf('merged').props.onDrop({ preventDefault() {}, clientX: 0, clientY: 0 }))
  await frame()
  expect(calls.some(([m]) => m === 'pr.merge')).toBe(false) // asked first
  await yes('Merge')
  await frame()
  expect(calls.find(([m]) => m === 'pr.merge')?.[1]).toEqual({ project: 'p1', number: 46 })
  s.renderer.destroy()
  setLinks({ labs: [] })
})

test('⌫ on a card archives its workspaces alone, a busy one after one confirm; no second merge while one is under way', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadPrs(mock, 'local', asProjectId('p1'))
  const listed = await mockTickets().list()
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) await loadTickets(async () => listed, p.origin)
  const loc = state.hosts.find((h) => h.name === 'local')!,
    f = loc.workspaces.find((w) => w.id === 'f00d')!
  const two = { ...f, id: asWorkspaceId('f00d2'), name: 'f00d2', branch: 'eng-142-again' } // ENG-142: two live workspaces
  state.hosts = state.hosts.map((h) => (h === loc ? { ...h, workspaces: [...h.workspaces, two] } : h))
  let merged = () => {}
  const client = {
    tickets: { config: async () => ({ repos: {} }) },
    call: (h: string, m: string, p: any) =>
      m === 'pr.merge' ? new Promise<void>((r) => (merged = r)) : (mock.call as any)(h, m, p),
  } as never
  const chats: string[] = [],
    archived: string[] = []
  // a busy workspace: archiveWs hands the board its question, then forces
  const archive = async (
    _h: unknown,
    w: { id: string },
    ask?: (text: string, label: string, act: () => Promise<unknown>) => void,
  ) => ask!('busy, archive anyway?', 'Archive anyway', async () => void archived.push(w.id))
  let el: ReactNode
  function Host() {
    el = Work({
      client,
      item: undefined,
      setItem() {},
      close() {},
      openChat: (_h, s) => void chats.push(s.id),
      start() {},
      factory() {},
      ...acts,
      archive: archive as never,
    })
    return <text>work</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(10)
      await s.renderOnce()
    })
  await act(async () => {
    await Bun.sleep(60)
    await s.renderOnce()
  })
  const cardOf = (k: string) => all(el).find((e) => e.type === 'article' && e.props['data-key'] === k)!
  const key = (k: string, e: object) =>
    act(async () =>
      cardOf(k).props.onKeyDown({
        preventDefault() {},
        currentTarget: { getBoundingClientRect: () => ({}) },
        target: null,
        ...e,
      }),
    )

  // a workspace line opens its chat
  await act(async () =>
    all(cardOf('ENG-142').props.children)
      .find((e) => e.props.className === 'link meta trunc')!
      .props.onClick(),
  )
  expect(chats.length).toBe(1)

  // ⌫ on a focused card archives; the busy one asks
  await key('ws:local/b004', { key: 'Backspace' })
  await frame()
  await yes('Archive anyway')
  await frame()
  expect(archived).toEqual(['b004'])
  // several busy: asked once, all of them forced; a held key's repeats do nothing
  await key('ENG-142', { key: 'Backspace', repeat: true })
  await frame()
  expect(asked).toEqual([])
  await key('ENG-142', { key: 'Backspace' })
  await frame()
  expect(asked.length).toBe(1)
  await yes('Archive anyway')
  await frame()
  expect(archived).toEqual(['b004', 'f00d', 'f00d2'])

  // merge from the menu: confirmed, then under way until it settles
  await act(async () =>
    (cardOf('ENG-151').props.onContextMenu() as { label: string; act: () => void }[])
      .find((x) => x?.label === 'Merge #46…')!
      .act(),
  )
  await frame()
  await yes('Merge') // the merge hangs till merged()
  await frame()
  const busy = (cardOf('ENG-151').props.onContextMenu() as { label: string; disabled?: boolean }[]).find(
    (x) => x?.label === 'Merge #46…',
  )!
  expect(busy.disabled).toBe(true) // under way: no second merge
  await act(async () => merged())
  s.renderer.destroy()
})

test("the ticket's dialogue: a message goes to its builder, shows in the thread and leaves the dispute open", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const read = async () => (await mock.call('local', 'factory.list', {})).items.find((x) => x.key === 'ENG-167')!
  const i = await read()
  let el: ReactNode, form: ReactNode
  const s = await draw(
    TicketTalk,
    {
      client: mock,
      host: 'local',
      i,
      need: needOf(i),
      sessions: state.hosts[0]!.sessions,
      off: false,
      children: 'NEED',
    },
    (x) => (el = x),
  )
  const frame = (r: typeof s) =>
    act(async () => {
      await Bun.sleep(60)
      await r.renderOnce()
    })
  await frame(s)
  const w = await testRender(
    <Probe
      f={all(el).find((e) => 'owed' in (e.props as object))!.type as never}
      p={all(el).find((e) => 'owed' in (e.props as object))!.props}
      keep={(x) => (form = x)}
    />,
    { width: 20, height: 2 },
  )
  const field = () => all(form).find((e) => e.type === 'textarea')!
  await act(async () => field().props.onChange({ target: { value: 'Mind the header.' } }))
  await frame(w)
  await act(async () =>
    all(form)
      .find((e) => e.type === 'form')!
      .props.onSubmit({ preventDefault() {} }),
  )
  await frame(w)
  expect(field().props.value).toBe('')
  const said = await mock.call('local', 'factory.talk', { project: i.project, key: i.key })
  expect(said.at(-1)).toMatchObject({ kind: 'said', to: 'builder', text: 'Mind the header.' })
  expect((await read()).waits.map((x) => x.kind)).toContain('dispute')
  w.renderer.destroy()
  s.renderer.destroy()
})
