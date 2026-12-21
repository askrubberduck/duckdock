// A project's factory line: its config, defaults and limits, the queue order, tracker writes, kinds, events and providers out. Free of zod and node imports: the app bundles it.
import type { ProjectId, TrackerArgs } from '../params-schema.ts'
import type { FactoryHook, FactoryRule, FactorySettings } from '../settings-schema.ts'
import type { AgentKind } from './base.ts'
import type { FactoryAdmission } from './factory-decisions.ts'
import type { FactoryClassBy } from './factory-models.ts'
import {
  hasPr,
  placeOf,
  type pathMarks,
  type EndId,
  type Place,
  type Standing,
  type StepId,
  type StepRow,
  type Walk,
} from './factory-steps.ts'
import { type Wait, waitOf } from './factory-waits.ts'
import type { Holds, When } from './factory-when.ts'
import type { FactoryWhy } from './factory-why.ts'
import type { SettingsLayer } from './settings.ts'

export const ROLE_DENIED_TOOLS = ['Bash', 'Edit', 'Write', 'NotebookEdit'] // claude's write tools, never a role's: plan mode only asks before them
// A deep item's planner chat's mark (its opts.role): read-only as a role's, never one of [roles]. It hands in its plan
// with factory_plan, never claude's ExitPlanMode (an approval no one on the line answers).
export const PLANNER_ROLE = 'planner',
  PLANNER_DENIED_TOOLS = [...ROLE_DENIED_TOOLS, 'ExitPlanMode']
export const MAX_ROLE_BRIEF = 4000,
  MAX_ASK = 4000,
  MAX_ASKS = 3,
  MAX_ASK_OPTIONS = 6 // a brief's and a question's characters; questions an attempt
export const FACTORY_KIND = /^[a-z][a-z0-9-]{1,30}$/
export const MAX_KIND_INSTRUCTION = 2000,
  MAX_KIND_CRITERIA = 10,
  MAX_KIND_CRITERION = 500
export const FACTORY_DEFAULTS = {
  wip: 1,
  maxTurns: 30,
  maxUsd: 10,
  heldDays: 7,
  weekUsd: 20 as number | false,
}
// The merge queue's head yields to the next PR past these (factory-policy.ts headHeldOf): others' checks or GitHub's
// review pending, GitHub's merge blocked (not a conflict), the PR's update, gh failures in a row. same: a wait seen
// again within it continues its step.
export const FACTORY_HEAD = {
  pendingMs: 30 * 60_000,
  blockedMs: 10 * 60_000,
  updatingMs: 15 * 60_000,
  ghFails: 3,
  sameMs: 10 * 60_000,
}
export const FACTORY_PROTECTED = ['.github/**', '.duckdock/**'] // FactorySettings.protected when unset
// An item's loop: retries, defects (no commits, uncommitted work, no result document), failed checks, reviews or
// acceptances sent back to its builder before the human; stallTurns, a code item's turns in a row that change no file
// before the human; rounds, a run's failed review rounds before the human, over every
// builder that it had since the human queued it.
// ponytail: FACTORY_LOOP, FACTORY_CLASSES and FACTORY_WATCH are mutable for hostd's tests (hostd-harness.ts tune), process-
// wide: two hostds of one test share them. Pass them in Deps if a test needs per-server values.
export const FACTORY_LOOP = { retries: 2, stallTurns: 3, rounds: 6 }
// A project's queue (tick's starts, the act rank, its position): its queued items not blocked, by rank, then as put
// on (at: an item's put-on time, a row's created_at or a FactoryItem's createdAt).
const rankThen =
  <T extends { rank: number }>(at: (x: T) => number) =>
  (a: T, b: T) =>
    a.rank - b.rank || at(a) - at(b)
// An item in its project's queue: queued and not blocked. Only such an item moves in it (the act rank).
// hostd's row says blocked, an item on the wire its wait.
type Ranked = Standing & { hold?: unknown } & ({ blocked: unknown } | { waits: readonly Wait[] })
export const rankable = (x: Ranked) => placeOf(x) === 'queued' && !('blocked' in x ? x.blocked : waitOf(x, 'blockers'))
export const queueOf = <T extends Ranked & { rank: number }>(items: readonly T[], at: (x: T) => number) =>
  items.filter(rankable).sort(rankThen(at))
