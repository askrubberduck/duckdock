// The app's toasts: the newest three live ones of the notices domain (client/notices.ts), and Undo's.
import { type Notice, notify } from '../client/notices.ts'
import { t } from '../i18n/index.ts'

// serve going away (offline): every call in flight fails and the domain keeps a standing notice; the bar's banner says
// it once
export const shown = (list: Notice[]) => list.filter((x) => !x.gone && !x.offline).slice(-3)

// A done-at-once action's toast with Undo, in place of a confirm.
export const undoable = (text: string, undo: () => void) =>
  notify(text, 'ok', { act: { label: t('toast.undo'), run: undo } })
