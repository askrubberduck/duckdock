// hostd's RPC params of the notes domain (params-schema.ts PARAMS): what an automation or a project's foreman remembers.
import { z } from 'zod'

import { automationId } from './params-automation-schema.ts'
import { P, chars, projectId } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { NOTE_CHARS, NOTE_KINDS } from './protocol/notes.ts'
import { intRange } from './settings-schema.ts'

// Whose memory: a new owner is one more member.
const owner = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('automation'), id: automationId }),
    z.strictObject({ kind: z.literal('foreman'), id: projectId }),
  ],
  { error: 'an automation or a foreman' },
)
export type NoteOwner = z.infer<typeof owner>
const id = intRange(1, Number.MAX_SAFE_INTEGER)

export const NOTES_PARAMS = {
  'notes.list': P({ owner }),
  'notes.put': P({
    owner,
    note: z.strictObject({
      kind: z.enum(NOTE_KINDS, { error: NOTE_KINDS.join(', ') }),
      text: chars(1, NOTE_CHARS),
      project: projectId.optional(),
      until: intRange(1, Number.MAX_SAFE_INTEGER).optional(),
      ends: chars(1, 200).optional(),
      was: id.optional(),
    }),
  }),
  'notes.forget': P({ owner, id }),
  'notes.restore': P({ owner, id }),
} satisfies Partial<Record<Method, z.ZodType>>
