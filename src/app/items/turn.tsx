/** @jsxImportSource react */
// A turn's ⋯ menu (its footer's) and a waiting plan's: new tab or workspace from here work mid-turn; a rewind does not.
import { t } from '../../i18n/index.ts'
import type { ForkAt } from '../chat.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// seq: the event to fork at. end: the finished turn's, for its rewind and review (a plan mid-turn has none); last:
// whether it is the chat's latest (nothing to rewind).
export type TurnMenuModel = { seq: number; busy: boolean; end?: { turn: number; last: boolean } }

export const turnMenu = ({ seq, busy, end }: TurnMenuModel, fork: ForkAt): MenuItems => [
  { label: t('fork.tab'), glyph: <Icon name="plus" />, act: () => fork('tab', seq) },
  { label: t('fork.workspace'), glyph: <Icon name="gitBranch" />, act: () => fork('workspace', seq) },
  ...(end
    ? [
        {
          label: t('fork.reset'),
          glyph: <Icon name="undo" />,
          disabled: busy || end.last,
          hint: busy ? t('handoff.busy') : undefined,
          act: () => fork('reset', seq),
        },
        {
          label: t('review.turn'),
          title: t('review.tip'),
          glyph: <Icon name="eye" />,
          act: () => fork('review', end.turn),
        },
      ]
    : []),
]
