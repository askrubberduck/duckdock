import type { Lifetime } from '../lifetime.ts'
import {
  HostError,
  limitModeOf,
  settled,
  shelved,
  type AdapterEvent,
  type AgentEvent,
  type Params,
  type Session,
  type SessionEvent,
  type SessionId,
  type UsageLimit,
} from '../protocol.ts'
import type { StoredLimit } from './db.ts'
import type { createFiles } from './files.ts'
import { handoffText } from './handoff.ts'
import type { createImages } from './images.ts'
import type { Deps, Relay, Via } from './sessions.ts'

type UsageLimitDeps = Pick<Deps, 'db' | 'settings'> & {
  liveSession(id: SessionId): Session
  append(id: SessionId, e: AgentEvent): SessionEvent
  notify(id: SessionId): void
  before(id: SessionId): Promise<void> | undefined
  prepare(s: Session): void
  relayOf(id: SessionId, relay: string): Relay | undefined
  send(p: Params<'session.send'>, via: Via): Promise<{}>
  images: ReturnType<typeof createImages>
  attachments: ReturnType<typeof createFiles>
}

export function createUsageLimits({
  db,
  settings,
  liveSession,
  append,
  notify,
  before,
  prepare,
  relayOf,
  send,
  images,
  attachments,
}: UsageLimitDeps) {
  const limited = new Set<SessionId>()
  let limitAllowed: (s: Session) => boolean = () => true
  const limitOf = (s: Session, l = db.sessionOpts(s.id).limit): UsageLimit | undefined => {
    if (!l || shelved(s)) return
    const allowed = l.resetAt !== null && l.attemptedAt !== l.resetAt && !l.resuming && !l.uncertain
    const mode = l.mode ?? limitModeOf(db.settings('dock'), db.settings('host'), s.agent)
    return {
      seq: l.seq,
      resetAt: l.resetAt,
      scheduled: allowed && mode === 'auto',
      canSchedule: allowed && l.resetAt! > Date.now(),
      ...(l.resuming && { resuming: true as const }),
      ...(l.uncertain && { uncertain: true as const }),
    }
  }
  const setLimit = (id: SessionId, limit?: StoredLimit, tell = true) => {
    const opts = db.sessionOpts(id)
    if (limit) {
      opts.limit = limit
      limited.add(id)
    } else {
      if (!opts.limit) return
      delete opts.limit
      limited.delete(id)
    }
    db.setSessionOpts(id, opts)
    if (tell) notify(id)
  }
  function hit(id: SessionId, e: Extract<AdapterEvent, { type: 'usage_limit' }>, retrySeq?: number) {
    db.raw.transaction(() => {
      const previous = db.sessionOpts(id).limit
      const marked = append(id, { type: 'usage_limit', message: e.message, resetAt: e.resetAt })
      setLimit(
        id,
        {
          seq: marked.seq,
          resetAt: e.resetAt,
          ...(previous?.mode && { mode: previous.mode }),
          ...(previous?.attemptedAt && { attemptedAt: previous.attemptedAt }),
          ...(e.retry && retrySeq && { retrySeq }),
        },
        false,
      )
    })()
    notify(id)
  }

  function finish(id: SessionId, failed?: boolean) {
    const limit = db.sessionOpts(id).limit
    setLimit(
      id,
      failed && limit?.resuming
        ? { ...limit, resuming: undefined, mode: 'manual', retrySeq: undefined, uncertain: true }
        : undefined,
      false,
    )
  }

  function beforeSend(s: Session, { limit, origin, relay, told }: Via) {
    if (limit && (db.sessionOpts(s.id).limit?.seq !== limit.seq || !settled(s.status) || !limitAllowed(s)))
      throw new HostError('busy', 'usage limit changed')
    if (!limit && limited.has(s.id)) {
      if (!relay && (origin || told)) throw new HostError('busy', 'chat is waiting after a usage limit')
      if (db.sessionOpts(s.id).limit?.resuming) throw new HostError('busy', 'chat is resuming')
      setLimit(s.id, undefined, false)
    }
  }

  async function resumeLimited(id: SessionId, seq: number, auto: boolean): Promise<{}> {
    await before(id)
    const s = liveSession(id)
    const l = db.sessionOpts(id).limit
    if (!l || l.seq !== seq || l.resuming || !settled(s.status) || !limitAllowed(s))
      throw new HostError('busy', 'chat cannot resume after the usage limit')
    if (auto && (!limitOf(s, l)?.scheduled || l.resetAt! > Date.now())) return {}
    prepare(s)
    // Claim before sending. A restart treats the receipt as uncertain.
    const attempt: StoredLimit = {
      ...l,
      resuming: true,
      ...(l.resetAt !== null && l.resetAt <= Date.now() && { attemptedAt: l.resetAt }),
    }
    setLimit(id, attempt)
    try {
      const replay = l.retrySeq ? db.events(id, l.retrySeq - 1, 1, l.retrySeq + 1)[0] : undefined
      if (replay?.seq === l.retrySeq && replay?.type === 'user') {
        await send(
          {
            session: id,
            text: replay.text,
            images: replay.images?.map((x) => ({ ...images.read(id, x.id), name: x.name, n: x.n })),
            files: replay.files?.map((x) => ({
              name: x.name,
              data: attachments.read(id, x.id).buf.toString('base64'),
              n: x.n,
            })),
          },
          { limit: { seq, replay }, ...(replay.relay && { relay: relayOf(id, replay.relay) }) },
        )
      } else {
        const told = 'Continue the task from where the usage limit stopped you.'
        const context = s.agentSessionId
          ? told
          : handoffText({
              agent: s.agent,
              model: s.model,
              events: settings.redactStored(db.events(id, 0)),
              status: null,
              notes: told,
              earlier: true,
            })
        await send({ session: id, text: '' }, { told: context, limit: { seq } })
      }
    } catch (e) {
      await before(id)
      if (db.get(id) && db.sessionOpts(id).limit?.seq === seq)
        setLimit(id, { ...attempt, mode: 'manual', resuming: undefined, retrySeq: undefined, uncertain: true })
      throw e
    }
    return {}
  }

  const sweepLimits = (life: Lifetime, held: boolean) => {
    for (const s of db.list()) {
      const l = db.sessionOpts(s.id).limit
      if (!l) continue
      if (shelved(s)) setLimit(s.id, undefined, false)
      else if (l.resuming || held)
        setLimit(
          s.id,
          { ...l, mode: 'manual', resuming: undefined, ...(l.resuming && { retrySeq: undefined, uncertain: true }) },
          false,
        )
      else limited.add(s.id)
    }
    life.every(
      1000,
      () => {
        const now = Date.now()
        for (const id of limited) {
          const s = db.get(id)
          if (!s || shelved(s)) {
            limited.delete(id)
            if (s) setLimit(id, undefined, false)
            continue
          }
          const l = limitOf(s)
          if (l?.scheduled && l.resetAt! <= now && settled(s.status) && limitAllowed(s))
            void resumeLimited(id, l.seq, true).catch(() => {})
        }
      },
      { unref: true },
    )
  }

  const api = {
    resumeLimit: (p: Params<'session.resumeLimit'>) => resumeLimited(p.session, p.seq, false),
    scheduleLimit(p: Params<'session.scheduleLimit'>) {
      const s = liveSession(p.session)
      const l = db.sessionOpts(s.id).limit
      if (!l || l.seq !== p.seq || l.resuming || (p.on && !limitOf(s, l)?.canSchedule))
        throw new HostError('busy', 'usage limit changed')
      setLimit(s.id, { ...l, mode: p.on ? 'auto' : 'manual' })
      return {}
    },
    limitOf: (id: SessionId) => {
      const s = limited.has(id) ? db.get(id) : null
      return s ? limitOf(s) : undefined
    },
    clearLimit: (id: SessionId) => {
      if (limited.has(id)) setLimit(id)
    },
    onLimit: (allow: typeof limitAllowed) => {
      limitAllowed = allow
    },
    limitsChanged() {
      for (const id of limited) {
        const s = db.get(id)
        if (s) notify(id)
      }
    },
  }
  return {
    has: (id: SessionId) => limited.has(id),
    of: limitOf,
    clear: (id: SessionId, tell = true) => setLimit(id, undefined, tell),
    hit,
    finish,
    beforeSend,
    sweepLimits,
    api,
  }
}
