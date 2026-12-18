import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { item, log, view } from '../client/lane-fixture.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { scope } from '../client/scope.ts'
import { key, loadPrs, loadTickets, select, state } from '../client/store.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { until } from '../test-hostd.ts'
import { LineQuestion } from './chat-cards.tsx'
import { all } from './factory-harness.tsx'
import { setLinks } from './models.tsx'
import { boardDialogEsc } from './overlay.ts'
import { Select } from './ui/menu.tsx'
import { Pips, Work } from './work.tsx'

// The board's hooks run in OpenTUI's test renderer (as strip.test's); its tree is read, and its rows pressed, without a
// DOM. document: MenuButton's popover listeners only.
;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }

// The item's page is a component of its own (its hooks): rendered by Probe, its tree kept as the board's is.
function Probe({ f, p, keep }: { f: (p: object) => ReactNode; p: object; keep: (x: ReactNode) => void }) {
  keep(f(p))
  return <text>page</text>
}
const acts = {
  archive: async () => {},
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
  const html = renderToStaticMarkup(el as ReactElement)
  expect(html).toContain('$4.00') // ENG-142's two branches
  expect(html).toContain('idle, no commits yet') // ENG-142's status in words
  // A tracker state that repeats the column goes (ENG-142's In Progress), another stays (API-91's In Review in Needs you);
  // a merged card does not say merged again.
  const card = (k: string) => renderToStaticMarkup(all(el).find((e) => e.props['data-key'] === k) as ReactElement)
  expect(card('ENG-142')).not.toContain('In Progress')
  expect(card('API-91')).toContain('In Review')
  expect(card('pr:o:github.com/me/demo#40')).not.toContain('>merged<')
  // The project filter lists the projects cards belong to (groups() makes new objects per call: compared by key).
  const opts = all(el)
    .find((e) => e.type === Select)!
    .props.options.map((o: { value: string }) => o.value)
  expect(opts).toContain('o:github.com/me/demo')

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
  expect([seg.props.value, seg.props.options.map((o: { label: string }) => o.label)]).toEqual([
    '',
    ['Mine', 'Mine + unassigned', "Everyone's"],
  ])
  await act(async () => seg.props.onChange('all'))
  await frame()
  expect(saved).toEqual([{ repos: { [k]: { tracker: 'jira', project: 'WKS', scope: 'all' } } }])
  expect(listed).toEqual(['git@gitlab.com:me/legacy.git'])
  s.renderer.destroy()
})

