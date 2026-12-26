// The mock's automations on each host, as hostd's: the last list it was sent. No run yet, till their screen.
import { type Automation, HostError } from '../../protocol.ts'
import type { Ctx, Handlers } from './index.ts'

export function createAutomations(mods: () => Ctx) {
  const sent = new Map<string, Automation[]>()
  return {
    'automation.sync': (host, p) => (mods().fromHub(host), sent.set(host, p.automations), {}),
    'automation.runs': (host) => ({
      automations: (sent.get(host) ?? []).map(({ id }) => ({ id, stopped: [] })),
      runs: [],
    }),
    'automation.run': (_, p) => {
      throw new HostError('absent', `no automation ${p.id} on this host`)
    },
  } satisfies Partial<Handlers>
}
