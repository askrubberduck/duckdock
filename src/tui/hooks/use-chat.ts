import { useState, useMemo, useEffect, useCallback } from 'react'

import { ttlCache } from '../../cache.ts'
import { useCleared } from '../../client/cleared.ts'
import { readFactory, useFactoryList, useReviews } from '../../client/factory-reads.ts'
import { DOCK, readGroupSteps, watchLoadout } from '../../client/prefs.ts'
import { peekTickets } from '../../client/scope.ts'
import { loadTickets, pendingApproval, pendingQuestion, state, type Key } from '../../client/store.ts'
import { chatLane, briefOf, prRun } from '../../client/ticket-lane.ts'
import { planOf } from '../../client/tools.ts'
import type { OpenKey } from '../../client/transcript.ts'
import { type Client } from '../../client/types.ts'
import { type SessionEvent, liveEvents } from '../../protocol.ts'
import { sessionTracker, sessionTicket } from '../../tickets-shared.ts'
import { type Tickets, type TicketView } from '../../tickets.ts'
import { chatOrigin } from '../nav.ts'
import { turnsOf } from '../transcript.tsx'
import { type Nav } from './use-nav.ts'

const LISTED_MS = 5 * 60_000
const listed = ttlCache<Promise<unknown>>(LISTED_MS, 100)
// The open chat: its waiting approval or question, its transcript's turns, and its ticket lane.
const NONE: SessionEvent[] = []
type ChatModel = Pick<Nav, 'cur'> & { call: Client['call']; client: Client; tickets: Tickets }
export function useChat(m: ChatModel) {
  const { call, client, cur, tickets } = m
  const pending = cur && pendingApproval(cur.key)
  const quest = cur && !pending ? pendingQuestion(cur.key) : undefined
  const thePlan = planOf(pending)
  const evs = cur && state.events.get(cur.key)
  const started = evs?.findLast((e) => e.type === 'turn_start') // the running turn's, while status is working
  const [open, setOpen] = useState(false) // /expand: tool results in full, subagent steps nested
  const cleared = useCleared(evs ?? NONE, open) // /expand shows what came before a clear too
  // The chat's ticket lane (client/ticket-lane.ts): its factory item's run, polled while shown, and the tracker's reading.
  const laneKey = cur && sessionTicket(cur.session),
    laneDep = `${cur?.key}/${cur && sessionTracker(cur.session)}/${laneKey}`
  const laneList =
    useFactoryList(
      client,
      cur?.host.name,
      cur?.session.workspace.projectId,
      !!((laneKey || cur?.session.kind === 'builder' || cur?.session.kind === 'reviewer') && cur?.host.connected),
    )?.v ?? null
  const laneBump = () => cur && void readFactory(call, cur.host.name, cur.session.workspace.projectId).catch(() => {})
  const [laneView, setLaneView] = useState<{ dep: string; v: TicketView | null }>()
  useEffect(() => {
    if (!cur || !laneKey) return
    let live = true
    tickets.view(laneKey, chatOrigin(cur), false, sessionTracker(cur.session)).then(
      (v) => live && setLaneView({ dep: laneDep, v }),
      () => live && setLaneView({ dep: laneDep, v: null }),
    )
    return () => void (live = false)
  }, [laneDep])
  // The chat's project's ticket listing as a chat opens, again once older than LISTED_MS or gone from the store (a
  // failure is asked again next time): the keys in its text link by it (client/ticket-links.ts).
  const origin = cur && chatOrigin(cur)
  useEffect(() => {
    if (origin)
      void listed
        .once(origin, !peekTickets(origin), () =>
          loadTickets((o) => tickets.list(o), origin).then((r) => (r.error ? Promise.reject(new Error(r.error)) : r)),
        )
        .catch(() => {}) // the listing keeps its error (loadTickets); dropped here, it is asked again
  }, [cur?.key])
  const lv = laneView?.dep === laneDep ? laneView.v : null
  const laneTicket = lv && { title: lv.ticket.title, body: lv.body, read: lv.fetchedAt }
  const laneRun = cur ? prRun(cur.session, laneList) : undefined
  const laneReviews = useReviews(client, cur?.host.name ?? '', laneRun)?.v
  const lane = cur ? chatLane(cur.session, laneList, laneTicket, '', laneReviews ?? []) : null
  // a fold never spans a lane card (collapse)
  const cuts = (lane?.cards ?? []).map((c) => c.ts).filter(Number.isFinite),
    cutKey = cuts.join()
  const [groupSteps, setGroupSteps] = useState(() => readGroupSteps()) // read on each dock.json change, not each render
  useEffect(() => watchLoadout(() => setGroupSteps(readGroupSteps()), DOCK), [])
  const turns = useMemo(() => turnsOf(cleared.events, cuts, groupSteps), [cleared.events, cutKey, groupSteps])
  const briefSeq = lane && evs ? briefOf(lane, evs) : undefined // folded: ▸ a line, a click or /expand opens it
  // Messages from other chats waiting for this chat's user (unsent to its agent) among the loaded events, marked.
  const unsent = useMemo(() => {
    // resolved: by any event, a rewound-away one too (as hostd's pendingMessages)
    const done = new Set((evs ?? NONE).flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    return liveEvents(evs ?? NONE).filter((e) => e.type === 'message' && !e.auto && !done.has(e.id))
  }, [evs])
  // The chat's rows opened or closed one by one.
  const [opened, setOpened] = useState<{ k?: Key; seqs: Map<OpenKey, boolean> }>({ seqs: new Map() })
  const toggleStep = useCallback(
    (seq: OpenKey, shown?: boolean) =>
      setOpened((o) => {
        const seqs = new Map(o.k === cur?.key ? o.seqs : [])
        seqs.set(seq, !(shown ?? seqs.get(seq) ?? false))
        return { k: cur?.key, seqs }
      }),
    [cur?.key],
  )

  return {
    pending,
    quest,
    thePlan,
    evs,
    started,
    open,
    setOpen,
    cleared,
    groupSteps,
    turns,
    laneBump,
    lane,
    briefSeq,
    unsent,
    opened,
    toggleStep,
  }
}
export type Chat = ReturnType<typeof useChat>
