/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { bindHosts } from '../client/host-domain.ts'
import { fmtTime } from '../client/look.ts'
import { scope } from '../client/scope.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { until } from '../test-hostd.ts'
import { all, label } from './factory-harness.tsx'
import { HubPage } from './settings-hub.tsx'
import { Row } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'

test('Hub: the hub row says since when; Change… shows the picker, the hub again hides it; Through the hub links to trackers and its MCP', async () => {
  const had = state.hosts
  const host = { connected: true, projects: [], workspaces: [], sessions: [] }
  state.hosts = [
    { ...host, name: 'h', hub: ['m', 'n'] },
    { ...host, name: 'm' },
    { ...host, name: 'n' },
  ]
  try {
    const since = Date.now() - 60_000
    const call = (async (_h: string, m: string) =>
      m === 'host.info'
        ? {
            hub: [
              { name: 'm', connected: true },
              { name: 'n', connected: false },
            ],
            hubSince: since,
          }
        : { host: { mcp: { figma: { command: 'npx', repos: [] } } } }) as never
    // the members' read is the hosts domain's: its call, the hub up there
    bindHosts(call)
    await scope.emit('hosts.snapshot', { host: state.hosts[0]!, at: Date.now() })
    const went: string[] = []
    let el: ReactNode
    function Host() {
      el = HubPage({
        api: { check: async () => ({ members: [] }) } as never,
        call,
        toTrackers: () => void went.push('trackers'),
        toMcp: (h) => void went.push(`mcp:${h}`),
      })
      return <text>page</text>
    }
    let r!: Awaited<ReturnType<typeof testRender>>
    await act(async () => void (r = await testRender(<Host />, { width: 20, height: 2 })))
    const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
    const btn = (text: string) => find((e) => e.type === 'button' && label(e) === text)
    // what, once the page shows it
    const shown = <T,>(f: () => T, what: string) =>
      until(
        async () => {
          await act(async () => void (await r.renderOnce()))
          return f()
        },
        2000,
        what,
      )
    const desc = t('hub.since', { n: 1, of: 2, at: fmtTime(since) })
    await shown(() => find((e) => e.type === Row)?.props.desc === desc, 'the since row')
    expect(find((e) => e.type === Seg)).toBeUndefined()
    await shown(
      () => all(el).some((e) => e.type === 'span' && [e.props.children].flat().join('').startsWith('figma · ')),
      "the hub's servers",
    )
    await act(async () => btn(t('hub.trackersLink'))!.props.onClick())
    await act(async () => btn(t('hub.mcpLink', { host: 'h' }))!.props.onClick())
    expect(went).toEqual(['trackers', 'mcp:h'])
    await act(async () => btn(t('hub.change'))!.props.onClick())
    const seg = await shown(() => find((e) => e.type === Seg), 'the picker')
    expect(seg.props.value).toBe('h')
    await act(async () => seg.props.onChange('m'))
    await act(async () => find((e) => e.type === Seg)!.props.onChange('h'))
    await shown(() => !find((e) => e.type === Seg) && btn(t('hub.change')), 'the compact row')
  } finally {
    bindHosts(undefined)
    await scope.emit('hosts.reset')
    state.hosts = had
  }
})
