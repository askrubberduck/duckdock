import { useCallback, useMemo, useSyncExternalStore } from 'react'

import { rows, state, versionOf, subscribeTo, type Key, type Slice } from '../../client/store.ts'
import { spentOf } from '../../client/usage.ts'
import type { SessionEvent } from '../../protocol.ts'

// A store subscription to some slices (store.ts Slice): a re-render on a frame that bumped one of them, none on the
// rest. want: one slice, or a predicate that stays the same function (a module constant).
export function useSlice(want: Slice | ((s: Slice) => boolean)) {
  const is = useMemo(() => (typeof want === 'function' ? want : (s: Slice) => s === want), [want])
  const sub = useCallback((fn: () => void) => subscribeTo(is, fn), [is])
  const snap = useCallback(() => versionOf(is), [is])
  return useSyncExternalStore(sub, snap, snap)
}

// One value of a slice, re-read on its bumps: a re-render only when the value changes (Object.is). get returns the same
// value for the same store (a number, a boolean, an event as stored), never a new object.
export function useSelect<T>(slice: Slice, get: () => T): T {
  const sub = useCallback((fn: () => void) => subscribeTo((s) => s === slice, fn), [slice])
  return useSyncExternalStore(sub, get, get)
}

// Everything but one chat's transcript, row or streaming blocks, and the drafts: App, whose tree re-renders with it. A
// reply to the open chat moves chat:k and row:k only (store.ts sync), and a streamed chunk or command tail live:k
// only, so App does not re-render for them; a status, mark or unread moves the tree. App reads the open draft alone
// (drafts.ts useDrafts).
export const COLD = (s: Slice) =>
  s !== 'drafts' && !s.startsWith('chat:') && !s.startsWith('row:') && !s.startsWith('live:')

// A chat's session row as the store has it now, re-read on each change of the row (row:k).
export function useRow(k: Key | undefined) {
  useSlice(`row:${k ?? ''}`)
  return k ? rows().find((r) => r.key === k)?.session : undefined
}

// The latest message from another chat still held (not resolved): y delivers it, n discards it.
export function heldOf(events: SessionEvent[]) {
  const resolved = new Set(events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
  return events.findLast(
    (e): e is Extract<SessionEvent, { type: 'message' }> => e.type === 'message' && !e.auto && !resolved.has(e.id),
  )
}

const NONE: SessionEvent[] = []
// A chat's transcript and what it says, re-read on each change of it (chat:k): its events, the message held, the
// tokens and dollars spent.
export function useTranscript(k: Key | undefined) {
  useSlice(`chat:${k ?? ''}`)
  const events = (k && state.events.get(k)) || NONE
  // length: the store may append in place
  const lastHeld = useMemo(() => heldOf(events), [events, events.length])
  const { cost, used } = useMemo(() => spentOf(events), [events, events.length])
  return { events, lastHeld, cost, used }
}
