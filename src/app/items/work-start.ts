// Start work on a card's ticket: its project when settled and on one connected host (that one item), else a menu: its
// candidates, then the other projects mapped to the ticket's tracker; every other connected project waits under
// "Any project", since its tracker is not the ticket's.
import type { Group } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import type { Card } from '../../client/work.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import type { Ticket, Tracker } from '../../tickets-shared.ts'
import type { MenuItems } from '../ui/menu.tsx'

export type StartModel = {
  card: Card
  all: Group[] // every project group (groups(state.hosts))
  trackerOf: (g: Group) => Tracker | undefined // its repo's mapped tracker (Trackers.repos); undefined: unmapped
}
export type StartActions = { start: (host: string, p: Project, x: Ticket) => void }

export function startItems(
  { card: c, all, trackerOf }: StartModel,
  { start }: StartActions,
): { label: string; hint: string; act: () => void } | MenuItems | undefined {
  const x = c.ticket
  if (!x) return undefined
  const on = (gs: Group[]) => gs.flatMap((g) => g.on.filter(({ h, p }) => h.connected && p.git))
  const item = (y: { h: HostState; p: Project }) => ({
    label: y.p.name,
    hint: y.h.name,
    act: () => start(y.h.name, y.p, x),
  })
  const mine = on(c.projects),
    settled = c.rule === 'fixed' || c.rule === 'suggested'
  if (settled && mine.length === 1) return item(mine[0]!)
  if (settled && mine.length) return mine.map(item)
  const others = (gs: Group[]) => on(gs).filter((y) => !mine.some((m) => m.h.name === y.h.name && m.p.id === y.p.id))
  const same = others(all.filter((g) => trackerOf(g) === x.tracker)),
    any = others(all.filter((g) => trackerOf(g) !== x.tracker))
  return [
    ...mine.map(item),
    ...(mine.length && same.length ? [null] : []),
    ...same.map(item),
    ...(any.length
      ? [...(mine.length || same.length ? [null] : []), { label: t('work.anyProject'), sub: any.map(item) }]
      : []),
  ]
}
