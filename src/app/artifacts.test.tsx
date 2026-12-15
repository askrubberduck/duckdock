import { afterAll, afterEach, expect, test } from 'bun:test'

import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createMockClient } from '../client/mock.ts'
import { mockLimits } from '../client/mock/seed.ts'
import { readHost } from '../client/scope.ts'
import { connect, resetStore } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { SessionEvent, SessionId } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import type { TermTab } from './acts/tabs.ts'
import { ApprovalStrip, QuestionCard } from './chat-composer.tsx'
import { FileView, type TabFile } from './file-view.tsx'
import { ItemView } from './item-body.tsx'
import { Markdown, OpenFile } from './markdown.tsx'
import { setLinks } from './models.tsx'
import { Artifacts } from './panel-files.tsx'
import { Panel } from './panel-fixture.tsx'
import { tabBodies } from './panes/chat.tsx'

afterEach(resetStore)
const speed = mockLimits.speed
afterAll(() => (void (mockLimits.speed = speed), setLinks({ labs: [] })))
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
// text with an icon control's name in brackets where it stands
const labeled = (html: string) => text(html.replace(/<[^>]*aria-label="([^"]+)"[^>]*>/g, ' [$1] '))

// The Artifacts tab and the transcript card, as artifacts.html draws them, on the mock's demo chat that publishes
// README.md: the tab with its count once the list has one, its row with the published mark; the card's Open asks for
// that file, and its main-area tab (file-view.tsx) shows the file with the agent's note.
test("the panel's Artifacts tab lists the published document; its transcript card opens it", async () => {
  mockLimits.speed = 50
  setLinks({ labs: ['artifacts'] })
  const c = createMockClient()
  connect(c)
  const ws = c
    .hosts()
    .find((h) => h.name === 'local')!
    .workspaces.find((w) => w.id === 'a3f9')!
  const panel = () =>
    renderToStaticMarkup(
      <Panel
        client={c}
        host="local"
        ws={ws}
        shown
        tick={0}
        tab="artifacts"
        setTab={() => {}}
        git={false}
        refresh={() => {}}
        st={null}
        stErr=""
        branch={ws.branch}
        stack={null}
        open={() => {}}
        menu={{ on: () => ({}), dots: () => null, file: () => [] }}
        changes={{ count: null, res: null, files: [], order: [] } as never}
        pr={{ others: [], acts: {} as never }}
        confirm={() => {}}
        openFile={() => {}}
      />,
    )
  expect(text(panel())).not.toContain('Artifacts') // none read: no tab, Files instead
  const events = () => c.call('local', 'session.events', { session: asSessionId('a3f9'), since: 0 })
  const e = await until(
    async () => (await events()).find((x): x is SessionEvent & { type: 'artifact' } => x.type === 'artifact'),
    10_000,
    "the demo chat's publish",
  )
  await readHost(c.call, 'local', 'artifacts', { ws: ws.id })
  const html = panel()
  expect(html).toMatch(/aria-selected="true" class="tab on">Artifacts <span class="meta">1<\/span>/)
  expect(text(html)).toMatch(/Logging notes \S+ published · README\.md/)

  // A file name already shown as the title leaves only its directory on the second line.
  const documents = text(
    renderToStaticMarkup(
      <Artifacts
        list={[
          { kind: 'auto', path: 'summary.md', at: e.ts },
          { kind: 'auto', path: 'docs/design.html', at: e.ts },
          { kind: 'published', path: 'build/report.md', title: 'report.md', at: e.ts },
        ]}
        open={() => {}}
      />,
    ),
  )
  expect(documents.match(/summary\.md/g)).toHaveLength(1)
  expect(documents.match(/design\.html/g)).toHaveLength(1)
  expect(documents.match(/report\.md/g)).toHaveLength(1)
  expect(documents).toContain('· docs/')
  expect(documents).toContain('· build/')

  const asked: TabFile[] = []
  const card = renderToStaticMarkup(
    <OpenFile.Provider value={(f) => asked.push(f)}>
      <ItemView
        i={{ k: 'artifact', seq: e.seq, e }}
        running={false}
      />
    </OpenFile.Provider>,
  )
  expect(text(card)).toContain(
    'The agent published a document: Logging notes README.md How the logger works and where to call it. Open Original',
  )
  // its original opens as any link the chat gave: by openLinks, through the chat's host
  expect(card).toMatch(/<a class="art-orig" href="https:\/\/claude\.ai\/artifact\/demo"/)
  // its header is icons (file-tabs.html E): Open and Comment by their names
  const file = (comment?: { session: SessionId; reply: () => Promise<boolean> }) =>
    labeled(
      renderToStaticMarkup(
        <FileView
          client={c}
          host="local"
          ws={ws}
          path={e.path}
          tick={0}
          editor={() => {}}
          close={() => {}}
          active
          note={e.note}
          url={e.url}
          comment={comment}
          artifact
        />,
      ),
    )
  const open = file()
  expect(open).toContain('How the logger works and where to call it.')
  expect(open).toContain('Original ↗ (opens in a browser) [Open in VS Code]')
  // step 4: Comment with a chat to send it to (main.tsx artComment), none without one
  expect(open).not.toContain('Comment')
  expect(file({ session: asSessionId('a3f9'), reply: async () => true })).toContain('Comment')
  // the Labs' artifacts off (their default): no tab and no card
  setLinks({ labs: [] })
  expect(text(panel())).not.toContain('Artifacts')
  expect(
    renderToStaticMarkup(
      <ItemView
        i={{ k: 'artifact', seq: e.seq, e }}
        running={false}
      />,
    ),
  ).toBe('')
}, 15_000)

