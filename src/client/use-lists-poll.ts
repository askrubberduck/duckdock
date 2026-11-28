// The one poll of the lists domain for both frontends (the human, 2026-11-29: tickets in the TUI too): the PRs of every
// git project on a connected host, and the tickets of their origins, each read now, again as its list changes, and
// every 60 s while ticking() says so (the app: its window has focus). active false (the TUI away) reads nothing; back,
// it reads now. hostd and serve cache both 60 s.
import { useEffect } from 'react'

import type { TicketList } from '../tickets-shared.ts'
import { loadPrs, loadTickets, state } from './store.ts'
import type { Client } from './types.ts'

const POLL_MS = 60_000

// items read now and every POLL_MS while ticking; again as they change. read and ticking: stable for a frontend's life.
function usePoll<T>(items: readonly T[], read: (x: T) => void, active: boolean, ticking: () => boolean) {
  useEffect(() => {
    if (!active) return
    items.forEach(read)
    const timer = setInterval(() => ticking() && items.forEach(read), POLL_MS)
    return () => clearInterval(timer)
  }, [items.join(), active])
}

// list: the frontend's tickets reader, by origin only (the TUI's tickets.list takes a query second).
export function useListsPoll(
  client: Pick<Client, 'call'>,
  list: (origin: string) => Promise<TicketList>,
  active = true,
  ticking = () => true,
) {
  const up = state.hosts.filter((h) => h.connected)
  usePoll(
    up.flatMap((h) => h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const)),
    ([h, p]) => void loadPrs(client, h, p),
    active,
    ticking,
  )
  usePoll(
    [...new Set(up.flatMap((h) => h.projects.flatMap((p) => (p.approvedOrigin ? [p.approvedOrigin] : []))))],
    (o) => void loadTickets(list, o),
    active,
    ticking,
  )
}
