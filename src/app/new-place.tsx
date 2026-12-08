/** @jsxImportSource react */
// The New workspace screen's place, under the duck and above the composer: the project's folder, a new branch, a branch,
// PR or ticket from its list (in the rows' place; Esc goes back), or a live workspace, which opens. A ticket fills the
// draft; with breakdown, a draft to break it into tickets.
import { useRef, useState, type KeyboardEvent } from 'react'

import { FOLDER, NEW_BRANCH, liveWss, nextDraft, SPOT_KEY, type Placed, type Spot } from '../client/new-ws.ts'
import { tilde } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Project, Workspace } from '../protocol.ts'
import { decomposeDraft, type Ticket } from '../tickets-shared.ts'
import type { WsClient } from './app-types.ts'
import { placeRows, type PlaceRow } from './items/places.tsx'
import { pickParams, SourceList, useSources, type SourcePick } from './ws-source.tsx'

// The draft a ticket fills: its key and title (the agent reads it with ticket_get), or a breakdown's.
const ticketDraft = (client: WsClient, p: Project, x: Ticket, breakdown: boolean) =>
  breakdown
    ? client.tickets
        .view(x.key, p.approvedOrigin ?? undefined)
        .catch(() => ({ ticket: x, body: '', comments: [] }))
        .then(decomposeDraft)
    : Promise.resolve(t('lane.startDraft', { key: x.key, title: x.title }))

const SPOT_OF = Object.fromEntries(Object.entries(SPOT_KEY).map(([s, k]) => [k, s as Spot]))

export function NewPlace({
  client,
  host,
  p,
  value,
  set,
  preset,
  open,
  setText,
}: {
  client: WsClient
  host: HostState
  p: Project
  value: Placed
  set: (v: Placed) => void
  preset: Ticket | null // Start work's: its list open on it
  open: (w: Workspace) => void
  setText: (f: (was: string) => string) => void
}) {
  const s = useSources(client, host.name, p, preset ?? undefined)
  const [breakdown, setBreakdown] = useState(false)
  const [ticket, setTicket] = useState<Ticket | null>(null)
  const last = useRef('') // the draft filled last: replaced while the human has not edited it
  const seq = useRef(0) // the latest fill: an older one's late draft is dropped
  const fill = (x: Ticket, b: boolean) => {
    const n = ++seq.current
    void ticketDraft(client, p, x, b).then(
      (d) => n === seq.current && (setText((was) => nextDraft(was, last.current, d)), (last.current = d)),
    )
  }
  const chats = (w: Workspace) => host.sessions.filter((x) => x.workspace.id === w.id).length
  // another place: a ticket's draft still loading is dropped
  const pick = (spot: Spot) =>
    spot === 'folder'
      ? (seq.current++, set(FOLDER))
      : spot === 'new'
        ? (seq.current++, set(NEW_BRANCH))
        : s.setSrc(spot)
  const rows = placeRows({ p, dir: tilde(host.name, p.path), wss: liveWss(host.name, p), value, chats }, { pick, open })
  const picked = (x: SourcePick) => {
    s.setSrc('new')
    if (x.w) return open(x.w)
    const name = x.k === 'branch' ? x.b : x.k === 'pr' ? `#${x.x.number} ${x.x.title}` : `${x.x.key} ${x.x.title}`
    set({ spot: x.k, at: { k: 'create', params: { mode: 'worktree', ...pickParams(x) } }, name })
    setTicket(x.k === 'ticket' ? x.x : null)
    if (x.k === 'ticket') fill(x.x, breakdown)
    else seq.current++
  }
  const keys = (e: KeyboardEvent) => {
    const spot = SPOT_OF[e.key]
    if (e.metaKey || e.ctrlKey || e.altKey || !spot || !rows.spots.some((r) => r.id === spot)) return
    e.preventDefault()
    pick(spot)
  }
  // ↑↓ walk both lists' rows, ⏎ takes the focused one
  const walk = (e: KeyboardEvent<HTMLDivElement>) => {
    if (s.src !== 'new' || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=option]')],
      i = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Enter') return i >= 0 && (e.preventDefault(), rows[i]!.click())
    e.preventDefault()
    rows[e.key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)]?.focus()
  }
  const list = (rs: PlaceRow[]) =>
    rs.map((r) => (
      <div
        key={r.id}
        role="option"
        tabIndex={-1}
        aria-selected={!!r.sel}
        className={`row${r.sel ? ' sel' : ''}`}
        onClick={r.act}
      >
        <span className="glyph">{r.sel ? <span className="mark">›</span> : r.glyph}</span>
        <span className="name trunc">
          <span className={r.mono ? 'mono' : undefined}>{r.label}</span>
          {r.hint && <span className="dim small"> {r.hint}</span>}
        </span>
        {r.key && <kbd>{r.key}</kbd>}
      </div>
    ))
  return (
    <div
      className="new-place"
      onKeyDown={(e) => (e.key === 'Escape' && s.src !== 'new' ? (e.stopPropagation(), s.setSrc('new')) : walk(e))}
    >
      {s.src !== 'new' ? (
        <>
          <div className="pick-group">
            {t(`newWs.${s.src}`).replace('…', '')} · {t('newWs.back')}
          </div>
          <SourceList
            s={s}
            pick={picked}
          />
        </>
      ) : (
        <>
          <div className="pick-group">{t('newWs.place')}</div>
          <div
            className="pick-list"
            role="listbox"
            tabIndex={0}
            aria-label={t('newWs.place')}
            onKeyDown={keys}
          >
            {list(rows.spots)}
          </div>
          {value.spot === 'ticket' && ticket && (
            <label className="check small">
              <input
                type="checkbox"
                checked={breakdown}
                onChange={(e) => (setBreakdown(e.target.checked), fill(ticket, e.target.checked))}
              />{' '}
              {t('modal.breakdown')}
            </label>
          )}
          {rows.wss.length > 0 && (
            <>
              <div className="pick-group">{t('newWs.workspaces')}</div>
              <div
                className="pick-list"
                role="listbox"
                aria-label={t('newWs.workspaces')}
              >
                {list(rows.wss)}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
