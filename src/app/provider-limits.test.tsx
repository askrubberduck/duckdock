import { expect, test } from 'bun:test'

import { act } from 'react'

import { createMockClient } from '../client/mock.ts'
import { connect, resetStore } from '../client/store.ts'
import type { Client, ClientUpdate } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { until } from '../test-hostd.ts'
import { host, html } from './phone-harness.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { RailLimits } from './provider-limits.tsx'
import { Popover } from './ui/menu.tsx'

test('dock shows remote Claude limits in all-host mode and names the local sign-in state', async () => {
  const mock = createMockClient()
  const remote = 'server-1'
  const before = prefs().dockLimits
  let hosts = mock.hosts().filter((h) => h.name === 'local' || h.name === remote)
  let push = (_: ClientUpdate) => {}
  const statusHosts: string[] = []
  let usageCalls = 0
  // Swap the mock's local and remote answers to recreate a remote-only Claude login.
  const call: Client['call'] = async (h, method, params) => {
    if (method === 'host.status') statusHosts.push(h)
    if (method === 'agent.usage') usageCalls++
    const reply = await mock.call(h === 'local' ? remote : 'local', method, params)
    // The previous host may omit an agent from its status response.
    if (
      method === 'host.status'
      && h === 'local'
      && reply
      && typeof reply === 'object'
      && 'agents' in reply
      && reply.agents
      && typeof reply.agents === 'object'
    )
      Reflect.deleteProperty(reply.agents, 'grok')
    return reply
  }
  const remoteUsage = await mock.call('local', 'agent.usage', { agent: 'claude' })
  const claude = remoteUsage.account?.email
  expect(claude).toBeTruthy()
  connect({ ...mock, hosts: () => hosts, call, on: (fn) => ((push = fn), () => {}) })
  setPrefs({ dockLimits: 'host' })
  let opened = false
  const rail = await host(() =>
    RailLimits({ host: 'local', call: (h, m, p) => call(h, m, p), open: () => (opened = true) }),
  )
  const trigger = () => rail.find((e) => e.props.className === 'limits-bar')[0]!
  const scales = () => rail.find((e) => e.props.className === 'lim-item')
  const tip = () => {
    const pop = rail.find((e) => e.type === Popover)[0]
    return pop ? html(pop.props.children) : ''
  }
  const hover = () =>
    act(() => {
      trigger().props.ref.current = { getBoundingClientRect: () => ({}) }
      rail.find((e) => e.props.className === 'rail-limits')[0]!.props.onPointerEnter({ pointerType: 'mouse' })
    })
  try {
    expect(scales()).toHaveLength(0)
    await hover()
    await act(() => until(() => tip().includes(t('agents.status.missing'))))
    expect(statusHosts).toEqual(['local'])
    expect(tip()).not.toContain(claude!)
    const callsBeforeRender = usageCalls
    await rail.settle()
    expect(statusHosts).toEqual(['local'])
    expect(usageCalls).toBe(callsBeforeRender)
    const fetchedAt = Date.now()
    await act(() => {
      push({
        type: 'usage',
        host: remote,
        agent: 'claude',
        usage: { account: remoteUsage.account, windows: [], fetchedAt },
      })
    })
    setPrefs({ dockLimits: 'all' })
    await rail.settle()
    await act(() => until(() => tip().includes(claude!)))
    expect(statusHosts).toContain(remote)
    expect(tip()).toContain(remote)
    expect(tip()).toContain(t('usage.afterReply'))
    const unsigned = rail
      .find((e) => e.props.className === 'limits-tip-provider')
      .map((e) => html(e.props.children))
      .find((row) => row.includes('Claude Code') && row.includes(t('agents.status.missing')))
    expect(unsigned).toContain('local')

    await act(() => {
      push({
        type: 'usage',
        host: remote,
        agent: 'claude',
        usage: {
          ...remoteUsage,
          windows: [
            { label: '5h', usedPercent: 39, resetsAt: fetchedAt + 235 * 60_000 },
            { label: 'week', usedPercent: 73, resetsAt: fetchedAt + 29 * 3_600_000 },
          ],
          fetchedAt: fetchedAt + 1,
        },
      })
    })
    expect(tip()).toContain('73%')
    expect(tip()).toContain(`${t('dur.h', { n: 3 })} ${t('dur.m', { n: 55 })}`)
    expect(tip()).toContain(`${t('dur.d', { n: 1 })} ${t('dur.h', { n: 5 })}`)
    expect(scales().length).toBeGreaterThan(0)

    hosts = hosts.map((h) => (h.name === remote ? { ...h, connected: false } : h))
    await act(() => push({ type: 'hosts', host: remote }))
    expect(tip()).not.toContain(claude!)
    expect(scales()).toHaveLength(0)
    hosts = hosts.map((h) => ({ ...h, connected: false }))
    await act(() => push({ type: 'hosts', host: 'local' }))
    expect(tip()).toContain(t('accounts.offline', { hosts: 'local, server-1' }))
    setPrefs({ dockLimits: 'host' })
    await act(() => push({ type: 'hosts', host: 'local' }))
    expect(tip()).toContain(t('accounts.offline', { hosts: 'local' }))
    await act(() => trigger().props.onClick())
    expect(opened).toBe(true)
  } finally {
    await act(() => rail.done())
    setPrefs({ dockLimits: before })
    resetStore()
  }
})
