import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { live, setNotices } from '../client/notices.ts'
import { bump, state } from '../client/store.ts'
import type { ClientUpdate } from '../client/types.ts'
import { useDiff } from '../client/use-ws-git.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { DiffCommit, DiffStat, WorkspaceId } from '../protocol.ts'
import { type Changes, ChangesList, fileItems, useChanges } from './changes.tsx'
import ChangesView from './diff.tsx'
import { Chip, type MenuItems } from './ui/menu.tsx'

// A branch switch alone asks again: the shown diff's at names the old branch, so revert stays hidden until then.
test('useDiff: a branch change fetches the diff again', async () => {
  const asked: unknown[] = []
  const client = {
    call: async (_h: string, _m: string, p: unknown) => (asked.push(p), { patch: '', stat: [] }),
  } as never
  let setBranch = (_: string) => {}
  function Page() {
    const [branch, set] = useState('a')
    setBranch = set
    useDiff(client, 'box', asWorkspaceId('w1'), branch, undefined, '', '0', () => {})
    return <text>page</text>
  }
  const s = await testRender(<Page />, { width: 20, height: 2 })
  await act(async () => {
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(asked).toEqual([{ id: 'w1' }])
  await act(async () => {
    setBranch('b')
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(asked).toEqual([{ id: 'w1' }, { id: 'w1' }])
  s.renderer.destroy()
})

// Another workspace picked: the last one's files never show while its diff loads.
test("useDiff: another workspace's diff is not shown while this one's loads", async () => {
  let release = () => {}
  const client = {
    call: async (_h: string, _m: string, p: { id: string }) =>
      p.id === 'w2'
        ? new Promise((r) => (release = () => r({ patch: '', stat: [{ path: 'two' }] })))
        : { patch: '', stat: [{ path: 'one' }] },
  } as never
  let setWs = (_: WorkspaceId) => {},
    got: { stat: unknown[] } | null = null
  function Page() {
    const [ws, set] = useState(asWorkspaceId('w1'))
    setWs = set
    got = useDiff(client, 'box', ws, 'a', undefined, '', '0', () => {})[0]
    return <text>page</text>
  }
  const s = await testRender(<Page />, { width: 20, height: 2 })
  await act(async () => {
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(got!.stat).toEqual([{ path: 'one' }])
  await act(async () => {
    setWs(asWorkspaceId('w2'))
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(got).toBeNull()
  await act(async () => {
    release()
    await Bun.sleep(0)
    await s.renderOnce()
  })
  expect(got!.stat).toEqual([{ path: 'two' }])
  s.renderer.destroy()
})

// The app starting: the panel asks before its host is up. No toast stays behind; the diff comes once the host is back.
test('useDiff: a host that is down gives no toast, and the diff is asked again once it is back', async () => {
  const had = state.hosts,
    notices = live()
  state.hosts = [{ name: 'local', connected: false, projects: [], workspaces: [], sessions: [] }]
  let n = 0,
    got: unknown = null,
    rerender = () => {}
  const client = {
    call: async () => (++n === 1 ? Promise.reject(new Error('local is disconnected')) : { patch: '', stat: [] }),
  } as never
  function Page() {
    const [, set] = useState(0)
    rerender = () => set((x) => x + 1)
    got = useDiff(client, 'local', asWorkspaceId('w1'), 'a', undefined, '', '0', () => {})[0]
    return <text>page</text>
  }
  const s = await testRender(<Page />, { width: 20, height: 2 })
  await act(async () => {
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(n).toBe(1)
  expect(live().filter((x) => x.text.includes('disconnected'))).toEqual([])
  state.hosts = [{ ...state.hosts[0]!, connected: true }]
  await act(async () => {
    rerender()
    await s.renderOnce()
    await Bun.sleep(0)
  })
  expect(n).toBe(2)
  expect(got).toMatchObject({ patch: '', stat: [] })
  s.renderer.destroy()
  state.hosts = had
  setNotices(notices)
})

const PATCH = (more = '') => `${more}diff --git a/src/app/main.ts b/src/app/main.ts
--- a/src/app/main.ts
+++ b/src/app/main.ts
@@ -1,2 +1,2 @@
 a
-b
+c
diff --git a/README.md b/README.md
new file mode 100644
--- /dev/null
+++ b/README.md
@@ -0,0 +1 @@
+hi
`
const NOTES =
  'diff --git a/notes.md b/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1 @@\n+x\n'
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

// The changes model, the panel's list and the main view run in OpenTUI's test renderer (as dock.test's); their tree is
// read, and pressed, without a DOM.
async function mount(patch: () => string, stat: DiffStat[] = [], more: object = {}, commits: DiffCommit[] = []) {
  const fns = new Set<(u: ClientUpdate) => void>()
  let calls = 0
  const asked: unknown[] = []
  const client = {
    call: async (_h: string, m: string, p: unknown) => (
      m === 'workspace.diff' && (calls++, asked.push(p)),
      { patch: patch(), stat, commits }
    ),
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => fns.delete(fn)),
  } as never
  let el: ReactNode, c!: Changes
  function Host() {
    c = useChanges({
      client,
      at: { host: 'box', ws: asWorkspaceId('w1') },
      on: true,
      branch: 'b',
      tick: 0,
      bases: [],
      confirm: () => {},
      canRevert: true,
      ...more,
    })
    const menu = { on: () => ({}), dots: () => null, items: () => [] }
    el = (
      <>
        {ChangesList({ c, open: c.show, menu })}
        {ChangesView({ c, menu, comment: () => {} })}
      </>
    )
    return <text>diff</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await frame()
  return {
    frame,
    calls: () => calls,
    c: () => c,
    asked,
    html: () => renderToStaticMarkup(el as ReactElement),
    els: () => all(el),
    emit: (u: ClientUpdate) => fns.forEach((fn) => fn(u)),
    done: () => s.renderer.destroy(),
  }
}

// The main view's list is CodeView's (it renders only what is on screen, in a real DOM): what it is given is read here,
// its items and the header each gets.
const view = (v: Awaited<ReturnType<typeof mount>>) => v.els().find((e) => e.props.className === 'diff-body')!.props
const heads = (v: Awaited<ReturnType<typeof mount>>) =>
  view(v)
    .items.map((it: { id: string }) => renderToStaticMarkup(view(v).renderCustomHeader(it)))
    .join('\n')

test("Changes: the panel's file list (status, dir, name, +/-) and every file's diff under a header in the main view; the folder tree; a header folds", async () => {
  const v = await mount(() => PATCH())
  const list = () => v.html().split('class="all-changes"')[0]!
  expect(list()).toContain(
    '<span class="list-mark"><span class="dot warn" role="img" aria-label="M" title="M"></span></span><span class="fpath" title="src/app/main.ts"><span dir="rtl"><bdi>src/app/</bdi></span><span class="trunc">main.ts</span></span></span><span class="meta flex-none"><span class="ok">+1</span> <span class="err">−1</span>',
  )
  expect(list()).toContain(
    '<span class="list-mark"><span class="dot ok" role="img" aria-label="A" title="A"></span></span><span class="fpath" title="README.md"><span class="trunc">README.md</span>',
  )
  expect(v.html()).toContain('2 files · <span')
  expect(view(v).items.map((it: any) => [it.id, it.collapsed, it.fileDiff.hunks.length])).toEqual([
    ['src/app/main.ts', false, 1],
    ['README.md', false, 1],
  ])
  expect(heads(v).match(/class="file-hdr diff-head/g)?.length).toBe(2)
  expect(heads(v)).toContain('aria-expanded="true"')

  await act(async () =>
    v
      .els()
      .find((e) => e.props['aria-pressed'] === false)!
      .props.onClick(),
  )
  await v.frame()
  expect(list()).toMatch(/class="row list-row muted"[^>]*>.*src\/app<\/div>/)
  expect(list().indexOf('main.ts')).toBeLessThan(list().indexOf('README.md')) // folders first

  const before = view(v).items[0].version
  await act(async () => (view(v).renderCustomHeader(view(v).items[0]) as ReactElement<any>).props.onClick())
  await v.frame()
  expect(view(v).items.map((it: any) => it.collapsed)).toEqual([true, false])
  expect(view(v).items[0].version).toBeGreaterThan(before) // CodeView takes an item again only when its version moves
  expect(heads(v)).toContain('file-hdr diff-head sel')
  v.done()
})

// A file hostd cut (too large to send) says so in its header and has nothing to unfold; a big one starts folded.
test('Changes: a file hostd cut says it is too large; a big file starts folded', async () => {
  const cut =
    'diff --git a/package-lock.json b/package-lock.json\nindex 1..2 100644\n--- a/package-lock.json\n+++ b/package-lock.json\n'
  const big = 'diff --git a/gen.ts b/gen.ts\n--- a/gen.ts\n+++ b/gen.ts\n@@ -1 +1 @@\n-a\n+b\n'
  const v = await mount(
    () => PATCH() + cut + big,
    [
      { path: 'src/app/main.ts', added: 1, removed: 1 },
      { path: 'README.md', added: 1, removed: 0 },
      { path: 'package-lock.json', added: 30000, removed: 30000, cut: true },
      { path: 'gen.ts', added: 2000, removed: 0 },
    ],
  )
  const it = (id: string) => view(v).items.find((x: any) => x.id === id)
  expect(it('package-lock.json')).toMatchObject({ collapsed: true, fileDiff: { hunks: [] } })
  expect(it('gen.ts').collapsed).toBe(true)
  expect(it('README.md').collapsed).toBe(false)
  expect(heads(v)).toContain('too large to show here')
  v.done()
})

// A file picked is scrolled to: at once the first time (the view just opened), with CodeView's spring after.
test('Changes: a file picked is scrolled to', async () => {
  const v = await mount(() => PATCH())
  const to: unknown[] = []
  view(v).ref.current = { scrollTo: (x: unknown) => to.push(x) }
  await act(async () => v.c().show('README.md'))
  await v.frame()
  await act(async () => v.c().show('src/app/main.ts'))
  await v.frame()
  expect(to).toEqual([
    { type: 'item', id: 'README.md', align: 'start', behavior: 'instant' },
    { type: 'item', id: 'src/app/main.ts', align: 'start', behavior: 'smooth-auto' },
  ])
  expect(heads(v)).toContain('file-hdr diff-head sel lit')
  v.done()
})

const sel = (html: string) =>
  /class="row list-row on"[^>]*>.*?<span class="fpath"[^>]*>(?:<span dir="rtl"><bdi>[^<]*<\/bdi><\/span>)?<span class="trunc">([^<]+)/.exec(
    html,
  )?.[1]
const key = (v: Awaited<ReturnType<typeof mount>>, k: string) =>
  act(async () =>
    v
      .els()
      .find((e) => e.props.className === 'changes')!
      .props.onKeyDown({ key: k, target: { closest: () => null }, preventDefault() {} }),
  )

test('Changes: ↑ with nothing picked picks the last file, ↓ the first', async () => {
  const v = await mount(() => PATCH())
  await key(v, 'ArrowUp')
  await v.frame()
  expect(sel(v.html())).toBe('README.md')
  v.done()
  const w = await mount(() => PATCH())
  await key(w, 'ArrowDown')
  await w.frame()
  expect(sel(w.html())).toBe('main.ts')
  w.done()
})

test("Changes: an edit in one of the workspace's chats asks for the diff again, mid-turn; the file picked stays picked", async () => {
  let more = ''
  state.hosts = [
    { name: 'box', connected: true, projects: [], workspaces: [], sessions: [{ id: 's1', workspace: { id: 'w1' } }] },
  ] as never
  const v = await mount(() => PATCH(more))
  expect(v.calls()).toBe(1)
  await act(async () =>
    v
      .els()
      .find((e) => e.props.role === 'button' && e.props.children?.[0]?.props?.f?.path === 'README.md')!
      .props.onClick(),
  )
  await v.frame()
  expect(sel(v.html())).toBe('README.md')
  more = NOTES
  v.emit({
    type: 'event',
    host: 'box',
    event: { type: 'tool_result', id: 't1', output: 'ok', isError: false, session: asSessionId('s1'), seq: 9, ts: 0 },
  })
  for (let i = 0; i < 30 && v.calls() < 2; i++) await act(async () => void (await Bun.sleep(50)))
  await v.frame()
  expect(v.calls()).toBe(2)
  expect(v.html()).toContain('notes.md')
  expect(v.html().indexOf('notes.md')).toBeLessThan(v.html().indexOf('README.md')) // listed before it
  expect(sel(v.html())).toBe('README.md')
  v.done()
  state.hosts = []
})

// The chip: the whole branch, what is not committed, each commit hostd lists (newest first, as sent), each turn.
test("Changes: the chip offers uncommitted, the branch's commits and the chat's turns; a commit picked is asked for", async () => {
  state.events.set('box/s1', [{ type: 'turn_end', turn: 2, session: 's1', seq: 1, ts: 0 } as never])
  const commits = [
    { sha: 'b'.repeat(40), subject: 'two', at: 2 },
    { sha: 'a'.repeat(40), subject: 'one', at: 1 },
  ]
  const v = await mount(() => PATCH(), [], { chat: { id: 's1', k: 'box/s1' } }, commits)
  const chip = () => ({ props: { options: v.c().options, onChange: v.c().choose } })
  const menu = (o = chip().props.options) =>
    (
      all(Chip({ value: '', options: o, onChange() {} }))
        .find((e) => e.props.items)!
        .props.items() as MenuItems
    ).map((x) => x && x.label)
  expect(menu()).toEqual([
    'whole branch',
    null,
    'uncommitted',
    null,
    'bbbbbbb two',
    'aaaaaaa one',
    null,
    's1 · turn 1',
    's1 · turn 2',
  ])
  expect(menu([{ value: '', label: 'a', sep: true }])).toEqual(['a']) // never first
  expect(chip().props.options.map((o: { value: string; label: string }) => [o.value, o.label])).toEqual([
    ['', 'whole branch'],
    ['u', 'uncommitted'],
    [`c:${'b'.repeat(40)}`, 'bbbbbbb two'],
    [`c:${'a'.repeat(40)}`, 'aaaaaaa one'],
    ['t:1', 's1 · turn 1'],
    ['t:2', 's1 · turn 2'],
  ])
  await act(async () => chip().props.onChange(`c:${'a'.repeat(40)}`))
  await v.frame()
  await act(async () => chip().props.onChange('u'))
  await v.frame()
  expect(v.asked).toEqual([{ id: 'w1' }, { id: 'w1', commit: 'a'.repeat(40) }, { id: 'w1', uncommitted: true }])
  v.done()
  state.events.delete('box/s1')
})

// The running turn is a pick once hostd names its files (Session.turnStat); its end keeps the pick, the label plain.
test('Changes: the chip offers the running turn and keeps it picked after the turn ends', async () => {
  const s1 = { id: 's1', status: 'working', turnStat: { turn: 3, stat: [{ path: 'README.md', added: 1, removed: 0 }] } }
  state.hosts = [{ name: 'box', connected: true, projects: [], workspaces: [], sessions: [s1] } as never]
  state.events.set('box/s1', [{ type: 'turn_end', turn: 2, session: 's1', seq: 1, ts: 0 } as never])
  const v = await mount(() => PATCH(), [], { chat: { id: 's1', k: 'box/s1' } })
  const turns = () =>
    v
      .c()
      .options.filter((o) => o.value.startsWith('t:'))
      .map((o) => [o.value, o.label])
  expect(turns()).toEqual([
    ['t:1', 's1 · turn 1'],
    ['t:2', 's1 · turn 2'],
    ['t:3', 's1 · turn 3 (running)'],
  ])
  await act(async () => v.c().choose('t:3'))
  await v.frame()
  expect(v.asked.at(-1)).toEqual({ id: 'w1', sessionId: 's1', turn: 3 })
  // the turn ends: hostd drops turnStat and sends its turn_end
  state.hosts = [{ ...state.hosts[0]!, sessions: [{ ...s1, status: 'idle', turnStat: undefined }] } as never]
  state.events.set('box/s1', [
    ...state.events.get('box/s1')!,
    { type: 'turn_end', turn: 3, session: 's1', seq: 2, ts: 0 } as never,
  ])
  await act(async () => (bump('row:box/s1', 'chat:box/s1'), await Bun.sleep(20))) // bump's frame (16 ms)
  await v.frame()
  expect(v.c().pick).toBe('t:3')
  expect(turns().at(-1)).toEqual(['t:3', 's1 · turn 3'])
  v.done()
  state.events.delete('box/s1')
  state.hosts = []
})

test("a file's menu: Revert only for a changed file, on where revertable; a deleted file opens in no editor", () => {
  const items = (o: Partial<Parameters<typeof fileItems>[0]>) =>
    fileItems({ path: 'a.ts', abs: '/w/a.ts', editors: [], ...o }).map((x) => x && [x.label, !!x.disabled])
  expect(items({})).toEqual([['Open in', false], null, ['Copy path', false], ['Copy relative path', false]])
  expect(items({ deleted: true, discard: { on: false, run: () => {} } })).toEqual([
    ['Open in', true],
    null,
    ['Copy path', false],
    ['Copy relative path', false],
    null,
    ['Revert…', true],
  ])
  expect(items({ discard: { on: true, run: () => {} } }).at(-1)).toEqual(['Revert…', false])
})
