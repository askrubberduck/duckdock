/** @jsxImportSource react */
// A hub's move on the Kits page. A file of its own: a page that another test left mounted would act on these hosts.
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import { createMockClient } from '../../client/mock.ts'
import { hubMove } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { HostError, LIBRARY_FORMAT } from '../../protocol.ts'
import { until } from '../../test-hostd.ts'
import { all, label, settle } from '../factory/harness.tsx'
import { ConfirmDialog } from '../ui/ui.tsx'
import { KitsPage } from './kits.tsx'

// S1, S4 of a hub's move: a frozen source offers Stop the move alone; Start again there would erase the only copy.
test('Kits: a frozen source offers Stop the move, after a confirmation, and no Start again', async () => {
  const c = createMockClient()
  const id = async (h: string) => (await c.call(h, 'library.state', {})).id
  const hub = 'server-1'
  state.hosts = c.hosts().filter((h) => h.name === 'local' || h.name === hub)
  await c.call(hub, 'kit.pending', { from: 'local', id: await id('local'), move: 'M' })
  await c.call('local', 'kit.pending', {
    from: hub,
    id: await id(hub),
    move: 'M',
    self: await id('local'),
    op: 'freeze',
  })
  let el: ReactNode
  let held = 0 // the page's looks that saw the hub's library hold something
  const client = {
    ...c,
    call: async (h: string, m: 'library.state', p: {}) => {
      const r = await c.call(h, m, p)
      if (m === 'library.state' && h === hub && r.holds) held++
      return r
    },
  }
  function Host() {
    el = KitsPage({ client: client as never, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const btn = (text: string) => all(el).find((e) => e.type === 'button' && label(e) === text)
  const shown = (f: () => unknown) => until(async () => (await settle(r), f()))
  await shown(() => btn(t('kits.stop')))
  expect(btn(t('kits.fresh', { host: 'local' }))).toBeUndefined()
  await act(async () => btn(t('kits.stop'))!.props.onClick())
  const dialog = all(el).find((e) => e.type === ConfirmDialog)!
  expect(dialog.props.text).toBe(t('kits.stopAsk', { from: 'local', to: hub }))
  await act(async () => dialog.props.act())
  await act(async () => dialog.props.close())
  await shown(() => !btn(t('kits.stop')))
  expect(await c.call('local', 'library.state', {})).toEqual({
    id: await id('local'),
    format: LIBRARY_FORMAT,
    holds: true,
  })
  expect(await c.call(hub, 'library.state', {})).toEqual({
    id: await id(hub),
    pending: 'local',
    pendingId: await id('local'),
    format: LIBRARY_FORMAT,
  })
  // Both hold kits: Start again is offered on either, after a confirmation that names it.
  await c.call(hub, 'kit.pending', { from: null, seen: { pending: 'local' } })
  await c.call(hub, 'vault.set', { kind: 'secret', name: 'TOK', value: 'tok-value' })
  const { main } = await c.call('local', 'group.list', {})
  await c.call('local', 'kit.assign', { name: 'notes', groups: [main] }) // the page looks again
  // no banner till a move was refused
  await shown(() => held)
  await settle(r)
  expect(btn(t('kits.fresh', { host: hub }))).toBeUndefined()
  const refuse = hubMove(hub, async () => {
    throw new HostError('choose', 'both')
  })
  await expect(refuse).rejects.toMatchObject({ kind: 'choose' })
  await shown(() => btn(t('kits.fresh', { host: hub })))
  expect(btn(t('kits.fresh', { host: 'local' }))).toBeDefined()
  await act(async () => btn(t('kits.fresh', { host: hub }))!.props.onClick())
  const erase = all(el).find((e) => e.type === ConfirmDialog)!
  expect(erase.props.text).toBe(t('kits.eraseAsk', { host: hub }))
  await act(async () => erase.props.act())
  await shown(() => !btn(t('kits.fresh', { host: hub })))
  expect(await c.call(hub, 'library.state', {})).toEqual({ id: await id(hub), format: LIBRARY_FORMAT })
})
