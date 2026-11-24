// A board label's menu (right click or ⋯ on it in the board's list): read it, mute it (out of All, no toast), open its
// ticket or its card in the factory, copy its ticket's link.
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

// url: its ticket's in the tracker; onLine: the factory has an item of it.
export type LabelMenuModel = { key: string; unread: number; muted: boolean; url?: string; onLine?: boolean }
export type LabelMenuActions = {
  read: (key: string) => void
  mute: (key: string, on: boolean) => void
  openTicket?: (key: string) => void
  openFactory?: (key: string) => void
  copy: (text: string) => void
}
export function labelMenu(m: LabelMenuModel, a: LabelMenuActions): MenuItems {
  const go = [
    ...(a.openTicket ? [{ label: t('board.openTicket'), act: () => a.openTicket!(m.key) }] : []),
    ...(a.openFactory && m.onLine ? [{ label: t('board.openFactory'), act: () => a.openFactory!(m.key) }] : []),
    ...(m.url ? [{ label: t('board.copyLink'), act: () => a.copy(m.url!) }] : []),
  ]
  return [
    { label: t('board.markRead'), disabled: !m.unread, act: () => a.read(m.key) },
    { label: t(m.muted ? 'board.unmuteLabel' : 'board.muteLabel'), act: () => a.mute(m.key, !m.muted) },
    ...(go.length ? [null, ...go] : []),
  ]
}
