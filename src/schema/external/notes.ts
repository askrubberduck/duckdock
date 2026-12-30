import { z } from 'zod'

import { str as s } from '../settings.ts'
import { n, obj } from './external.ts'

// What the look back at a talk keeps of it (hostd/notes/look.ts). No order: only the human writes one.
export const lookNotes = obj({
  notes: z.array(obj({ kind: z.enum(['decision', 'fact']), text: s, quote: s, replaces: n.nullish() })),
})
