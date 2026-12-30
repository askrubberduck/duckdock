/** @jsxImportSource react */
// The New workspace screen's place, under the duck and above the composer: a new branch (the default), the project's
// folder, or a branch, PR or ticket from its list (in the rows' place; Esc goes back). A ticket fills the
// draft; with breakdown, a draft to break it into tickets. In a folder with repositories: a new task (the default) with
// the repositories it takes, all at first.
import { type Dispatch, type KeyboardEvent, type SetStateAction, useEffect, useRef, useState } from 'react'

import {
  defaultPlace,
  FOLDER,
  NEW_BRANCH,
  nextDraft,
  placeRepos,
  taskPlace,
  ticketDraft,
  type Placed,
  type Spot,
} from '../../client/new-ws.ts'
import { tilde } from '../../client/store.ts'
import { repoPath, reposIn, toggleRepo } from '../../client/task-folder.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Project, Workspace } from '../../protocol.ts'
import { type Ticket } from '../../trackers/shared.ts'
import type { WsClient } from '../app-types.ts'
import { pickParams, SourceList, useSources, type SourcePick } from '../dialogs/ws-source.tsx'
import { placeRows, type PlaceRow } from '../items/places.tsx'
import { usePhone } from '../phone/phone.tsx'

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
  set: Dispatch<SetStateAction<Placed>>
  preset: Ticket | null // Start work's: its list open on it
  open: (w: Workspace) => void
  setText: (f: (was: string) => string) => void
}) {
  const repos = reposIn(host, p)
  const s = useSources(client, host.name, p, preset ?? undefined)
  const phone = usePhone()
  const [breakdown, setBreakdown] = useState(false)
  const [ticket, setTicket] = useState<Ticket | null>(null)
  const last = useRef('') // the draft filled last: replaced while the human has not edited it
  const seq = useRef(0) // the latest fill: an older one's late draft is dropped
  const fill = (x: Ticket, b: boolean) => {
    const n = ++seq.current
    void ticketDraft(client.tickets.view, x, p.approvedOrigin ?? undefined, b).then(
      (d) => n === seq.current && (setText((was) => nextDraft(was, last.current, d)), (last.current = d)),
    )
  }
  useEffect(() => set({ ...defaultPlace(p, repos) }), []) // its own object: another project's start under way leaves it (acts/chat.ts)
  // another place: a ticket's draft still loading is dropped
  const pick = (spot: Spot) =>
    spot === 'task'
      ? value.spot === spot || set(defaultPlace(p, repos))
      : spot === 'folder'
        ? (seq.current++, set(FOLDER))
        : spot === 'new'
          ? (seq.current++, set(NEW_BRANCH))
          : s.setSrc(spot)
  const rows = placeRows({ p, repos, dir: tilde(host.name, p.path), value }, { pick })
  const on = placeRepos(value)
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
    const r = rows.find((x) => x.key === e.key)
    if (e.metaKey || e.ctrlKey || e.altKey || !r) return
    e.preventDefault()
    r.act()
  }
  // ↑↓ walk the rows, ⏎ takes the focused one
  const walk = (e: KeyboardEvent<HTMLDivElement>) => {
    if (s.src !== 'new' || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=option]')],
      i = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Enter') return i >= 0 && (e.preventDefault(), rows[i]!.click())
    e.preventDefault()
    rows[e.key === 'ArrowDown' ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0)]?.focus()
  }
  // a row (new-chat-ws.html): its mark (› picked, · not), the place and its hint at the left, the key at the right
  const list = (rs: PlaceRow[]) =>
    rs.map((r) => (
      <div
        key={r.id}
        role="option"
        tabIndex={-1}
        aria-selected={!!r.sel}
        className={`place-row${r.sel ? ' on' : ''}`}
        onClick={r.act}
      >
        <span className="place-left">
          <span className="place-mark">{r.sel ? '›' : '·'}</span>
          <span className="trunc">{r.label}</span>
          {r.hint && <span className={r.mono ? 'meta trunc' : 'xs muted trunc'}>{r.hint}</span>}
        </span>
        {r.key && <kbd>{r.key}</kbd>}
      </div>
    ))
  const where = phone ? t('newWs.placePhone') : t('newWs.place', { n: rows.length })
  return (
    <div
      className="new-place"
      onKeyDown={(e) => (e.key === 'Escape' && s.src !== 'new' ? (e.stopPropagation(), s.setSrc('new')) : walk(e))}
    >
      {s.src !== 'new' ? (
        <>
          <div className="section-label">
            {t(`newWs.${s.src}`).replace('…', '')} ·{' '}
            {phone ? (
              <button
                className="link"
                onClick={() => s.setSrc('new')}
              >
                {t('q.back')}
              </button>
            ) : (
              t('newWs.back')
            )}
          </div>
          <SourceList
            s={s}
            pick={picked}
          />
        </>
      ) : (
        <>
          <div className="section-label">{where}</div>
          <div
            className="place-list"
            role="listbox"
            tabIndex={0}
            aria-label={where}
            onKeyDown={keys}
          >
            {list(rows)}
          </div>
          {value.spot === 'task' && (
            <div
              className="place-repos"
              role="group"
              aria-label={t('task.repos')}
            >
              {repos.map((r) => (
                <label
                  key={r.id}
                  className="check"
                >
                  <input
                    className="cb"
                    type="checkbox"
                    checked={on.includes(r.id)}
                    disabled={on.length === 1 && on.includes(r.id)}
                    onChange={() => set(taskPlace(toggleRepo(on, r.id)))}
                  />
                  <span className="mono trunc">{repoPath(p, r)}</span>
                </label>
              ))}
            </div>
          )}
          {value.spot === 'ticket' && ticket && (
            <label className="check xs muted">
              <input
                className="cb"
                type="checkbox"
                checked={breakdown}
                onChange={(e) => (setBreakdown(e.target.checked), fill(ticket, e.target.checked))}
              />
              {t('modal.breakdown')}
            </label>
          )}
        </>
      )}
    </div>
  )
}
