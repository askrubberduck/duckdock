import {
  type AgentConfig,
  type FactoryWhy,
  type Session,
  type SessionId,
  type WorkspaceId,
  settled,
} from '../protocol.ts'
import type { Db } from './db.ts'
import { chatNext } from './factory-policy.ts'
import type { ChatPatch, ChatRole, ChatRow, ItemRow } from './factory-store.ts'
import type { Deps } from './factory.ts'

type Run = Pick<ItemRow, 'project' | 'key' | 'run'>

// The chat's mark its role gave it (sessions.create's): a chat under a returned id, or of another role, is not the
// binding's.
const marked = (role: ChatRole, o: ReturnType<Db['sessionOpts']>) => !!(role === 'builder' ? o.factory : o.reviewer)

// The chats of the line's runs, one binding a run, role and seat (factory_chats): each made, counted, judged and let go
// here, and found by its session (bindingOf: the turn router's one lookup).
export function createBindings(cx: Pick<Deps, 'db' | 'store' | 'sessions' | 'get' | 'ownedChat' | 'send'>) {
  const { db, store, sessions, get, ownedChat } = cx
  // A reviewer's binding is its seat's; a builder has one.
  const seatOf = (r: Pick<ItemRow, 'seat'>, role: ChatRole) => (role === 'reviewer' ? r.seat : 0)
  const of = (r: Run & Pick<ItemRow, 'seat'>, role: ChatRole, seat = seatOf(r, role)): ChatRow | null =>
    store.chatOf(r, role, seat)
  // The binding's chat, only while it is the one the line made for it: in the run's worktree, with the role's mark.
  const chatOf = (r: Run & Pick<ItemRow, 'seat' | 'workspace'>, role: ChatRole, seat = seatOf(r, role)) =>
    ownedChat(of(r, role, seat)?.session, r.workspace, (o) => marked(role, o))
  // A builder's chat row carries its item's question and wait (sessions.onItem): shown again as its binding moves.
  const touch = (role: ChatRole, ...ids: (SessionId | null | undefined)[]) => {
    if (role === 'builder') queueMicrotask(() => new Set(ids).forEach((id) => id && sessions.touch(id)))
  }
  const shown = (r: Run) => touch('builder', store.chatOf(r, 'builder', 0)?.session)
  const put = (r: Run, role: ChatRole, seat: number, f: ChatPatch) => {
    const was = 'session' in f ? store.chatOf(r, role, seat)?.session : undefined
    store.putChat(r, role, seat, f)
    if ('session' in f) touch(role, was, f.session)
  }
  // A new chat for the binding: none of its turns judged yet (a builder's). f: its other columns (a reviewer's agent, fallback).
  const bind = (r: Run, role: ChatRole, seat: number, id: SessionId, f: ChatPatch = {}) =>
    put(r, role, seat, { ...f, session: id, judged: 0 })
  const unbind = (r: Run, role: ChatRole) => put(r, role, 0, { session: null, agent: null, fallback: null })
  // A new review round: each seat's counts from none, and a new chat for each seat past the first; seat 0's too when
  // fresh (the last round ended past it). ponytail: a chat a seat a round; reuse past seat 0 if it matters.
  const round = (r: Run, fresh: boolean) => {
    for (const b of store.chatsOf(r))
      if (b.role === 'reviewer')
        store.putChat(r, 'reviewer', b.seat, {
          sent: 0,
          turns: 0,
          ...((fresh || b.seat > 0) && { session: null, agent: null, fallback: null }),
        })
  }
  // The seq of the chat's last turn event (a turn's start or end): a turn a restart cut short has no end.
  const lastTurn = (id: SessionId) =>
    Math.max(db.lastEvent(id, 'turn_start')?.seq ?? 0, db.lastEvent(id, 'turn_end')?.seq ?? 0)
  // The chat's binding and the item whose run it is now (r: null, an earlier run's: its key was enqueued again; or a
  // reviewer's seat the review moved past). Only a chat in that run's worktree with the role's mark is its (owned; a
  // removed chat's is not: its row is gone).
  const bindingOf = (id: SessionId, owned = true): { b: ChatRow; r: ItemRow | null } | null => {
    const bs = store.chatsOn(id)
    for (const b of bs) {
      const r = get(b.project, b.key)
      if (r?.run === b.run && (!owned || ownedChat(id, r.workspace, (o) => marked(b.role, o))))
        return { b, r: b.role === 'reviewer' && b.seat !== r.seat ? null : r }
    }
    const old = bs.find((b) => (get(b.project, b.key)?.run ?? 0) > b.run)
    return old ? { b: old, r: null } : null
  }
  // What a step's decide reads of its chat (factory-steps.ts).
  const chatFacts = (s: Session) => ({
    settled: settled(s.status),
    error: s.status === 'error',
    limited: !!sessions.limitOf(s.id),
  })
  // The verdict that the reviewer of r's seat owes, asked of its settled chat s: the brief, one reminder, then hold
  // after two turns without it; a turn a restart cut short counts as one. answered: it is in (true back: settle it).
  // sent+1 before the send: a verdict counts only within a sent turn. sending: the item's own writes with sent+1.
  async function ask(
    r: ItemRow,
    s: Session,
    o: {
      answered: boolean
      brief: () => string | Promise<string>
      remind: string
      hold: (why: FactoryWhy) => void
      sending: () => void
    },
  ) {
    const { seat } = r,
      sent = () => of(r, 'reviewer', seat)?.sent ?? 0
    const n = chatNext(
      { sent: sent(), turns: of(r, 'reviewer', seat)?.turns ?? 0 },
      o.answered,
      () => !!db.lastEvent(s.id, 'user'),
    )
    if ('cut' in n) put(r, 'reviewer', seat, { turns: sent() })
    if (n.to === 'settle') return true
    if (n.to === 'park') return (o.hold(n.reason), false)
    const text = n.text === 'remind' ? o.remind : await o.brief()
    o.sending()
    put(r, 'reviewer', seat, { sent: sent() + 1 })
    await cx.send(r, s.id, text, n.text === 'remind' ? 'remind' : 'review')
    return false
  }
  // A new chat of the line in a workspace, on the model picked for it.
  const make = (workspace: WorkspaceId, e: AgentConfig, link: NonNullable<Parameters<typeof sessions.create>[2]>) =>
    sessions.create(
      {
        workspace,
        agent: e.agent,
        permission: 'bypass',
        plan: false,
        ...(e.model && { model: e.model }),
        ...(e.effort && { effort: e.effort }),
        ...(e.fast && { fast: true }),
      },
      undefined,
      { factory: true, ...link },
    )
  return { make, of, chatOf, bind, unbind, put, shown, round, lastTurn, bindingOf, chatFacts, ask }
}
export type Bindings = ReturnType<typeof createBindings>
