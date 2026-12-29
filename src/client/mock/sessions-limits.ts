// hostd's usage limit (hostd/sessions/limits.ts) for the mock's chats: a scheduled resume, or one by hand.

import {
  HostError,
  limitModeOf,
  type LimitMode,
  type LimitState,
  settled,
  shelved,
  usageLimitOf,
} from '../../protocol.ts'
import type { Session } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import type { Core, Later } from './sessions-core.ts'
import type { Turns } from './sessions-turns.ts'

export function createLimits(cx: Deps, mods: () => Ctx, c: Core, t: Turns, later: Later) {
  const { H, emit } = cx
  const { find, row } = c
  const { turn } = t
  const { play } = later
  const kept = new Map<string, LimitState & { mode?: LimitMode }>() // hostd's StoredLimit
  const limitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const clearLimit = (s: Session) => {
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    kept.delete(s.id)
    delete s.limit
  }
  const updateLimit = (host: string, s: Session) => {
    const k = kept.get(s.id)
    if (!k || k.resuming || shelved(s)) return
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    const l = (s.limit = usageLimitOf(
      k,
      k.mode ?? limitModeOf(mods().dockOf(host) ?? {}, mods().hostOf(host) ?? {}, s.agent),
      Date.now(),
    ))
    // hostd's sweep: due and the chat settled (a turn's end calls this again)
    if (l.scheduled)
      limitTimers.set(
        s.id,
        setTimeout(
          () => {
            if (kept.get(s.id) !== k || shelved(s)) return clearLimit(s)
            if (settled(s.status)) resumeLimit(host, s, k.seq)
          },
          Math.max(0, l.resetAt! - Date.now()),
        ),
      )
    emit(row(host, s))
  }
  // hostd's hit: a new limit keeps the last one's mode and the reset a resume was tried for
  const hitLimit = (host: string, s: Session, seq: number, resetAt: number | null) => {
    const was = kept.get(s.id)
    kept.set(s.id, {
      seq,
      resetAt,
      ...(was?.mode && { mode: was.mode }),
      ...(was?.attemptedAt && { attemptedAt: was.attemptedAt }),
    })
    updateLimit(host, s)
  }
  const resumeLimit = (host: string, s: Session, seq: number) => {
    const k = kept.get(s.id)
    if (k?.seq !== seq || k.resuming || !settled(s.status) || shelved(s))
      throw new HostError('busy', 'chat cannot resume after the usage limit')
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    play(host, s.id, turn(host, s.id, 'Continuing the task.', false))
    clearLimit(s) // hostd's: the agent took it
    emit(row(host, s))
    return {}
  }
  const refreshLimits = (host: string) => {
    for (const s of H(host).sessions) updateLimit(host, s)
  }
  const api = {
    'session.resumeLimit': (host, p) => resumeLimit(host, find(host, p.session).s, p.seq),
    'session.scheduleLimit': (host, p) => {
      const { s } = find(host, p.session),
        k = kept.get(s.id)
      if (k?.seq !== p.seq || k.resuming || shelved(s) || (p.on && !usageLimitOf(k, 'manual', Date.now()).canSchedule))
        throw new HostError('busy', 'usage limit changed')
      kept.set(s.id, { ...k, mode: p.on ? 'auto' : 'manual' })
      updateLimit(host, s)
      return {}
    },
  } satisfies Partial<Handlers>
  return { api, clearLimit, hitLimit, updateLimit, refreshLimits }
}
export type Limits = ReturnType<typeof createLimits>
