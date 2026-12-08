import { z } from 'zod'

import { n, obj, list } from './external-schema.ts'
import { str as s } from './settings-schema.ts'

// TypeSafe's System One answers (hostd/decide.ts), one per question id, each parsed on its own (systemoneAnswer): a
// bad one leaves only its question unanswered. sure() checks each p.
export const systemone = obj({
  model: s.nullish(),
  usage: obj({ input_tokens: n.nullish(), output_tokens: n.nullish() }).nullish(),
  answers: z.record(z.string(), z.unknown()).nullish(),
})
export const systemoneAnswer = obj({
  noul: n.nullish(),
  choice: s.nullish(),
  probabilities: z.record(z.string(), n.nullable()).nullish(),
})
export type Systemone = z.infer<typeof systemone>
// GET <base>/models (with the key): the model ids typesafe:<model> takes (fixtures/systemone-models.json).
export const systemoneModels = obj({ models: list(obj({ name: s })) })
