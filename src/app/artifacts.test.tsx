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
  expect(html).toMatch(/aria-selected="true" class="tab on">Artifacts <span class="count">1<\/span>/)
  expect(text(html)).toMatch(/Logging notes \S+ published · README\.md/)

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
  expect(open).toContain('Original [Open in VS Code]')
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

// Regression (gate main-area-files r1): every file tab of the workspace showed its FileView at once, so a second
// open file showed under the first. The workspace's file tabs stay mounted (their scroll and drafts kept); only the
// selected one shows.
test('the main area shows the selected file tab only', () => {
  const c = createMockClient()
  connect(c)
  const host = c.hosts().find((h) => h.name === 'local')!
  const ws = host.workspaces.find((w) => w.id === 'a3f9')!
  const tab = (id: number, path: string): TermTab => ({
    id,
    k: null,
    ws: `local/${ws.id}`,
    host: 'local',
    title: ['tab.file', { name: path }],
    file: { path },
  })
  const tabs = [tab(1, 'one.md'), tab(2, 'two.md')]
  const html = renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      ...tabBodies(
        {
          client: c as never,
          tabs,
          phone: false,
          wsKey: `local/${ws.id}`,
          wsRow: { host, ws } as never,
          changes: {} as never,
          on: (x) => x === tabs[1],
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
          closeTab: () => {},
          pinTab: () => {},
          setView: () => {},
          fileMenu: () => [],
          dots: () => createElement('span'),
        },
      ).map((b) => b[1]),
    ),
  )
  const views = [...html.matchAll(/<div class="fileview" data-path="([^"]+)"( style="display:none")?>/g)].map((m) => [
    m[1],
    m[2] ? 'hidden' : 'shown',
  ])
  expect(views).toEqual([
    ['one.md', 'hidden'],
    ['two.md', 'shown'],
  ])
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
