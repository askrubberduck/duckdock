// hostd's RPC params of commands on another host (params-schema.ts PARAMS), and what crosses a stream of theirs.
import { z } from 'zod'

import { P } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { machineId, peerHost } from './settings-schema.ts'

export const LEND_PARAMS = {
  'lend.join': P({ machine: machineId }),
  'lend.use': P({ machine: machineId, to: machineId }),
  'lend.check': P({ executor: peerHost }),
} satisfies Partial<Record<Method, z.ZodType>>

// The first line of a stream to the executor (hostd/lend-service.ts): what the source asks.
export const lendAsk = z.discriminatedUnion('op', [P({ op: z.literal('state') })], { error: 'an op of an executor' })
export type LendAsk = z.infer<typeof lendAsk>
