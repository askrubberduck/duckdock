import { type RefObject, useEffect, useRef, useState } from 'react'

import type { Handoff } from '../../client/handoff.ts'
import type { WsClient } from '../app-types.ts'
import { type Att, useAttachments } from '../attach.tsx'
import type { TextBox } from '../chip-text.tsx'
import { putDraft, useDrafts } from '../drafts.ts'
import { useQuotes } from '../quote.tsx'
import { drafts as currentDrafts } from '../shared.ts'
import { isRemote } from '../tauri.ts'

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

// One composer's text: the draft of draftFor, its attachments and quotes, whether it runs as a shell command, and its
// in-flight send state. attachTo: where dropped and pasted files go (undefined: nowhere). App calls it once per
// composer it shows.
export function useComposer({
  client,
  draftFor,
  attachTo,
  input,
}: {
  client: WsClient
  draftFor: string | undefined
  attachTo: string | undefined
  input: RefObject<TextBox | null>
}) {
  // Each chat keeps its own draft, as does each workspace's new-chat composer ("new:" + the workspace). They outlive a
  // quit and a reload (a restarted serve, desktop/src-tauri main.rs, whose error page shows the open one's text).
  const [drafts, setDrafts] = useDrafts(draftFor)
  const text = (draftFor && drafts.get(draftFor)) || ''
  const setDraft = (k: string | undefined, v: string | ((was: string) => string)) =>
    k && setDrafts((m) => putDraft(m, k, typeof v === 'function' ? v(m.get(k) ?? '') : v))
  const setText = (v: string | ((was: string) => string)) => setDraft(draftFor, v)
  const att = useAttachments(
    attachTo,
    (k) => currentDrafts().get(k) ?? '',
    input,
    (k, s) => setDraft(k, (was) => was + s),
    isRemote ? undefined : (selection) => client.clipFiles(selection),
  )
  const quotes = useQuotes(draftFor, text, input, setDraft, (k) => currentDrafts().get(k) ?? '')
  const bang = !isRemote && /^!\S/.test(text) // runs as session.shell (never from a paired device)
  // Per-draft sending guard (ref for synchronous double-Enter prevention + state for UI spinner) and optimistic bubble.
  const sendingRef = useRef(new Set<string>())
  const [sendingSet, setSendingSet] = useState(() => new Set<string>())
  const [pendingMap, setPendingMap] = useState(() => new Map<string, PendingSend>())
  const [handoffs, setHandoffs] = useState(() => new Map<string, Handoff>()) // a new chat's plan, handed off, by its draft's key
  const [pulseKey, setPulseKey] = useState<string | null>(null)
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(pulseTimer.current), [])
  const isSending = (k: string | undefined) => !!k && sendingRef.current.has(k)
  const setSending = (k: string | undefined, on: boolean) => {
    if (!k) return
    if (on) sendingRef.current.add(k)
    else sendingRef.current.delete(k)
    setSendingSet(new Set(sendingRef.current))
  }
  const setPendingSend = (
    k: string | undefined,
    v: PendingSend | null | ((was: PendingSend | undefined) => PendingSend | null),
  ) => {
    if (!k) return
    setPendingMap((m) => {
      const next = typeof v === 'function' ? v(m.get(k)) : v
      if (next === null) {
        if (!m.has(k)) return m
        const n = new Map(m)
        n.delete(k)
        return n
      }
      return new Map(m).set(k, next)
    })
  }
  // rid: cleared only while that hand-off is still the form's
  const setHandoff = (k: string | undefined, h: Handoff | null, rid?: string) =>
    k
    && setHandoffs((m) => {
      if (rid && m.get(k)?.rid !== rid) return m
      const n = new Map(m)
      h ? n.set(k, h) : n.delete(k)
      return n
    })
  const pulseSend = (k: string | undefined) => {
    clearTimeout(pulseTimer.current)
    setPulseKey(k ?? null)
    if (k) pulseTimer.current = setTimeout(() => setPulseKey(null), 260)
  }
  const draftNow = (k: string | undefined) => (k ? (currentDrafts().get(k) ?? '') : '')
  return {
    text,
    setDraft,
    setText,
    draftNow,
    att,
    quotes,
    bang,
    sending: !!draftFor && sendingSet.has(draftFor),
    pendingSend: draftFor ? (pendingMap.get(draftFor) ?? null) : null,
    handoff: draftFor ? handoffs.get(draftFor) : undefined,
    setHandoff,
    sentPulse: !!draftFor && pulseKey === draftFor,
    isSending,
    setSending,
    setPendingSend,
    pulseSend,
  }
}
