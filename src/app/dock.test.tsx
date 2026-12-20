import { afterAll, expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { groups, type Group } from '../client/layout.ts'
import { scope } from '../client/scope.ts'
import type { ClientUpdate } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { HostError, type Workspace, type HostTerm } from '../protocol.ts'
import { tmuxNew } from '../tmux.ts'
import { Dock, type DockWs, type Docked, runRow, ScriptRow, scriptDone, useDock, useScripts } from './dock.tsx'
import { areaOf } from './hooks/panes-area.ts'
import { SplitView } from './layout/split.tsx'
import { syncLoadout } from './models.tsx'
import { Panel } from './panel-fixture.tsx'
import { sidePane } from './panes/side.tsx'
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
let there: HostTerm[] = [] // host.terms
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
    setList = (_: HostTerm[] | null) => {}
  const asked: [string, () => Promise<unknown>][] = [],
    revealed: string[] = []
  function Host() {
    const [cur, set] = useState(at)
    setAt = set
    const [list, put] = useState<HostTerm[] | null>(null)
    setList = put
    d = useDock(
      client,
      cur,
      () => refreshed++,
      () => {},
      0,
      list,
      (name, end) => asked.push([name, end]),
      (p) => revealed.push(p),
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
    list: async (x: HostTerm[]) => (await act(async () => setList(x)), await frame()),
    move: async (x: DockWs) => (setAt(x), await frame()),
    revealed,
    tree: (x = w1) => Dock({ client, d, host: x.host, ws: ws(x), tick: 0 }),
    // the workspace's dock tabs, which the layout tree places, by their titles
    named: () =>
      d.tabs.map((p) => {
        const x = d.mine.find((y) => `term:${y.n}` === p)
        return x ? d.nameOf(x) : p === 'dock:run' ? t('dock.run') : p
      }),
    done: () => s.renderer.destroy(),
  }
}
// The elements in a tree (component elements are not expanded).
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}
const plus = (n: ReactNode) => all(n).find((e) => e.props.label === t('dock.newTerm'))!

test("the dock shows a workspace's Run tab (setup and run scripts in one); + opens a terminal tab in its dir, + again a second", async () => {
  const m = await mount(w1)
  expect(m.named()).toEqual(['Run'])
  const parts = () => all(m.tree()).flatMap((e) => (e.props.stop && e.props.ws ? [[e.props.host, e.props.ws.id]] : []))
  expect(parts()).toEqual([['local', 'w1']])
  await act(async () => plus(m.tree()).props.onClick())
  await m.frame()
  expect(parts()).toEqual([]) // a terminal shows instead
  await act(async () => plus(m.tree()).props.onClick())
  await m.frame()
  expect(m.named()).toEqual(['Run', 'shell 1', 'shell 2'])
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
  expect(all(tree([])).some((e) => e.type === Tab && e.props.on && e.key === 'run')).toBe(true)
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
  expect(m.named()).toEqual(['Run', 'shell 1'])
  m.done()
})

// After a restart the host's list is all the dock has: its terminals come back as tabs, attached once shown.
test("the host's terminals are tabs; one attaches when shown, asks before it ends while its program runs, and goes with the list", async () => {
  const m = await mount(w1)
  const term = (n: number, name: string, busy = false) => ({ workspace: w1.id, n, name, busy, at: 0 })
  const shown = () => all(m.tree()).flatMap((e) => (e.props.argv ? [e.props.argv] : []))
  await m.list([term(1, 'zsh'), term(2, 'bun', true), term(4, 'zsh')])
  expect(m.named()).toEqual(['Run', 'zsh 1', 'bun', 'zsh 4'])
  // Ports not listed now (none yet, a remote client) keeps its place in the tree: its tab only hides
  expect(new Set(m.d.live)).toEqual(new Set(['dock:run', 'dock:ports', 'term:1', 'term:2', 'term:4']))
  expect(shown()).toEqual([])
  await act(async () => m.d.show(m.d.mine[1]!.tid))
  await m.frame()
  expect(shown()).toEqual([tmuxNew('dd-w1-2', '/src/w1')])
  calls.length = 0
  fails.add('term.kill') // busy, as hostd sees it now
  await act(async () => m.d.close(m.d.mine[1]!))
  await m.frame()
  expect(m.asked[0]![0]).toBe('bun')
  expect(m.named()).toContain('bun') // not ended yet
  await act(async () => void (await m.asked[0]![1]()))
  await m.frame()
  fails.clear()
  expect(calls.filter(([x]) => x === 'term.kill').map(([, p]) => (p as { force?: true }).force)).toEqual([
    undefined,
    true,
  ])
  await m.list([term(1, 'zsh'), term(2, 'bun', true), term(4, 'zsh')]) // read before it ended: no tab again
  expect(m.named()).toEqual(['Run', 'zsh 1', 'zsh 4'])
  await m.list([term(4, 'vim', true)]) // ended on another device
  expect(m.named()).toEqual(['Run', 'vim'])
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
  expect(m.named()).toEqual(['Run'])
  expect(
    all(m.tree(w2))
      .filter((e) => e.props.argv)
      .map((e) => e.props.active),
  ).toEqual([false])
  await m.move(w1)
  expect(m.named()).toEqual(['Run', 'shell 1'])
  m.done()
})

