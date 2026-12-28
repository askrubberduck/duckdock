// A helper (hostd/helpers.ts): a lasting participant with an instruction, a memory and limits of its own. Also hostd's
// RPC params of the helper domain (params-schema.ts PARAMS).
import { z } from 'zod'

import { P, chars, chatAgent, helperId, overZero, permission, projectId } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { FOREMAN_KINDS } from './protocol/factory-foreman.ts'
import { HELPER_CHARS } from './protocol/helper.ts'
import { bool, str } from './settings-schema.ts'

export const helper = z
  .strictObject(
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
      from: z // the kit's file that it was enabled from; sha: of the text that the human took last
        .strictObject({ kit: chars(1, 100), file: chars(1, 64), sha: chars(64, 64) }, { error: 'a table' })
        .optional(),
      kinds: z // the kinds of decision that it gives the foreman an opinion on
        .array(z.enum(FOREMAN_KINDS, { error: `one of ${FOREMAN_KINDS.join(', ')}` }))
        .max(FOREMAN_KINDS.length)
        .optional(),
    },
    { error: 'a table' },
  )
  .refine((x) => !x.kinds?.length || x.agent === 'claude', { error: 'claude, for a helper that advises the foreman' })
export type Helper = z.infer<typeof helper>

export const HELPER_PARAMS = {
  'helper.list': P({}),
  'helper.put': P({ helper }),
  'helper.remove': P({ id: helperId }),
} satisfies Partial<Record<Method, z.ZodType>>
