import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { hydratePartialDiff } from '@pierre/diffs'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { live, setNotices } from '../../client/notices.ts'
import { bump, state } from '../../client/store.ts'
import type { ClientUpdate } from '../../client/types.ts'
import { useDiff } from '../../client/use-ws-git.ts'
import type { DiffCommit, DiffStat, WorkspaceId } from '../../protocol.ts'
import { asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { type Changes, ChangesList, fileItems, useChanges } from './changes.tsx'
import ChangesView from './diff.tsx'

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
    call: async (_h: string, m: string, p: any) => {
      if (m === 'workspace.blob') return { text: p.tree === 'from' ? 'a\nb\nz\n' : `a\n${p.tree}\nz\n` }
      if (m === 'workspace.diff') (calls++, asked.push(p))
      const to = patch().match(/^ a\n-b\n\+(.*)$/m)?.[1] ?? 'to'
      return { patch: patch(), stat, commits, sides: { from: 'from', to } }
    },
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => fns.delete(fn)),
  } as never
  let el: ReactNode, c!: Changes, give!: (o: object) => void
  function Host() {
    const [now, setNow] = useState({})
    give = setNow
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
      ...now,
    })
    const menu = { on: () => ({}), dots: () => null, items: () => [] }
    el = (
      <>
        <ChangesList
          c={c}
          open={c.show}
          menu={menu}
        />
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
    give: (o: object) => act(async () => give(o)),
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

test("Changes: every file in the panel's list and its diff in the main view; a header folds", async () => {
  const v = await mount(() => PATCH())
  const list = () => v.html().split('class="all-changes"')[0]!
  for (const p of ['src/app/main.ts', 'README.md']) expect(list()).toContain(`title="${p}"`)
  expect(view(v).items.map((it: any) => [it.id, it.collapsed, it.fileDiff.hunks.length])).toEqual([
    ['src/app/main.ts', false, 1],
    ['README.md', false, 1],
  ])
  const before = view(v).items[0].version
  await act(async () => (view(v).renderCustomHeader(view(v).items[0]) as ReactElement<any>).props.onClick())
  await v.frame()
  expect(view(v).items.map((it: any) => it.collapsed)).toEqual([true, false])
  expect(view(v).items[0].version).toBeGreaterThan(before) // CodeView takes an item again only when its version moves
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

test('Changes: a file picked is scrolled to; a commit of another workspace is kept as that one opens', async () => {
  const shown = { at: { host: 'box', ws: asWorkspaceId('w1') } }
  const v = await mount(() => PATCH(), [], shown)
  const to: { id: string }[] = []
  view(v).ref.current = { scrollTo: (x: { id: string }) => to.push(x) }
  await act(async () => v.c().show('README.md'))
  await v.frame()
  await act(async () => v.c().show('src/app/main.ts'))
  await v.frame()
  expect(to.map((x) => x.id)).toEqual(['README.md', 'src/app/main.ts'])
  await act(async () => {
    v.c().choose('c:abc', 'w2')
    shown.at = { host: 'box', ws: asWorkspaceId('w2') }
    v.c().show('README.md', true, 'w2')
  })
  await v.frame()
  expect(v.c().pick).toBe('c:abc')
  expect(sel(v.html())).toBe('README.md')
  v.done()
})

const sel = (html: string) =>
  /class="row list-row on"[^>]*>.*?<span class="fpath"[^>]*>(?:<span dir="rtl"><bdi>[^<]*<\/bdi><\/span>)?<span class="trunc">([^<]+)/.exec(
    html,
  )?.[1]

test("Changes: an edit in one of the workspace's chats asks for the diff again, mid-turn; the file picked stays picked, an expanded one expanded", async () => {
  let more = '',
    now = 'c'
  state.hosts = [
    { name: 'box', connected: true, projects: [], workspaces: [], sessions: [{ id: 's1', workspace: { id: 'w1' } }] },
  ] as never
  const v = await mount(() => PATCH(more).replace('+c', `+${now}`))
  expect(v.calls()).toBe(1)
  const main = () => view(v).items.find((x: any) => x.id === 'src/app/main.ts').fileDiff
  const expanded = main() // as CodeView does it: the whole text on the diff's object
  hydratePartialDiff('merge', expanded, {
    oldFile: { name: 'main.ts', contents: 'a\nb\nz\n' },
    newFile: { name: 'main.ts', contents: 'a\nc\nz\n' },
  })
  await act(async () => v.c().show('README.md'))
  await v.frame()
  expect(sel(v.html())).toBe('README.md')
  const edit = async (n: number) => {
    v.emit({
      type: 'event',
      host: 'box',
      event: { type: 'tool_result', id: 't1', output: 'ok', isError: false, session: asSessionId('s1'), seq: 9, ts: 0 },
    })
    for (let i = 0; i < 30 && v.calls() < n; i++) await act(async () => void (await Bun.sleep(50)))
    await v.frame()
  }
  more = NOTES
  await edit(2)
  expect(v.calls()).toBe(2)
  expect(v.html()).toContain('notes.md')
  expect(v.html().indexOf('notes.md')).toBeLessThan(v.html().indexOf('README.md')) // listed before it
  expect(sel(v.html())).toBe('README.md')
  expect(main()).toBe(expanded) // another file's edit
  now = 'd'
  await edit(3)
  await v.frame()
  expect(main()).toMatchObject({ isPartial: false, additionLines: ['a\n', 'd\n', 'z\n'] }) // its own
  v.done()
  state.hosts = []
})

test('Changes: a commit picked, or uncommitted, is asked for', async () => {
  const commits = [
    { sha: 'b'.repeat(40), subject: 'two', at: 2 },
    { sha: 'a'.repeat(40), subject: 'one', at: 1 },
  ]
  const v = await mount(() => PATCH(), [], {}, commits)
  await act(async () => v.c().choose(`c:${'a'.repeat(40)}`))
  await v.frame()
  await act(async () => v.c().choose('u'))
  await v.frame()
  expect(v.asked).toEqual([{ id: 'w1' }, { id: 'w1', commit: 'a'.repeat(40) }, { id: 'w1', uncommitted: true }])
  v.done()
})

// The History tab picks turns, so the chip offers the picked one alone; the turn's end keeps the pick, the label plain.
test('Changes: a turn picked while it runs stays picked and in the chip after it ends', async () => {
  const s1 = { id: 's1', status: 'working', turnStat: { turn: 3, stat: [{ path: 'README.md', added: 1, removed: 0 }] } }
  state.hosts = [{ name: 'box', connected: true, projects: [], workspaces: [], sessions: [s1] } as never]
  state.events.set('box/s1', [{ type: 'turn_end', turn: 2, session: 's1', seq: 1, ts: 0 } as never])
  const v = await mount(() => PATCH(), [], { chat: { id: 's1', k: 'box/s1' } })
  const turns = () =>
    v
      .c()
      .options.filter((o) => o.value.startsWith('t:'))
      .map((o) => [o.value, o.label])
  expect(turns()).toEqual([])
  await act(async () => v.c().choose('t:3'))
  await v.frame()
  expect(v.asked.at(-1)).toEqual({ id: 'w1', sessionId: 's1', turn: 3 })
  expect(turns()).toEqual([['t:3', 's1 · turn 3 (running)']])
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

// Catches: a press on another chat's turn in History that shows the whole branch, for the chat switch drops turns.
test('Changes: a turn picked of another chat shows once that chat does', async () => {
  const v = await mount(() => PATCH(), [], { chat: { id: 's1', k: 'box/s1' } })
  await act(async () => v.c().choose('t:2', undefined, asSessionId('s2')))
  await v.give({ chat: { id: 's2', k: 'box/s2' } })
  await v.frame()
  expect(v.asked.at(-1)).toEqual({ id: 'w1', sessionId: 's2', turn: 2 })
  v.done()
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
