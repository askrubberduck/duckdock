import { useState, useMemo, useCallback } from 'react'

import { botRows, taskAsks, useOffers } from '../../client/bots/helpers.ts'
import { talkEvents } from '../../client/bots/talk.ts'
import { useCleared } from '../../client/chat/cleared.ts'
import { planOf } from '../../client/chat/tools.ts'
import { heldMessages, type OpenKey } from '../../client/chat/transcript.ts'
import { readFactory } from '../../client/factory/reads.ts'
import { useDomainValue } from '../../client/scope.ts'
import { key, pendingApproval, pendingQuestion, rows, state, type Key } from '../../client/store.ts'
import { briefOf } from '../../client/tickets/lane.ts'
import { type Client } from '../../client/types.ts'
import { useChatLane } from '../../client/use-chat-lane.ts'
import { type SessionEvent } from '../../protocol.ts'
import { type Tickets } from '../../trackers/tickets.ts'
import { chatOrigin } from '../nav.ts'
import { turnsOf } from '../transcript/transcript.tsx'
import { type Nav } from './use-nav.ts'

// The open chat: its waiting approval or question, its transcript's turns, and its ticket lane.
const NONE: SessionEvent[] = []
type ChatModel = Pick<Nav, 'cur'> & { call: Client['call']; client: Client; tickets: Tickets }
export function useChat(m: ChatModel) {
  const { call, client, cur, tickets } = m
  const bot = cur?.session.talk
    ? botRows().find((r) => r.host === cur.host.name && r.talk?.id === cur.session.id)
    : undefined
  const offers = useOffers(call, bot)
  // The chat that the prompt answers: this one; in a bot's conversation else its first task that asks (a plan is read in its task).
  const task =
      bot && !cur?.session.approval && !cur?.session.question
        ? taskAsks(bot).find((s) => planOf(s.approval) === undefined)
        : undefined,
    asker = task ? rows().find((r) => r.key === key(bot!.host, task.id)) : cur
  const pending = asker && pendingApproval(asker.key)
  const quest = asker && !pending ? pendingQuestion(asker.key) : undefined
  const thePlan = planOf(pending)
  const evs = cur && state.events.get(cur.key)
  const started = evs?.findLast((e) => e.type === 'turn_start') // the running turn's, while status is working
  const [open, setOpen] = useState(false) // /expand: tool results in full, subagent steps nested
  const said = useMemo(() => (bot ? talkEvents(evs ?? NONE) : (evs ?? NONE)), [!!bot, evs, evs?.length])
  const cleared = useCleared(said, open) // /expand shows what came before a clear too
  const origin = cur && chatOrigin(cur)
  // The chat's ticket lane (client/use-chat-lane.ts): its factory item's run, polled while shown, the tracker's view,
  // and the project's ticket listing.
  const { lane } = useChatLane(client, tickets.view, cur?.host.name, cur?.session, {
    origin,
    connected: cur?.host.connected,
    chat: cur?.key,
    list: tickets.list,
  })
  const laneBump = () => cur && void readFactory(call, cur.host.name, cur.session.workspace.projectId).catch(() => {})
  // a fold never spans a lane card (collapse)
  const cuts = (lane?.cards ?? []).map((c) => c.ts).filter(Number.isFinite),
    cutKey = cuts.join()
  const groupSteps = useDomainValue('prefs', (s) => s.groupSteps)
  const turns = useMemo(() => turnsOf(cleared.events, cuts, groupSteps), [cleared.events, cutKey, groupSteps])
  const briefSeq = lane && evs ? briefOf(lane, evs) : undefined // folded: ▸ a line, a click or /expand opens it
  // Messages from other chats waiting for this chat's user (unsent to its agent) among the loaded events, marked.
  const unsent = useMemo(() => heldMessages(evs ?? NONE), [evs])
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
    bot,
    offers,
    asker,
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
