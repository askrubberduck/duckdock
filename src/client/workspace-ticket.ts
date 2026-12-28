import { t } from '../i18n/index.ts'
import { originKey, sameTicket, type Workspace } from '../protocol.ts'
import { keyOf, mapsForKey, mapsOf, TRACKERS, type Ticket, type TicketView } from '../tickets-shared.ts'
import { peekLists } from './scope.ts'
import { TICKET_KEY } from './ticket-links.ts'

type View = (key: string, origin?: string, refresh?: boolean, tracker?: Ticket['tracker']) => Promise<TicketView>
export const matchTickets = (xs: Ticket[], q: string) =>
  xs.filter((x) => (x.key + ' ' + x.title).toLowerCase().includes(q.trim().toLowerCase()))

// Only the current repository's mapping can nominate a branch key outside the listing.
export async function ticketChoices(
  w: Pick<Workspace, 'branch' | 'ticket'>,
  origin: string | undefined,
  list: () => Promise<{ tickets: Ticket[] }>,
  view: View,
) {
  const { tickets } = await list().catch(() => ({ tickets: [] }))
  const key = !w.ticket && keyOf(w.branch)
  const map = origin ? peekLists().repos[originKey(origin) ?? ''] : undefined
  const hits = key ? mapsForKey(mapsOf(map), key) : [],
    hit = hits.length === 1 ? hits[0] : undefined
  if (!key || !hit) return { tickets }
  const suggested = await view(key, origin, true, hit.tracker).then(
    (v) => v.ticket,
    () => undefined,
  )
  if (!suggested || suggested.key !== key || suggested.tracker !== hit.tracker) return { tickets }
  return { suggested, tickets: [suggested, ...tickets.filter((x) => !sameTicket(x, suggested))] }
}
export async function resolveTicket(value: string | Ticket, xs: Ticket[], origin: string | undefined, view: View) {
  const q = typeof value === 'string' ? value.trim() : value.key
  if (!q) throw new Error(t('ticket.refine'))
  const qualified = /^([a-z]+):(.+)$/i.exec(q)
  const tracker = TRACKERS.find((x) => x === qualified?.[1]?.toLowerCase())
  if (tracker) {
    const key = qualified![2]!.trim().toUpperCase()
    if (!TICKET_KEY.test(key)) throw new Error(t('ticket.refine'))
    const { ticket } = await view(key, origin, true, tracker)
    if (!sameTicket(ticket, { key, tracker })) throw new Error(t('ticket.refine'))
    return ticket
  }
  const key = q.toUpperCase()
  const matches = matchTickets(xs, q)
  const pick =
    typeof value !== 'string'
      ? value
      : (xs.find((x) => x.key === key || x.key + ' ' + x.title === q)
        ?? (matches.length === 1 && !TICKET_KEY.test(key) ? matches[0] : undefined))
  if (!pick && !TICKET_KEY.test(key)) throw new Error(t('ticket.refine'))
  const { ticket } = await view(pick?.key ?? key, origin, true, pick?.tracker)
  if (pick ? !sameTicket(pick, ticket) : ticket.key !== key) throw new Error(t('ticket.refine'))
  return ticket
}
export const linkOf = (x: Ticket) => ({ key: x.key, tracker: x.tracker })
