// A board label's menu (right click or ⋯ on it in the board's list): read it, mute it (out of All, no toast), open its
// ticket.
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

export type LabelMenuModel = { key: string; unread: number; muted: boolean }
export type LabelMenuActions = {
  read: (key: string) => void
  mute: (key: string, on: boolean) => void
  openTicket?: (key: string) => void
}
export const labelMenu = (m: LabelMenuModel, a: LabelMenuActions): MenuItems => [
  { label: t('board.markRead'), disabled: !m.unread, act: () => a.read(m.key) },
  { label: t(m.muted ? 'board.unmuteLabel' : 'board.muteLabel'), act: () => a.mute(m.key, !m.muted) },
  ...(a.openTicket ? [null, { label: t('board.openTicket'), act: () => a.openTicket!(m.key) }] : []),
]
