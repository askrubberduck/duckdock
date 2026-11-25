import type { RefObject } from 'react'

import { useAttachments } from '../attach.tsx'
import type { TextBox } from '../chip-text.tsx'
import { putDraft, useDrafts } from '../drafts.ts'
import type { Client } from '../modals.tsx'
import { useQuotes } from '../quote.tsx'
import { drafts as currentDrafts } from '../shared.ts'
import { isRemote } from '../tauri.ts'

// One composer's text: the draft of draftFor, its attachments and quotes, and whether it runs as a shell command.
// attachTo: where dropped and pasted files go (undefined: nowhere). App calls it once per composer it shows.
export function useComposer({
  client,
  draftFor,
  attachTo,
  input,
}: {
  client: Client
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
  const quotes = useQuotes(draftFor, text, input, (k, s) => setDraft(k, (was) => was + s))
  const bang = !isRemote && /^!\S/.test(text) // runs as session.shell (never from a paired device)
  return { text, setDraft, setText, att, quotes, bang }
}