// ⌘R is the run command (main.tsx): the default script's dock.run, or dock.stop while it runs.
// The layout shows the revealed pane: it unfolds the column and the dock group (use-dock-panel.ts).
test("⌘R's run and stop reveal the Run tab, then refresh", async () => {
  const m = await mount(w1)
  calls.length = 0
  await act(async () => void m.d.run('dev'))
  await m.frame()
  expect([m.d.tab, m.revealed.at(-1)]).toEqual(['run', 'dock:run'])
  expect(calls).toEqual([['script.run', { workspace: 'w1', name: 'dev' }]])
  expect(m.refreshed).toBe(1)
  await act(async () => void m.d.add())
  await m.frame()
  expect(m.revealed.at(-1)).toBe('term:1')
  await act(async () => void m.d.stop(['dev']))
  await m.frame()
  expect([m.d.tab, m.revealed.at(-1)]).toEqual(['run', 'dock:run'])
  expect(calls.at(-1)).toEqual(['script.stop', { workspace: 'w1', name: 'dev' }])
  m.done()
})

test("a phone's dock folds down to its tab row and back; folded, its terminals stay mounted", async () => {
  const m = await mount(w1)
  await act(async () => await m.d.add())
  const asked: boolean[] = []
  const tree = (min: boolean) =>
    Dock({ client, d: m.d, host: w1.host, ws: ws(w1), tick: 0, min, fold: (on) => asked.push(on) })
  expect(tree(true).props.className).toBe('dock min')
  expect(all(tree(true)).filter((e) => e.props.argv)).toHaveLength(1)
  expect(tree(false).props.className).toBe('dock')
  // folded, its Terms tab opens it (it shows no pane of the tree to reveal)
  await act(async () =>
    all(tree(true))
      .find((e) => e.type === Tab && e.key === 'terms')!
      .props.onClick(),
  )
  expect(asked).toEqual([false])
  m.done()
})

// Catches: a column or a dock sized as a share of the window, so a window other than 1440x900 changes the default look
// (main's: clamp(280px, 34vw, 440px) wide, 240 px high); a dragged size that does not stay in px; a column that cannot
// take a width in a workspace with no chat.
test("the column and the dock keep the stylesheet's size, or their dragged px, in a 1920x1080 window", async () => {
  const m = await mount(w1)
  const was = [(globalThis as any).innerWidth, (globalThis as any).innerHeight]
  ;(((globalThis as any).innerWidth = 1920), ((globalThis as any).innerHeight = 1080))
  try {
    const side = (width?: number) =>
      renderToStaticMarkup(
        sidePane(
          {
            client,
            columnShown: true,
            phone: false,
            tick: 0,
            ports: [],
            wsKey: null,
            wsRow: { ws: ws(w1) } as never,
            project: undefined,
            dock: m.d,
            dockFolded: false,
            behind: false,
            column: <div className="panel" />, // a workspace with no chat: all the tree is the column
            strip: false,
            width,
          },
          { closeSide() {}, size() {}, foldDock() {} },
        ),
      )
    expect([side(), side(520)].map((h) => h.match(/<aside[^>]*style="([^"]*)"/)![1])).toEqual([
      'display:flex',
      'width:520px;display:flex',
    ])
    const dock = (px?: number) =>
      renderToStaticMarkup(
        <SplitView
          l={{
            dir: 'col',
            at: [0.5, 0.5],
            kids: [
              { panes: ['panel:changes'], active: 'panel:changes' },
              { panes: ['dock:run'], active: 'dock:run', ...(px && { px }) },
            ],
          }}
          group={(g) => <i>{g.active}</i>}
          resize={() => {}}
        />,
      ).match(/<div class="pane-kid dock-kid(?: auto-run)?"[^>]*>/)![0]
    expect([dock(), dock(300)]).toEqual([
      '<div class="pane-kid dock-kid auto-run">',
      '<div class="pane-kid dock-kid" style="height:300px">',
    ])
  } finally {
    ;(((globalThis as any).innerWidth = was[0]), ((globalThis as any).innerHeight = was[1]))
    m.done()
  }
})

