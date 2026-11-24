/** @jsxImportSource react */
// A turn's ⋯ menu (its footer's) and a waiting plan's: new tab, workspace or host from here work mid-turn; a rewind
// does not.
import { t } from '../../i18n/index.ts'
import type { ForkAt } from '../chat.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// seq: the event to fork at. end: the finished turn's, for its rewind and review (a plan mid-turn has none); last:
// whether it is the chat's latest (nothing to rewind).
export type TurnMenuModel = { seq: number; busy: boolean; end?: { turn: number; last: boolean } }

// The host item's submenu: every other host, one that cannot take the copy off with why; none at all: the item off.
function hostItem(seq: number, fork: ForkAt) {
  const { why, hosts } = fork.hosts()
  return {
    label: t('fork.host'),
    glyph: <Icon name="server" />,
    disabled: !!why,
    hint: why,
    sub: hosts.map((h) => ({
      label: h.name,
      disabled: !h.project,
      note: h.why,
      act: () => h.project && fork.copy(seq, h.name, h.project),
    })),
  }
}

export const turnMenu = ({ seq, busy, end }: TurnMenuModel, fork: ForkAt): MenuItems => [
  ...(!fork.canSub ? [] : [{ label: t('sub.here'), glyph: '⑂', act: () => fork.at('sub', seq) }, null]),
  { label: t('fork.tab'), glyph: <Icon name="plus" />, act: () => fork.at('tab', seq) },
  { label: t('fork.workspace'), glyph: <Icon name="gitBranch" />, act: () => fork.at('workspace', seq) },
  hostItem(seq, fork),
  ...(end
    ? [
        {
          label: t('fork.reset'),
          glyph: <Icon name="undo" />,
          disabled: busy || end.last,
          hint: busy ? t('handoff.busy') : undefined,
          act: () => fork.at('reset', seq),
        },
        {
          label: t('review.turn'),
          title: t('review.tip'),
          glyph: <Icon name="eye" />,
          act: () => fork.at('review', end.turn),
        },
      ]
    : []),
]
