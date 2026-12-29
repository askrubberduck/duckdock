// hostd's RPC params of the notes domain (params-schema.ts PARAMS): what an automation, a project's foreman or a helper remembers.
import { z } from 'zod'

import { automationId } from './params-automation-schema.ts'
import { P, chars, helperId, projectId, token } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { NOTE_CHARS, NOTE_KINDS } from './protocol/notes.ts'
import { bool, intRange } from './settings-schema.ts'

// Whose memory: a new owner is one more member.
const owner = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('automation'), id: automationId }),
    z.strictObject({ kind: z.literal('foreman'), id: projectId }),
    z.strictObject({ kind: z.literal('helper'), id: helperId }),
  ],
  { error: 'an automation, a foreman or a bot' },
)
export type NoteOwner = z.infer<typeof owner>
const id = intRange(1, Number.MAX_SAFE_INTEGER)
// An agent's tools take these: a real type for each field.
const DAYS = '1 to 3650 days',
  NUMBER = "a note's number",
  ref = z.int({ error: NUMBER }).min(1, NUMBER)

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
  'notes.agent_save': P({
    ...token,
    kind: z
      .enum(['decision', 'fact', 'view', 'plan'], { error: 'decision, fact, view or plan' })
      .describe(
        "decision: what the human decided, and why. fact: how something is. In a bot's own conversation alone: view, what you think and why; plan, what you do next",
      ),
    text: chars(1, NOTE_CHARS).describe('One short statement that a later run understands without this chat'),
    here: bool.describe("true: it holds in this chat's project alone").optional(),
    days: z.int({ error: DAYS }).min(1, DAYS).max(3650, DAYS).describe('It holds for so many days').optional(),
    ends: chars(1, 200).describe('It holds until this happens, in words').optional(),
    replaces: ref.describe('The number of the note that this one takes the place of').optional(),
  }),
  'notes.agent_forget': P({ ...token, id: ref.describe("The note's number") }),
  'notes.agent_find': P({ ...token, query: chars(1, 200).describe('Words that the message has, all of them') }),
} satisfies Partial<Record<Method, z.ZodType>>
