import { expect, test } from 'bun:test'

import type { Client } from '../../client/types.ts'
import { until } from '../../test-hostd.ts'
import { modelItems } from './models.ts'

// The models menu hides an agent its host's settings turn off, read from settings.get: host.status probes every
// agent's login, so the menu never asks it.
test('the models menu reads agents off from settings, not host.status', async () => {
  const asked: string[] = []
  const call = ((_host: string, method: string) => {
    asked.push(method)
    if (method === 'settings.get') return Promise.resolve({ host: { agents: { codex: { off: true } } } })
    return Promise.resolve({ models: [{ id: 'm', name: 'M', efforts: [] }] })
  }) as unknown as Client['call']
  const items = () =>
    modelItems(
      { cur: undefined, slots: [] },
      {
        call,
        run: () => {},
        modelTarget: () => ({ host: 'off-host', slot: { agent: 'claude', model: '' } }),
        slotLabel: () => 'M',
        setModel: () => {},
        setOptionInForm: () => {},
      },
    )
  const agents = () => items().map((i) => i.left.split(' · ')[0]!.trim())
  await until(() => agents().includes('Claude Code'), 2000, 'the listings')
  expect(agents()).not.toContain('Codex')
  expect(asked).not.toContain('host.status')
})
