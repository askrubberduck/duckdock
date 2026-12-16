// A PR stack row's ⋯ menu (pr-parts.tsx StackMap): open it in a tab or on its forge, then a new workspace on it or this
// workspace switched to it (switchPr asks first). held: a workspace has it. Held or merged: no new workspace and no
// switch. The workspace that has it: the row's own button. merge: GitHub's stack merged up to it (asked first), when
// nothing holds that.
import type { prState } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type StackRowModel = { n: number; merged: boolean; held: boolean; forge: string } // forge: its name
type StackRowActions = {
  openTab: () => void
  newWs: () => void
  switchTo: () => void
  openGh: () => void
  merge?: () => void
}

export const stackRowItems = ({ n, merged, held, forge }: StackRowModel, a: StackRowActions): MenuItems => {
  const place =
    held || merged
      ? []
      : [
          { label: t('pr.newWs', { n }), act: a.newWs },
          { label: t('pr.switchTo', { n }), act: a.switchTo },
        ]
  return [
    { label: t('pr.openPr'), act: a.openTab },
    { label: t('pr.openOnGh', { forge }), act: a.openGh },
    ...(a.merge ? [null, { label: `${t('pr.mergeUpTo', { n })}…`, act: a.merge }] : []),
    ...(place.length ? [null, ...place] : []),
  ]
}

// The PR tab's ⋯ (pr-full.tsx Head): its forge (forge: the name), refresh; an open PR or a draft: close it.
type PageModel = { state: ReturnType<typeof prState>; forge: string }
type PageActions = { openGh: () => void; refresh: () => void; close: () => void }
export const prPageItems = ({ state, forge }: PageModel, a: PageActions): MenuItems => [
  { label: t('pr.openOnGh', { forge }), act: a.openGh },
  { label: t('pr.refresh'), act: a.refresh },
  ...(state === 'open' || state === 'draft' ? [null, { label: `${t('pr.close')}…`, danger: true, act: a.close }] : []),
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
  ...(mine
    ? [{ label: t('pr.editNote'), act: a.edit }, null, { label: `${t('pr.deleteNote')}…`, danger: true, act: a.remove }]
    : []),
]
