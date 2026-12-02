// A PR stack row's ⋯ menu (pr-parts.tsx StackMap): open it in a tab, a new workspace on it, this workspace switched
// to it (switchPr asks first), GitHub. held: a workspace has it (this one, or another, which the row's button opens).
// Held or merged: no new workspace and no switch.
import { holderOf } from '../../client/prs.ts'
import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { PullRequest, Workspace } from '../../protocol.ts'
import type { PrActs } from '../pr-parts.tsx'
import type { MenuItems } from '../ui/menu.tsx'

type StackRowModel = { n: number; merged: boolean; held: 'self' | 'other' | undefined }
type StackRowActions = { openTab: () => void; newWs: () => void; switchTo: () => void; openGh: () => void }

export const stackRowItems = ({ n, merged, held }: StackRowModel, a: StackRowActions): MenuItems => [
  { label: t('pr.openTab'), act: a.openTab },
  ...(held || merged
    ? []
    : [
        { label: t('pr.newWs', { n }), act: a.newWs },
        { label: t('pr.switchTo', { n }), act: a.switchTo },
      ]),
  null,
  { label: t('pr.openOnGh'), act: a.openGh },
]

// The panel head's stack menu (panel-pr.tsx): top layer first, each a submenu (stackRowItems, and the other workspace
// that has it), the current one checked; the trunk last.
type StackModel = { pr: PullRequest; stack: PullRequest[]; ws: Workspace; others: Workspace[] }
type StackActions = Pick<PrActs, 'openPr' | 'newWs' | 'switchTo' | 'jump'> & { openGh: (p: PullRequest) => void }
export const stackItems = ({ pr, stack, ws, others }: StackModel, a: StackActions): MenuItems => [
  ...stack.toReversed().map((p) => {
    const w = holderOf(p, ws.projectId, others),
      other = w && w.id !== ws.id ? w : undefined
    return {
      label: p.title,
      aside: `#${p.number}`,
      checked: p.number === pr.number,
      sub: [
        ...(other ? [{ label: t('pr.toWs', { name: wsLabel(other) }), act: () => a.jump(other) }] : []),
        ...stackRowItems(
          { n: p.number, merged: p.state === 'merged', held: w ? (other ? 'other' : 'self') : undefined },
          {
            openTab: () => a.openPr(p.number),
            newWs: () => a.newWs(p),
            switchTo: () => a.switchTo(p),
            openGh: () => a.openGh(p),
          },
        ),
      ],
    }
  }),
  null,
  { label: stack[0]!.base, disabled: true },
]

// A PR comment's ⋯ (pr-activity.tsx Activity): quote it in a reply; one of the viewer's own: edit and delete it.
type NoteActions = { quote: () => void; edit: () => void; remove: () => void }
export const prNoteItems = (mine: boolean, a: NoteActions): MenuItems => [
  { label: t('pr.quote'), act: a.quote },
  ...(mine ? [{ label: t('pr.editNote'), act: a.edit }, null, { label: t('pr.deleteNote'), act: a.remove }] : []),
]
