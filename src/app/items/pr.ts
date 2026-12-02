// A PR stack row's ⋯ menu (pr-parts.tsx StackMap): open it in a tab, a new workspace on it, this workspace switched
// to it (switchPr asks first), GitHub. held: a workspace has it (this one, or another, which the row's button opens).
// Held or merged: no new workspace and no switch.
import type { prState } from '../../client/look.ts'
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
    const w = holderOf(p, ws.projectId, others, ws.id),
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

// The PR tab's ⋯ (pr-full.tsx Head): GitHub, refresh; an open PR or a draft: close it.
type PageActions = { openGh: () => void; refresh: () => void; close: () => void }
export const prPageItems = (state: ReturnType<typeof prState>, a: PageActions): MenuItems => [
  { label: t('pr.openOnGh'), act: a.openGh },
  { label: t('pr.refresh'), act: a.refresh },
  ...(state === 'open' || state === 'draft' ? [null, { label: t('pr.close'), danger: true, act: a.close }] : []),
]

// The activity's filter menu (pr-activity.tsx Activity): what it shows (open: the unresolved threads' count) and its order.
export type ActivityFilter = 'all' | 'open' | 'mine'
type ActivityModel = { filter: ActivityFilter; open: number; oldest: boolean }
type ActivityActions = { show: (f: ActivityFilter) => void; order: (oldest: boolean) => void }
export const activityItems = ({ filter, open, oldest }: ActivityModel, a: ActivityActions): MenuItems => [
  ...(['all', 'open', 'mine'] as const).map((f) => ({
    label: t(`pr.filter.${f}`),
    aside: f === 'open' && open ? `${open}` : undefined,
    checked: f === filter,
    act: () => a.show(f),
  })),
  null,
  { label: t('pr.newest'), checked: !oldest, act: () => a.order(false) },
  { label: t('pr.oldest'), checked: oldest, act: () => a.order(true) },
]

// A PR comment's ⋯ (pr-activity.tsx Activity): quote it in a reply; one of the viewer's own: edit and delete it.
type NoteActions = { quote: () => void; edit: () => void; remove: () => void }
export const prNoteItems = (mine: boolean, a: NoteActions): MenuItems => [
  { label: t('pr.quote'), act: a.quote },
  ...(mine ? [{ label: t('pr.editNote'), act: a.edit }, null, { label: t('pr.deleteNote'), act: a.remove }] : []),
]
