// The right panel's ⋯ (panel.tsx): refresh, and the branch's Work item (work: its key).
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type PanelActions = { refresh: () => void; openWork: () => void }
export const panelItems = (work: string | undefined, a: PanelActions): MenuItems => [
  { label: t('common.refresh'), act: a.refresh },
  ...(work ? [{ label: t('work.link', { key: work }), act: a.openWork }] : []),
]