// The merge queue ([factory.merge]: hostd merges a project's PRs one at a time, its head first): each project's
// keys with an open PR, by rank, then as put on (at, as queueOf's).
export const mergeQueueOf = <T extends { project: ProjectId; key: string; rank: number } & Standing>(
  items: readonly T[],
  at: (x: T) => number,
) => {
  const q: Partial<Record<ProjectId, string[]>> = {}
  for (const x of items.filter((x) => hasPr(placeOf(x))).sort(rankThen(at))) (q[x.project] ??= []).push(x.key)
  return q
}
// The act rank's new ranks: queue, a project's (queueOf); key goes before the one keyed before (null: last). Between
// two ranks: the middle; two of one rank: those of it from there on go halfway to the next rank, key halfway to them.
// Ranks too close to split (a float's end): the whole queue renumbered 1..n. null: before is not in the queue.
// factory.enqueue before: a ticket that did not take the place asked, and why: the key it was to go before left the
// queue meanwhile (it went last), or it waits at the gate or on its blockers (no place in the queue kept). The clients
// word it.
export type PlaceNote = { key: string; why: 'gone' | 'gate' | 'blocked'; before?: string }
export const rerank = (queue: readonly { key: string; rank: number }[], key: string, before: string | null) => {
  if (before === key) return []
  const q = queue.filter((x) => x.key !== key),
    i = before === null ? q.length : q.findIndex((x) => x.key === before)
  if (i < 0) return null
  const lo = q[i - 1]?.rank,
    hi = q[i]?.rank
  if (lo === undefined && hi === undefined) return []
  const up =
    lo === undefined || hi === undefined || lo < hi
      ? hi
      : (hi + (q.slice(i).find((x) => x.rank > hi)?.rank ?? hi + 2)) / 2
  const out = [
    { key, rank: lo === undefined ? hi! - 1 : up === undefined ? lo + 1 : (lo + up) / 2 },
    ...(up === hi ? [] : q.slice(i).flatMap((x) => (x.rank === hi ? [{ key: x.key, rank: up! }] : []))),
  ]
  // In order after it: each rank over the one before, or equal to it where both were equal and neither is key.
  const to = new Map(out.map((x) => [x.key, x.rank])),
    line = [...q.slice(0, i), { key, rank: NaN }, ...q.slice(i)],
    rs = line.map((x) => to.get(x.key) ?? x.rank)
  const fine = rs.every(
    (r, j) =>
      j === 0
      || r > rs[j - 1]!
      || (r === rs[j - 1] && line[j]!.key !== key && line[j - 1]!.key !== key && line[j]!.rank === line[j - 1]!.rank),
  )
  return fine ? out : line.map((x, j) => ({ key: x.key, rank: j + 1 }))
}
// A line chat's tracker write (tracker.call from the chat of an item started and not merged): applied at once when a [[factory.writes]] rule (FactoryWriteRule) covers it, else a row of its item's
// open write batch, one FP-<n> in proposed (a new one when none waits). args: as tracker.call passed them (key resolved,
// no origin). was: its ticket as read at the proposal (a keyed op's): at its updatedAt, title and body (an edit's
// diff), moved on past each of the line's own writes to it (its status comment, this batch's rows); a row whose ticket's
// updatedAt differs at the go, or as the go reaches it, is changed and can't be applied. parts: an edit's changed parts.
// why: what put it at the gate. done: applied, what it did ("edited DD-74").
export const FACTORY_WRITE_OPS = ['edit', 'comment', 'link', 'move', 'create'] as const
export type FactoryWriteOp = (typeof FACTORY_WRITE_OPS)[number]
export const FACTORY_WRITE_PARTS = ['kind', 'criteria', 'title', 'body'] as const
export type FactoryWritePart = (typeof FACTORY_WRITE_PARTS)[number]
// Where a proposal comes from, as a rule with go ([[factory.rules]]) names it.
export const FACTORY_GO_FROM = ['agent', 'chat', 'tracker'] as const
export interface FactoryWrite {
  op: FactoryWriteOp
  args: TrackerArgs
  was?: { at: string; title: string; body: string }
  parts?: FactoryWritePart[]
  why: string
  changed?: true
  done?: string
}
// What the work makes: code (commits, a PR) or a markdown document (factory.result); a kind of [factory.kinds] says
// which by its done. A ticket's is its description's "Kind: <name>" line (read with its text); an FP-<n>
// proposal's is suggested by it and set by the human at the gate. A kind neither built in nor configured is refused.
export type FactoryKind = string
export const FACTORY_KINDS = ['code', 'research', 'analytics', 'experiment', 'plan'] as const // built in: code by commits, the rest documents
export const MAX_FACTORY_RESULT = 100_000 // a document's characters
export const MAX_SUBTASKS = 6 // a plan's subtasks (factory.plan)
// A provider (agent + account, key "agent:account") out for the whole host after an outage: its items wait till a
// probe or the human (factory.providerResume) brings it back. until: the next probe (a backoff, or
// the full usage window's reset); account: the account's id; waits: its outages and failed probes in a row.
export interface ProviderOut {
  key: string
  agent: AgentKind
  account: string
  label?: string // the account's email, else its plan or key provider
  until: number
  reason: string
  waits: number
}
// A project's or a provider's journal event, no item's (FactoryLog has those): the line halted (halt) and run again
// (resume), by "the human"; a new release candidate (candidate, text: its short sha), the candidate's wait changed
// (wait, text: the R1–R5 wait), the human's sign-off (signed, text: the sha; signed-other: a sha not the candidate's,
// which signs nothing); a provider's first probe of an outage found it still out (probe, text: its key) and it came
// back (back, text: its key; by: "the human", null: a probe). A provider is the host's: its events go under the project
// that first saw the outage (Out.project), and a host's clients show them all.
const FACTORY_EVENTS = ['halt', 'resume', 'candidate', 'wait', 'signed', 'signed-other', 'probe', 'back'] as const
export interface FactoryEvent {
  project: ProjectId
  ts: number
  what: (typeof FACTORY_EVENTS)[number]
  text: string | null
  by: string | null
}
// A project's line halted (factory.halt on): when, and by whom (as FactoryLog.by: "the human").
export type FactoryHalt = { at: number; by: string }
// A project's [factory.release] line (cut): next, the tag its candidate gets (the last version tag's last number +1;
// null: no tag, or a tail not a number); sha: the candidate while line runs join it, else null; tags: the last 3 version
// tags merged into origin's head, newest first, their commit, n the line's tickets released in it.
export type FactoryReleases = {
  next: string | null
  sha: string | null
  tags: { tag: string; sha: string; n: number }[]
}
// The item a host's tick starts once a place frees: its project and key; full: queued ones, none can start now
// (halted, waiting, blocked, the provider out); empty: none queued.
export type FactoryNext = { project: ProjectId; key: string } | 'full' | 'empty'
// A project's line facts (factory.list projects, each of the host's projects). config: its settings with the defaults,
// absent: not set up. settingsError: why its settings do not read (a broken trusted file). paused: its autopass
// (factory.resume). held: its wip places held now. week: the spent of its runs let go without the human in the last 7
// days (a rule, the product, decide: the week cap's). mergeQueue: with a [factory.merge] rule, its pr keys in
// merge order (mergeQueueOf). admission: with a watch model. signoff: the release candidate's sha waiting for the
// human's factory.release_signoff (R5). releases: with a [factory.release] rule.
export interface LineProject {
  config?: FactorySettings
  settingsError?: string
  halted?: FactoryHalt
  paused?: true
  held: number
  week: number
  mergeQueue: string[]
  admission?: FactoryAdmission
  signoff?: string
  releases?: FactoryReleases
}

