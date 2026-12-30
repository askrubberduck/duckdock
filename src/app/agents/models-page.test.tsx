/** @jsxImportSource react */
// Settings › Models: every connected host's models in one list; a host that cannot run the agent says why, its setup
// opens that host; a picked host shows its own models alone.
import { expect, test } from 'bun:test'

import { loadStatus } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { host, mockClient, text } from '../phone/harness.tsx'
import { syncLoadout } from '../shared-prefs.ts'
import { Loadout } from './models.tsx'

syncLoadout({ on: () => () => {}, setLoadout: async () => {} })

test('models of two hosts: merged, filtered, the setup of the one that cannot run the agent', async () => {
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
  const setup: unknown[] = []
  let only = '' // the page's host select (settings/settings.tsx)
  const s = await host(() => Loadout({ call, hosts: state.hosts, only, setup: (a, h) => void setup.push([a, h]) }))
  await s.settle()
  const rows = () => s.find((e) => String(e.props.className).startsWith('line-row')).map((e) => text(e.props.children))
  expect(rows()).toEqual([
    `shared${t('accounts.scope')}+ ${t('loadout.addShort')}`,
    `farserver-1+ ${t('loadout.addShort')}`,
  ])
  const btn = s.find((e) => e.props['aria-label'] === t('loadout.setupOn', { agent: 'Claude Code', host: 'local' }))[0]!
  btn.props.onClick()
  expect(setup).toEqual([['claude', 'local']])
  only = 'local'
  await s.settle()
  expect(rows()).toEqual([`shared+ ${t('loadout.addShort')}`])
  s.done()
})
