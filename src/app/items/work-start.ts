// Start work on a card's ticket: only projects mapped to the ticket's tracker. Its project when settled, mapped and on
// one connected host (that one item), else a menu: its mapped candidates, then the other mapped projects (none when
// settled); every connected project not mapped to the tracker, the card's own too, waits under "Any project".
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
  const mapped = (g: Group) => trackerOf(g) === x.tracker,
    at = (y: { h: HostState; p: Project }) => `${y.h.name}/${y.p.id}`
  // the card's own projects count only when mapped to its ticket's tracker; unmapped, they are among any
  const mine = on(c.projects.filter(mapped)),
    settled = c.rule === 'fixed' || c.rule === 'suggested'
  if (settled && mine.length === 1) return item(mine[0]!)
  const own = new Set(mine.map(at))
  const same = settled && mine.length ? [] : on(all.filter(mapped)).filter((y) => !own.has(at(y))),
    any = on(all.filter((g) => !mapped(g)))
  return [
    ...mine.map(item),
    ...(mine.length && same.length ? [null] : []),
    ...same.map(item),
    ...(any.length
      ? [...(mine.length || same.length ? [null] : []), { label: t('work.anyProject'), sub: any.map(item) }]
      : []),
  ]
}
