// A message to a chat: its checks and attachments, whether it queues or starts a turn (hostd's sessions-turns.ts send).

import { canSteerQueued } from '../../agents.ts'
import { checkFiles } from '../../hostd/files.ts'
import { FORKED_EARLIER, forkedEarlier, handoffText, nativeCut } from '../../hostd/handoff.ts'
import { checkImages } from '../../hostd/images.ts'
import { sha256 } from '../../kit.ts'
import { CODEX_PLAN, MAX_QUEUED, HostError, midTurn, queueHolds } from '../../protocol.ts'
import type { ImageMime, Params, Session } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { rid } from './seed.ts'
import type { Core, Handed, Later } from './sessions-core.ts'
import type { Limits } from './sessions-limits.ts'
import type { MockQueued, Queue } from './sessions-queue.ts'
import type { Turns } from './sessions-turns.ts'

export function createSend(cx: Deps, mods: () => Ctx, c: Core, q: Queue, l: Limits, t: Turns, later: Later) {
  const { log, guesses, find, retitle } = c
  const { queues, pausedQueues, delivering, qOf, syncQueue, drain } = q
  const { clearLimit } = l
  const { turn, modelNow, reviewAgain } = t
  const { push, play } = later
  const pics = new Map<string, { mime: ImageMime; data: string }>() // "session/id" -> a sent image
  const blobs = new Map<string, { name: string; data: string }>() // "session/id" -> a sent file
  // session.send; handed: session.create's first message, a plan handed off (hostd's Via).
  const send = (host: string, p: Params<'session.send'>, handed?: Handed) => {
    const { s } = find(host, p.session)
    if (s.status === 'released') throw new Error('session is released')
    if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
    if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
    const rd = mods().blobReader([...(p.images ?? []), ...(p.files ?? [])].flatMap((x) => x.token ?? []))
    let checked: [ReturnType<typeof checkImages>, ReturnType<typeof checkFiles>]
    try {
      checked = [checkImages(p.images, rd.take), checkFiles(p.files, rd.take)]
    } finally {
      rd.done()
    }
    const refs = checked[0].map(({ mime, buf, name, n }) => {
      const ref = {
        id: sha256(buf),
        mime,
        bytes: buf.length,
        ...(name && { name }),
        ...(n && { n }),
      }
      pics.set(`${s.id}/${ref.id}`, { mime, data: buf.toString('base64') })
      return ref
    })
    const docs = checked[1].map(({ name, buf, n }) => {
      const ref = {
        id: `${sha256(buf).slice(0, 8)}-${name}`,
        name,
        bytes: buf.length,
        ...(n && { n }),
      }
      blobs.set(`${s.id}/${ref.id}`, { name, data: buf.toString('base64') })
      return ref
    })
    // hostd's sendStatus: a plan proposal alone runs no turn, a send dismisses it
    const status = s.approval?.tool === CODEX_PLAN ? 'idle' : s.status
    if (!handed && queueHolds({ status, queued: qOf(s.id).length })) {
      if (qOf(s.id).length >= MAX_QUEUED)
        throw new HostError('busy', `the queue is full (at most ${MAX_QUEUED} messages)`)
      const q = { id: rid(), text: p.text, refs, docs, at: Date.now(), ...(p.rid && { rid: p.rid }) }
      queues.set(s.id, [...qOf(s.id), q])
      pausedQueues.delete(s.id)
      syncQueue(host, s)
      // hostd's steer setting: alone in the queue, it goes into the running turn
      const steer = mods().dockOf(host)?.steer ?? false
      if (
        steer
        && qOf(s.id).length === 1
        && !delivering.has(s.id)
        && midTurn(status)
        && canSteerQueued({ ...s, status })
      )
        return void Promise.resolve()
          .then(() => cx.call(host, 'session.queue', { session: s.id, id: q.id, action: 'steer' }))
          .catch(() => {}) // busy: it waits in the queue, as hostd's
      return drain(host, s)
    }
    start(host, s, { text: p.text, refs, docs }, handed)
  }
  // hostd's commit: the limit, then the proposal, then the turn.
  const start = (
    host: string,
    s: Session,
    { text, refs, docs }: Pick<MockQueued, 'text' | 'refs' | 'docs'>,
    handed?: Handed,
  ) => {
    const p = { session: s.id, text }
    if (s.limit?.resuming) throw new HostError('busy', 'chat is resuming')
    clearLimit(s)
    dismissProposal(host, s)
    const title = s.title === s.workspace.name && text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (title) retitle(host, s, title)
    if (text.startsWith('suggest ')) guesses.set(s.id, text.slice(8))
    // hostd's: the first send after a fork, rewind or move (the newest of them after the last turn_start) has context
    const evs = log.get(s.id) ?? []
    const lastTurn = evs.findLast((e) => e.type === 'turn_start')?.seq ?? 0
    const fresh = evs.findLast(
      (e) => (e.type === 'forked' || e.type === 'rewound' || e.type === 'moved') && e.seq > lastTurn,
    )
    // hostd's native fork (sessions-turns.ts send): decided once, at a turn's end the agent marked, its agent the source's
    const prior = fresh?.type === 'forked' ? evs.findLast((e) => e.type === 'user' && e.seq > fresh.seq) : undefined
    const forkNow = fresh?.type === 'forked' && !prior && fresh.agent === s.agent && !!nativeCut(evs)
    const native = forkNow || (prior?.type === 'user' && !!prior.native) ? s.agent : undefined
    const src = fresh?.type === 'forked' ? log.get(fresh.from) : undefined
    const earlier =
      native
      && fresh?.type === 'forked'
      && forkedEarlier(
        fresh.at,
        src && Math.max(0, ...src.filter((e) => e.type === 'turn_start' || e.type === 'turn_end').map((e) => e.seq)),
      )
    const context = earlier
      ? FORKED_EARLIER
      : fresh
        && !native
        && handoffText({
          agent: fresh.type === 'forked' ? fresh.agent : s.agent,
          model: fresh.type === 'forked' ? fresh.model : modelNow(host, s.id),
          events: evs,
          status: ' M src/app.ts\n?? src/log.ts\n',
          follows: p.text ? 'text' : undefined,
          earlier: fresh.type !== 'moved',
        })
    reviewAgain(host, s)
    const steps = turn(host, p.session, p.text, true, refs, docs)
    const mark = { ...handed, ...(context && { context }), ...(forkNow && { native: s.agent }) }
    play(
      host,
      p.session,
      steps.map(([d, e]) => [d, e.type === 'user' ? { ...e, ...mark } : e]),
    )
  }
  function dismissProposal(host: string, s: Session) {
    if (s.approval?.tool !== CODEX_PLAN) return
    push(host, s.id, { type: 'approval_resolved', id: s.approval.id, decision: 'deny' })
    push(host, s.id, { type: 'status', status: 'idle' })
  }
  const api = {
    'session.send': (host, p) => (send(host, p), {}),
    'session.image': (host, p) => {
      const x = pics.get(`${find(host, p.session).s.id}/${p.id}`)
      if (!x) throw new Error(`no image ${p.id} in session ${p.session}`)
      return x
    },
    'session.file': (host, p) => {
      const x = blobs.get(`${find(host, p.session).s.id}/${p.id}`)
      if (!x) throw new Error(`no file ${p.id} in session ${p.session}`)
      return { name: x.name, token: mods().blobHold(Buffer.from(x.data, 'base64')) }
    },
  } satisfies Partial<Handlers>
  return { api, send, start, dismissProposal }
}
export type Send = ReturnType<typeof createSend>
