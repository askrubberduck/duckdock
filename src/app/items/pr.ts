// A PR stack row's ⋯ menu (pr-parts.tsx StackMap): open it in a tab, a new workspace on it, this workspace switched
// to it (switchPr asks first), GitHub. held: a workspace has it (this one, or another, which the row's button opens):
// no new workspace and no switch.
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type StackRowModel = { n: number; held: 'self' | 'other' | undefined } // a stack has open PRs only (stackOf)
type StackRowActions = { openTab: () => void; newWs: () => void; switchTo: () => void; openGh: () => void }

export const stackRowItems = ({ n, held }: StackRowModel, a: StackRowActions): MenuItems => [
  { label: t('pr.openTab'), act: a.openTab },
  ...(held
    ? []
    : [
        { label: t('pr.newWs', { n }), act: a.newWs },
        { label: t('pr.switchTo', { n }), act: a.switchTo },
      ]),
  null,
  { label: t('pr.openOnGh'), act: a.openGh },
]

// A PR comment's ⋯ (pr-activity.tsx Activity): quote it in a reply; one of the viewer's own: edit and delete it.
type NoteActions = { quote: () => void; edit: () => void; remove: () => void }
export const prNoteItems = (mine: boolean, a: NoteActions): MenuItems => [
  { label: t('pr.quote'), act: a.quote },
  ...(mine ? [{ label: t('pr.editNote'), act: a.edit }, null, { label: t('pr.deleteNote'), act: a.remove }] : []),
]
