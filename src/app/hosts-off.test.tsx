/** @jsxImportSource react */
// Every host off: the dock renders empty, its empty state leads to Settings, whose Hosts list turns one back on.
import { afterAll, expect, test } from 'bun:test'

import { act } from 'react'

import { mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { all } from './factory-harness.tsx'
import { offHosts, syncLoadout } from './models.tsx'
import { chatBody } from './panes/chat.tsx'
import { host, html, noDock, text } from './phone-harness.tsx'
import { Settings } from './settings.tsx'

let emit = (_: any) => {}
syncLoadout({ on: (fn) => ((emit = fn), () => true), setLoadout: async () => {} })
afterAll(() => emit({ type: 'loadout' }))

test('no host on: the chat pane says so and opens Settings; Settings lists the off hosts, Enable and Remove', async () => {
  const was = state.hosts
  state.hosts = []
  await act(async () => emit({ type: 'loadout', off: ['local', 'box'] }))
  expect(offHosts()).toEqual(['local', 'box'])

  const opened: unknown[] = []
  const body = chatBody(
    {
      view: 'chat',
      noHosts: true,
      noProjects: true,
      connecting: false,
      curHost: '',
      chats: [],
      events: [],
      waiting: [],
    } as never,
    { settings: (...a: unknown[]) => void opened.push(a), addProject() {}, addHost() {} } as never,
  )
  expect(html(body)).toContain(t('empty.noHosts'))
  all(body)
    .find((e) => text(e.props.children) === t('empty.openHosts'))!
    .props.onClick()
  expect(opened).toEqual([[]])

  const did: unknown[][] = []
  const s = await host(() =>
    Settings({
      client: {
        ...noDock,
        call: async () => ({}),
        enableHost: async (n: string, on: boolean) => void did.push([n, on]),
      } as never,
      tickets: mockTickets() as never,
      init: { tab: 'general' },
      close() {},
      login() {},
      logout() {},
      install() {},
      addHost() {},
      reconnect() {},
      openFile() {},
      fileItems: () => [],
    }),
  )
  const rows = all(s.el()).filter((e) => e.props.className === 'nav-host host-off')
  expect(
    rows.map((r) =>
      all(r.props.children)
        .filter((e) => e.type === 'button')
        .map((b) => text(b.props.children)),
    ),
  ).toEqual([[t('settings.hosts.enable')], [t('settings.hosts.enable'), t('settings.hosts.remove')]])
  all(rows[1]!.props.children)
    .find((e) => e.type === 'button')!
    .props.onClick()
  expect(did).toEqual([['box', true]])
  s.done()
  state.hosts = was
})
