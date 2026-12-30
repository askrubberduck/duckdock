import { afterEach, expect, test } from 'bun:test'

import { setHostGroup } from '../../client/kits/reads.ts'
import { kitSync, moveLibrary } from '../../client/kits/sync.ts'
import type { Call } from '../../client/move.ts'
import { AUTOMATIONS_FORMAT, type Automation, type AutomationId, type Result } from '../../protocol.ts'
import { asAutomationId, asMachineId, asSessionId } from '../../protocol/ids.ts'
import { cleanup, client, start, temp, until } from '../hostd-harness.ts'

afterEach(cleanup)

const automation = (x: Partial<Automation>): Automation => ({
  id: asAutomationId(crypto.randomUUID()),
  name: 'Nightly',
  on: true,
  sources: [{ kind: 'schedule', cron: '0 3 * * *', tz: 'UTC' }],
  hosts: { kind: 'all' },
  places: [{ kind: 'own' }],
  action: { kind: 'run', exec: { command: 'true' } },
  ...x,
})

test("the library's automations reach the hosts that each names, a change while one is away too, and move with it", async () => {
  const at = {
    mac: await client((await start(await temp())).path),
    box: await client((await start(await temp())).path),
  }
  const call = ((h: 'mac' | 'box', m: string, p: unknown) => at[h].call(m, p)) as Call
  let up = ['mac', 'box'],
    src = 'mac'
  const s = kitSync({ call, targets: () => up, source: () => src, log: () => {} })
  const machine = async (h: string) => asMachineId((await call(h, 'library.state', {})).id)
  const has = async (h: string) => (await call(h, 'automation.runs', {})).automations.map((a) => a.id)
  const settle = async (want: Record<'mac' | 'box', AutomationId[]>) => {
    s.all()
    await until(async () => Bun.deepEquals({ mac: await has('mac'), box: await has('box') }, want))
  }
  const { id: group } = await call('mac', 'group.put', { name: 'Servers' })
  await setHostGroup(call, 'box', group)
  const all = automation({}),
    servers = automation({ hosts: { kind: 'groups', ids: [group] } }),
    mac = automation({ hosts: { kind: 'machines', ids: [await machine('mac')] } })
  const draft = automation({ on: false, draft: asSessionId('s1') }) // an agent's: no host gets it
  for (const a of [draft, all, servers, mac]) await call('mac', 'automation.put', { automation: a })
  await settle({ mac: [all.id, mac.id], box: [all.id, servers.id] })

  // box is away: the edit waits for it
  up = ['mac']
  await call('mac', 'automation.delete', { id: all.id })
  await settle({ mac: [mac.id], box: [all.id, servers.id] })
  up = ['mac', 'box']
  await settle({ mac: [mac.id], box: [servers.id] })
  await call('mac', 'group.delete', { id: group })
  await settle({ mac: [mac.id], box: [] })

  // the library goes to box: a host names itself by its lasting id, so mac keeps its own
  expect((await call('mac', 'library.state', {})).needs).toBe(AUTOMATIONS_FORMAT)
  const move = 'M'
  await call('box', 'kit.pending', { from: 'mac', id: await machine('mac'), move })
  const freeze = { from: 'box', id: await machine('box'), move, self: await machine('mac'), op: 'freeze' as const }
  await call('mac', 'kit.pending', { ...freeze, format: AUTOMATIONS_FORMAT })
  await moveLibrary(call, 'mac', 'box')
  src = 'box'
  await call('box', 'automation.toggle', { id: mac.id, on: false })
  const { automations }: Result<'automation.list'> = await call('box', 'automation.list', {})
  expect(automations.map((a) => [a.id, a.on])).toEqual([
    [draft.id, false],
    [servers.id, true],
    [mac.id, false],
  ])
  await settle({ mac: [mac.id], box: [] })

  // removed from duckdock: a pass under way then brings nothing back
  await call('mac', 'host.forget', {})
  await expect(call('mac', 'automation.sync', { automations: [mac] })).rejects.toMatchObject({ kind: 'hub' })
  expect(await has('mac')).toEqual([])
})