test('the ticket page: blockers, criteria verdicts, the rail in time order; the needs-you banner until answered', async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadTickets(async () => ({ tickets: [], fetchedAt: 0 }), 'x') // a tracker set up
  let it = item()
  const answered: unknown[] = [],
    opened: string[] = []
  const list = () => ({
    items: [it],
    log,
    halted: {},
    next: 'empty',
    paused: [],
    decisions: [],
    configured: {},
    admission: {},
    lessons: [],
  })
  const client = {
    tickets: { config: async () => ({ repos: {} }), view: async () => view },
    call: async (h: string, m: string, p: any) => {
      if (m === 'factory.answer' && !answered.length)
        throw (answered.push('refused'), new Error("the line's question is closed")) // the first: refused
      return m === 'factory.list'
        ? list()
        : m === 'factory.answer'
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
  const html = () => renderToStaticMarkup(el as ReactElement)
  const by = (k: string) => all(el).filter((e) => e.props[k] !== undefined)

  // blocked by: DD-27 open (red, its status and title), DD-28 done; a click opens the blocker's page
  expect(by('data-blocker').map((e) => [e.props['data-blocker'], e.props['data-open'], e.props.className])).toEqual([
    ['DD-27', true, 'chip err'],
    ['DD-28', false, 'chip ok'],
  ])
  expect(html()).toContain('In Progress</span><span class="muted trunc">pr.test.ts over 5 s per test')
  expect(html()).toContain('the merge waits until DD-27 is done')
  // criteria: the latest verdict each, the failed one with its reason
  expect(by('data-crit').map((e) => e.props['data-crit'])).toEqual(['pass', 'pass', 'fail', 'none', 'pass'])
  expect(html()).toContain('no test fails on the old code')
  expect(by('data-criteria')[0]!.props.children).toEqual([3, '/', 5])
  // subtasks with their pips, the checklist's progress
  expect(by('data-sub').map((e) => e.props['data-sub'])).toEqual(['DD-41', 'DD-42'])
  expect(
    all(el)
      .filter((e) => e.type === Pips)
      .map((e) => e.props.ps.map((x: string) => x || '-').join('')),
  ).toEqual(['dw-x----', 'dc------', 'dddddddd']) // the item asks you: w
  expect(by('data-checklist')[0]!.props['data-checklist']).toBe('2/3')
  // the rail: in time order, run 1 folded, what is ahead dashed; before the task in the markup (a narrow window)
  expect(by('data-station').map((e) => `${e.props['data-station']}:${e.props['data-mark']}`)).toEqual([
    'in:d',
    'run:x',
    'run:w', // it asks you
    'check:d',
    'reviewers:x',
    'check:f',
    'reviewers:f',
    'review:f',
    'pr:f',
    'merge:f',
    'release:f',
  ])
  expect(html().indexOf('wi-rail')).toBeLessThan(html().indexOf('wi-task'))
  // needs you: the builder's question, answered in place; gone on the next read
  expect(by('data-need').map((e) => e.props['data-need'])).toEqual(['asking'])
  // the question's own card (chat-cards.tsx LineQuestion, as Needs you's), its field and button: refused, the text stays
  let qel: ReactNode
  const q = await testRender(
    <Probe
      f={LineQuestion as never}
      p={all(el).find((e) => e.type === LineQuestion)!.props}
      keep={(x) => (qel = x)}
    />,
    { width: 20, height: 2 },
  )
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
  expect(answered).toEqual(['refused'])
  expect(field().props.value).toBe('fork it')
  await act(async () => button().props.onClick())
  await qframe()
  await frame()
  expect(answered).toEqual(['refused', { project: 'p1', key: 'DD-29', text: 'fork it' }])
  expect(field().props.value).toBe('')
  q.renderer.destroy()
  expect(by('data-need')).toEqual([])
  await act(async () => by('data-blocker')[0]!.props.onClick())
  await frame()
  expect(opened).toEqual(['DD-27'])
  expect(by('data-item')[0]!.props['data-item']).toBe('DD-27') // a key no card has: its page all the same
  s.renderer.destroy()
  setLinks({ labs: [] })
})

// DD-68: the run's PR's review rounds (factory.reviews) a station each, its findings at file:line with their status and
// the reviewer's conversation; once released, the release station names the version.
test("the ticket page: review rounds with sha and findings, the reviewer chat; the release station's version", async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadTickets(async () => ({ tickets: [], fetchedAt: 0 }), 'x')
  const at = log.at(-1)!.ts,
    pr = {
      ...log[0]!,
      run: 2,
      ts: at + 60_000,
      from: 'reviewing' as const,
      to: 'pr' as const,
      reason: 'https://github.com/me/x/pull/7',
    }
  let it = item({ state: 'pr', asking: null }),
    rows = [...log, pr]
  const round = {
    round: 1,
    reviewer: 'codex-reviewer',
    sha: '9c41d02aa1b2c3d4e5f60718293a4b5c6d7e8f90',
    verdict: 'changes' as const,
    ts: at + 120_000,
    changed: null,
    url: 'https://github.com/me/x/pull/7#pullrequestreview-1',
    findings: [
      { path: 'src/export.ts', line: 41, text: 'legacy_id is dropped', status: 'fixed' as const, url: null },
      { path: 'src/export.test.ts', line: 12, text: 'no test covers 10k rows', status: 'open' as const, url: null },
    ],
  }
  let push = (_: unknown) => {}
  const client = {
    tickets: { config: async () => ({ repos: {} }), view: async () => view },
    call: async (h: string, m: string, p: any) =>
      m === 'factory.list'
        ? {
            items: [it],
            log: rows,
            halted: {},
            next: 'empty',
            paused: [],
            decisions: [],
            configured: {},
            admission: {},
            lessons: [],
          }
        : m === 'factory.reviews'
          ? [round]
          : (mock.call as any)(h, m, p),
    on: (f: (u: unknown) => void) => ((push = f), () => {}),
  } as never
  let el: ReactNode
  function Host() {
    return page(
      Work({ client, item: 'DD-29', setItem() {}, close() {}, openChat() {}, start() {}, factory() {}, ...acts }),
      (x) => (el = x),
    )
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(30)
      await s.renderOnce()
    })
  ;(await frame(), await frame())
  const html = () => renderToStaticMarkup(el as ReactElement)
  const stations = () =>
    all(el)
      .filter((e) => e.props['data-station'] !== undefined)
      .map((e) => `${e.props['data-station']}:${e.props['data-mark']}`)
  expect(stations().slice(-4)).toEqual(['pr:c', 'review:x', 'merge:f', 'release:f'])
  expect(html()).toContain('Review r1')
  expect(html()).toContain('CHANGES · codex-reviewer · 9c41d02 · 1 fixed · 1 open')
  expect(html()).toMatch(
    /data-status="open"><span class="badge line">open<\/span><span class="what">no test covers 10k rows<\/span><span class="loc mono">src\/export\.test\.ts:12</,
  )
  expect(html()).toMatch(/data-status="fixed">.*src\/export\.ts:41/)
  expect(html()).toContain(`href="https://github.com/me/x/pull/7#pullrequestreview-1"`)
  expect(html()).toContain('reviewer chat')
  // merged and released: at the release station, held (D4), with its version
  ;((it = item({ state: 'merged', asking: null, release: 'v0.2.95' })),
    (rows = [...rows, { ...pr, ts: at + 180_000, from: 'pr', to: 'merged', reason: 'a'.repeat(40) }]))
  push({ type: 'factory', host: 'local', project: it.project }) // its host's push: the page reads its list again
  await until(async () => (await frame(), /v0\.2\.95/.test(html())), 5000, "the page's next factory.list")
  expect(stations().filter((x) => x.startsWith('release'))).toEqual(['release:h'])
  expect(html()).toMatch(/data-station="release"[^>]*>.*?v0\.2\.95/)
  s.renderer.destroy()
  setLinks({ labs: [] })
}, 15_000)

