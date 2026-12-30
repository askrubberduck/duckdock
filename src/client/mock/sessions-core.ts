// The chats' shared state: events, timers and the lookups of a chat, as the modules of sessions.ts use them.

import { handleFor, heldHandles, defaultNamed } from '../../lib/ducks.ts'
import { ACTIVITY, ASIDE_REPLY, CODEX_PLAN, planOf, REPLY, saidOf, waiting } from '../../protocol.ts'
import type { AgentEvent, Session, SessionEvent } from '../../protocol.ts'
import type { Deps } from './index.ts'
import type { Step } from './seed.ts'
import type { MockQueued } from './sessions-queue.ts'

export type Handed = Pick<Extract<SessionEvent, { type: 'user' }>, 'planFrom' | 'planTitle' | 'planComment'>
export type Later = {
  push(host: string, id: string, e: AgentEvent): void
  play(host: string, id: string, steps: Step[]): void
  start(host: string, s: Session, q: Pick<MockQueued, 'text' | 'refs' | 'docs'>, handed?: Handed): void
}

// hostd's refusals of a released chat (hostd/sessions/turns.ts notReleased) and an archived one.
export const notReleased = (s: Session) => {
  if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
}
export const liveChat = (s: Session) => {
  if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
}

// hostd's derived fields (db.ts toSession, hostd/sessions/turns.ts withTasks), from the chat's log: an ask dies with its
// turn, a question once the chat stopped waiting.
export function derive(s: Session, evs: SessionEvent[]) {
  s.replySeq = evs.findLast((e) => REPLY.has(e.type))?.seq ?? 0
  const active = evs.findLast((e) => ACTIVITY.has(e.type))?.ts,
    said = evs.findLast((e) => e.type === 'assistant_text')
  const turn = evs.slice(evs.findLastIndex((e) => e.type === 'turn_end') + 1),
    done = new Set(turn.flatMap((e) => (e.type === 'approval_resolved' || e.type === 'answered' ? [e.id] : [])))
  const open = (e: SessionEvent) => e.type === 'approval_request' && !done.has(e.id)
  const proposal =
    s.agent === 'codex' && s.status === 'needs-approval'
      ? evs
          .slice(evs.findLastIndex((e) => e.type === 'turn_start') + 1)
          .findLast((e) => e.type === 'approval_request' && e.tool === CODEX_PLAN && !done.has(e.id))
      : undefined
  const approval = proposal ?? turn.findLast(open),
    planSeq = proposal?.seq ?? turn.findLast((e) => e.type === 'approval_request' && open(e) && planOf(e))?.seq,
    question =
      s.status === 'needs-approval'
        ? turn.flatMap((e) => (e.type === 'question' && !done.has(e.id) ? [e] : [])).at(-1)
        : undefined
  const pending = waiting(evs).length
  const agentOpen = evs.findLast((e) => e.type === 'forked' || e.type === 'user')?.type === 'forked' // hostd's
  for (const k of ['activeAt', 'said', 'reply', 'approval', 'planSeq', 'question', 'pending', 'agentOpen'] as const)
    delete s[k]
  Object.assign(s, {
    ...(pending && { pending }),
    ...(agentOpen && { agentOpen: true }),
    ...(active !== undefined && { activeAt: active }),
    ...(said?.type === 'assistant_text' && { said: saidOf(said.text) }),
    ...(s.aside
      && said?.type === 'assistant_text'
      && said.seq > (evs.findLast((e) => e.type === 'forked')?.seq ?? 0) && {
        reply: { text: said.text.slice(0, ASIDE_REPLY), seq: said.seq },
      }), // its own answer, not its parent's copied before its fork (hostd's)
    ...(approval && { approval }),
    ...(planSeq !== undefined && { planSeq }),
    ...(question && { question }),
  })
}

// What the chats' modules share: their events and timers, and the lookups of a chat.
export function createCore(cx: Deps) {
  const { hosts, H, emit } = cx
  const log = new Map<string, SessionEvent[]>()
  const turns = new Map<string, number>()
  // hostd's handles (hostd/sessions/handles.ts heldIn, handleIn): what a project's other chats hold, ids too; a new chat's.
  const heldIn = (host: string, project: string, but?: string) => {
    const others = H(host).sessions.filter((x) => x.id !== but && x.workspace.projectId === project)
    const held = heldHandles(others, Date.now())
    for (const x of others) held.add(x.id)
    return held
  }
  const handleOf = (host: string, w: Session['workspace']) => handleFor(w.name, heldIn(host, w.projectId))
  const find = (host: string, id: string) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) throw new Error(`no session ${host}/${id}`)
    return { h, s }
  }
  // hostd's rules (sessions.ts retitle, cleanName); chats share their workspace's object.
  const retitle = (host: string, s: Session, title: string) => {
    s.title = title
    const named = !s.workspace.label && defaultNamed(s.workspace)
    if (named) s.workspace.label = title
    emit(named ? { type: 'hosts', host } : row(host, s)) // a new label: the workspace and its other chats too
  }
  const row = (host: string, s: Session) => ({ type: 'hosts' as const, host, change: { session: s } })
  const subchatsOf = (host: string, id: string) =>
    hosts.find((h) => h.name === host)!.sessions.filter((s) => s.parent === id)
  const guesses = new Map<string, string>() // session -> the suggestion its running turn ends with
  const reviews = new Map<string, boolean[]>() // by chat: the reviewer's answers, true a deny
  const runAsks = new Set<string>() // "chat/ask id": the asks of "run <command>", left to the human
  const timers = new Map<string, Timer[]>()
  return { log, turns, timers, guesses, reviews, runAsks, find, retitle, row, subchatsOf, heldIn, handleOf }
}
export type Core = ReturnType<typeof createCore>
