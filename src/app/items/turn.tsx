/** @jsxImportSource react */
// The places a chat or a plan goes from here (one menu, one order, one set of words), as Fork and Hand off open it;
// and a turn's ⋯: its rewind and review. Forks work mid-turn; a rewind does not.
import type { HandoffAt } from '../../client/handoff.ts'
import { t } from '../../i18n/index.ts'
import type { ForkAt } from '../chat.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// end: the finished turn's, for its rewind and review; last: whether it is the chat's latest (nothing to rewind).
type TurnMenuModel = { seq: number; busy: boolean; end: { turn: number; last: boolean } }

// The places, in their one order: a new chat, a new workspace, another host, then a subchat where sub is given. The
// host item's submenu: every other host, one that cannot take it off with why; none at all: the item off. The button
// names the act, so the words name the place. A new place: a PlaceAt case, its item here, its act in each go.
export function placeMenu(go: (at: HandoffAt) => void, hosts: ForkAt['hosts'], sub?: () => void): MenuItems {
  const { why, hosts: list } = hosts()
  return [
    { label: t('ap.toChat'), glyph: <Icon name="plus" />, act: () => go('chat') },
    { label: t('ap.toWorkspace'), glyph: <Icon name="gitBranch" />, act: () => go('workspace') },
    {
      label: t('ap.toHost'),
      glyph: <Icon name="server" />,
      disabled: !!why,
      hint: why,
      sub: list.map((h) => ({
        label: h.name,
        disabled: !h.project,
        note: h.why,
        act: () => h.project && go({ host: h.name, project: h.project }),
      })),
    },
    ...(sub ? [{ label: t('sub.title'), glyph: <Icon name="messageSquare" />, act: sub }] : []),
  ]
}

// Fork: the chat up to seq, to a place, or a subchat of it where canSub. Hand off is placeMenu itself: the plan
// alone, no subchat (it only reads).
export const forkMenu = (seq: number, fork: ForkAt): MenuItems =>
  placeMenu((at) => fork.to(at, seq), fork.hosts, fork.canSub ? () => fork.to('sub', seq) : undefined)

export const turnMenu = ({ seq, busy, end }: TurnMenuModel, fork: ForkAt): MenuItems => [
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
