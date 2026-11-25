/** @jsxImportSource react */
// A turn's ⋯ menu (its footer's) and a waiting plan's: new tab, workspace or host from here work mid-turn; a rewind
// does not.
import type { PlanAct } from '../../client/tools.ts'
import { t } from '../../i18n/index.ts'
import type { ProjectId } from '../../protocol.ts'
import type { ForkAt } from '../chat.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'

// seq: the event to fork at. end: the finished turn's, for its rewind and review (a plan mid-turn has none); last:
// whether it is the chat's latest (nothing to rewind).
export type TurnMenuModel = { seq: number; busy: boolean; end?: { turn: number; last: boolean } }

// The places a chat goes from here, the turn's ⋯ and a plan's Hand off alike: a tab, a workspace, another host. The
// host item's submenu: every other host, one that cannot take it off with why; none at all: the item off.
export type Places = {
  tab: () => void
  workspace: () => void
  host: (host: string, project: ProjectId) => void
  hosts: ForkAt['hosts']
}
export function placeItems(
  { tab, workspace, host, hosts: list }: Places,
  label = { tab: t('fork.tab'), workspace: t('fork.workspace'), host: t('fork.host') },
): MenuItems {
  const { why, hosts } = list()
  return [
    { label: label.tab, glyph: <Icon name="plus" />, act: tab },
    { label: label.workspace, glyph: <Icon name="gitBranch" />, act: workspace },
    {
      label: label.host,
      glyph: <Icon name="server" />,
      disabled: !!why,
      hint: why,
      sub: hosts.map((h) => ({
        label: h.name,
        disabled: !h.project,
        note: h.why,
        act: () => h.project && host(h.name, h.project),
      })),
    },
  ]
}

// A waiting plan's Hand off: a chat that implements it, here, in a new workspace or on another host.
export const handoffMenu = (plan: (a: PlanAct) => void, hosts: ForkAt['hosts']): MenuItems =>
  placeItems(
    {
      tab: () => plan('toChat'),
      workspace: () => plan('toWorkspace'),
      host: (host, project) => plan({ host, project }),
      hosts,
    },
    { tab: t('ap.toChat'), workspace: t('ap.toWorkspace'), host: t('ap.toHost') },
  )

export const turnMenu = ({ seq, busy, end }: TurnMenuModel, fork: ForkAt): MenuItems => [
  ...(!fork.canSub ? [] : [{ label: t('sub.here'), glyph: '⑂', act: () => fork.at('sub', seq) }, null]),
  ...placeItems({
    tab: () => fork.at('tab', seq),
    workspace: () => fork.at('workspace', seq),
    host: (host, project) => fork.copy(seq, host, project),
    hosts: fork.hosts,
  }),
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
