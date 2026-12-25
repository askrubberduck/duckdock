// The mock's automations: none yet, till their screen.
import { HostError } from '../../protocol.ts'
import type { Handlers } from './index.ts'

export const createAutomations = () =>
  ({
    'automation.sync': () => ({}),
    'automation.runs': () => ({ automations: [], runs: [] }),
    'automation.run': (_, p) => {
      throw new HostError('absent', `no automation ${p.id} on this host`)
    },
  }) satisfies Partial<Handlers>