// A project's line as its settings make it (factory.line). on: the factory is set up here. file: its settings file sets
// nothing of the line until the human trusts it as it stands. errors: what is wrong with the settings, and with that
// file as if it were trusted; steps: none while the settings in force make no line. from: the last layer that sets any
// of it, built-in none. needs, when: the conditions of duckdock and of the project, all of them hold. to: where the
// outcome leads, spends: back, with an attempt spent; a step that an item does not walk is passed over to the next one it
// walks. ways: without a key, each ticket of the project that has not ended, also under an error: its own line.
export interface FactoryLineView {
  on: boolean
  file?: 'untrusted' | 'changed'
  errors: string[]
  warning?: string
  ignored?: true // the warning names a key of the line's own settings: nothing reads it
  steps: (Pick<StepRow, 'id' | 'type' | 'title' | 'off' | 'minutes'> & {
    from: SettingsLayer | 'built-in'
    needs?: StepRow['when']
    when?: When
    outcomes: { id: string; to: StepId | EndId | 'hold'; spends?: true }[]
  })[]
  rules: (FactoryRule & { from: SettingsLayer | 'built-in' })[]
  hooks: (FactoryHook & { from: SettingsLayer | 'built-in' })[]
  // With a key. at: where it is on the line, null not there. source: its own, or the one it would come by. class, limits:
  // as the rules set them, while it has not started; go, rank: what a rule gives it then (go: the rule's 1-based number).
  // waits: why that go does not let it go now. rules: what each one's when says of it. rules, steps: those that its run
  // started with, else these.
  item?: {
    key: string
    at: Place | null
    kind: string
    source: string
    class: string
    classBy: FactoryClassBy
    limits: { reviewers: number; maxUsd: number; maxTurns: number }
    rank?: 'first'
    go?: number
    waits?: FactoryWhy
    rules: (Holds & { rule: FactoryRule })[]
    steps: WayStep[]
  }
  ways?: { key: string; steps: WayStep[] }[]
}
// A step of a ticket's own line. when: the project's condition. mark, outcome: of one it walks (pathMarks); of one not
// known yet only a failed one.
export type WayStep = Walk
  & Pick<StepRow, 'id' | 'title'> & { when?: When } & Partial<ReturnType<typeof pathMarks>[number]>
