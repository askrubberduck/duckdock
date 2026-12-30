import { randomUUID } from 'node:crypto'

import { canSteerQueued, steersNow } from '../../agents.ts'
import type { checkImages, createImages } from '../../node/images.ts'
import {
  canDrain,
  HostError,
  isKind,
  MAX_QUEUED,
  QUEUE_PREVIEW,
  queueHolds,
  shelved,
  type AgentEvent,
  type Params,
  type QueuedMessage,
  type Result,
  type Session,
  type SessionId,
  type SessionStatus,
} from '../../protocol.ts'
import type { QueuedRow } from '../db.ts'
import type { checkFiles, createFiles } from './attachments.ts'
import type { Deps, Via } from './sessions.ts'

type QueueDeps = Pick<Deps, 'db' | 'redact' | 'done'> & {
  liveSession(id: SessionId): Session
  notify(id: SessionId): void
  append(id: SessionId, e: AgentEvent): void
  // The status a send meets: a chat that waits only on dead asks or a plan proposal runs no turn (a send answers them).
  sendStatus(s: Session): SessionStatus
  limited(id: SessionId): boolean
  steers(): boolean // the human's send mid-turn goes as a steer (settings steer), where the agent takes one
  down(): boolean
  send(p: Params<'session.send'>, via: Via): Promise<{}>
  interrupt(id: SessionId): Promise<void> // as the human's Stop; resolves once the turn ended
  images: ReturnType<typeof createImages>
  attachments: ReturnType<typeof createFiles>
}