// Catches: ⌘D twice opening a dock that ⌘J folded; ⌘D hiding a chat dragged into the column.
test("⌘D folds the column's chatless groups over their own folds; a chat in it stays open", () => {
  const g = (p: string, fold?: true): Group => ({ panes: [p], active: p, ...(fold && { fold }) })
  const folds = (tree: Parameters<typeof areaOf>[0]['tree'], strip?: true) =>
    groups(areaOf({ tree, focus: '', ...(strip && { strip }) }, false).side!).map((x) => !!x.fold)
  const column = { dir: 'col' as const, at: [0.5, 0.5], kids: [g('panel:changes'), g('dock:run', true)] }
  expect([folds(column, true), folds(column)]).toEqual([
    [true, true],
    [false, true], // ⌘D again: the dock's ⌘J fold stays
  ])
  const chat = {
    dir: 'row' as const,
    at: [0.5, 0.5],
    kids: [g('chat:local/s1'), { ...column, kids: [g('panel:changes'), g('chat:local/s2')] }],
  }
  expect(folds(chat, true)).toEqual([true, false])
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

// Catches: a Work item that nothing in the panel links, a ⋯ where the Ticket tab links it, or a refresh back in the
// panel's bar (Status' Fetch is its one).
test("the panel's ⋯ holds the work link only when no Ticket tab has it; no refresh button", () => {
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
  const menu = [t('work.link', { key: 'DD-1' })]
  for (const [o, want] of [
    [{}, []],
    [{ git: false }, []],
    [{ work, ticket }, []],
    [{ work, lane: <i /> }, []],
    [{ work }, menu],
    [{ work, ticket, lane: <i />, git: false }, []],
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
      pr: { number: 7, forge: 'github' } as never,
      v: { viewer: 'me', notes: [note], threads: [], commits: [] } as never,
      act: async (m, p) => (did.push([m, p]), true),
      fix: undefined,
      confirm: (text, _label, act) => (did.push(text), (yes = act)),
      text: '',
      setText() {},
      editing: null,
      setEditing() {},
    }),
  )
  const del = tree.flatMap((e) =>
    e.props.label === t('menu.more') ? e.props.items().filter((x: { danger?: boolean } | null) => x?.danger) : [],
  )
  expect(del).toHaveLength(1)
  del[0].act()
  expect(did).toEqual([t('pr.deleteNoteConfirm', { forge: 'GitHub' })])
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

// Keep ports accessible beside the disclosure. The linked log opens with its command and timing.
test('a collapsed run row shows its title and offers the last line as a hint; a click expands it to the command and the linked log', () => {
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
    portActions: <button type="button">:3000</button>,
    log: 'booting\nready on http://localhost:3000/a.\n\n',
  }
  const row = () => <ScriptRow {...props} />
  const click = () =>
    all(ScriptRow(props))
      .find((e) => e.props.className === 'run-details')!
      .props.onClick()
  let html = renderToStaticMarkup(row())
  expect(html).toContain('Dev server')
  expect(html).toContain('</button><span class="run-ports"><button type="button">:3000</button>')
  expect(html).toContain('title="ready on http://localhost:3000/a."') // the last non-empty line
  expect(html).not.toContain('bun run dev')
  expect(html).not.toContain('term-log')
  click()
  expect(changed).toBe(1)
  html = renderToStaticMarkup(row())
  expect(html).toContain('>bun run dev</code>')
  expect(html).toContain('class="log term-log"') // the log in the terminal's look (term.tsx LogView), its URLs linked
  expect(all(ScriptRow(props)).find((e) => e.type === LogView)!.props.text).toBe(props.log)
  click() // collapses again
  expect(renderToStaticMarkup(row())).not.toContain('term-log')
  // its own word on its state (OSC 7501): blocked as a chat's wait, idle says nothing
  const said = (st: Parameters<typeof runRow>[2]) =>
    renderToStaticMarkup(
      <ScriptRow
        {...props}
        {...runRow(dev, 182_000, st)}
      />,
    )
  expect(said({ state: 'blocked', kind: 'auth' })).toContain('<span class="warn">waits for you (login)</span>')
  expect(said({ state: 'idle' })).not.toContain('class="warn')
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
  const phone = () => all(Dock({ client, d: m.d, host: w1.host, ws: ws(w1), tick: 0 }))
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
    const row = phone().find((e) => e.props.className === 'line-row inset hit')!
    expect(all(row).find((e) => e.props.className === 'strong trunc')!.props.children).toBe('zsh')
    await act(async () =>
      all(row)
        .find((e) => e.props.className === 'term-show hit-main')!
        .props.onClick(),
    )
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
