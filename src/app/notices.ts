// Toasts: the store's notices (errors until dismissed, the rest gone after 6 s, repeats counted), the newest three
// shown. The store drops what expires or is dismissed; this copy by id keeps it for the notices history (⋯ menu).
import { type Notice, state, notify, notifyAct } from '../client/store.ts'
import { t } from '../i18n/index.ts'

export type Logged = Notice & { gone?: boolean }
const SHOWN = 3
const KEEP = 50
// serve going away: every call in flight fails and the store keeps a standing notice; the bar's banner says it once
const quiet = (text: string) => text === t('bar.offline') || text === t('bar.disconnected')

export function sync(list: Logged[], from: Notice[]): Logged[] {
  const live = new Map(from.map((x) => [x.id, x]))
  const kept = list.map((x) => live.get(x.id) ?? (x.gone ? x : { ...x, gone: true }))
  const known = new Set(list.map((x) => x.id))
  return [...kept, ...from.filter((x) => !known.has(x.id))].slice(-KEEP)
}
export const shown = (list: Logged[]) => list.filter((x) => !x.gone && !quiet(x.text)).slice(-SHOWN)

// Synced on read, not on the store's (per-frame) notification: a render in between would read a stale log and the
// version it saw would then skip the re-render, leaving a new toast unshown.
let log: Logged[] = [],
  last: Notice[] | undefined
export const notices = () => (state.notices !== last && ((last = state.notices), (log = sync(log, last))), log)

export const ok = (text: string) => notify(text, 'ok') // a success toast (green)

// A done-at-once action's toast with Undo, in place of a confirm: notice id -> its undo.
export const undoable = (text: string, undo: () => void) => notifyAct(text, 'ok', t('toast.undo'), undo)
