/** @jsxImportSource react */
// The panel's Ticket tab: the workspace ticket with its details, and a ticket's badge.
import { TICKET_DOT } from '../../client/look.ts'
import { dateText, dateTimeText } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { Ticket, TicketView as TicketData } from '../../trackers/tickets.ts'
import { links, Markdown } from '../chat/markdown.tsx'
import { Err, useLoad } from '../settings/kit.tsx'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { SplitAction, Loading } from '../ui/ui.tsx'

// Dot + key; the dot is the status category (to do hollow, started amber, done green). A ticket not listed (store.ts
// ticketOf): its key only.
export function TicketBadge({ x }: { x: Ticket | { key: string } }) {
  const label = 'state' in x ? t('ticket.chip', { key: x.key, state: x.state }) : x.key
  return (
    <span
      className="badge pr-badge ticket-badge"
      role="img"
      aria-label={label}
      title={'title' in x ? `${label} · ${x.title}` : label}
    >
      {'category' in x && <span className={`dot ${TICKET_DOT[x.category]}`} />}
      {x.key}
    </span>
  )
}

// The workspace ticket (pr-panel.html): its key (copies it; the arrow opens it), status and assignee, the title, then
// TicketDetails.
export function TicketView({
  host,
  ticket,
  tick,
}: {
  host: string
  ticket: { key: string; view: () => Promise<TicketData> }
  tick: number
}) {
  const [v, err, reload] = useLoad(ticket.view, [ticket.key, tick])
  if (err)
    return (
      <div className="pad">
        <Err
          e={err}
          retry={reload}
        />
      </div>
    )
  if (!v) return <Loading />
  const x = v.ticket
  return (
    <div className="panel-pane">
      <div className="spread items-baseline">
        <SplitAction
          title={t('chat.copy')}
          onClick={() => void copy(x.key)}
          extTitle={t('ticket.open')}
          onExternal={() => links.git(x.url, host)}
        >
          <span className={`dot ${TICKET_DOT[x.category]}`} />
          {x.key}
        </SplitAction>
        <span className="meta trunc">
          {x.state} · {x.assignee ?? t('ticket.unassigned')}
        </span>
      </div>
      <b>{x.title}</b>
      <TicketDetails
        v={v}
        host={host}
      />
    </div>
  )
}

// A ticket's priority, labels, reporter and dates, its epic, children and relations, description and comments
// (markdown): the Ticket tab's, in its pane.
const day = (iso: string) => dateText(Date.parse(iso))
function TicketDetails({ v, host }: { v: TicketData; host: string }) {
  const meta = [
    v.priority && `${t('ticket.priority')} ${v.priority}`,
    v.reporter && `${t('ticket.reporter')} ${v.reporter}`,
    v.createdAt && `${t('ticket.created')} ${day(v.createdAt)}`,
    v.ticket.updatedAt && `${t('ticket.updated')} ${day(v.ticket.updatedAt)}`,
  ].filter(Boolean)
  const rels = [
    ['parent', v.parent ? [{ key: v.parent }] : undefined],
    ['children', v.children],
    ['blockedBy', v.blockedBy],
    ['blocks', v.blocks],
    ['related', v.related],
  ] as const
  return (
    <>
      {(meta.length > 0 || v.labels) && (
        <div className="hrow flex-wrap">
          <span className="xs muted">{meta.join(' · ')}</span>
          {v.labels?.map((l) => (
            <span
              key={l}
              className="badge"
            >
              {l}
            </span>
          ))}
        </div>
      )}
      {rels.map(([k, rs]) =>
        rs?.length ? (
          <div
            key={k}
            className="hrow flex-wrap"
          >
            <span className="xs muted">{t(`ticket.${k}`)}</span>
            {rs.map((r) =>
              'url' in r ? (
                <button
                  key={r.key}
                  className="link"
                  onClick={() => links.git(r.url, host)}
                >
                  <TicketBadge x={r} /> {r.title}{' '}
                  <Icon
                    name="arrowUpRight"
                    size={12}
                  />
                </button>
              ) : (
                <TicketBadge
                  key={r.key}
                  x={r}
                />
              ),
            )}
          </div>
        ) : null,
      )}
      {v.body ? <Markdown text={v.body} /> : <span className="xs muted">{t('ticket.noBody')}</span>}
      <div className="section">
        <span className="section-label">{t('ticket.comments')}</span>
        {!v.comments.length && <span className="xs muted">{t('ticket.noComments')}</span>}
        {v.comments.map((c, i) => (
          <div
            key={i}
            className="vstack gap-1"
          >
            <span className="xs muted">
              {c.author} · {dateTimeText(Date.parse(c.createdAt))}
            </span>
            <Markdown text={c.body} />
          </div>
        ))}
      </div>
    </>
  )
}
