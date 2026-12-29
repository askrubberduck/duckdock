import { peekTickets } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { type TicketOps } from '../hooks/use-tickets.ts'
import { findProject } from '../nav.ts'
import { C } from '../views.tsx'
import { type Run, type SetPop, type Item } from './pop.ts'

// T: the project's tickets; a linked ticket opens that workspace.
export function ticketItems(
  { host, id }: { host: string; id: string },
  {
    run,
    setPop,
    fromTicket,
    showTicket,
  }: { run: Run; setPop: SetPop; fromTicket: TicketOps['fromTicket']; showTicket: TicketOps['showTicket'] },
): Item[] {
  const p = findProject(host, id),
    tl = p && peekTickets(p.approvedOrigin ?? '')
  if (!p || !tl) return [{ left: '…', right: '', fg: C.dim }]
  const note = tl.unset
    ? [{ left: t('modal.noTrackers'), right: '', fg: C.dim }]
    : tl.unmapped
      ? [{ left: t('modal.unmapped'), right: '', fg: C.dim }]
      : tl.error
        ? [{ left: tl.error, right: '', fg: C.err }]
        : []
  return [
    ...note,
    ...tl.tickets.map((x) => ({
      left: `${x.key} ${x.title}`,
      right: x.state,
      run: () => run(fromTicket(host, p, x)),
      add: () => (setPop(null), run(fromTicket(host, p, x, true))),
      view: () =>
        run(
          showTicket(
            x.key,
            p.approvedOrigin ?? undefined,
            () => run(fromTicket(host, p, x)),
            { host, project: p.id },
            undefined,
            x.tracker,
          ),
        ),
    })),
  ]
}
