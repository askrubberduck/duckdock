// The stages' decides (engine v2): what an item's stage does next on the facts its read gathered. Each is pure, takes
// now as a parameter, and returns the step; factory-engine.ts and the factory-stage-*.ts modules read the facts and
// apply the step through the machine.
import { because, STEPPED, type AgentConfig, type AgentKind, type FactoryWhy, type SessionId } from '../protocol.ts'
import { retryLeft } from './factory-policy.ts'
import type { ItemRow } from './factory-store.ts'

// The scheduler's act on an item at a tick (factory-engine.ts tick): claimed and reviewing ones, and a planning one with
// its worktree, step; a working one with no chat, and a planning one, start (a restart between worktree and chat); a
// working one whose chat the line owes a judgment (owed, read only then) is judged; one asking or disputing goes to its
// roles; one whose outage wait is over resumes; a queued write batch files. null: nothing to do.
export const tickOf = (
  r: Pick<ItemRow, 'state' | 'workspace' | 'asking' | 'dispute' | 'wait_until' | 'file'> & {
    session: SessionId | null
  },
  owed: () => boolean,
  now: number,
): 'step' | 'start' | 'judge' | 'role' | 'resume' | 'file' | null =>
  STEPPED.includes(r.state) || (r.state === 'planning' && r.workspace)
    ? 'step'
    : (r.state === 'working' && !r.session) || r.state === 'planning'
      ? 'start'
      : r.state === 'working' && !r.asking && !r.dispute && !r.wait_until && owed()
        ? 'judge'
        : r.state === 'working' && (r.asking || r.dispute)
          ? 'role'
          : r.state === 'working' && r.wait_until && r.wait_until <= now
            ? 'resume'
            : r.state === 'queued' && r.file
              ? 'file'
              : null

// A planning item's step on its planner chat (factory-plan.ts): a turn under way or a limit, wait (its end comes back);
// its plan in, planned; an outage's wait, wait; else its chat (none or failed: a new one) and its brief.
export const planOf = (
  x: { chat: { settled: boolean; error: boolean; limited: boolean } | null; plan: boolean; waitUntil: number | null },
  now: number,
): 'wait' | 'planned' | 'chat' | 'ask' =>
  x.chat && (!x.chat.settled || x.chat.limited)
    ? 'wait'
    : x.plan
      ? 'planned'
      : x.waitUntil! > now
        ? 'wait'
        : !x.chat || (x.chat.error && !x.waitUntil)
          ? 'chat'
          : 'ask'

// A builder's idle turn judged (factory-stage-build.ts judgeNow), on its claim's defect: none, claimed; background
// tasks run, their end judges; a turn judged already (judged: its seq at the mark, the message never went) sent again
// unless halted; past its retries or halted, the human's; else a retry.
export const judgeOf = (x: {
  defect: string | null
  bg: boolean
  judged: boolean
  retryLeft: boolean
  halted: boolean
}): 'claim' | 'waitBg' | 'none' | 'resend' | 'hold' | 'retry' =>
  x.defect === null
    ? 'claim'
    : x.bg
      ? 'waitBg'
      : x.judged
        ? x.halted
          ? 'none'
          : 'resend'
        : !x.retryLeft || x.halted
          ? 'hold'
          : 'retry'

// A failed check or review (factory-stage-check.ts, factory-stage-review.ts settle): back to its builder while it has a
// retry left (rework), else the human's.
export const failOf = (r: Pick<ItemRow, 'attempts'>): 'rework' | 'hold' => (retryLeft(r) ? 'rework' : 'hold')

// A claimed item's step (factory-stage-review.ts claimStep): unreviewed (direct), a protected path or done already is
// the human's, else its PR; a dirty code tree the human's; else its first review round.
export const claimOf = (x: {
  direct: boolean
  hit: FactoryWhy | null
  already: { ref: string } | null
  dirty: number
  doc: boolean
}): { to: 'hold'; why: FactoryWhy } | { to: 'pr' } | { to: 'review' } =>
  x.direct
    ? x.hit
      ? { to: 'hold', why: x.hit }
      : x.already
        ? { to: 'hold', why: because('already', { ref: x.already.ref }) }
        : { to: 'pr' }
    : x.dirty && !x.doc
      ? { to: 'hold', why: because('dirty', { n: x.dirty }) }
      : { to: 'review' }

// A reviewing item's step on its seat (factory-stage-review.ts reviewStep): the project's check first (check: its check
// not run this round); no review entry on, the human's; the seat's chat settled with no verdict on an out provider
// (out) with another entry, replaced; none or failed (no outage wait), a new one; a turn under way, or no verdict yet
// over a limit or an outage's wait, wait; else ask it (brief, remind) and act on its verdict.
export const reviewOf = (
  x: {
    check: boolean
    pool: boolean
    out: boolean
    chat: { settled: boolean; error: boolean; limited: boolean } | null
    verdict: boolean
    waitUntil: number | null
  },
  now: number,
): 'check' | 'poolOff' | 'replace' | 'chat' | 'wait' | 'ask' =>
  x.check
    ? 'check'
    : !x.pool
      ? 'poolOff'
      : x.out
        ? 'replace'
        : !x.chat || (x.chat.error && !x.waitUntil)
          ? 'chat'
          : !x.chat.settled || (!x.verdict && (x.chat.limited || x.waitUntil! > now))
            ? 'wait'
            : 'ask'

// The builder identity a stage reads (engine v2, the human, 2026-12-17; one resolver, R4). picked: the builder a new
// chat of the run takes, the run's builder, else the human's pick at enqueue. wrote: the agent that wrote the work, its
// chat's, else the run's builder, its model as its builder reported it (else as asked), else picked. null: none of
// these, the line's pick (factory-stage-build.ts builderOf). A review seat and a dispute's opinion take the other family
// of wrote, the diverge's chain ends with it; the planner and a race's rival take the other family of picked.
export const authorOf = (
  r: Pick<ItemRow, 'builder_agent' | 'builder_model' | 'builder_asked' | 'pick_agent' | 'pick_model'>,
  rule: 'picked' | 'wrote',
  chat: { agent: AgentKind } | null,
): AgentConfig | null => {
  if (rule === 'wrote' && (chat || r.builder_agent)) {
    const model = r.builder_model ?? r.builder_asked
    return { agent: chat?.agent ?? r.builder_agent!, ...(model && { model }) }
  }
  const [agent, model] = r.builder_agent ? [r.builder_agent, r.builder_model] : [r.pick_agent, r.pick_model]
  // effort and fast: its last chat's (factory-stage-build.ts start)
  return agent ? { agent, ...(model && { model }) } : null
}
