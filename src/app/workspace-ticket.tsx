/** @jsxImportSource react */
import { useState } from 'react'

import { msg, wsLabel } from '../client/store.ts'
import { linkOf, matchTickets, resolveTicket, ticketChoices } from '../client/workspace-ticket.ts'
import { t } from '../i18n/index.ts'
import type { Ticket } from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import type { Overlay } from './overlay.ts'
import { useLoad } from './settings-kit.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

export function WorkspaceTicketDialog({
  client,
  ws,
  host,
  origin,
  detach,
  close,
}: Extract<Overlay, { k: 'workspaceTicket' }> & {
  client: {
    tickets: Pick<WsClient['tickets'], 'view'> & { list: (origin?: string) => Promise<{ tickets: Ticket[] }> }
    call: WsClient['call']
  }
  close: () => void
}) {
  const [expected] = useState(ws.ticket ?? null)
  const [q, setQ] = useState('')
  const [next, setNext] = useState<Ticket>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [choices] = useLoad(
    () =>
      detach
        ? Promise.resolve(null)
        : ticketChoices(ws, origin, () => client.tickets.list(origin), client.tickets.view),
    [detach, host, ws.id, origin],
  )
  const title = t(detach ? 'ticket.detach' : expected ? 'ticket.replace' : 'ticket.attach')
  const search = !detach && !next
  async function submit(value: string | Ticket) {
    setBusy(true)
    setError('')
    try {
      if (search) setNext(await resolveTicket(value, choices?.tickets ?? [], origin, client.tickets.view))
      else {
        await client.call(host, 'workspace.setTicket', {
          id: ws.id,
          expected,
          ticket: next ? linkOf(next) : null,
        })
        close()
      }
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      onClose={busy ? undefined : close}
      style={{ width: 'min(480px,92vw)' }}
    >
      <div className="dialog-head">
        <h2 className="title">{title}</h2>
        <IconButton
          icon="x"
          label={t('settings.close')}
          disabled={busy}
          onClick={close}
        />
      </div>
      <div className="pad">
        <p className="meta">{wsLabel(ws)}</p>
        {(expected || next) && (
          <p>
            {expected?.key}
            {expected && next ? ' → ' : ''}
            {next && next.key + ' · ' + next.title}
          </p>
        )}
        {next && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setNext(undefined)
              setError('')
            }}
          >
            {t('common.cancel')}
          </button>
        )}
        {search ? (
          <>
            <input
              className="input"
              autoFocus
              disabled={busy}
              aria-label={t('ticket.query')}
              placeholder={t('ticket.query') + ' · jira:DD-1 · linear:ENG-1'}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && q.trim()) void submit(q)
              }}
            />
            <div style={{ maxHeight: '40vh', overflow: 'auto' }}>
              {matchTickets(choices?.tickets ?? [], q).map((x) => (
                <button
                  className="btn trunc"
                  style={{ display: 'block', maxWidth: '100%' }}
                  key={x.tracker + x.key}
                  disabled={busy}
                  onClick={() => void submit(x)}
                >
                  {choices?.suggested === x ? t('ticket.suggested') + ' · ' : ''}
                  {x.key} · {x.title} · {x.tracker}
                </button>
              ))}
            </div>
          </>
        ) : null}
        {error && <p role="alert">{error}</p>}
        <button
          className="btn primary"
          disabled={busy || (search && !q.trim())}
          onClick={() => void submit(q)}
        >
          {search ? t('ticket.find') : title}
        </button>
      </div>
    </Dialog>
  )
}
