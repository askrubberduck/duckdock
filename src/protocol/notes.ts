// What an automation, a helper or a project's foreman remembers between its runs (hostd/notes/notes.ts). Free of zod and node imports:
// the app bundles it.
import type { NoteOwner } from '../schema/params/notes.ts'
import type { ProjectId, SessionId } from '../schema/params/params.ts'
import { HostError } from './rpc/rpc.ts'

export type { NoteOwner } from '../schema/params/notes.ts'

// order: a standing instruction, the human's alone. decision: what the human decided, and why. fact: how something is.
// A bot has two more, its own: view, what it thinks of the work and why; plan, what it does next about it.
// They enter a case and a chat in this order.
export const NOTE_KINDS = ['order', 'decision', 'view', 'plan', 'fact'] as const
export type NoteKind = (typeof NOTE_KINDS)[number]
export const OWN_KINDS: readonly NoteKind[] = ['view', 'plan']
export const HUMAN_KINDS = NOTE_KINDS.filter((k) => !OWN_KINDS.includes(k))
export const noteKindsOf = (w: Pick<NoteOwner, 'kind'>) =>
  NOTE_KINDS.filter((k) => w.kind === 'helper' || !OWN_KINDS.includes(k))
// Who wrote it: the human; an agent, in a chat; review, the look back at a talk that ended.
export type NoteBy = 'human' | 'agent' | 'review'

export const NOTE_CHARS = 500 // one note's
export const NOTES_CHARS = 6000 // an owner's live ones together
export const NOTE_BACK_DAYS = 30 // how long a note that is gone may come back

// A note never changes: an edit is a new one of the same line, and one of a line is live at most. gone: when it was
// replaced or forgotten.
export interface Note {
  id: number
  line: number // the id of its first version
  kind: NoteKind
  text: string
  by: NoteBy
  at: number
  session?: SessionId // the chat that it comes from
  task?: string // the task whose card the human answered with it: its key
  project?: ProjectId // it holds in this project alone
  until?: number // it holds till then
  ends?: string // it holds till this happens, in words
  gone?: number
}
// What a writer gives. was: the note that this one replaces.
export type NoteDraft = Pick<Note, 'kind' | 'text' | 'project' | 'until' | 'ends'> & { was?: number }

export const noteHolds = (x: Pick<Note, 'gone' | 'until'>, now: number) => !x.gone && (!x.until || x.until > now)
export const notesChars = (xs: readonly Note[]) => xs.reduce((n, x) => n + x.text.length, 0)
// Throws unless text fits beside the live notes. Never cut to fit: the writer merges or forgets, so nothing goes
// without a trace.
export function fitNote(beside: readonly Note[], text: string) {
  const n = notesChars(beside) + text.length
  if (n <= NOTES_CHARS) return
  const list = beside.map((x) => `#${x.id} (${x.kind}, ${x.text.length}): ${x.text}`).join('\n')
  throw new HostError(
    'refused',
    `the memory is full: ${n} of ${NOTES_CHARS} characters. Replace or forget a note first:\n${list}`,
  )
}
