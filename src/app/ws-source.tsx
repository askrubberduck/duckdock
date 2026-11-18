/** @jsxImportSource react */
// Where a new workspace comes from, picked from a filtered list: a new branch, an existing branch (local or origin's,
// fetched first), an open PR or a ticket. New workspace's dialog (modals.tsx) and New chat's (new-chat.tsx) share it.
import { useEffect, useRef, useState } from 'react'

import { branchRows, liveWss, prRows } from '../client/new-ws.ts'
import { key, loadPrs, loadTickets, msg, state, wsLabel } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Project, PullRequest, Result, Workspace } from '../protocol.ts'
import { keyOf as ticketKey, slugOf, type Ticket } from '../tickets-shared.ts'
import type { Client, WsParams } from './modals.tsx'
import { PickList, Seg } from './ui/menu.tsx'

export type Src = 'new' | 'branch' | 'pr' | 'ticket'
// A pick: what the new workspace is made from; w: the workspace already on it, which a pick opens instead.
export type SourcePick =
  | { k: 'branch'; b: string; w?: Workspace }
  | { k: 'pr'; x: PullRequest; w?: Workspace }
  | { k: 'ticket'; x: Ticket; w?: Workspace }
// What a pick with no workspace on it makes: a ticket's by Linear's own branch name (it links the PR to the ticket),
// else <branchPrefix>eng-123-title, labelled by its title.
export const pickParams = (x: SourcePick): Omit<WsParams, 'mode'> =>
  x.k === 'branch'
    ? { branch: x.b }
    : x.k === 'pr'
      ? { pr: x.x.number }
      : {
          ...(x.x.branch ? { branch: x.x.branch } : { name: slugOf(x.x) }),
          ...(x.x.title.trim() && { label: x.x.title.slice(0, 100) }),
        }

// The project's sources on host: the picked one's list loads as it is picked. ticket: one preselected (Start work's).
export function useSources(client: Client, host: string, p: Project, ticket?: Ticket) {
  const [src, setSrc] = useState<Src>(ticket && p.git ? 'ticket' : 'new')
  const [q, setQ] = useState('')
  const [br, setBr] = useState<Result<'project.branches'> | null>(null)
  const pre = useRef(ticket?.key ?? '') // the preselected ticket's filter, once
  useEffect(() => {
    setQ(pre.current)
    pre.current = ''
    if (src === 'branch' && !br)
      client
        .call(host, 'project.branches', { project: p.id, fetch: true })
        .then(setBr, (e) => setBr({ local: [], remote: [], error: msg(e) }))
    if (src === 'pr') void loadPrs(client, host, p.id)
    if (src === 'ticket') void loadTickets(client.tickets.list, p.approvedOrigin ?? '')
  }, [src])
  const wss = liveWss(host, p)
  const list = state.prs.get(key(host, p.id))
  const inWs = (w?: Workspace) => (w ? t('pr.inWs', { name: wsLabel(w) }) : undefined)
  const branches = br
    ? branchRows(br, wss).map(({ b, origin, w }) => {
        const hint = t(origin ? 'modal.origin' : 'modal.local')
        return { id: `${hint}/${b}`, label: b, hint, b, w, badge: inWs(w) }
      })
    : []
  const prs = prRows(list, wss).map(({ x, w }) => ({
    id: String(x.number),
    label: `#${x.number} ${x.title}`,
    hint: `${x.head} · ${x.author}`,
    x,
    w,
    badge: inWs(w) ?? (x.draft ? t('pr.state.draft') : undefined),
  }))
  const tl = state.tickets.get(p.approvedOrigin ?? '')
  const ticketWs = (x: Ticket) => wss.find((w) => ticketKey(w.branch) === x.key)
  // the preselected one even where this project's listing lacks it (Start work picked the project)
  const tickets = [
    ...(tl?.tickets ?? []),
    ...(ticket && !tl?.tickets.some((x) => x.key === ticket.key) ? [ticket] : []),
  ].map((x) => ({
    id: x.key,
    label: `${x.key} ${x.title}`,
    hint: `${x.state} · ${x.tracker}`,
    x,
    badge: inWs(ticketWs(x)),
  }))
  return { src, setSrc, q, setQ, br, branches, list, prs, tl, tickets, ticketWs, wss }
}
type Sources = ReturnType<typeof useSources>

export const SourceSeg = ({ s }: { s: Sources }) => (
  <Seg
    value={s.src}
    onChange={s.setSrc}
    options={[
      { value: 'new', label: t('modal.src.new') },
      { value: 'branch', label: t('modal.src.branch') },
      { value: 'pr', label: t('modal.src.pr') },
      { value: 'ticket', label: t('modal.src.ticket') },
    ]}
  />
)

// The picked source's list (none for a new branch).
export function SourceList({ s, pick }: { s: Sources; pick: (x: SourcePick) => void }) {
  const { src, q, setQ, br, branches, list, prs, tl, tickets, ticketWs } = s
  return src === 'branch' ? (
    <>
      {br?.error && <div className="banner warn">{br.error}</div>}
      <PickList
        items={branches}
        q={q}
        setQ={setQ}
        placeholder={t('modal.filterBranches')}
        empty={br ? t('modal.noBranches') : t('common.loading')}
        onPick={(x) => pick({ k: 'branch', b: x.b, w: x.w })}
      />
    </>
  ) : src === 'pr' ? (
    <PickList
      items={prs}
      q={q}
      setQ={setQ}
      placeholder={t('modal.filterPrs')}
      empty={list?.error ? <span className="err">{list.error}</span> : list ? t('modal.noPrs') : t('common.loading')}
      onPick={({ x, w }) => pick({ k: 'pr', x, w })}
    />
  ) : src === 'ticket' ? (
    <>
      {tl?.error && <div className="banner warn">{tl.error}</div>}
      <PickList
        items={tickets}
        q={q}
        setQ={setQ}
        placeholder={t('modal.filterTickets')}
        empty={tl?.unset ? t('modal.noTrackers') : tl ? t('modal.noTickets') : t('common.loading')}
        onPick={({ x }) => pick({ k: 'ticket', x, w: ticketWs(x) })}
      />
    </>
  ) : null
}
