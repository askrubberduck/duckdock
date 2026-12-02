// The right panel's ⋯ (panel.tsx), where the Ticket tab does not link the branch's Work item: refresh, and the item
// (work: its key).
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type PanelActions = { refresh: () => void; openWork: () => void }
export const panelItems = (work: string, a: PanelActions): MenuItems => [
  { label: t('common.refresh'), act: a.refresh },
  { label: t('work.link', { key: work }), act: a.openWork },
]
