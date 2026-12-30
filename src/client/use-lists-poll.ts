// The one poll of the lists domain for both frontends (the human, 2026-11-29: tickets in the TUI too): the PRs of every
// git project on a connected host, and the tickets of their origins, each read now, again as its list changes, and
// every 60 s while ticking() says so (the app: its window has focus). active false (the TUI away) reads nothing; back,
// it reads now. hostd and serve cache both 60 s.
// A listing of PRs is three gh runs on the host. So a project where no chat works and that is not open is read again
// every 5 min only (the human, 2026-12-20). A turn's end reads it at once (store.ts).
import { useEffect, useRef } from 'react'

import { Duration } from '../lib/time.ts'
import { settled } from '../protocol.ts'
import type { TicketList } from '../trackers/shared.ts'
import { workProjects } from './chat/children.ts'
import { key, loadPrs, loadTickets, state } from './store.ts'
import type { Client } from './types.ts'

const POLL_MS = Duration.Minute
const IDLE_TICKS = 5

// items read now and every POLL_MS while ticking; again as they change. read and ticking: stable for a frontend's life.
// due: whether each tick reads the item, else every IDLE_TICKS-th; stable too. Ticks, not fetchedAt: that is the host's clock.
function usePoll<T>(
  items: readonly T[],
  read: (x: T) => void,
  active: boolean,
  ticking: () => boolean,
  due: (x: T) => boolean = () => true,
) {
  useEffect(() => {
    if (!active) return
    items.forEach(read)
    let ticks = 0 // since all were read
    const timer = setInterval(() => {
      ticks++
      if (!ticking()) return
      const all = ticks >= IDLE_TICKS
      if (all) ticks = 0
      items.filter((x) => all || due(x)).forEach(read)
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [items.join(), active])
}

// list: the frontend's tickets reader, by origin only (the TUI's tickets.list takes a query second). open: the key of the
// project on screen.
export function useListsPoll(
  client: Pick<Client, 'call'>,
  list: (origin: string) => Promise<TicketList>,
  active = true,
  ticking = () => true,
  open?: string,
) {
  const openRef = useRef(open)
  openRef.current = open
  const up = state.hosts.filter((h) => h.connected)
  usePoll(
    up.flatMap((h) => h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const)),
    ([h, p]) => void loadPrs(client, h, p),
    active,
    ticking,
    ([h, p]) =>
      openRef.current === key(h, p)
      || state.hosts.some(
        (x) => x.name === h && x.sessions.some((s) => !settled(s.status) && workProjects(x, s.workspace).includes(p)),
      ),
  )
  usePoll(
    [...new Set(up.flatMap((h) => h.projects.flatMap((p) => (p.approvedOrigin ? [p.approvedOrigin] : []))))],
    (o) => void loadTickets(list, o),
    active,
    ticking,
  )
}