// A workspace's file tabs' bodies (panes/chat.tsx tabBodies) on the mock's a3f9: on picks the shown tab.
const fileBodies = (
  phone: boolean,
  tabs: TermTab[],
  on: (x: TermTab) => boolean,
  acts: { setView?: (v: string) => void; closeTab?: (...ids: number[]) => void } = {},
) => {
  const c = createMockClient()
  connect(c)
  const host = c.hosts().find((h) => h.name === 'local')!
  const ws = host.workspaces.find((w) => w.id === 'a3f9')!
  return tabBodies(
    {
      client: c as never,
      tabs,
      phone,
      wsKey: `local/${ws.id}`,
      wsRow: { host, ws } as never,
      changes: {} as never,
      on,
      composerEl: null,
      tick: 0,
      prActs: undefined,
      drafts: { diff: [], file: [] },
      prThreads: [],
      focus: null,
    },
    {
      comment: () => {},
      artComment: () => undefined,
      openEditor: async () => {},
      patchTab: () => {},
      closeTab: acts.closeTab ?? (() => {}),
      pinTab: () => {},
      setView: acts.setView ?? (() => {}),
      fileMenu: () => [],
      dots: () => createElement('span'),
    },
  )
}
const fileTab = (id: number, path: string): TermTab => ({
  id,
  k: null,
  ws: 'local/a3f9',
  host: 'local',
  title: ['tab.file', { name: path }],
  file: { path },
})
const shownViews = (bodies: ReturnType<typeof fileBodies>) =>
  [
    ...renderToStaticMarkup(createElement(Fragment, null, ...bodies.map((b) => b[1]))).matchAll(
      /<div class="fileview" data-path="([^"]+)"( style="display:none")?>/g,
    ),
  ].map((m) => [m[1], m[2] ? 'hidden' : 'shown'])

// Regression (gate main-area-files r1): every file tab of the workspace showed its FileView at once, so a second
// open file showed under the first. The workspace's file tabs stay mounted (their scroll and drafts kept); only the
// selected one shows.
test('the main area shows the selected file tab only', () => {
  const tabs = [fileTab(1, 'one.md'), fileTab(2, 'two.md')]
  const views = shownViews(fileBodies(false, tabs, (x) => x === tabs[1]))
  expect(views).toEqual([
    ['one.md', 'hidden'],
    ['two.md', 'shown'],
  ])
})

