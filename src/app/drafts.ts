// The composer's drafts by key: a chat's key, or "new:" + the workspace (or the project, on the New workspace
// screen) for its new-chat composer. Only the field reads the text (useDraft): a letter re-renders it alone. The rest
// reads a value of it (useDraftValue), or the text as an act runs (draftOf).
import { useEffect, useSyncExternalStore } from 'react'

import { subscribeTo } from '../client/store.ts'
import * as shared from './shared.ts'

// An empty draft is no draft; the same map back when nothing changed, so React skips the render.
export function putDraft(m: Map<string, string>, k: string, s: string): Map<string, string> {
  if (s === (m.get(k) ?? '')) return m
  const n = new Map(m)
  s ? n.set(k, s) : n.delete(k)
  return n
}

export const draftOf = (k: string | undefined) => (k && shared.drafts().get(k)) || ''
const edited = new Set<() => void>() // an edit renders at once, not on the store's next frame: the field would lag its keys
// rendered: the drafts the edited field showed (shared.ts revOf)
export function setDraft(k: string | undefined, v: string | ((was: string) => string), rendered?: Map<string, string>) {
  if (!k) return
  shared.setDrafts((m) => putDraft(m, k, typeof v === 'function' ? v(m.get(k) ?? '') : v), rendered)
  edited.forEach((fn) => fn())
}

const subscribe = (fn: () => void) => {
  const off = subscribeTo((s) => s === 'drafts', fn)
  edited.add(fn)
  return () => (off(), void edited.delete(fn))
}
// A value of the drafts, re-read on each change: a re-render only when it differs (Object.is).
export const useDraftValue = <T>(get: () => T) => useSyncExternalStore(subscribe, get, get)

// The drafts are serve's state.db's (shared.ts), the open one's text also kept in localStorage for main.rs's error page.
export function useDraft(k: string | undefined) {
  const text = useDraftValue(() => draftOf(k))
  const m = shared.drafts()
  useEffect(() => void (shared.on() && shared.keepCopy(m, k)), [m, k])
  return [text, (v: string) => setDraft(k, v, m)] as const
}
// The open draft's copy kept, whichever field shows it. Mounted once (App), after the fields.
export function DraftCopy({ k }: { k: string | undefined }) {
  useDraft(k)
  return null
}
