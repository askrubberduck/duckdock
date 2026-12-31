// When a chat of the human's comes to rest: the one rule for the notifications (client/attention.ts) and an automation
// that a chat's end starts (hostd/automation/watch.ts). Free of zod and node imports: the app bundles it.
import { CODEX_PLAN, type Session } from './session.ts'
import { goesOn, midTurn, settled } from './turn.ts'

export type Rest = 'turn' | 'error'
// A chat of the human's own: a subchat's end goes to its parent, a factory chat's to the line.
export const ownChat = (s: Pick<Session, 'kind' | 'parent'>) => s.kind === 'chat' && !s.parent
// How a chat with no turn and no background work rests.
export const restOf = (s: Pick<Session, 'status' | 'bg' | 'alarm'>): Rest | undefined =>
  !settled(s.status) || goesOn(s) ? undefined : s.status === 'error' ? 'error' : 'turn'

// Its background work over, the agent may start a turn on what that gave: it shows once the model answers. The chat
// rests only if none came within this.
export const WAKE_MS = 30_000

// told: a chat came to rest, by the rows it is seen in. The first row of one is where it starts.
export function watchRest<K>(told: (k: K, s: Session, to: Rest) => void) {
  // copied: the mock changes its rows in place. plan: codex's waits after its turn's end, so its answer ends no turn.
  const markOf = (s: Session) => ({
    status: s.status,
    bg: s.bg ?? 0,
    alarm: s.alarm,
    plan: s.approval?.tool === CODEX_PLAN,
  })
  const marks = new Map<K, ReturnType<typeof markOf>>(),
    turns = new Map<K, number>() // rows seen mid-turn: a turn came meanwhile
  return {
    start: (k: K, s: Session) => void marks.set(k, markOf(s)),
    drop: (k: K) => void (marks.delete(k), turns.delete(k)),
    see(k: K, s: Session) {
      const was = marks.get(k),
        now = markOf(s)
      marks.set(k, now)
      if (midTurn(now.status)) turns.set(k, (turns.get(k) ?? 0) + 1)
      const to = restOf(now)
      if (!was || !ownChat(s) || was.plan || !to) return
      if (midTurn(was.status) || (to === 'error' && was.status !== 'error')) told(k, s, to)
      else if (goesOn(was) && settled(was.status)) {
        const turn = turns.get(k)
        setTimeout(() => {
          const m = marks.get(k)
          if (m && turns.get(k) === turn && restOf(m) === to) told(k, s, to)
        }, WAKE_MS)
      }
    },
  }
}