test("a card's right-click menu by what it has; a drop is its column's action: merge asks, then merges", async () => {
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
  const labels = (k: string) =>
    (cardOf(k).props.onContextMenu() as ({ label: string } | null)[]).map((x) => x?.label ?? '—')

  expect(labels('API-88')).toEqual(['Open', 'Start work', 'To the line', 'Open ticket', '—', 'Copy key'])
  expect(labels('ENG-151')).toEqual([
    'Open',
    'Start work',
    'To the line',
    'Open ticket',
    'Open #46 on GitHub',
    'Merge #46…',
    '—',
    'Copy key',
  ]) // a PR, no workspace
  expect(labels('ws:local/a3f9').at(-1)).toBe('Archive workspace') // #42's: no ticket, a live workspace

  // drag ENG-151: the merged column accepts (its hint once hovered), the others refuse
  await act(async () => cardOf('ENG-151').props.onDragStart({ dataTransfer: { setData() {} } }))
  await frame()
  expect(cardOf('ENG-151').props.className).toContain('is-source')
  expect([colOf('merged').props.className, colOf('backlog').props.className]).toEqual(['col drop-ok', 'col drop-no'])
  let prevented = false
  await act(async () => colOf('merged').props.onDragOver({ preventDefault: () => (prevented = true) }))
  await frame()
  expect(prevented).toBe(true)
  expect(colOf('merged').props.className).toBe('col drop-ok over')
  expect(renderToStaticMarkup(el as ReactElement)).toContain('Release to merge #46')
  await act(async () => colOf('merged').props.onDrop({ preventDefault() {}, clientX: 0, clientY: 0 }))
  await frame()
  const dialog = all(el).find((e) => e.props.label === 'Merge')!
  expect(calls.some(([m]) => m === 'pr.merge')).toBe(false) // asked first
  await act(async () => dialog.props.act())
  await frame()
  expect(calls.find(([m]) => m === 'pr.merge')?.[1]).toEqual({ project: 'p1', number: 46 })
  s.renderer.destroy()
  setLinks({ labs: [] })
})

