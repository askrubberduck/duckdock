// The composers domain (eddy): what each draft (a chat's key, "new:" + a workspace or a project) holds besides its text, shared by
// every composer that shows it (a chat's pane, App's, a child's): its attachments, its send in flight with the guard
// against a second one, its handed-off plan and its sent pulse. Not kept: they end with the window.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { ImageMime } from '../../protocol.ts'
import type { LocalAtt } from '../chat/clip-files.ts'
import type { Handoff } from '../chat/handoff.ts'

// An image the agents take (mime, url: its preview), else a file hostd writes into the worktree; n: its tag's number.
export type Att = { name: string; bytes: number; data: string; n: number } & (
  | { mime: ImageMime; url: string }
  | { mime?: undefined; url?: undefined }
)
// A file read here as a draft holds it, tagged n.
export const attOf = (a: LocalAtt, n: number): Att =>
  a.mime ? { ...a, name: a.name ?? 'image.png', n, url: `data:${a.mime};base64,${a.data}` } : { ...a, n }
// A message the human just sent, shown at the bottom of the chat until hostd broadcasts its user event (or rolls back
// on error). progress: blob.write bytes while attachments upload, null once waiting on session.send/create.
export type PendingSend = {
  text: string
  atts: Att[]
  baseSeq: number
  progress: { done: number; total: number } | null
  queued?: true // shown in the queue strip, till Session.queue holds its rid
  rid?: string // its session.send's
}
// Its upload's percent; null: no upload, or its size not known yet.
export const sendPct = (p: PendingSend) =>
  p.progress && p.progress.total > 0 ? Math.min(100, Math.round((p.progress.done / p.progress.total) * 100)) : null
export type ComposerSlot = {
  atts?: Att[] // an attachment only ever goes with the draft it was added in
  pending?: PendingSend
  sending?: true
  handoff?: Handoff // a new chat's plan, handed off
  pulse?: number // just sent: the send button's pulse, by its send (a later one's not ended by an earlier timer)
}
type ComposersState = { by: Record<string, ComposerSlot> }
type ComposersActions = { set: Reduce<Record<string, ComposerSlot>> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    composers: DomainType<ComposersState, ComposersActions>
  }
}

export const composers = defineDomain('composers', [], {
  state: { by: {} } as ComposersState,
  actions: { set: reduce((_, { input }) => ({ by: input })) },
})
