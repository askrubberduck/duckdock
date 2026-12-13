/** @jsxImportSource react */
// A /btw aside on the mock, as App makes it (session.fork sub with ask): its card shows its question and the mock's
// reply, and the parent's log stays as it was; Return puts the answer in the parent as a message that waits for
// Deliver, and the card goes (the aside kept as a plain subchat).
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { createMockClient } from '../client/mock.ts'
import { connect, key, resetStore, rows } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asSessionId } from '../ids.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { all, html } from './factory-harness.tsx'
import { AsideCard } from './panes/aside.tsx'
import { childHead } from './panes/sub.tsx'

afterEach(resetStore)

test('/btw: an aside card with its reply, out of the chat; Return waits in the parent for Deliver', async () => {
  const c = createMockClient()
  connect(c)
  const host = 'server-1',
    parent = asSessionId('h1st')
  const row = (id: string) => rows().find((r) => r.key === key(host, id))?.session // as the card reads it
  await until(() => !!row(parent))
  const log = () => c.call(host, 'session.events', { session: parent, since: 0 }) as Promise<SessionEvent[]>
  const before = await log()
  const a = (await c.call(host, 'session.fork', {
    session: parent,
    seq: before.at(-1)!.seq,
    sub: true,
    ask: 'what builds this repo?',
  })) as Session
  await until(() => !!row(a.id)?.reply && row(a.id)!.status === 'idle', 10_000)

  let el: ReactNode = null
  function Host() {
    el = AsideCard({
      k: key(host, a.id),
      fold: false,
      unfold: () => {},
      m: { host, asides: [row(a.id)!], connected: true },
      a: { call: c.call, open: () => {}, setOverlay: () => {} },
    })
    return <text>aside</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => void (await r.renderOnce()))
  const shown = html(el)
  expect(shown).toContain(t('btw.title'))
  expect(shown).toContain('what builds this repo?')
  expect(await log()).toEqual(before) // no message, no handoff

  const back = all(el).find((e) => e.type === 'button' && e.props.children === t('sub.back'))!
  const waiting = row(parent)!.pending ?? 0 // the demo's chat has a message waiting already
  back.props.onClick()
  await until(() => row(parent)?.pending === waiting + 1 && !row(a.id)?.aside)
  // the plain subchat's head shows its marks (session.start history and as)
  const sub = rows().find((x) => x.key === key(host, a.id))!
  const none = () => {}
  const head = (child?: Session['child']) =>
    html(
      childHead(
        {
          s: { ...sub.session, child },
          host: sub.host,
          parent: row(parent)!,
          what: [],
          slot: true,
        },
        { call: c.call, setOverlay: none, close: none, back: none, detach: none, pin: none },
      ),
    )
  expect(head({ costUsd: 0, history: true, as: 'reviewer' })).toContain(
    `${t('sub.history')} · ${t('sub.as', { name: 'reviewer' })}`,
  )
  expect(head()).not.toContain(t('sub.history'))
  r.renderer.destroy()
})
