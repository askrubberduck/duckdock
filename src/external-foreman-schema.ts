import { z } from 'zod'

import { n, obj } from './external-schema.ts'
import { ADVISED } from './protocol.ts'
import { str as s } from './settings-schema.ts'

// The foreman model's answer (hostd/factory-foreman.ts): what it advises, why, the numbers of the facts it rests on; the
// criterion to change (its id) and the new text; its answer to the
// human, when they said something.
export const foremanAnswer = obj({
  do: z.enum([...ADVISED, 'none']),
  reason: s,
  facts: z.array(n),
  note: s.nullish(),
  criterion: s.nullish(),
  text: s.nullish(),
  missing: s.nullish(),
  answer: s.nullish(),
})
