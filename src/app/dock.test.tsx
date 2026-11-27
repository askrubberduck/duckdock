import { expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import type { Workspace } from '../protocol.ts'
import { Dock, type DockWs, type Docked, runRow, ScriptRow, scriptDone, Side, useDock, useScripts } from './dock.tsx'
import { Panel } from './panel.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Tab } from './ui/ui.tsx'

// The dock's state runs in OpenTUI's test renderer (its hook is renderer-agnostic); Dock itself is a plain function of
// that state, so its tree is read, and its buttons pressed, without a DOM.
const calls: [string, unknown][] = []
const ptys: string[][] = []
const client = {
  call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), m === 'script.list' ? { run: [] } : {}),
  on: () => () => {},
  openPty: async (_h: string, argv: string[]) => (ptys.push(argv), { write() {}, resize() {}, close() {} }),
} as never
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
    setAt = (_: DockWs) => {}
  function Host() {
    const [cur, set] = useState(at)
    setAt = set
    d = useDock(
      client,
      cur,
      () => refreshed++,
      () => {},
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
      .map((e) => [e.props.argv.join(' '), e.props.active]),
  ).toEqual([
    ['tmux new -A -s dd-w1-1 -c /src/w1', false],
    ['tmux new -A -s dd-w1-2 -c /src/w1', true],
  ])
  m.done()
})

test('closing a terminal tab ends its tmux session; one whose shell exited just goes; numbers are reused', async () => {
  const m = await mount(w1)
  await act(async () => (m.d.add(), m.d.add()))
  await m.frame()
  const [a, b] = m.d.mine
  ptys.length = 0
  await act(async () => m.d.close(a!))
  await m.frame()
  expect(ptys).toEqual([['tmux', 'kill-session', '-t', 'dd-w1-1']])
  await act(async () => m.d.close(b!, true))
  await m.frame()
  expect(ptys).toEqual([['tmux', 'kill-session', '-t', 'dd-w1-1']])
  expect(m.d.tab).toBe('run')
  await act(async () => m.d.add())
  await m.frame()
  expect(labels(m.tree())).toEqual(['Run', 'shell 1'])
  m.done()
})

test("another workspace shows its own tabs; the first one's terminals stay mounted, hidden", async () => {
  const m = await mount(w1)
  await act(async () => m.d.add())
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
  await act(async () => m.d.add())
  setPrefs({ dockMin: true })
  expect(m.tree().props.className).toBe('dock min')
  expect(all(m.tree()).filter((e) => e.props.argv)).toHaveLength(1)
  setPrefs({ dockMin: false })
  expect(m.tree().props.className).toBe('dock')
  m.done()
})

// What main.tsx hands the Panel (its status, PR and changes).
const panelData = {
  st: null,
  stErr: '',
  branch: null,
  stack: null,
  open: () => {},
  menu: { on: () => ({}), dots: () => null, file: () => [] },
  changes: { count: null, res: null, files: [], order: [] } as never,
}

// The right column is the panel over the dock, shown or hidden as one (⌘D).
test('the dock sits in the right column under the panel; the column shows or hides as one', async () => {
  const m = await mount(w1)
  const panel = (
    <Panel
      client={client}
      host="local"
      ws={ws(w1)}
      tick={0}
      tab="status"
      setTab={() => {}}
      git
      refresh={() => {}}
      editor={() => {}}
      {...panelData}
      pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }}
      confirm={() => {}}
    />
  )
  const shown = (html: string) => [
    html.match(/^<aside class="right" style="([^"]*)"/)?.[1]?.includes('display:flex'),
    html.includes('class="panel"'),
    /class="dock" style="[^"]*display:flex/.test(html),
  ]
  setPrefs({ sideOpen: true })
  const both = m.side(panel)
  expect(shown(both)).toEqual([true, true, true])
  expect(both.indexOf('class="panel"')).toBeLessThan(both.indexOf('class="dock"'))
  setPrefs({ sideOpen: false })
  expect(shown(m.side(panel))[0]).toBe(false)
  setPrefs({ sideOpen: true })
  m.done()
})

test('the right panel has no Scripts tab: the scripts moved to the dock', () => {
  const html = renderToStaticMarkup(
    <Panel
      client={client}
      host="local"
      ws={ws(w1)}
      tick={0}
      tab="status"
      setTab={() => {}}
      git
      refresh={() => {}}
      editor={() => {}}
      {...panelData}
      pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }}
      confirm={() => {}}
    />,
  )
  const tabs = [
    ...html.matchAll(/<button type="button" role="tab" aria-selected="\w+" class="tab(?: on)?">([^<]+)<\/button>/g),
  ].map((x) => x[1])
  expect(tabs).toEqual(['Changes', 'PR', 'Files', 'Status'])
})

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
      editor={() => {}}
      {...panelData}
      pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }}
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
  expect(html).not.toContain('<pre')
  click()
  expect(changed).toBe(1)
  html = renderToStaticMarkup(row())
  expect(html).toContain('<code class="mono">bun run dev</code>')
  expect(html).toContain('<a href="http://localhost:3000/a" rel="noreferrer">http://localhost:3000/a</a>.')
  click() // collapses again
  expect(renderToStaticMarkup(row())).not.toContain('<pre')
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
