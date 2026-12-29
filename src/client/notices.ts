// Toasts: one way in, notify(); the notices domain (domains/notices.ts) decides the rest. A text "✕ …" is an error, any
// other text info, unless level says; a thrown value is an error with its message. A disconnected host's error counts
// on its host's toast (host:<name>), which goes when the host is back; one that failed for serve being down counts on
// serve's standing notice. notify("") does nothing.
// store.ts imports this module back: read its imports inside functions only, never at load.
import { t } from '../i18n/index.ts'
import { isKind } from '../protocol.ts'
import type { Notice } from './domains/notices.ts'
import { report, scope } from './scope.ts'
import { msg } from './types.ts'

export type { Notice }
let serveUp: (() => boolean) | undefined // ws.ts's connected(), once connect() has it; the TUI has none
const read = () => scope.read('notices')

// The live notices, oldest first: the same array while none changed.
let seenList: Notice[] | undefined,
  liveList: Notice[] = []
export function live(): Notice[] {
  const l = read().list
  if (l !== seenList) ((seenList = l), (liveList = l.filter((x) => !x.gone)))
  return liveList
}

// An action's function, by its notice's id (the label is the notice's act): a function is not state.
export const noticeActs = new Map<number, () => void>()

// what: a text, or a failure. cause: what keeps it true (clear(cause) when it no longer is). act: its own button.
export function notify(
  what: unknown,
  level?: Notice['level'],
  { cause, act, down }: { cause?: string; act?: { label: string; run: () => void }; down?: boolean } = {},
): number {
  let text: string
  if (typeof what === 'string') {
    if (!what) return 0
    text = what.replace(/^✕ /, '')
    level ??= what.startsWith('✕') ? 'error' : 'info'
  } else {
    text = msg(what)
    level ??= 'error'
    if (isKind(what, 'disconnected')) {
      down ||= serveUp?.() === false
      const host = what instanceof Error && 'host' in what && typeof what.host === 'string' && what.host
      if (host) cause ??= `host:${host}`
    }
  }
  scope.emit('notices.say', { text, level, at: Date.now(), cause, act: act?.label, down }).catch(report)
  const id = read().said
  if (act) noticeActs.set(id, act.run)
  return id
}
export const run = (p: Promise<unknown>) => p.catch((e: unknown) => notify(e))
export const dismiss = (id: number) => void scope.emit('notices.gone', { id }).catch(report)
// Its notice goes: what it said is no longer true.
export const clear = (cause: string) => void scope.emit('notices.clear', { cause }).catch(report)
// on: the human reads it (the app's toast under the pointer): its time stops; off: it starts over.
export const hold = (id: number, on: boolean) =>
  void scope.emit('notices.hold', { id, on, at: Date.now() }).catch(report)

// ws.ts (over serve): one standing notice while serve is down, once it has been up. connect() passes its client's
// connected(); each sync checks it.
const served = (x: { serve?: number; wasUp?: boolean }) => void scope.emit('notices.serve', x).catch(report)
export function watchServe(up: (() => boolean) | undefined) {
  serveUp = up
  served({ wasUp: false })
}
export function checkServe() {
  const { serve, wasUp } = read()
  if (serveUp?.()) {
    if (!wasUp) served({ wasUp: true })
    if (serve) (dismiss(serve), served({ serve: 0 }))
  } else if (serveUp && wasUp && !serve) served({ serve: notify(t('bar.disconnected'), 'error', { down: true }) })
}
// serve's own notice (a refusal): it says why, not "reconnecting", and goes like that one on reconnect.
export function serveRefused(text: string) {
  const { serve } = read()
  if (serve) dismiss(serve)
  served({ serve: notify(text) })
}

// Tests set the live notices as they were; resetStore empties them.
export const setNotices = (ns: Notice[]) => void scope.emit('notices.set', ns).catch(report)
export function resetNotices() {
  setNotices([]) // ids run on: tui/notices.ts logs the ids above the last it took
  noticeActs.clear()
}
