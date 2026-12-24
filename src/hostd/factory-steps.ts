// The stages' decides (engine v2): what an item's stage does next on the facts its read gathered. Each is pure, takes
// now as a parameter, and returns the step; factory-engine.ts and the factory-stage-*.ts modules read the facts and
// apply the step through the machine.
import {
  because,
  type AgentConfig,
  type AgentKind,
  type FactoryWhy,
  type SessionId,
  baseOf,
  placeOf,
  isJudging,
  isOwn,
  type Standing,
} from '../protocol.ts'
import type { ItemRow } from './factory-store.ts'

// The scheduler's act on an item at a tick (factory-engine.ts tick): those judged (isJudging), and one at a project's
// step before its build with its worktree, step; a built one with no chat, and one at such a step, start (a restart between worktree and chat); a
// working one whose chat the line owes a judgment (owed, read only then) is judged; one asking or disputing goes to its
// roles; one whose outage wait is over resumes; a queued write batch files. null: nothing to do.
export const tickOf = (
  r: Pick<ItemRow, keyof Standing | 'hold' | 'workspace' | 'asking' | 'dispute' | 'wait_until' | 'file'> & {
    session: SessionId | null
  },
  owed: () => boolean,
  now: number,
): 'step' | 'start' | 'judge' | 'role' | 'resume' | 'file' | null => {
  const at = placeOf(r)
  const before = isOwn(at) && baseOf(at) === 'build'
  if (isJudging(at) || (before && r.workspace)) return 'step'
  if (before || (at === 'build' && !r.session)) return 'start'
  if (at === 'queued') return r.file ? 'file' : null
  if (at !== 'build') return null
  if (r.asking || r.dispute) return 'role'
  if (r.wait_until) return r.wait_until <= now ? 'resume' : null
  return owed() ? 'judge' : null
}

// The step of a project's agent on its chat (factory-stage-run.ts): a turn under way or a limit, wait (its end comes
// back); its outcome in, answered; an outage's wait, wait; else its chat (none or failed: a new one) and its brief.
export const askOf = (
  x: {
    chat: { settled: boolean; error: boolean; limited: boolean } | null
    answered: boolean
    waitUntil: number | null
  },
  now: number,
): 'wait' | 'answered' | 'chat' | 'ask' =>
  x.chat && (!x.chat.settled || x.chat.limited)
    ? 'wait'
    : x.answered
      ? 'answered'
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

// What makes a claim the human's (factory-stage-review.ts openRound, unreviewed); null: it goes on. Unreviewed (direct), a
// protected path or done already: no PR of no commits. A dirty code tree: HEAD names the content that is judged, which a
// count of dirty paths never would. A document is its own content: its tree may be anything.
export const claimOf = (x: {
  direct: boolean
  hit: FactoryWhy | null
  already: { ref: string } | null
  dirty: number
  doc: boolean
}): FactoryWhy | null =>
  x.direct && x.hit
    ? x.hit
    : x.direct && x.already
      ? because('already', { ref: x.already.ref })
      : x.dirty && !x.doc
        ? because('dirty', { n: x.dirty })
        : null

// A reviewing item's step on its seat (factory-stage-review.ts reviewStep): no review entry on, the human's; the seat's chat settled with no verdict on an out provider
// (out) with another entry, replaced; none or failed (no outage wait), a new one; a turn under way, or no verdict yet
// over a limit or an outage's wait, wait; else ask it (brief, remind) and act on its verdict.
export const reviewOf = (
  x: {
    pool: boolean
    out: boolean
    chat: { settled: boolean; error: boolean; limited: boolean } | null
    verdict: boolean
    waitUntil: number | null
  },
  now: number,
): 'poolOff' | 'replace' | 'chat' | 'wait' | 'ask' =>
  !x.pool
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
// these, the line's pick (factory-stage-build.ts builderOf). A review seat takes the other family
// of wrote, the diverge's chain ends with it.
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

// The minutes of a role or an agent at a project's step that sets none.
export const STEP_MIN = 60

// What a project's command wrote to $DUCKDOCK_OUT (factory-stage-run.ts): lines of outcome=<one of words> and
// fact.<name>=<value>, each at most once, an empty one skipped. Untrusted: anything else is an error, never a guess.
export const OUT_MAX = 4096
export const outOf = (
  text: string,
  words: readonly string[],
): { outcome?: string; facts: Record<string, string> } | { error: string } => {
  if (Buffer.byteLength(text) > OUT_MAX) return { error: `over ${OUT_MAX} bytes` }
  const facts: Record<string, string> = {}
  let outcome: string | undefined
  for (const [n, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    const [, name, value = ''] = /^(outcome|fact\.[A-Za-z][\w-]{0,39})=([^\p{Cc}]{1,200})$/u.exec(line) ?? []
    if (!name) return { error: `line ${n + 1} is not outcome=<word> or fact.<name>=<value>` }
    if (name === 'outcome') {
      if (outcome !== undefined) return { error: 'outcome is there twice' }
      if (!words.includes(value)) return { error: `outcome must be one of ${words.join(', ')}` }
      outcome = value
      continue
    }
    const fact = name.slice(5)
    if (Object.hasOwn(facts, fact)) return { error: `${name} is there twice` }
    facts[fact] = value
  }
  return { ...(outcome !== undefined && { outcome }), facts }
}