// A phone has no bar's tab row (panes/bar.tsx phoneHead): the shown file's view heads with the workspace's file tabs.
// A tab's press shows its file, its × closes it.
test('on a phone, the file view lists the open files: each one shows, its × closes it', () => {
  let tabs = [fileTab(1, 'one.md'), fileTab(2, 'two.md')],
    view = 't1'
  const acts = {
    setView: (v: string) => void (view = v),
    closeTab: (...ids: number[]) => void (tabs = tabs.filter((x) => !ids.includes(x.id))),
  }
  const bodies = () => fileBodies(true, tabs, (x) => view === `t${x.id}`, acts)
  // the shown file view's tab elements (FileView's tabs: a Tabs of Tab)
  const fileTabs = () => {
    const fv = bodies().find(([k]) => k === view)![1] as any
    return (fv.props.children.props.tabs.props.children as any[]).map((el) => el.props)
  }
  expect(fileTabs().map((p) => [p.title, p.on])).toEqual([
    ['one.md', true],
    ['two.md', false],
  ])
  fileTabs()[1].onClick()
  expect(shownViews(bodies())).toEqual([
    ['one.md', 'hidden'],
    ['two.md', 'shown'],
  ])
  fileTabs()[0].close()
  expect(tabs.map((x) => x.id)).toEqual([2])
  expect(fileTabs().map((p) => [p.title, p.on])).toEqual([['two.md', true]])
})

// A file the human's message tagged (refsIn, as hostd read it) links to its main-area tab (OpenFile, acts/tabs.ts
// openFile); a tag that names nothing stays text.
test("the human's message links its tagged file to the file's tab", async () => {
  mockLimits.speed = 50
  const c = createMockClient()
  connect(c)
  const session = asSessionId('a3f9')
  await c.call('local', 'session.send', { session, text: 'read @src/log.ts and @zz' })
  const e = await until(
    async () =>
      (await c.call('local', 'session.events', { session, since: 0 })).find(
        (x): x is SessionEvent & { type: 'user' } => x.type === 'user' && x.text.includes('@src/log.ts'),
      ),
    10_000,
    'the message',
  )
  const html = renderToStaticMarkup(
    <OpenFile.Provider value={() => {}}>
      <ItemView
        i={{ k: 'user', seq: e.seq, e }}
        running={false}
      />
    </OpenFile.Provider>,
  )
  expect(html).toContain('<a class="tk" href="#">@src/log.ts</a>')
  expect(html).not.toContain('@zz</a>')
  // a path the agent wrote as code or as a link's target opens the same way; where nothing opens files it is text
  const md = <Markdown text={'`~/docs/design.md` `/compact` [log](src/log.ts) [x](javascript:a/b.ts)'} />
  const linked = renderToStaticMarkup(<OpenFile.Provider value={() => {}}>{md}</OpenFile.Provider>)
  expect([...linked.matchAll(/<a class="file-ref" href="#" title="([^"]+)"/g)].map((m) => m[1])).toEqual([
    '~/docs/design.md',
    'src/log.ts',
  ])
  expect(renderToStaticMarkup(md)).not.toContain('<a')
  // the cards over the composer: a question's text and options, an approval's command
  const at = { session, seq: 1, ts: 0 }
  const cards = renderToStaticMarkup(
    <OpenFile.Provider value={() => {}}>
      <QuestionCard
        q={{
          type: 'question',
          id: 'q',
          ...at,
          questions: [
            { header: 'h', text: 'Keep src/log.ts?', options: [{ label: 'a', description: 'see ~/d/x.md' }] },
          ],
        }}
        answer={() => {}}
      />
      <ApprovalStrip
        ask={{ type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'cat /etc/a.conf' }, ...at }}
        approve={() => {}}
      />
    </OpenFile.Provider>,
  )
  expect([...cards.matchAll(/class="file-ref" href="#" title="([^"]+)"/g)].map((m) => m[1])).toEqual([
    'src/log.ts',
    '~/d/x.md',
    '/etc/a.conf',
  ])
  const ws = c
    .hosts()
    .find((h) => h.name === 'local')!
    .sessions.find((s) => s.id === session)!.workspace.id
  const read = (path: string) => c.call('local', 'workspace.read', { id: ws, path })
  expect(await read('~/docs/design.md')).toMatchObject({ real: '/Users/me/docs/design.md' })
  expect((await read('src/log.ts')).real).toBeUndefined()
}, 15_000)