// Session.queue: the human's sends that wait in queued_messages while a turn runs or messages wait before them. A row
// goes only in the transaction that writes its user event (send's fromQueue), or by the human's delete or edit. Its
// head goes on setStatus idle (drain) and on the human's enqueue or steer, one at a time a chat (delivering). An
// interrupt, an error and a hostd start pause it; only the human's enqueue or steer resumes it.
export function createMessageQueue({
  db,
  redact,
  done,
  liveSession,
  notify,
  append,
  sendStatus,
  limited,
  steers,
  down,
  send,
  interrupt,
  images,
  attachments,
}: QueueDeps) {
  const delivering = new Map<SessionId, string>() // the row on its way
  const settling = new Map<SessionId, number>() // the human's sends past their commit, not yet the agent's
  const owed = new Map<SessionId, string>() // steer on: the row queued behind a steer before its commit, to go at it
  const paused = new Set<SessionId>()
  const cuts = new Map<SessionId, number>() // each pause's count: a delivery started before one goes no further

  // The removed rows' images and files, but one another row or a user event refers to (content ids: the same bytes).
  const drop = (id: SessionId, rows: readonly QueuedRow[]) => {
    const imgs = new Set(rows.flatMap((r) => r.images?.map((x) => x.id) ?? []))
    const files = new Set(rows.flatMap((r) => r.files?.map((x) => x.id) ?? []))
    if (!imgs.size && !files.size) return
    const keep = (r: { images?: { id: string }[]; files?: { id: string }[] }) => {
      for (const x of r.images ?? []) imgs.delete(x.id)
      for (const x of r.files ?? []) files.delete(x.id)
    }
    db.queued(id).forEach(keep)
    for (const e of db.events(id, 0)) if (e.type === 'user') keep(e)
    for (const x of imgs) images.remove(id, x)
    for (const x of files) attachments.remove(id, x)
  }

  const holds = (id: SessionId) => {
    const s = db.get(id)
    return !!s && queueHolds({ status: sendStatus(s), queued: db.queued(id).length })
  }
  const drains = (s: Session, rows: number, busy = delivering.has(s.id) || settling.has(s.id)) =>
    !down()
    && !shelved(s)
    && canDrain({ status: s.status, queued: rows, paused: paused.has(s.id), limited: limited(s.id), delivering: busy })

  const view = (s: Session, secrets?: Record<string, string>): Pick<Session, 'queue' | 'queuePaused'> => {
    const rows = shelved(s) ? [] : db.queued(s.id)
    if (!rows.length) return {}
    const queue = rows.map((r): QueuedMessage => {
      const atts = [
        ...(r.images ?? []).map((x) => ({ ...(x.name && { name: x.name }), kind: 'image' as const })),
        ...(r.files ?? []).map((x) => ({ name: x.name, kind: 'file' as const })),
      ]
      const text = redact(r.text, secrets)
      return {
        id: r.id,
        text: text.slice(0, QUEUE_PREVIEW),
        ...(text.length > QUEUE_PREVIEW && { truncated: true as const }),
        ...(atts.length && { attachments: atts }),
        at: r.at,
        ...(delivering.get(s.id) === r.id && { sending: true as const }),
        ...(r.rid && { rid: r.rid }),
      }
    })
    return { queue, ...(paused.has(s.id) && { queuePaused: true as const }) }
  }

  // The full check goes first: a refused message writes no file.
  const enqueue = (
    s: Session,
    p: Params<'session.send'>,
    pics: ReturnType<typeof checkImages>,
    docs: ReturnType<typeof checkFiles>,
    calm?: true, // it waits for the turn's end: no steer
    unasked?: true, // Via's: a paused queue stays paused
  ): {} => {
    if (db.queued(s.id).length >= MAX_QUEUED)
      throw new HostError('busy', `the queue is full (at most ${MAX_QUEUED} messages)`)
    const { refs } = images.store(s.id, pics)
    const files = attachments.stage(s.id, docs)
    const id = randomUUID()
    db.raw.transaction(() => {
      db.enqueue(s.id, {
        id,
        text: p.text,
        ...(refs.length && { images: refs }),
        ...(files.length && { files }),
        ...(p.rid && { rid: p.rid }),
        at: Date.now(),
      })
      if (p.rid) done(p.rid, {})
    })()
    // the human's new message: their go. A first row meets no pause of theirs, only one whose rows they took back
    if (!unasked || db.queued(s.id).length === 1) paused.delete(s.id)
    notify(s.id)
    // behind a steer before its commit: it goes at that commit (owed), in order. Only this one rides it: one more
    // before that commit (three rows) waits for the turn's end, and the order holds.
    if (!calm && delivering.has(s.id) && steersNow(steers(), sent(s), db.queued(s.id).length - 2)) owed.set(s.id, id)
    else if (calm || !steerAlone(s)) drain(s.id)
    return {}
  }
  const sent = (s: Session) => ({ agent: s.agent, status: sendStatus(s) })
  // steer on: alone in the queue, it goes into the running turn as the human's steer would send it
  const steerAlone = (s: Session) => {
    const rows = db.queued(s.id)
    if (delivering.has(s.id) || !steersNow(steers(), sent(s), rows.length - 1)) return false
    void deliver(s.id, rows[0]!, undefined, true).catch(() => {})
    return true
  }

  // Sends row through send's own path: still is asked at its commit. Till the agent's receipt a turn's end drains
  // nothing. steer: the human sent it (Send now, or the steer setting): it is on its way (delivering) only till its
  // commit, then settling till the receipt, so the human's next one goes at once though claude's receipt waits for
  // its running tool. Failed before the commit, the row stays and the queue pauses, saying why (a busy refusal leaves
  // the queue as it was); failed after it, the turn's error says it and the queue pauses. A stop or an error since its
  // start (cuts) drops it at the commit. handed: the commit's own news (the answer to the human's Send now).
  async function deliver(id: SessionId, row: QueuedRow, rid?: string, steer = false, handed?: () => void) {
    const cut = cuts.get(id) ?? 0
    let given = false
    delivering.set(id, row.id)
    const off = () => delivering.get(id) === row.id && delivering.delete(id) // a later steer's stays
    let settles = false
    notify(id)
    const waits = () => db.queued(id).some((r) => r.id === row.id)
    const still = () => {
      const s = db.get(id)
      return !!s && waits() && (cuts.get(id) ?? 0) === cut && (steer || drains(s, 1, false))
    }
    try {
      await send(
        { session: id, text: row.text, ...(rid && { rid }) },
        {
          fromQueue: {
            row,
            ...(steer && { steer: true as const }),
            handed: () => {
              given = true
              if (steer) {
                paused.delete(id) // the human's go, once it went
                off()
                settles = true
                settling.set(id, (settling.get(id) ?? 0) + 1)
                const next = owed.get(id),
                  s = db.get(id)
                owed.delete(id)
                // only that row, alone in the queue now: a stop, a delete or an edit since leaves it to the queue
                if (s && next && db.queued(id).every((r) => r.id === next)) steerAlone(s)
              }
              handed?.()
            },
          },
          still,
        },
      )
    } catch (e) {
      if (db.has(id) && given) pause(id)
      else if (db.has(id) && waits() && !isKind(e, 'busy')) {
        pause(id)
        append(id, { type: 'notice', kind: 'warning', text: `queued message waits: ${(e as Error)?.message ?? e}` })
      }
      throw e
    } finally {
      off()
      if (!given) owed.delete(id) // no commit: the row stays ahead of it, the queue's order holds
      if (settles) {
        const n = settling.get(id)! - 1
        if (n) settling.set(id, n)
        else settling.delete(id)
      }
      if (db.has(id)) (notify(id), drain(id))
    }
  }

  function drain(id: SessionId) {
    const s = db.get(id)
    if (!s) return
    const rows = db.queued(id)
    if (drains(s, rows.length)) void deliver(id, rows[0]!).catch(() => {})
  }

  function pause(id: SessionId) {
    cuts.set(id, (cuts.get(id) ?? 0) + 1)
    owed.delete(id)
    if (paused.has(id) || !db.queued(id).length) return
    paused.add(id)
    notify(id)
  }

  // tell: false where the caller broadcasts the chat itself, or it goes.
  const clear = (id: SessionId, tell = true) => {
    paused.delete(id)
    owed.delete(id)
    const rows = db.clearQueue(id)
    drop(id, rows)
    if (rows.length && tell) notify(id)
  }

  // delete and edit are sync: once.ts writes their done in the same transaction. A row on its way goes too: its commit
  // finds it gone and sends nothing.
  function queue(p: Params<'session.queue'>): Result<'session.queue'> | Promise<{}> {
    const s = liveSession(p.session)
    if (p.action === 'clear') {
      clear(s.id)
      return {}
    }
    if (p.action === 'resume') {
      if (paused.delete(s.id)) {
        notify(s.id)
        drain(s.id)
      }
      return {}
    }
    const rows = db.queued(s.id)
    const idx = rows.findIndex((x) => x.id === p.id)
    const row = rows[idx]
    if (!row) throw new HostError('stale', 'the queued message is gone')
    if (p.action === 'up' || p.action === 'down') {
      const dir = p.action === 'up' ? -1 : 1
      const target = rows[idx + dir]
      if (!target) return {}
      if (delivering.get(s.id) === row.id || delivering.get(s.id) === target.id)
        throw new HostError('busy', 'a queued message is on its way')
      if (db.moveQueue(s.id, row.id, dir)) notify(s.id)
      return {}
    }
    if (p.action === 'steer') {
      if (delivering.has(s.id)) throw new HostError('busy', 'a queued message is on its way')
      // an agent that takes none mid-turn: its turn is stopped, and the message starts the next
      if (!canSteerQueued({ agent: s.agent, status: sendStatus(s) }))
        return interrupt(s.id).then(() => queue(p) as Promise<{}>)
      // answered at the commit; the agent's receipt may wait for its running tool
      // a stop before the commit drops it: refused, so a retry of its rid runs again
      let went = false
      return new Promise<{}>((ok, no) => {
        void deliver(s.id, row, p.rid, true, () => ((went = true), ok({}))).then(
          () => went || no(new HostError('stale', 'the queued message waits: the chat stopped')),
          no,
        )
      })
    }
    db.dequeue(s.id, row.id)
    // ponytail: an edit keeps its files for the composer to read back; one never sent again stays till the chat goes
    if (p.action === 'delete') drop(s.id, [row])
    notify(s.id)
    if (p.action === 'delete') return {}
    return {
      text: row.text,
      ...(row.images?.length && { images: row.images }),
      ...(row.files?.length && { files: row.files }),
    }
  }

  return {
    // hostd started: each queue waits for the human, but a shelved chat's goes.
    init() {
      for (const id of db.queuedSessions()) {
        const s = db.get(id)
        if (!s || shelved(s)) clear(id, false)
        else paused.add(id)
      }
    },
    holds,
    view,
    enqueue,
    drain,
    pause,
    clear,
    api: { queue },
  }
}
