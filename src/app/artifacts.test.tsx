import { afterAll, afterEach, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { createMockClient } from '../client/mock.ts'
import { mockLimits } from '../client/mock/seed.ts'
import { readHost } from '../client/scope.ts'
import { connect, resetStore } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { SessionEvent, SessionId } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { ItemView, OpenArtifact } from './chat-rows.tsx'
import { setLinks } from './models.tsx'
import { Panel } from './panel.tsx'

afterEach(resetStore)
const speed = mockLimits.speed
afterAll(() => (void (mockLimits.speed = speed), setLinks({ labs: [] })))
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

// The Artifacts tab and the transcript card, as artifacts.html draws them, on the mock's demo chat that publishes
// README.md: the tab with its count once the list has one, its row with the published mark, the open file with the
// agent's note; the card's Open asks for that file.
test("the panel's Artifacts tab lists the published document; its transcript card opens it", async () => {
  mockLimits.speed = 50
  setLinks({ labs: ['artifacts'] })
  const c = createMockClient()
  connect(c)
  const ws = c
    .hosts()
    .find((h) => h.name === 'local')!
    .workspaces.find((w) => w.id === 'a3f9')!
  const panel = (artifact: string | null, comment?: () => { session: SessionId; reply: () => Promise<boolean> }) =>
    renderToStaticMarkup(
      <Panel
        client={c}
        host="local"
        ws={ws}
        tick={0}
        tab="artifacts"
        setTab={() => {}}
        git={false}
        refresh={() => {}}
        editor={() => {}}
        st={null}
        stErr=""
        branch={ws.branch}
        stack={null}
        open={() => {}}
        menu={{ on: () => ({}), dots: () => null, file: () => [] }}
        changes={{ count: null, res: null, files: [], order: [] } as never}
        pr={{ others: [], switchTo: () => {}, jump: () => {}, archive: () => {} }}
        confirm={() => {}}
        artifact={artifact}
        setArtifact={() => {}}
        comment={comment}
      />,
    )
  expect(text(panel(null))).not.toContain('Artifacts') // none read: no tab, Files instead
  const events = () => c.call('local', 'session.events', { session: asSessionId('a3f9'), since: 0 })
  const e = await until(
    async () => (await events()).find((x): x is SessionEvent & { type: 'artifact' } => x.type === 'artifact'),
    10_000,
    "the demo chat's publish",
  )
  await readHost(c.call, 'local', 'artifacts', { ws: ws.id })
  const html = panel(null)
  expect(html).toMatch(/aria-selected="true" class="tab on">Artifacts <span class="count">1<\/span>/)
  expect(text(html)).toMatch(/Logging notes \S+ published · README\.md/)
  const open = text(panel('README.md'))
  expect(open).toContain('Artifacts README.md')
  expect(open).toContain('How the logger works and where to call it.')
  // step 4: Comment with a chat to send it to (main.tsx artComment), none without one
  expect(open).not.toContain('Comment')
  expect(text(panel('README.md', () => ({ session: asSessionId('a3f9'), reply: async () => true })))).toContain(
    'Comment',
  )

  const asked: string[] = []
  const card = renderToStaticMarkup(
    <OpenArtifact.Provider value={(p) => asked.push(p)}>
      <ItemView
        i={{ k: 'artifact', seq: e.seq, e }}
        running={false}
      />
    </OpenArtifact.Provider>,
  )
  expect(text(card)).toContain(
    'The agent published a document: Logging notes README.md How the logger works and where to call it. Open Original',
  )
  // its original opens as any link the chat gave: by openLinks, through the chat's host
  expect(card).toMatch(/<a class="art-orig" href="https:\/\/claude\.ai\/artifact\/demo"/)
  expect(text(panel('README.md'))).toContain('Open Original')
  // the Labs' artifacts off (their default): no tab and no card
  setLinks({ labs: [] })
  expect(text(panel(null))).not.toContain('Artifacts')
  expect(
    renderToStaticMarkup(
      <ItemView
        i={{ k: 'artifact', seq: e.seq, e }}
        running={false}
      />,
    ),
  ).toBe('')
}, 15_000)
