// The demo's chats: their events and timers, composed from the modules sessions-*.ts, and the session.* calls.

import { traitsOf } from '../../agents.ts'
import { REVIEW_STOP, stopOf } from '../../protocol.ts'
import type { AgentEvent, SessionEvent } from '../../protocol.ts'
import type { Ctx, Deps, Seed } from './index.ts'
import { demoPlays, h1stEvents, mockLimits, type Step } from './seed.ts'
import { createAsks } from './sessions-asks.ts'
import { createAway } from './sessions-away.ts'
import { createBoard } from './sessions-board.ts'
import { createCore, derive, type Later } from './sessions-core.ts'
import { createLifecycle } from './sessions-lifecycle.ts'
import { createLimits } from './sessions-limits.ts'
import { createQueue } from './sessions-queue.ts'
import { createSend } from './sessions-send.ts'
import { createTools } from './sessions-tools.ts'
import { createTurns } from './sessions-turns.ts'

export function createSessions(cx: Deps, mods: () => Ctx, seed: Seed) {
  const { hosts, emit } = cx
  const c = createCore(cx)
  const { log, turns, timers, handleOf, reviews, guesses, row } = c
  {
    const h1st = hosts[1]!.sessions.find((x) => x.id === 'h1st')!,
      evs = h1stEvents(h1st.createdAt)
    log.set('h1st', evs)
    h1st.lastSeq = evs.length
    derive(h1st, evs)
    turns.set('h1st', 141)
  }
  for (const h of hosts) for (const s of h.sessions) s.handle ??= handleOf(h.name, s.workspace) // the seed's chats too
  // The modules call each other's push, play and start only once a call runs: all are built by then.
  const later: Later = {
    push: (host, id, e) => push(host, id, e),
    play: (host, id, steps) => play(host, id, steps),
    start: (host, s, q, handed) => start(host, s, q, handed),
  }
  const b = createBoard(cx, mods, c)
  const t = createTurns(cx, c)
  const l = createLimits(cx, mods, c, t, later)
  const q = createQueue(cx, c, t, later)
  const away = createAway(cx, c)
  const s = createSend(cx, mods, c, q, l, t, later, away.back)
  const { start } = s
  const { hitLimit, updateLimit } = l
  const { pauseQueue, drain } = q
  const push = (host: string, id: string, e: AgentEvent) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) return // removed meanwhile
    const ev = { ...e, session: id, seq: ++s.lastSeq, ts: Date.now() } as SessionEvent
    const arr = log.get(id) ?? []
    arr.push(ev)
    log.set(id, arr)
    if (e.type === 'status') {
      s.status = e.status
      if (e.status === 'idle') updateLimit(host, s)
    }
    if (e.type === 'usage_limit') hitLimit(host, s, ev.seq, e.resetAt)
    if (e.type === 'todos') s.todos = e.items
    if (e.type === 'tool_call' && e.name === 'mcp__duckdock__factory_ask' && !s.asking) mods().lineAsk(s, id, e.input)
    if (e.type === 'cleared') delete s.todos
    // hostd's reviewAsk: the reviewer's answer counts as it lands, its stop with it (REVIEW_STOP)
    if (e.type === 'approval_resolved' && e.by === 'reviewer') {
      const r = (reviews.get(id) ?? []).concat(e.decision === 'deny').slice(-REVIEW_STOP.last)
      reviews.set(id, r)
      s.autoStop = stopOf(r) ?? s.autoStop
    }
    // hostd's Session.suggestion: cleared as a turn starts, the agent's guess once it ends ("suggest <text>" sends)
    if (e.type === 'turn_start') delete s.suggestion
    // hostd's Session.turnStat: the running turn's files, read again on an edit or shell call's result, gone at its end.
    // The mock's files are those the results' diffs name (hostd reads git): a shell call without one names none.
    if (e.type === 'turn_start' || e.type === 'turn_end') delete s.turnStat
    const call = e.type === 'tool_result' && arr.findLast((x) => x.type === 'tool_call' && x.id === e.id)
    const start = arr.findLast((x) => x.type === 'turn_start' || x.type === 'turn_end')
    if (
      e.type === 'tool_result'
      && e.diff
      && call
      && call.type === 'tool_call'
      && (call.kind === 'edit' || call.kind === 'shell')
      && start?.type === 'turn_start'
    ) {
      const was = s.turnStat?.turn === start.turn ? s.turnStat.stat : []
      const now = e.diff.map((f) => ({
        path: f.path,
        added: f.hunks.flatMap((h) => h.lines).filter((l) => l.startsWith('+')).length,
        removed: f.hunks.flatMap((h) => h.lines).filter((l) => l.startsWith('-')).length,
      }))
      s.turnStat = { turn: start.turn, stat: [...was.filter((x) => !now.some((y) => y.path === x.path)), ...now] }
    }
    if (e.type === 'turn_end' && guesses.has(id)) ((s.suggestion = guesses.get(id)!), guesses.delete(id))
    if (e.type === 'turn_end' && s.context)
      s.context = { ...s.context, used: Math.min(s.context.window, s.context.used + 8_000) }
    derive(s, arr)
    emit({ type: 'event', host, event: ev })
    if (e.type === 'turn_end' && host === 'local' && traitsOf(s.agent).usage === 'plan') mods().liveUsage(host, s.agent)
    emit(row(host, s))
    away.look(host, s)
    if (e.type === 'status' && e.status === 'error') pauseQueue(host, s)
    if (e.type === 'status' && e.status === 'idle') drain(host, s)
  }
  const play = (host: string, id: string, steps: Step[]) => {
    let t = 0
    const arr = timers.get(id) ?? []
    for (const [d, e] of steps) arr.push(setTimeout(() => push(host, id, e), (t += d / mockLimits.speed)))
    timers.set(id, arr)
  }
  const { turn } = t
  // Scripted history and live activity.
  play('local', 'b004', [...turn('local', 'b004', 'how does the build work?')])
  for (const [host, id, steps] of demoPlays()) play(host, id, steps)
  turns.set('a3f9', 1)
  turns.set('7c21', 1)
  const api = {
    ...createLifecycle(cx, mods, seed, c, b, q, l, t, s, later).api,
    ...b.api,
    ...s.api,
    ...away.api,
    ...q.api,
    ...l.api,
    ...createTools(cx, c, q, t, s, later).api,
    ...createAsks(cx, mods, c, q, t, s, later).api,
  }
  return {
    api,
    find: c.find,
    push,
    play,
    turn,
    events: (id: string) => log.get(id) ?? [],
    setEvents(id: string, evs: SessionEvent[]) {
      log.set(id, evs)
      const s = hosts.flatMap((h) => h.sessions).find((x) => x.id === id)
      if (s) derive(s, evs)
    },
    forget: (id: string) => void log.delete(id),
    halt: (id: string) => timers.get(id)?.forEach(clearTimeout),
    clearQueue: q.clearQueue,
    boardChat: b.boardChat,
    refeed: b.refeed,
    refreshLimits: l.refreshLimits,
  }
}
