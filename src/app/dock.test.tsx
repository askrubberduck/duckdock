import { afterAll, expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { scope } from '../client/scope.ts'
import type { ClientUpdate } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { HostError, type Workspace, type WorkspaceTerm } from '../protocol.ts'
import { tmuxNew } from '../tmux.ts'
import { Dock, type DockWs, type Docked, runRow, ScriptRow, scriptDone, Side, useDock, useScripts } from './dock.tsx'
import { syncLoadout } from './models.tsx'
import { Panel } from './panel-fixture.tsx'
import { Activity } from './pr-activity.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { asRemote } from './tauri.ts'
import { LogView, Term } from './term.tsx'
import { Tab } from './ui/ui.tsx'

// The dock's state runs in OpenTUI's test renderer (its hook is renderer-agnostic); Dock itself is a plain function of
// that state, so its tree is read, and its buttons pressed, without a DOM.
const calls: [string, unknown][] = []
const ptys: string[][] = []
const fails = new Set<string>()
let there: WorkspaceTerm[] = [] // host.terms
const client = {
  call: async (_h: string, m: string, p: unknown) => (
    calls.push([m, p]),
    fails.has(m) && !(p as { force?: true }).force
      ? Promise.reject(new HostError('busy', 'bun'))
      : m === 'script.list'
        ? { run: [] }
        : m === 'host.terms'
          ? { terms: there }
          : {}
  ),
  on: () => () => {},
  openPty: async (_h: string, argv: string[]) => (ptys.push(argv), { write() {}, resize() {}, close() {} }),
} as never
// dock.run's waitPort leaves a minute's wait on local's ports: another file in this process would see it
afterAll(() => scope.emit('scriptPorts.expire', { at: Infinity }))
const w1: DockWs = { host: 'local', id: asWorkspaceId('w1'), dir: '/src/w1' }
const ws = (x: DockWs): Workspace => ({
  id: x.id,
  dir: x.dir,
  projectId: asProjectId('p'),
  name: x.id,
  mode: 'worktree',
  repoPath: x.dir,
  branch: null,
  baseBranch: null,
})

async function mount(at: DockWs) {
  let d!: Docked,
    refreshed = 0,
    setAt = (_: DockWs) => {},
    setList = (_: WorkspaceTerm[] | null) => {}
  const asked: [string, () => Promise<unknown>][] = []
  function Host() {
    const [cur, set] = useState(at)
    setAt = set
    const [list, put] = useState<WorkspaceTerm[] | null>(null)
    setList = put
    d = useDock(
      client,
      cur,
      () => refreshed++,
      () => {},
      0,
      list,
      (name, end) => asked.push([name, end]),
    )
    return <text>dock</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await frame()
  return {
    get d() {
      return d
    },
    get refreshed() {
      return refreshed
    },
    frame,
    asked,
    list: async (x: WorkspaceTerm[]) => (await act(async () => setList(x)), await frame()),
    move: async (x: DockWs) => (setAt(x), await frame()),
    tree: (x = w1) => Dock({ client, d, host: x.host, ws: ws(x), tick: 0 }),
    side: (panel: ReactNode) =>
      renderToStaticMarkup(
        <Side
          client={client}
          d={d}
          host="local"
          ws={ws(w1)}
          tick={0}
          open={prefs().sideOpen} // main.tsx's rightOpen on a wide desktop
          panel={panel}
        />,
      ),
    done: () => s.renderer.destroy(),
  }
}
// The elements in a tree (component elements are not expanded).
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}
const labels = (n: ReactNode) =>
  all(n)
    .filter((e) => e.type === Tab)
    .map((e) => String(e.props.children))
const plus = (n: ReactNode) => all(n).find((e) => e.props.label === t('dock.newTerm'))!

test("the dock shows a workspace's Run tab (setup and run scripts in one); + opens a terminal tab in its dir, + again a second", async () => {
  const m = await mount(w1)
  expect(labels(m.tree())).toEqual(['Run'])
  const parts = () => all(m.tree()).flatMap((e) => (e.props.stop && e.props.ws ? [[e.props.host, e.props.ws.id]] : []))
  expect(parts()).toEqual([['local', 'w1']])
  await act(async () => plus(m.tree()).props.onClick())
  await m.frame()
  expect(parts()).toEqual([]) // a terminal shows instead
  await act(async () => plus(m.tree()).props.onClick())
  await m.frame()
  expect(labels(m.tree())).toEqual(['Run', 'shell 1', 'shell 2'])
  expect(m.d.tab).toBe(m.d.mine[1]!.tid) // the new one shows
  const html = renderToStaticMarkup(m.tree())
  expect(html).toContain('class="dock"')
  expect(
    all(m.tree())
      .filter((e) => e.props.argv)
      .map((e) => [e.props.argv, e.props.active]),
  ).toEqual([
    [tmuxNew('dd-w1-1', '/src/w1'), false],
    [tmuxNew('dd-w1-2', '/src/w1'), true],
  ])
  m.done()
})

// The Ports tab (client/ports.ts, hostd host.ports): shown while the workspace listens, its pane lists the ports;
// the last port gone, the dock is back on Run.
test('the dock shows a Ports tab while its workspace listens, and goes back to Run when it stops', async () => {
  const m = await mount(w1)
  const ports = [{ workspace: ws(w1).id, port: 5173, name: 'vite', pid: 7, script: 'dev' }]
  const tree = (p = ports) => Dock({ client, d: m.d, host: w1.host, ws: ws(w1), ports: p, tick: 0 })
  const tab = all(tree()).find((e) => e.type === Tab && String(e.props.children).startsWith(t('dock.ports')))!
  await act(async () => tab.props.onClick())
  await m.frame()
  expect(m.d.tab).toBe('ports')
  expect(all(tree()).some((e) => e.props.ports === ports && e.props.host === w1.host)).toBe(true) // its pane
  expect(all(tree([])).some((e) => e.type === Tab && e.props.on && String(e.props.children) === t('dock.run'))).toBe(
    true,
  )
  m.done()
})

const ended = () => calls.filter(([m]) => m === 'term.kill').map(([, p]) => (p as { n: number }).n)
test('closing a terminal tab ends its terminal; one whose shell exited just goes; numbers are reused', async () => {
  const m = await mount(w1)
  await act(async () => (await m.d.add(), await m.d.add()))
  await m.frame()
  const [a, b] = m.d.mine
  calls.length = 0
  await act(async () => m.d.close(a!))
  await m.frame()
  expect(ended()).toEqual([1])
  await act(async () => m.d.close(b!, true))
  await m.frame()
  expect(ended()).toEqual([1])
  expect(m.d.tab).toBe('run')
  await act(async () => await m.d.add())
  await m.frame()
  expect(labels(m.tree())).toEqual(['Run', 'shell 1'])
  m.done()
})

// After a restart the host's list is all the dock has: its terminals come back as tabs, attached once shown.
test("the host's terminals are tabs; one attaches when shown, asks before it ends while its program runs, and goes with the list", async () => {
  const m = await mount(w1)
  const term = (n: number, name: string, busy = false) => ({ workspace: w1.id, n, name, busy, at: 0 })
  const shown = () => all(m.tree()).flatMap((e) => (e.props.argv ? [e.props.argv] : []))
  await m.list([term(1, 'zsh'), term(2, 'bun', true), term(4, 'zsh')])
  expect(labels(m.tree())).toEqual(['Run', 'zsh 1', 'bun', 'zsh 4'])
  expect(shown()).toEqual([])
  await act(async () => m.d.show(m.d.mine[1]!.tid))
  await m.frame()
  expect(shown()).toEqual([tmuxNew('dd-w1-2', '/src/w1')])
  calls.length = 0
  fails.add('term.kill') // busy, as hostd sees it now
  await act(async () => m.d.close(m.d.mine[1]!))
  await m.frame()
  expect(m.asked[0]![0]).toBe('bun')
  expect(labels(m.tree())).toContain('bun') // not ended yet
  await act(async () => void (await m.asked[0]![1]()))
  await m.frame()
  fails.clear()
  expect(calls.filter(([x]) => x === 'term.kill').map(([, p]) => (p as { force?: true }).force)).toEqual([
    undefined,
    true,
  ])
  await m.list([term(1, 'zsh'), term(2, 'bun', true), term(4, 'zsh')]) // read before it ended: no tab again
  expect(labels(m.tree())).toEqual(['Run', 'zsh 1', 'zsh 4'])
  await m.list([term(4, 'vim', true)]) // ended on another device
  expect(labels(m.tree())).toEqual(['Run', 'vim'])
  // a new one's number is free on the host, though this client has not read its list; an ended one's × ends nothing
  there = [term(1, 'zsh'), term(2, 'zsh'), term(4, 'vim', true)]
  await act(async () => await m.d.add())
  await m.frame()
  const made = m.d.mine.at(-1)!
  expect(made.n).toBe(3)
  await act(async () => m.d.end(made))
  await m.frame()
  calls.length = 0
  await act(async () => m.d.close(m.d.mine.at(-1)!))
  expect(ended()).toEqual([])
  there = []
  m.done()
})

test("another workspace shows its own tabs; the first one's terminals stay mounted, hidden", async () => {
  const m = await mount(w1)
  await act(async () => await m.d.add())
  await m.frame()
  const w2 = { host: 'local', id: asWorkspaceId('w2'), dir: '/src/w2' }
  await m.move(w2)
  expect(m.d.tab).toBe('run')
  expect(labels(m.tree(w2))).toEqual(['Run'])
  expect(
    all(m.tree(w2))
      .filter((e) => e.props.argv)
      .map((e) => e.props.active),
  ).toEqual([false])
  await m.move(w1)
  expect(labels(m.tree())).toEqual(['Run', 'shell 1'])
  m.done()
})

// ⌘R is the run command (main.tsx): the default script's dock.run, or dock.stop while it runs.
test("⌘R's run and stop show the Run tab in an opened dock, then refresh", async () => {
  const m = await mount(w1)
  setPrefs({ sideOpen: false, dockMin: true })
  calls.length = 0
  await act(async () => void m.d.run('dev'))
  await m.frame()
  expect([m.d.tab, prefs().sideOpen, prefs().dockMin]).toEqual(['run', true, false])
  expect(calls).toEqual([['script.run', { workspace: 'w1', name: 'dev' }]])
  expect(m.refreshed).toBe(1)
  await act(async () => (m.d.add(), setPrefs({ sideOpen: false, dockMin: true })))
  await act(async () => void m.d.stop(['dev']))
  await m.frame()
  expect([m.d.tab, prefs().sideOpen, prefs().dockMin]).toEqual(['run', true, false])
  expect(calls.at(-1)).toEqual(['script.stop', { workspace: 'w1', name: 'dev' }])
  m.done()
})

test('the dock folds down to its tab row and back; folded, its terminals stay mounted', async () => {
  const m = await mount(w1)
  setPrefs({ dockMin: false })
  await act(async () => await m.d.add())
  setPrefs({ dockMin: true })
  expect(m.tree().props.className).toBe('dock min')
  expect(all(m.tree()).filter((e) => e.props.argv)).toHaveLength(1)
  setPrefs({ dockMin: false })
  expect(m.tree().props.className).toBe('dock')
  m.done()
})

// What main.tsx hands the Panel (its status, PR and changes).
const panelData = {
  shown: true,
  st: null,
  stErr: '',
  branch: null,
  stack: null,
  open: () => {},
  menu: { on: () => ({}), dots: () => null, file: () => [] },
  changes: { count: null, res: null, files: [], order: [] } as never,
  openFile: () => {},
}

test('outside git the right panel shows only Files and Status; a git tab left selected falls back to Files', () => {
  const html = renderToStaticMarkup(
    <Panel
      client={client}
      host="local"
      ws={ws(w1)}
      tick={0}
      tab="changes"
      setTab={() => {}}
      git={false}
      refresh={() => {}}
      {...panelData}
      pr={{ others: [], acts: {} as never }}
      confirm={() => {}}
    />,
  )
  const tabs = [
    ...html.matchAll(/<button type="button" role="tab" aria-selected="(\w+)" class="tab(?: on)?">([^<]+)<\/button>/g),
  ].map((x) => [x[2], x[1]])
  expect(tabs).toEqual([
    ['Files', 'true'],
    ['Status', 'false'],
  ])
})

// What a component that only reads hooks returns, before its children render.
function treeOf(draw: () => ReactNode) {
  let tree: ReactNode
  function Host() {
    tree = draw()
    return null
  }
  renderToStaticMarkup(<Host />)
  return all(tree)
}

// Catches: a Work item that nothing in the panel links, or a ⋯ where the Ticket tab links it.
test("the panel's ⋯ holds the work link only when no Ticket tab has it; else a Refresh button", () => {
  const work = { key: 'DD-1', open: () => {} },
    ticket = { key: 'DD-1', view: async () => ({}) as never }
  const acts = (o: Partial<Parameters<typeof Panel>[0]>) =>
    treeOf(() =>
      Panel({
        client,
        host: 'local',
        ws: ws(w1),
        tick: 0,
        tab: 'files',
        setTab() {},
        git: true,
        refresh() {},
        ...panelData,
        pr: { others: [], acts: {} as never },
        confirm() {},
        ...o,
      }),
    ).flatMap((e) =>
      e.props.label === t('menu.more')
        ? e.props.items().map((x: { label: string }) => x.label)
        : e.props.label === t('common.refresh')
          ? ['button']
          : [],
    )
  const menu = [t('common.refresh'), t('work.link', { key: 'DD-1' })]
  for (const [o, want] of [
    [{}, ['button']],
    [{ git: false }, ['button']],
    [{ work, ticket }, ['button']],
    [{ work, lane: <i /> }, ['button']],
    [{ work }, menu],
    [{ work, ticket, lane: <i />, git: false }, menu],
  ] as const)
    expect([Object.keys(o), acts(o)]).toEqual([Object.keys(o), [...want]])
})

// Catches: a PR comment deleted on GitHub without the question.
test("a PR comment's Delete asks first; only the confirm deletes it", async () => {
  const did: unknown[] = []
  let yes: () => unknown = () => {}
  const note = { id: 'n1', kind: 'comment', author: 'me', body: 'x', at: '2026-01-01T00:00:00Z' }
  const tree = treeOf(() =>
    Activity({
      pr: { number: 7 } as never,
      v: { viewer: 'me', notes: [note], threads: [], commits: [] } as never,
      act: async (m, p) => (did.push([m, p]), true),
      fix: undefined,
      confirm: (text, _label, act) => (did.push(text), (yes = act)),
      text: '',
      setText() {},
    }),
  )
  const del = tree.flatMap((e) =>
    e.props.label === t('menu.more') ? e.props.items().filter((x: { danger?: boolean } | null) => x?.danger) : [],
  )
  expect(del).toHaveLength(1)
  del[0].act()
  expect(did).toEqual([t('pr.deleteNoteConfirm')])
  await yes()
  expect(did.slice(1)).toEqual([['pr.noteDelete', { id: 'n1' }]])
})

// Another client started a script: only hostd's count on the workspace changes, and the list (the header's Run, the
// running strip) is fetched again.
test("the workspace's run scripts are re-listed when its count of running ones changes", async () => {
  let setRunning = (_: number | undefined) => {},
    list: unknown[] = []
  const lister = {
    call: async (_h: string, m: string) => (
      calls.push([m, null]),
      { run: [{ name: 'dev', running: calls.length > 1 }] }
    ),
  } as never
  function Host() {
    const [running, set] = useState<number | undefined>()
    setRunning = set
    list = useScripts(lister, { host: 'local', id: asWorkspaceId('w1'), running }, 0)
    return <text>scripts</text>
  }
  calls.length = 0
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await frame()
  expect([calls.length, list]).toEqual([1, [{ name: 'dev', running: false }]])
  await act(async () => setRunning(1))
  await frame()
  expect([calls.length, list]).toEqual([2, [{ name: 'dev', running: true }]])
  s.renderer.destroy()
})

// A run script is one row: its title (else its id), status, time and last output line; its command and log show once
// the row is clicked, the log's URLs as links.
test("a run script's row shows its title and last line, collapsed; a click expands it to the command and the linked log", () => {
  const dev = {
    name: 'dev',
    title: 'Dev server',
    command: 'bun run dev',
    default: true,
    running: false,
    code: 0,
    startedAt: 1_000,
    endedAt: 42_000,
  }
  const p = runRow(dev, 182_000)
  expect(p).toMatchObject({ name: 'Dev server', dot: 'ok', state: 'exit 0', time: '2m ago · took 41.0s' })
  const running = runRow({ ...dev, title: undefined, running: true, endedAt: undefined }, 84_000)
  expect(running).toMatchObject({ name: 'dev', dot: 'ok pulse' })
  setSystemTime(new Date(84_000))
  try {
    expect(renderToStaticMarkup(<>{running.time}</>)).toContain('1m 23.0s')
  } finally {
    setSystemTime()
  }
  let changed = 0
  const props = {
    id: 'local/w1/dev',
    host: 'local',
    changed: () => changed++,
    ...p,
    log: 'booting\nready on http://localhost:3000/a.\n\n',
  }
  const row = () => <ScriptRow {...props} />
  const click = () =>
    all(ScriptRow(props))
      .find((e) => e.props.className === 'script-head')!
      .props.onClick()
  let html = renderToStaticMarkup(row())
  expect(html).toContain('Dev server')
  expect(html).toContain('title="ready on http://localhost:3000/a."') // the last non-empty line
  expect(html).not.toContain('bun run dev')
  expect(html).not.toContain('term-log')
  click()
  expect(changed).toBe(1)
  html = renderToStaticMarkup(row())
  expect(html).toContain('<code class="mono">bun run dev</code>')
  expect(html).toContain('class="log term-log"') // the log in the terminal's look (term.tsx LogView), its URLs linked
  expect(all(ScriptRow(props)).find((e) => e.type === LogView)!.props.text).toBe(props.log)
  click() // collapses again
  expect(renderToStaticMarkup(row())).not.toContain('term-log')
})

test('a run script that ran 10 s or more notifies as it ends, unless stopped, setup or teardown, or turned off', () => {
  const u = { name: 'dev', code: 0, startedAt: 0, endedAt: 10_000 }
  expect(prefs().notify.script).toBe(true) // on by default
  expect(scriptDone(u, 'Dev server')).toBe('Dev server done')
  expect(scriptDone({ ...u, code: 2 }, 'Dev server')).toBe('Dev server failed (exit 2)')
  expect(scriptDone({ ...u, endedAt: 9_999 }, 'dev')).toBeNull()
  expect(scriptDone({ ...u, code: null }, 'dev')).toBeNull()
  expect(scriptDone({ ...u, name: 'setup' }, 'setup')).toBeNull()
  setPrefs({ notify: { ...prefs().notify, script: false } })
  expect(scriptDone(u, 'dev')).toBeNull()
  setPrefs({ notify: { ...prefs().notify, script: true } })
})

test('a paired phone: no terminal until the Mac allows it; then a list, one over the pane, and the list again as it ends', async () => {
  let emit = (_: ClientUpdate) => {}
  const stop = syncLoadout({ on: (fn) => ((emit = fn), () => true), setLoadout: async () => {} })
  const allow = (term: boolean) => act(async () => emit({ type: 'loadout', term }))
  asRemote(true)
  const wide = (globalThis as any).innerWidth
  ;(globalThis as any).innerWidth = 390
  const m = await mount(w1)
  const phone = () => all(Dock({ client, d: m.d, host: w1.host, ws: ws(w1), tick: 0, phone: true }))
  const add = () => phone().some((e) => e.props.label === t('dock.newTerm'))
  const term = () => phone().some((e) => e.type === Term)
  const listed = () => phone().some((e) => e.type === Tab && String(e.props.children).includes(t('dock.terms')))
  try {
    await m.list([{ workspace: w1.id, n: 1, name: 'zsh', busy: false, at: 0 }])
    const tid = m.d.mine[0]!.tid
    await act(async () => m.d.show(tid))
    await m.frame()
    expect([add(), listed(), term()]).toEqual([false, false, false])
    await allow(true)
    expect([add(), listed(), term()]).toEqual([true, true, true])
    await act(async () => m.d.show('terms'))
    await m.frame()
    const row = phone().find((e) => e.props.className === 'script-head')!
    expect(all(row).find((e) => e.props.className === 'title trunc')!.props.children).toBe('zsh')
    await act(async () => row.props.onClick())
    await m.frame()
    expect(m.d.tab).toBe(tid)
    await act(async () => m.d.close(m.d.mine[0]!, true)) // its shell ended
    await m.frame()
    expect(m.d.tab).toBe('terms')
    await allow(false)
    expect(term()).toBe(false)
  } finally {
    ;(globalThis as any).innerWidth = wide
    asRemote(false)
    stop()
    m.done()
  }
})
