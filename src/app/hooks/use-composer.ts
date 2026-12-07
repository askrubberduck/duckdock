import { type RefObject, useEffect } from 'react'

import type { PendingSend } from '../../client/composer-domain.ts'
import type { Handoff } from '../../client/handoff.ts'
import { composerOf, putComposer, sweepComposers, useComposerSlot, useDomainValue } from '../../client/scope.ts'
import { rows, type Slice } from '../../client/store.ts'
import type { WsClient } from '../app-types.ts'
import { useAttachments } from '../attach.tsx'
import type { TextBox } from '../chip-text.tsx'
import { putDraft, useDrafts } from '../drafts.ts'
import { useQuotes } from '../quote.tsx'
import { drafts as currentDrafts } from '../shared.ts'
import { isRemote } from '../tauri.ts'
import { useSlice } from './use-slice.ts'

let pulses = 0 // each send's pulse, told apart

// The one sweep of the composers' attachments, mounted once (App): after any draft, composer slot or chat list moves,
// those untagged or of a removed chat go (scope.ts sweepComposers), so a big unsent file does not outlive them.
const SWEEP = (s: Slice) => s === 'drafts' || s === 'tree'
export function ComposerSweep() {
  useSlice(SWEEP)
  useDomainValue('composers', (s) => s.by)
  useEffect(() =>
    sweepComposers((k) =>
      k.startsWith('new:') || rows().some((r) => r.key === k) ? (currentDrafts().get(k) ?? '') : '',
    ),
  )
  return null
}

// One composer's text: the draft of draftFor, its attachments and quotes, whether it runs as a shell command, and its
// in-flight send state (client/composer-domain.ts: each composer of one draft sees the same). attachTo: where dropped
// and pasted files go (undefined: nowhere). Called once per composer on screen.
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
  // the draft's send in flight (the guard read at once: a second Enter sees it), its bubble, its handed-off plan
  const slot = useComposerSlot(draftFor)
  const isSending = (k: string | undefined) => !!k && !!composerOf(k).sending
  const setSending = (k: string | undefined, on: boolean) =>
    k && putComposer(k, (s) => (!!s.sending === on ? s : { ...s, sending: on || undefined }))
  const setPendingSend = (
    k: string | undefined,
    v: PendingSend | null | ((was: PendingSend | undefined) => PendingSend | null),
  ) =>
    k
    && putComposer(k, (s) => {
      const next = typeof v === 'function' ? v(s.pending) : v
      return !next && !s.pending ? s : { ...s, pending: next ?? undefined }
    })
  // rid: cleared only while that hand-off is still the form's
  const setHandoff = (k: string | undefined, h: Handoff | null, rid?: string) =>
    k && putComposer(k, (s) => (rid && s.handoff?.rid !== rid ? s : { ...s, handoff: h ?? undefined }))
  const pulseSend = (k: string | undefined) => {
    if (!k) return
    const at = (pulses += 1)
    putComposer(k, (s) => ({ ...s, pulse: at }))
    setTimeout(() => putComposer(k, (s) => (s.pulse === at ? { ...s, pulse: undefined } : s)), 260)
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
    sending: !!slot.sending,
    pendingSend: slot.pending ?? null,
    handoff: slot.handoff,
    setHandoff,
    sentPulse: !!slot.pulse,
    isSending,
    setSending,
    setPendingSend,
    pulseSend,
  }
}
