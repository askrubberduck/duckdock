import { randomUUID } from 'node:crypto'

import { canSteerQueued } from '../agents.ts'
import {
  canDrain,
  HostError,
  isKind,
  MAX_QUEUED,
  midTurn,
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
} from '../protocol.ts'
import type { QueuedRow } from './db.ts'
import type { checkFiles, createFiles } from './files.ts'
import type { checkImages, createImages } from './images.ts'
import { redactReferences } from './redact.ts'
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
  images,
  attachments,
}: QueueDeps) {
  const delivering = new Map<SessionId, string>() // the row on its way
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
  const drains = (s: Session, rows: number, busy = delivering.has(s.id)) =>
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
      const preview = text.slice(0, QUEUE_PREVIEW)
      const refs = r.refs && redactReferences(r.text, r.refs, (v) => redact(v, secrets), preview)
      return {
        id: r.id,
        text: preview,
        ...(text.length > QUEUE_PREVIEW && { truncated: true as const }),
        ...(atts.length && { attachments: atts }),
        ...(refs?.length && { refs }),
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
        ...(p.refs?.length && { refs: p.refs }),
        ...(p.rid && { rid: p.rid }),
        at: Date.now(),
      })
      if (p.rid) done(p.rid, {})
    })()
    paused.delete(s.id) // the human's new message: their go
    notify(s.id)
    // steer on: alone in the queue, it goes into the running turn as the human's steer would send it
    const rows = db.queued(s.id)
    if (
      steers()
      && rows.length === 1
      && !delivering.has(s.id)
      && midTurn(sendStatus(s))
      && canSteerQueued({ agent: s.agent, status: sendStatus(s) })
    )
      void deliver(s.id, rows[0]!, undefined, true).catch(() => {})
    else drain(s.id)
    return {}
  }

  // Sends row through send's own path: still is asked at its commit. It is on its way till the agent's receipt, so a
  // turn's end meanwhile drains nothing. Failed before the commit, the row stays and the queue pauses, saying why (a
  // busy refusal leaves the queue as it was); failed after it, the turn's error says it and the queue pauses. A stop
  // or an error since its start (cuts) drops it at the commit. handed: the commit's own news (a steer's answer).
  async function deliver(id: SessionId, row: QueuedRow, rid?: string, steer = false, handed?: () => void) {
    const cut = cuts.get(id) ?? 0
    let given = false
    delivering.set(id, row.id)
    notify(id)
    const waits = () => db.queued(id).some((r) => r.id === row.id)
    const still = () => {
      const s = db.get(id)
      return !!s && waits() && (cuts.get(id) ?? 0) === cut && (steer || drains(s, 1, false))
    }
    try {
      await send(
        { session: id, text: row.text, ...(row.refs && { refs: row.refs }), ...(rid && { rid }) },
        {
          fromQueue: {
            row,
            ...(steer && { steer: true as const }),
            handed: () => {
              given = true
              if (steer) paused.delete(id) // the human's go, once it went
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
      delivering.delete(id)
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
    if (paused.has(id) || !db.queued(id).length) return
    paused.add(id)
    notify(id)
  }

  // tell: false where the caller broadcasts the chat itself, or it goes.
  const clear = (id: SessionId, tell = true) => {
    paused.delete(id)
    const rows = db.clearQueue(id)
    drop(id, rows)
    if (rows.length && tell) notify(id)
  }

  // delete and edit are sync: once.ts writes their done in the same transaction. A row on its way goes too: its commit
  // finds it gone and sends nothing.
  function queue(p: Params<'session.queue'>): Result<'session.queue'> | Promise<{}> {
    const s = liveSession(p.session)
    const row = db.queued(s.id).find((x) => x.id === p.id)
    if (!row) throw new HostError('stale', 'the queued message is gone')
    if (p.action === 'steer') {
      if (delivering.has(s.id)) throw new HostError('busy', 'a queued message is on its way')
      if (!canSteerQueued({ agent: s.agent, status: sendStatus(s) }))
        throw new HostError('busy', `${s.agent} takes a message after its turn`)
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
    drop(s.id, [row])
    notify(s.id)
    const n = (row.images?.length ?? 0) + (row.files?.length ?? 0)
    return p.action === 'edit'
      ? { text: row.text, ...(row.refs && { refs: row.refs }), ...(n && { droppedAttachments: n }) }
      : {}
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
