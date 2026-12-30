// hostd's queue (hostd/sessions/queue.ts) for the mock's chats: messages held while a turn runs, and their steer.

import { traitsOf } from '../../agents.ts'
import { HostError, midTurn, canDrain, QUEUE_PREVIEW, sendStatusOf, shelved } from '../../protocol.ts'
import type { FileRef, ImageRef, Session, SessionId } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'
import { mockLimits } from './seed.ts'
import { type Core, type Later, notReleased } from './sessions-core.ts'
import type { Turns } from './sessions-turns.ts'

export type MockQueued = { id: string; text: string; refs: ImageRef[]; docs: FileRef[]; at: number; rid?: string }

export function createQueue(cx: Deps, c: Core, t: Turns, later: Later) {
  const { emit } = cx
  const { find, row, timers, turns } = c
  const { push, play, start } = later
  // hostd's queue (hostd/sessions/queue.ts): the same rules (queueHolds, canDrain), in the same order.
  const queues = new Map<SessionId, MockQueued[]>()
  const pausedQueues = new Set<SessionId>()
  const delivering = new Map<SessionId, string>() // a steer on its way into a running turn
  const qOf = (id: SessionId) => queues.get(id) ?? []
  const syncQueue = (host: string, s: Session) => {
    const xs = qOf(s.id)
    if (!xs.length) (delete s.queue, delete s.queuePaused)
    else {
      s.queue = xs.map((q) => {
        const atts = [
          ...q.refs.map((x) => ({ ...(x.name && { name: x.name }), kind: 'image' as const })),
          ...q.docs.map((x) => ({ name: x.name, kind: 'file' as const })),
        ]
        return {
          id: q.id,
          text: q.text.slice(0, QUEUE_PREVIEW),
          ...(q.text.length > QUEUE_PREVIEW && { truncated: true as const }),
          ...(atts.length && { attachments: atts }),
          at: q.at,
          ...(delivering.get(s.id) === q.id && { sending: true as const }),
          ...(q.rid && { rid: q.rid }),
        }
      })
      if (pausedQueues.has(s.id)) s.queuePaused = true
      else delete s.queuePaused
    }
    emit(row(host, s))
  }
  const takeQueued = (host: string, s: Session, id: string) => {
    const xs = qOf(s.id),
      q = xs.find((x) => x.id === id)
    if (q)
      (queues.set(
        s.id,
        xs.filter((x) => x !== q),
      ),
        syncQueue(host, s))
    return q
  }
  const pauseQueue = (host: string, s: Session) => {
    if (pausedQueues.has(s.id) || !qOf(s.id).length) return
    pausedQueues.add(s.id)
    syncQueue(host, s)
  }
  const clearQueue = (host: string, s: Session) => {
    pausedQueues.delete(s.id)
    delivering.delete(s.id) // its timer goes with the chat's (halt)
    if (queues.delete(s.id)) syncQueue(host, s)
  }
  const drain = (host: string, s: Session) => {
    const xs = qOf(s.id)
    const go = canDrain({
      status: s.status,
      queued: xs.length,
      paused: pausedQueues.has(s.id),
      limited: !!s.limit,
      delivering: delivering.has(s.id),
    })
    if (go && !shelved(s)) start(host, s, takeQueued(host, s, xs[0]!.id)!)
  }
  const api = {
    'session.queue': (host, p) => {
      const { s } = find(host, p.session)
      if (shelved(s)) throw new Error(`chat ${s.title} is archived; restore it first`)
      if (p.action === 'clear') {
        clearQueue(host, s)
        return {}
      }
      if (p.action === 'resume') {
        if (pausedQueues.delete(s.id)) {
          syncQueue(host, s)
          drain(host, s)
        }
        return {}
      }
      const xs = qOf(s.id)
      const idx = xs.findIndex((x) => x.id === p.id)
      const q = xs[idx]
      if (!q) throw new HostError('stale', 'the queued message is gone')
      if (p.action === 'up' || p.action === 'down') {
        const j = idx + (p.action === 'up' ? -1 : 1)
        const target = xs[j]
        if (!target) return {}
        if (delivering.get(s.id) === q.id || delivering.get(s.id) === target.id)
          throw new HostError('busy', 'a queued message is on its way')
        xs[idx] = target
        xs[j] = q
        syncQueue(host, s)
        return {}
      }
      if (p.action !== 'steer') {
        takeQueued(host, s, q.id)
        if (p.action === 'delete') return {}
        return { text: q.text, ...(q.refs.length && { images: q.refs }), ...(q.docs.length && { files: q.docs }) }
      }
      notReleased(s)
      if (delivering.has(s.id)) throw new HostError('busy', 'a queued message is on its way')
      const status = sendStatusOf(s.status, s.approval ? [{ ev: s.approval }] : [])
      if (midTurn(status) && !traitsOf(s.agent).steersMidTurn)
        return Promise.resolve(cx.call(host, 'session.interrupt', { session: s.id })).then(() =>
          cx.call(host, 'session.queue', p),
        )
      if (s.limit?.resuming) throw new HostError('busy', 'chat is resuming') // hostd's beforeSend, mid-turn too
      pausedQueues.delete(s.id)
      if (!midTurn(status)) {
        start(host, s, takeQueued(host, s, q.id)!)
        return {}
      }
      // into the running turn once the agent takes it; a turn that ended meanwhile: a turn of its own
      delivering.set(s.id, q.id)
      syncQueue(host, s)
      const arr = timers.get(s.id) ?? []
      arr.push(
        setTimeout(
          () => {
            delivering.delete(s.id)
            const got = takeQueued(host, s, q.id)
            if (!got) return syncQueue(host, s)
            if (!midTurn(s.status)) return start(host, s, got)
            // hostd's steer: its user event in the running turn. The agent turns to it at its next step: the rest of
            // the mock's script goes, and the script of the steer's own text runs on in the same turn.
            if (s.status === 'working') {
              timers.get(s.id)?.forEach(clearTimeout)
              timers.set(s.id, [])
              turns.set(s.id, (turns.get(s.id) ?? 1) - 1) // its turn's number stays the running one's
              const steps = t.turn(host, s.id, got.text, true, got.refs, got.docs)
              return play(
                host,
                s.id,
                steps.filter(([, e]) => e.type !== 'turn_start' && !(e.type === 'status' && e.status === 'working')),
              )
            }
            push(host, s.id, {
              type: 'user',
              text: got.text,
              ...(got.refs.length && { images: got.refs }),
              ...(got.docs.length && { files: got.docs }),
            })
            drain(host, s)
          },
          Math.max(10, 120 / mockLimits.speed),
        ),
      )
      timers.set(s.id, arr)
      return {}
    },
  } satisfies Partial<Handlers>
  return { api, queues, pausedQueues, delivering, qOf, syncQueue, takeQueued, pauseQueue, clearQueue, drain }
}
export type Queue = ReturnType<typeof createQueue>
