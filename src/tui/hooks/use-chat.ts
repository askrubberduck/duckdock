import { useState, useMemo, useEffect, useCallback } from 'react'

import { useCleared } from '../../client/cleared.ts'
import { pendingApproval, pendingQuestion, state, type Key } from '../../client/store.ts'
import { usePolled, onFactory, chatLane, hasPr, briefOf } from '../../client/ticket-lane.ts'
import { planOf } from '../../client/tools.ts'
import { type Client } from '../../client/types.ts'
import { liveEvents } from '../../hostd/handoff.ts'
import { type SessionEvent } from '../../protocol.ts'
import { type Tickets, keyOf as ticketKey, type TicketView } from '../../tickets.ts'
import { findProject } from '../nav.ts'
import { tree } from '../transcript.tsx'
import { type Nav } from './use-nav.ts'

// The open chat: its waiting approval or question, its transcript's tree, and its ticket lane.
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
  const nodes = useMemo(() => tree(cleared.events), [cleared.events])
  // The chat's ticket lane (client/ticket-lane.ts): its factory item's run, polled while shown, and the tracker's reading.
  const laneKey = cur ? ticketKey(cur.session.workspace.branch) : undefined,
    laneDep = `${cur?.key}/${laneKey}`
  const [laneList, laneBump] = usePolled(
    cur && laneKey && cur.host.connected
      ? () => call(cur.host.name, 'factory.list', { project: cur.session.workspace.projectId })
      : undefined,
    laneDep,
    (load) => onFactory(client, load, cur!.host.name, cur!.session.workspace.projectId),
  )
  const [laneView, setLaneView] = useState<{ dep: string; v: TicketView | null }>()
  useEffect(() => {
    if (!cur || !laneKey) return
    let live = true
    tickets
      .view(laneKey, findProject(cur.host.name, cur.session.workspace.projectId)?.approvedOrigin ?? undefined)
      .then(
        (v) => live && setLaneView({ dep: laneDep, v }),
        () => live && setLaneView({ dep: laneDep, v: null }),
      )
    return () => void (live = false)
  }, [laneDep])
  const lv = laneView?.dep === laneDep ? laneView.v : null
  const laneTicket = lv && { title: lv.ticket.title, body: lv.body, read: lv.fetchedAt }
  const lane0 = cur ? chatLane(cur.session, laneList, laneTicket) : null,
    laneItem = lane0?.item
  const [laneReviews] = usePolled(
    cur && laneItem && lane0.mine && hasPr(laneItem, lane0.log)
      ? () => call(cur.host.name, 'factory.reviews', { project: laneItem.project, key: laneItem.key })
      : undefined,
    `${laneDep}/${laneItem?.run}`,
  )
  const lane = cur && laneReviews?.length ? chatLane(cur.session, laneList, laneTicket, '', laneReviews) : lane0
  const briefSeq = lane && evs ? briefOf(lane, evs) : undefined // folded: ▸ a line, a click or /expand opens it
  // Messages from other chats waiting for this chat's user (unsent to its agent) among the loaded events, marked.
  const unsent = useMemo(() => {
    // resolved: by any event, a rewound-away one too (as hostd's pendingMessages)
    const done = new Set((evs ?? NONE).flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    return liveEvents(evs ?? NONE).filter((e) => e.type === 'message' && !done.has(e.id))
  }, [evs])
  const [opened, setOpened] = useState<{ k?: Key; seqs: Set<number> }>({ seqs: new Set() }) // steps opened one by one (a click), this chat's
  const toggleStep = useCallback(
    (seq: number) =>
      setOpened((o) => {
        const seqs = new Set(o.k === cur?.key ? o.seqs : [])
        seqs.has(seq) ? seqs.delete(seq) : seqs.add(seq)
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
    nodes,
    laneBump,
    lane,
    briefSeq,
    unsent,
    opened,
    toggleStep,
  }
}
export type Chat = ReturnType<typeof useChat>
