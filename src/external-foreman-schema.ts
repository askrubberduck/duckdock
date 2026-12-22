import { z } from 'zod'

import { n, obj } from './external-schema.ts'
import { ADVISED } from './protocol.ts'
import { str as s } from './settings-schema.ts'

// What the foreman's model writes for a ticket that lacks it (hostd/factory-foreman.ts): its kind and its criteria.
export const foremanSpec = obj({ kind: s, criteria: z.array(s) })
// The foreman model's answer (hostd/factory-foreman.ts): what it advises, why, the numbers of the facts it rests on; the
// criterion to change (its id) and the new text; its answer to the
// human, when they said something. question, label, other: the same as one plain question with two answers (Advice.say);
// told: the human's last words say what to do, and do is that.
export const foremanAnswer = obj({
  do: z.enum([...ADVISED, 'none']),
  reason: s,
  facts: z.array(n),
  note: s.nullish(),
  criterion: s.nullish(),
  text: s.nullish(),
  missing: s.nullish(),
  answer: s.nullish(),
  question: s.nullish(),
  label: s.nullish(),
  other: obj({ do: z.string(), label: s, note: s.nullish() }).nullish().catch(null),
  told: z.boolean().nullish(),
})
