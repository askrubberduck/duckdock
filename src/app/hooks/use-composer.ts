import { type RefObject, useEffect } from 'react'

import type { Handoff } from '../../client/chat/handoff.ts'
import {
  isSending,
  putComposer,
  setPendingSend,
  setSending,
  sweepComposers,
  useComposerSlot,
  useDomainValue,
} from '../../client/scope.ts'
import { rows, type Slice } from '../../client/store.ts'
import type { WsClient } from '../app-types.ts'
import { useAttachments } from '../chat/attach.tsx'
import type { TextBox } from '../chat/chip-text.tsx'
import { useQuotes } from '../chat/quote.tsx'
import { draftOf, setDraft, useDraftValue } from '../drafts.ts'
import { isRemote } from '../tauri.ts'
import { useSlice } from './use-slice.ts'

let pulses = 0 // each send's pulse, told apart

// The one sweep of the composers' attachments, mounted once (App): after any draft, composer slot or chat list moves,
// those untagged or of a removed chat go (scope.ts sweepComposers), so a big unsent file does not outlive them.
const SWEEP = (s: Slice) => s === 'drafts' || s === 'tree'
export function ComposerSweep() {
  useSlice(SWEEP)
  useDomainValue('composers', (s) => s.by)
  useEffect(() => sweepComposers((k) => (k.startsWith('new:') || rows().some((r) => r.key === k) ? draftOf(k) : '')))
  return null
}

// One composer: the attachments and quotes of draftFor's draft, whether it runs as a shell command, and its in-flight
// send state (client/domains/composer.ts: each composer of one draft sees the same). Its text is the field's to read
// (drafts.ts). attachTo: where dropped and pasted files go (undefined: nowhere). Called once per composer on screen.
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
  const setText = (v: string | ((was: string) => string)) => setDraft(draftFor, v)
  const att = useAttachments(
    attachTo,
    draftOf,
    input,
    (k, s) => setDraft(k, (was) => was + s),
    isRemote ? undefined : (selection) => client.clipFiles(selection),
  )
  const quotes = useQuotes(draftFor, input, setDraft, draftOf)
  const bang = useDraftValue(() => !isRemote && /^!\S/.test(draftOf(draftFor))) // runs as session.shell (never from a paired device)
  // the draft's send in flight (the guard read at once: a second Enter sees it), its bubble, its handed-off plan
  const slot = useComposerSlot(draftFor)
  // rid: cleared only while that hand-off is still the form's
  const setHandoff = (k: string | undefined, h: Handoff | null, rid?: string) =>
    k && putComposer(k, (s) => (rid && s.handoff?.rid !== rid ? s : { ...s, handoff: h ?? undefined }))
  const pulseSend = (k: string | undefined) => {
    if (!k) return
    const at = (pulses += 1)
    putComposer(k, (s) => ({ ...s, pulse: at }))
    setTimeout(() => putComposer(k, (s) => (s.pulse === at ? { ...s, pulse: undefined } : s)), 260)
  }
  return {
    setDraft,
    setText,
    draftNow: draftOf,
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
