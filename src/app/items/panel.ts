// The right panel's ⋯ (panel/panel.tsx), where the Ticket tab does not link the branch's Work item (work: its key).
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

export const panelItems = (work: string, openWork: () => void): MenuItems => [
  { label: t('work.link', { key: work }), act: openWork },
]
