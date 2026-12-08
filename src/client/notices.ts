// Notices: errors stay until dismiss(id); info and ok go after 6 s. The same text and level as the newest notice
// counts up instead of stacking, unless alone (one with an action of its own: Undo). level omitted: a "✕ " text is an
// error, anything else info (the TUI's callers and conn.ts's notices still mark errors so). The "✕ " is not part of a
// notice's text. notify("") does nothing.
// store.ts imports this module back: read its imports inside functions only, never at load.
import { t } from '../i18n/index.ts'
import { isKind } from '../protocol.ts'
import { bump, state } from './store.ts'
import { msg } from './types.ts'

type NoticeLevel = 'error' | 'info' | 'ok'
export interface Notice {
  id: number
  text: string
  level: NoticeLevel
  ts: number
  count: number
  offline?: true // serve is down: the bar's banner says so, not a toast (notices.ts)
}
let noticeId = 0,
  offline = 0, // offline: the serve-down notice's id (the disconnected one, or serve's refusal)
  serveUp: (() => boolean) | undefined, // ws.ts's connected(), once connect() has it; the TUI has none
  wasUp = false
const expiry = new Map<number, ReturnType<typeof setTimeout>>()

// down: it says serve is down (a call failed for it, or the standing notice itself).
export function notify(
  msg: string,
  level?: NoticeLevel,
  { alone = false, down = false }: { alone?: boolean; down?: boolean } = {},
): number {
  if (!msg) return 0
  const text = msg.replace(/^✕ /, '')
  level ??= msg.startsWith('✕') ? 'error' : 'info'
  const ns = state.notices,
    last = ns.at(-1)
  // Calls failing while serve is down repeat what the offline notice says.
  const standing = down && offline > 0 ? ns.find((n) => n.id === offline) : undefined
  const same = standing ?? (!alone && last?.text === text && last.level === level ? last : undefined)
  const n: Notice = same
    ? { ...same, ts: Date.now(), count: same.count + 1 }
    : { id: ++noticeId, text, level, ts: Date.now(), count: 1, ...(down && { offline: true as const }) }
  state.notices = (same ? ns.map((x) => (x === same ? n : x)) : [...ns, n]).slice(-50)
  if (n.level !== 'error') {
    clearTimeout(expiry.get(n.id))
    const timer = setTimeout(() => dismiss(n.id), 6000)
    ;(timer as { unref?: () => void }).unref?.()
    expiry.set(n.id, timer)
  }
  bump('notices')
  return n.id
}
// A failed call's error notice; one that failed for serve being down (ws.ts offline) counts on its standing notice.
export const notifyError = (e: unknown, level: NoticeLevel = 'error') =>
  notify(msg(e), level, { down: isKind(e, 'disconnected') && serveUp?.() === false })
export const run = (p: Promise<unknown>) => p.catch((e) => notifyError(e))
// A notice with an action of its own (the app's toast shows its button): Undo, a view's Open or Log.
export const noticeActs = new Map<number, { label: string; run: () => void }>()
export const notifyAct = (msg: string, level: NoticeLevel, label: string, run: () => void) =>
  void noticeActs.set(notify(msg, level, { alone: true }), { label, run })
export function dismiss(id: number) {
  clearTimeout(expiry.get(id))
  expiry.delete(id)
  const ns = state.notices.filter((n) => n.id !== id)
  if (ns.length === state.notices.length) return
  state.notices = ns
  bump('notices')
}

// ws.ts (over serve): one standing notice while serve is down, once it has been up. connect() passes its client's
// connected(); each sync checks it.
export function watchServe(up: (() => boolean) | undefined) {
  serveUp = up
  wasUp = false
}
export function checkServe() {
  if (serveUp?.()) {
    wasUp = true
    if (offline) (dismiss(offline), (offline = 0))
  } else if (serveUp && wasUp && !offline) offline = notify(t('bar.disconnected'), 'error', { down: true })
}
// serve's own notice (a refusal): it says why, not "reconnecting", and goes like that one on reconnect.
export function serveRefused(text: string) {
  if (offline) dismiss(offline)
  offline = notify(text)
}

// resetStore's part: no notices, their timers stopped.
export function resetNotices() {
  state.notices = []
  for (const timer of expiry.values()) clearTimeout(timer)
  expiry.clear()
  noticeActs.clear()
  offline = 0 // noticeId runs on: tui/notices.ts's logged keeps the ids it took
}