test("the board's keys, folded columns, the ws line, a pending merge and a busy archive's confirm on the board", async () => {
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
  // a busy workspace: archiveWs asks through the board's confirm, then forces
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
  const html = () => renderToStaticMarkup(el as ReactElement)

  // column headers: dot, name, count, the rule as the tooltip
  const h = all(el).find((e) => e.props.className === 'col-h' && e.props.title === 'PR open')!
  expect(
    all(h.props.children)
      .map((e) => e.props.className)
      .filter(Boolean),
  ).toEqual(['dot gh-open', 'meta'])
  // a workspace line opens its chat
  await act(async () =>
    all(cardOf('ENG-142').props.children)
      .find((e) => e.props.className === 'link meta trunc')!
      .props.onClick(),
  )
  expect(chats.length).toBe(1)

  // ⌫ on a focused card archives; the busy one asks on the board, which stays
  await key('ws:local/b004', { key: 'Backspace' })
  await frame()
  const dialog = all(el).find((e) => e.props.label === 'Archive anyway')!
  expect(dialog.props.text).toBe('busy, archive anyway?')
  await act(async () => (dialog.props.close(), dialog.props.act())) // as its button: closed, then the act
  await frame()
  expect(archived).toEqual(['b004'])
  // several busy: asked once, all of them forced; a held key's repeats do nothing
  await key('ENG-142', { key: 'Backspace', repeat: true })
  await frame()
  expect(all(el).some((e) => e.props.label === 'Archive anyway')).toBe(false)
  await key('ENG-142', { key: 'Backspace' })
  await frame()
  const both = all(el).filter((e) => e.props.label === 'Archive anyway')
  expect(both.length).toBe(1)
  expect(both[0]!.props.text).toContain('agents or terminals are running')
  await act(async () => (both[0]!.props.close(), both[0]!.props.act()))
  await frame()
  expect(archived).toEqual(['b004', 'f00d', 'f00d2'])

  // merge from the menu: confirmed, then pending (hatched, spinner, words) until it settles
  await act(async () =>
    (cardOf('ENG-151').props.onContextMenu() as { label: string; act: () => void }[])
      .find((x) => x?.label === 'Merge #46…')!
      .act(),
  )
  await frame()
  await act(
    async () =>
      void all(el)
        .find((e) => e.props.label === 'Merge')!
        .props.act(),
  ) // the merge hangs till merged()
  await frame()
  expect(cardOf('ENG-151').props.className).toContain('pending')
  expect(html()).toContain('Merging #46…')
  const busy = (cardOf('ENG-151').props.onContextMenu() as { label: string; disabled?: boolean }[]).find(
    (x) => x?.label === 'Merge #46…',
  )!
  expect(busy.disabled).toBe(true) // under way: no second merge
  await act(async () => merged())
  await act(async () => {
    await Bun.sleep(80)
    await s.renderOnce()
  }) // then the PR list, asked again
  expect(cardOf('ENG-151').props.className).not.toContain('pending')

  // an empty column folds to a strip; a click opens it, its − folds it again
  await act(async () =>
    all(el)
      .find((e) => e.type === 'input' && e.props.type === 'search')!
      .props.onChange({ target: { value: 'API-88' } }),
  )
  await frame()
  const strip = () => all(el).find((e) => e.props.className === 'col-strip' && e.props.title?.startsWith('Merged'))
  expect(strip()).toBeDefined()
  await act(async () => strip()!.props.onClick())
  await frame()
  expect(strip()).toBeUndefined()
  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'col-fold')!
      .props.onClick(),
  )
  await frame()
  expect(strip()).toBeDefined()
  s.renderer.destroy()
})

// DD-55: the page's delivered document is Needs you's DocCard (facts.test), its document in full.
test("the ticket page: a delivered document is the Factory's DocCard, with the document", async () => {
  setLinks({ labs: ['factory'] })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  await scope.emit('lists.reset')
  await loadTickets(async () => ({ tickets: [], fetchedAt: 0 }), 'x')
  const it = item({
    state: 'delivered',
    acceptor: 'human',
    asking: null,
    dispute: null,
    result: 'Cache the lookup per request.',
  })
  const client = {
    tickets: { config: async () => ({ repos: {} }), view: async () => view },
    call: async (h: string, m: string, p: any) =>
      m === 'factory.list'
        ? {
            items: [it],
            log,
            halted: {},
            next: 'empty',
            paused: [],
            decisions: [],
            configured: {},
            admission: {},
            lessons: [],
          }
        : (mock.call as any)(h, m, p),
    on: () => () => {},
  } as never
  let el: ReactNode
  const Host = () =>
    page(
      Work({ client, item: 'DD-29', setItem() {}, close() {}, openChat() {}, start() {}, factory() {}, ...acts }),
      (x) => (el = x),
    )
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(20)
    await s.renderOnce()
  })
  await act(async () => {
    await Bun.sleep(20)
    await s.renderOnce()
  })
  const h = renderToStaticMarkup(el as ReactElement)
  expect(h).toContain('class="decision fac-doc-card"')
  expect(h).toContain(
    `<span class="fac-untrusted">Document by the line&#x27;s agent: untrusted text, shown, never run.</span><div class="fac-doc">`,
  )
  expect(h).toContain('Cache the lookup per request.')
  expect(h).toContain('>Accept</button>')
  s.renderer.destroy()
})

// Esc on the board: a dialog of its own (in .modal) takes it, the board stays; elsewhere or on another view it is the board's.
test("Esc in the board's own dialog is the dialog's: the board stays", () => {
  const inModal = { closest: (q: string) => (q === '.modal' ? {} : null) } as never,
    outside = { closest: () => null } as never
  expect([
    boardDialogEsc({ k: 'work' }, inModal),
    boardDialogEsc({ k: 'work' }, outside),
    boardDialogEsc({ k: 'keys' }, inModal),
    boardDialogEsc(null, inModal),
  ]).toEqual([true, false, false, false])
})
