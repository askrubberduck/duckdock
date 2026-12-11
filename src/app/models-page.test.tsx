/** @jsxImportSource react */
// Settings › Models: every connected host's models in one list; a host that cannot run the agent says why, its setup
// opens that host; a picked host shows its own models alone; a slot pales only where no shown host has its model.
import { afterAll, expect, test } from 'bun:test'

import { act } from 'react'

import { loadStatus } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { Loadout, setLoadout, syncLoadout } from './models.tsx'
import { host, mockClient, text } from './phone-harness.tsx'

syncLoadout({ on: () => () => {}, setLoadout: async () => {} })
afterAll(() => setLoadout([]))

test('models of two hosts: merged, filtered, the gaps named, a slot pale on no shown host', async () => {
  const mock = mockClient()
  const list = (id: string) => ({ id, name: id, efforts: [], fast: false, isDefault: false })
  // codex: both hosts list "shared", server-1 alone "far"; local is not signed in to claude
  const call = (async (h: string, m: string, p: { agent?: string }) => {
    if (m === 'agent.models')
      return { models: p.agent === 'codex' ? [list('shared'), ...(h === 'server-1' ? [list('far')] : [])] : [] }
    const r: any = await mock.call(h, m as never, p as never)
    if (m !== 'host.status') return r
    const ok = { auth: 'ok', detail: '' }
    return {
      ...r,
      tools: { ...r.tools, codex: { path: '/x', version: '1' }, claude: { path: '/c', version: '1' } },
      agents: { ...r.agents, codex: ok, claude: h === 'local' ? { auth: 'missing', detail: '' } : ok },
    }
  }) as Client['call']
  for (const h of state.hosts) await loadStatus(call, h.name, true)
  setLoadout([{ agent: 'codex', model: 'far' }])
  const setup: unknown[] = []
  const s = await host(() => Loadout({ call, hosts: state.hosts, setup: (a, h) => void setup.push([a, h]) }))
  await s.settle()
  const rows = () => s.find((e) => String(e.props.className).startsWith('cat-row')).map((e) => text(e.props.children))
  const slot = () => s.find((e) => String(e.props.className).startsWith('slot-row'))[0]!.props
  expect(rows()).toEqual([`shared${t('accounts.scope')}${t('loadout.addShort')}`, `farserver-1`])
  expect(slot().className).toBe('slot-row def')
  expect(slot().title).toBe('server-1')
  const btn = s.find((e) => e.props['aria-label'] === t('loadout.setupOn', { agent: 'Claude Code', host: 'local' }))[0]!
  btn.props.onClick()
  expect(setup).toEqual([['claude', 'local']])
  await act(async () => s.find((e) => e.props.name === 'models-host')[0]!.props.onChange('local'))
  await s.settle()
  expect(rows()).toEqual([`shared${t('loadout.addShort')}`])
  expect(slot().className).toBe('slot-row def off')
  s.done()
})
