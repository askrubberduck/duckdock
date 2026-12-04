// hostd's usage limit (sessions-limits.ts) for the mock's chats: a scheduled resume, or one by hand.

import { HostError, midTurn, limitModeOf, type LimitMode, shelved } from '../../protocol.ts'
import type { Session } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import type { Core, Later } from './sessions-core.ts'
import type { Turns } from './sessions-turns.ts'

export function createLimits(cx: Deps, mods: () => Ctx, c: Core, t: Turns, later: Later) {
  const { H, emit } = cx
  const { find, row } = c
  const { turn } = t
  const { play } = later
  const limitModes = new Map<string, LimitMode>()
  const limitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const clearLimit = (s: Session) => {
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    limitModes.delete(s.id)
    delete s.limit
  }
  const updateLimit = (host: string, s: Session) => {
    const l = s.limit
    if (!l || l.resuming || shelved(s)) return
    clearTimeout(limitTimers.get(s.id))
    limitTimers.delete(s.id)
    const mode = limitModes.get(s.id) ?? limitModeOf(mods().dockOf(host) ?? {}, mods().hostOf(host) ?? {}, s.agent)
    l.canSchedule = l.resetAt !== null && l.resetAt > Date.now()
    l.scheduled = l.resetAt !== null && mode === 'auto'
    if (l.scheduled)
      limitTimers.set(
        s.id,
        setTimeout(
          () => {
            if (s.limit !== l || shelved(s)) return clearLimit(s)
            resumeLimit(host, s, l.seq)
          },
          Math.max(0, l.resetAt! - Date.now()),
        ),
      )
    emit(row(host, s))
  }
  const resumeLimit = (host: string, s: Session, seq: number) => {
    if (s.limit?.seq !== seq || s.limit.resuming || midTurn(s.status) || shelved(s))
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
      const { s } = find(host, p.session)
      if (
        s.limit?.seq !== p.seq
        || s.limit.resuming
        || shelved(s)
        || (p.on && (s.limit.resetAt === null || s.limit.resetAt <= Date.now()))
      )
        throw new HostError('busy', 'usage limit changed')
      limitModes.set(s.id, p.on ? 'auto' : 'manual')
      updateLimit(host, s)
      return {}
    },
  } satisfies Partial<Handlers>
  return { api, clearLimit, updateLimit, refreshLimits }
}
export type Limits = ReturnType<typeof createLimits>
