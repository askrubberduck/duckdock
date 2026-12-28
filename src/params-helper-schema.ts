// A helper (hostd/helpers.ts): a lasting participant with an instruction, a memory and limits of its own. Also hostd's
// RPC params of the helper domain (params-schema.ts PARAMS).
import { z } from 'zod'

import { P, chars, chatAgent, overZero, permission, projectId } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { FOREMAN_KINDS } from './protocol/factory-foreman.ts'
import { HELPER_CHARS } from './protocol/helper.ts'
import { bool, isStr, rule, str } from './settings-schema.ts'

// A uuid that the client mints, so that a repeated put makes no second one.
export const helperId = rule<string>('a helper id', (v) => isStr(v) && /^[0-9a-f-]{36}$/.test(v)).brand<'HelperId'>()
export type HelperId = z.infer<typeof helperId>

export const helper = z.strictObject(
  {
    id: helperId,
    name: chars(1, 100),
    prompt: chars(1, HELPER_CHARS), // what it does and how
    projects: z.array(projectId).max(100).optional(), // where it works; absent: every project of the host
    agent: chatAgent,
    permission,
    model: str.optional(),
    effort: str.optional(),
    fast: bool.optional(),
    maxUsd: overZero.optional(), // its dollars a day; absent: no limit
    kinds: z // the kinds of decision that it gives the foreman an opinion on
      .array(z.enum(FOREMAN_KINDS, { error: `one of ${FOREMAN_KINDS.join(', ')}` }))
      .max(FOREMAN_KINDS.length)
      .optional(),
  },
  { error: 'a table' },
)
export type Helper = z.infer<typeof helper>

export const HELPER_PARAMS = {
  'helper.list': P({}),
  'helper.put': P({ helper }),
  'helper.remove': P({ id: helperId }),
} satisfies Partial<Record<Method, z.ZodType>>
