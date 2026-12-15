// Notices: info and ok go after 6 s, an error after 15 s. An error with a cause or an action of its own (Log, Terminal)
// stays until clear(cause) or dismiss(id); so does serve's standing one. hold() stops a notice's timer while the human
// reads it. A notice with a cause replaces the live one with that cause (its count goes up if the text is the same).
// Otherwise the same text and level as the newest notice counts up instead of stacking, unless it has an action of
// its own (Undo). level omitted: a "✕ " text is an error, anything else info (the TUI's callers and conn.ts's
// notices still mark errors so). The "✕ " is not part of a notice's text. notify("") does nothing.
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
  cause?: string // what keeps it true: `host:<name>`, `install:<key>`…; clear(cause) dismisses it
}
type Act = { label: string; run: () => void }
let noticeId = 0,
  offline = 0, // offline: the serve-down notice's id (the disconnected one, or serve's refusal)
  serveUp: (() => boolean) | undefined, // ws.ts's connected(), once connect() has it; the TUI has none
  wasUp = false
const expiry = new Map<number, ReturnType<typeof setTimeout>>()

// How long a notice shows; undefined: until clear or dismiss.
const life = (n: Notice) =>
  n.level !== 'error' ? 6000 : n.cause || n.offline || noticeActs.has(n.id) ? undefined : 15_000
const stop = (id: number) => (clearTimeout(expiry.get(id)), expiry.delete(id))
function arm(n: Notice) {
  stop(n.id)
  const ms = life(n)
  if (ms === undefined) return
  const timer = setTimeout(() => dismiss(n.id), ms)
  ;(timer as { unref?: () => void }).unref?.()
  expiry.set(n.id, timer)
}

// down: it says serve is down (a call failed for it, or the standing notice itself). act: the notice's own action.
export function notify(
  msg: string,
  level?: NoticeLevel,
  { down = false, cause, act }: { down?: boolean; cause?: string; act?: Act } = {},
): number {
  if (!msg) return 0
  const text = msg.replace(/^✕ /, '')
  level ??= msg.startsWith('✕') ? 'error' : 'info'
  const ns = state.notices,
    last = ns.at(-1)
  // Calls failing while serve is down repeat what the offline notice says.
  const standing = down && offline > 0 ? ns.find((n) => n.id === offline) : undefined
  const caused = !standing && cause ? ns.find((n) => n.cause === cause) : undefined
  const repeat = (x?: Notice) => x?.text === text && x.level === level
  const same = standing ?? (caused ? (repeat(caused) ? caused : undefined) : !act && repeat(last) ? last : undefined)
  const n: Notice = same
    ? { ...same, ts: Date.now(), count: same.count + 1 }
    : {
        id: ++noticeId,
        text,
        level,
        ts: Date.now(),
        count: 1,
        ...(down && { offline: true as const }),
        ...(cause && { cause }),
      }
  const kept = caused && caused !== same ? (stop(caused.id), ns.filter((x) => x !== caused)) : ns
  state.notices = (same ? kept.map((x) => (x === same ? n : x)) : [...kept, n]).slice(-50)
  if (act) noticeActs.set(n.id, act)
  arm(n)
  bump('notices')
  return n.id
}
// A failed call's error notice; one that failed for serve being down (ws.ts offline) counts on its standing notice.
// A host that is down is its cause (conn.ts's HostError names it): checkHosts clears it when the host is back.
export const notifyError = (e: unknown, level: NoticeLevel = 'error', { cause }: { cause?: string } = {}) => {
  const down = isKind(e, 'disconnected'),
    host = down && e instanceof Error && 'host' in e && typeof e.host === 'string' && e.host
  return notify(msg(e), level, {
    down: down && serveUp?.() === false,
    cause: cause ?? (host ? `host:${host}` : undefined),
  })
}
export const run = (p: Promise<unknown>) => p.catch((e) => notifyError(e))
// A notice with an action of its own (the app's toast shows its button): Undo, a view's Open or Log.
export const noticeActs = new Map<number, Act>()
export const notifyAct = (msg: string, level: NoticeLevel, label: string, run: () => void, cause?: string) =>
  void notify(msg, level, { act: { label, run }, cause })
// The live notice of this cause goes: what it said is no longer true.
export function clear(cause: string) {
  const n = state.notices.find((x) => x.cause === cause)
  if (n) dismiss(n.id)
}
// A read under cause ended: e, its failure's toast; none, a good read, which clears that toast.
export const readEnded = (cause: string, e?: unknown) =>
  e === undefined ? clear(cause) : void notifyError(e, 'error', { cause })
// on: the human reads the notice (the app's toast under the pointer): its timer stops; off: it starts over.
export function hold(id: number, on: boolean) {
  const n = state.notices.find((x) => x.id === id)
  if (!n) return
  if (on) stop(id)
  else arm(n)
}
export function dismiss(id: number) {
  stop(id)
  const ns = state.notices.filter((n) => n.id !== id)
  if (ns.length === state.notices.length) return
  state.notices = ns
  bump('notices')
}
// Each sync: a host that is connected again, or no longer listed, no longer causes its notices; nor does a workspace
// that left its host's list (a host off line keeps them: its list is not known).
export function checkHosts(
  hosts: readonly { name: string; connected: boolean; workspaces: readonly { id: string }[] }[],
) {
  const of = new Map(hosts.map((h) => [h.name, h]))
  const gone = (c: string) => {
    if (c.startsWith('host:')) return of.get(c.slice(5))?.connected !== false
    if (!c.startsWith('ws:')) return false
    const at = c.indexOf('/'),
      h = of.get(c.slice(3, at))
    return !h || (h.connected && !h.workspaces.some((w) => w.id === c.slice(at + 1)))
  }
  for (const n of state.notices) if (n.cause && gone(n.cause)) dismiss(n.id)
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
