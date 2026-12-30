import { afterAll, afterEach, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { createMockClient } from '../../client/mock.ts'
import { mockLimits } from '../../client/mock/seed.ts'
import { connect, resetStore } from '../../client/store.ts'
import type { SessionEvent } from '../../protocol.ts'
import { asSessionId } from '../../protocol/ids.ts'
import { until } from '../../test-hostd.ts'
import { LinkHost } from '../chat/markdown.tsx'
import { ItemView } from '../factory/item-body.tsx'
import { asRemote } from '../tauri.ts'

afterEach(resetStore)
const speed = mockLimits.speed
afterAll(() => (void (mockLimits.speed = speed), asRemote(false)))
// The mock's demo chat asks the human to open its dev server (url.ask's open_ask). The card opens nothing itself: its
// link is a chat's host link (links.go by the Links setting, through the chat's host). A paired device cannot reach
// the host's localhost: no link there.
test("an agent's open_ask is a card with the chat's host link; a paired device gets no link to a host's localhost", async () => {
  mockLimits.speed = 50
  const c = createMockClient()
  connect(c)
  const e = await until(
    async () =>
      (await c.call('local', 'session.events', { session: asSessionId('a3f9'), since: 0 })).find(
        (x): x is SessionEvent & { type: 'open_ask' } => x.type === 'open_ask',
      ),
    10_000,
    "the demo chat's open_ask",
  )
  const card = () =>
    renderToStaticMarkup(
      <LinkHost.Provider value="dev-box">
        <ItemView
          i={{ k: 'open', seq: e.seq, e }}
          running={false}
        />
      </LinkHost.Provider>,
    )
  const html = card()
  expect(html).toContain(`href="${e.url}"`)
  expect(html).toContain('data-host="dev-box"')
  asRemote(true)
  expect(card()).not.toContain('href=')
}, 15_000)
