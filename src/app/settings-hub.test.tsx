/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { fmtTime } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { all, label } from './factory-harness.tsx'
import { HubPage } from './settings-hub.tsx'
import { Row } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'

test('Hub: the hub row says since when; Change… shows the picker; Through the hub links to trackers and its MCP', async () => {
  const had = state.hosts
  const host = { connected: true, projects: [], workspaces: [], sessions: [] }
  state.hosts = [
    { ...host, name: 'h', hub: ['m', 'n'] },
    { ...host, name: 'm' },
    { ...host, name: 'n' },
  ]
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
  const went: string[] = []
  let el: ReactNode
  function Host() {
    el = HubPage({
      api: {} as never,
      call,
      toTrackers: () => void went.push('trackers'),
      toMcp: (h) => void went.push(`mcp:${h}`),
    })
    return <text>page</text>
  }
  let r!: Awaited<ReturnType<typeof testRender>>
  await act(async () => void (r = await testRender(<Host />, { width: 20, height: 2 })))
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  await settle()
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  const btn = (text: string) => find((e) => e.type === 'button' && label(e) === text)
  expect(find((e) => e.type === Row)!.props.desc).toBe(t('hub.since', { n: 1, of: 2, at: fmtTime(since) }))
  expect(find((e) => e.type === Seg)).toBeUndefined()
  expect(all(el).some((e) => e.type === 'span' && [e.props.children].flat().join('').startsWith('figma · '))).toBe(true)
  await act(async () => btn(t('hub.trackersLink'))!.props.onClick())
  await act(async () => btn(t('hub.mcpLink', { host: 'h' }))!.props.onClick())
  expect(went).toEqual(['trackers', 'mcp:h'])
  await act(async () => btn(t('hub.change'))!.props.onClick())
  await settle()
  expect(find((e) => e.type === Seg)!.props.value).toBe('h')
  state.hosts = had
})
