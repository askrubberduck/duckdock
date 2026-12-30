// The chat's ticket lane as the app and the TUI show it (tickets/lane.ts chatLane): its project's factory.list, read
// while the chat shows a ticket or runs on the line, its run's review rounds once it has a PR, and the tracker's view.
import { useEffect, useState } from 'react'

import { ttlCache } from '../lib/cache.ts'
import { Duration } from '../lib/time.ts'
import { type Session } from '../protocol.ts'
import { sessionTicket, sessionTracker } from '../trackers/shared.ts'
import { type Tickets, type TicketView } from '../trackers/tickets.ts'
import { useFactoryList, useReviews } from './factory/reads.ts'
import { peekTickets } from './scope.ts'
import { loadTickets } from './store.ts'
import { chatLane, prRun } from './tickets/lane.ts'
import { type Client } from './types.ts'

const LISTED_MS = 5 * Duration.Minute
const listed = ttlCache<Promise<unknown>>(LISTED_MS, 100)

// s: the chat, undefined for none. origin: its project's tracker scope. tracker false: the view is not asked (the
// ticket page has its own). connected: its host is up (the list is read only then). A chat with neither item nor view
// takes its linked ticket's title from the tracker listing. chat: the chat's key. list: set to read the origin's
// ticket listing as a chat opens, again once older than LISTED_MS or gone from the store (a failure is asked again
// next time): the keys in its text link by it (tickets/links.ts).
export function useChatLane(
  client: Pick<Client, 'call' | 'on'>,
  view: Tickets['view'],
  host: string | undefined,
  s: Session | undefined,
  o: {
    origin?: string
    tracker?: boolean
    connected?: boolean
    chat?: string
    list?: Tickets['list']
  },
) {
  const key = s && sessionTicket(s),
    tracker = s && sessionTracker(s)
  const fl =
    useFactoryList(
      client,
      host,
      s?.workspace.projectId,
      !!(key || s?.kind === 'builder' || s?.kind === 'reviewer') && o.connected !== false,
    )?.v ?? null
  // the view under the deps it was asked with: another ticket's is never shown. Not asked once the listing says no
  // tracker is set up (it would fail); asked before the listing comes.
  const tl = o.origin ? peekTickets(o.origin) : undefined,
    ask = o.tracker !== false && !tl?.unset
  const dep = `${host}/${s?.workspace.id}/${key}/${tracker}/${o.origin}/${ask}`
  const [got, setGot] = useState<{ dep: string; v: TicketView | null }>()
  useEffect(() => {
    if (!key || !ask) return void setGot({ dep, v: null })
    let live = true
    view(key, o.origin, false, tracker).then(
      (v) => live && setGot({ dep, v }),
      () => live && setGot({ dep, v: null }),
    )
    return () => void (live = false)
  }, [dep])
  const { origin, list } = o
  useEffect(() => {
    if (origin && list)
      void listed
        .once(origin, !peekTickets(origin), () =>
          loadTickets((x) => list(x), origin).then((r) => (r.error ? Promise.reject(new Error(r.error)) : r)),
        )
        .catch(() => {}) // the listing keeps its error (loadTickets); dropped here, it is asked again
  }, [o.chat])
  const tv = got?.dep === dep ? got.v : null
  const ticket = tv && { title: tv.ticket.title, body: tv.body, read: tv.fetchedAt }
  const run = s && prRun(s, fl)
  const reviews = useReviews(client, host ?? '', run)?.v
  const linked = s?.workspace.ticket,
    title = tl?.tickets.find((x) => x.key === linked?.key && x.tracker === linked.tracker)?.title
  const lane = s ? chatLane(s, fl, ticket, title, reviews ?? []) : null
  return { lane, view: tv, fl }
}
