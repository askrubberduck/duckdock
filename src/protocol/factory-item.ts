// A factory item as hostd puts it on the wire, its counts, metrics, reviews and logs. Free of zod and node imports: the app bundles it.
import type { ProjectId, SessionId, WorkspaceId } from '../params-schema.ts'
import type { AgentConfig, FactoryAcceptor } from '../settings-schema.ts'
import { wilson } from '../stats.ts'
import type { AgentKind } from './base.ts'
import type { ViewState } from './board.ts'
import type { DecideQuestion, FactoryAdmission, FactoryDecision } from './factory-decisions.ts'
import { type FactoryKind, type FactoryWrite, type LineProject, PLANNER_ROLE } from './factory-line.ts'
import type { FactoryClassBy } from './factory-models.ts'
import { type LineStep, type OwnStep, type Place, placeOf, type Standing } from './factory-steps.ts'
import type { Wait } from './factory-waits.ts'
import type { FactoryLogCode, FactoryWhy } from './factory-why.ts'

// A chat of an item's run, one a role and seat. role: a project's step's word is its agent's. seat: a reviewer's place in its round, from 0; every other role's is 0.
// session: absent, its chat is gone and only who it was is known. fallback: a reviewer's, the pool entry its seat takes
// first, out when the chat was made, so it went to agent (absent: none was out).
export interface ItemChat {
  role: 'builder' | 'reviewer' | 'planner' | `role:${string}` | OwnStep
  seat: number
  session?: SessionId
  agent: AgentKind
  fallback?: AgentKind
}
// Where it stands: phase, step, end (Standing; placeOf in one word). steps: its own line, every client's pips.
export interface FactoryItem extends Standing {
  project: ProjectId
  key: string // the ticket's; it names the workspace and branch
  steps: LineStep[]
  kind: FactoryKind
  doc?: true // its kind is done by a document, fixed as it was put on the line; absent: by commits
  result: string | null // a document kind's: the document handed in and not failed or rejected (null once it is) (markdown; the agent's, untrusted: render, never run)
  prompt: string // the ticket's text (draftOf) as the run's first start read it and sent it; before that, as enqueue read it
  url: string | null // its ticket's, in the tracker; null: an FP-<n> proposal's own key
  writes: FactoryWrite[] | null // a line chat's batch of tracker writes: its checked rows written on go, never run; no kind, blockers or research at the gate
  attempts: number // defects, failed reviews and rejects sent back to the chat
  turns: number
  stall: number // its turns in a row that changed no file (FACTORY_LOOP.stallTurns stops it), 0 again on a file change or a resume
  costUsd: number
  workspace: WorkspaceId | null
  chats: ItemChat[] // this run's, each once a chat or an agent is known: builderOf, reviewerOf
  pick?: AgentKind // the builder set before the run: the human's at enqueue, or a won race's rival (agentOf); absent: none
  verdict?: FactoryVerdict // this run's latest
  // The round under way, at its review: its number, the seats passed (one reviewer at a time, the next once one
  // passes) and how many it has. Absent: none open.
  review?: { round: number; seat: number; seats: number }
  why: FactoryWhy | null // why it is where it is: a limit, a defect, the PR's URL, the landed SHA
  pr?: { url: string; n?: number } // its PR, while its why is the PR; n: its number, absent when its URL has none
  waits: Wait[] // what it waits for and who holds it, the first the most important; none: it moves by itself
  // [factory.merge], [factory.release] (DD-38), absent when unset: sha, the commit its merge is on (its HEAD); signed, the
  // one the human accepted (the acts sign and toPr);
  // unsettled: its key's newest escaped run blocks a release (R2) till settled (the act settle).
  sha?: string | null
  signed?: string | null
  release?: string | null // the version tag its landed commit first shipped in
  unsettled?: boolean
  heldUntil: number | null // merged: its window's end
  run: number // 1, then one more each time the key is enqueued again
  // source: who put it in: the human (enqueue), a line agent (propose), a user's chat (factory.submit) or the tracker
  // (tracker:<status>, [factory.intake]); all but the human's untrusted text, read, never run, till go. spawnedFrom: the proposing item's key, or "chat <its title>". acceptor: who accepts its result (code: the human, the PR's merge), fixed
  // once delivered, else as the settings say now. acceptedBy: who did ("human", "role:<name>").
  // maxUsd, maxTurns: its own limits under its class's (a rule's), null: its class's.
  // class: its class (FACTORY_CLASSES), set once: by decide at the gate, else the default (kind: a kind's, before 0.11.0),
  // and raised to FACTORY_PROTECTED_CLASS when its branch touches a protected path; classBy says which. The human's (the acts go and class)
  // is never changed by the line. null: not set yet. maxUsd, maxTurns and reviewers: its class's limits as in effect.
  source: 'human' | 'agent' | 'chat' | `tracker:${string}`
  spawnedFrom: string | null
  parent: string | null // its ticket's parent in the tracker (a subtask's, an epic child's), as read with the ticket
  parentTitle: string | null // that parent's title as the tracker gave it (untrusted text), null: none read
  // blockedBy: keys it waits for, its ticket's blocked-by links as last read (each check reads them again; an FP-<n>'s,
  // the gate's), each cleared by fact: a code item's landed SHA in origin/<the base it starts from>, a
  // document's accepted, a key off the line its ticket done in the repo's mapped tracker; an escaped, closed or dropped
  // one never clears (the item is held). Queued and not all cleared yet, it waits (blockers): it neither
  // starts nor holds a wip place (checked with the PR poll).
  blockedBy: string[]
  acceptor: FactoryAcceptor
  acceptedBy: string | null
  amended?: { id: string; from: string; to: string }[] // the ticket's criteria that the human changed for the run
  maxUsd: number | null
  maxTurns: number | null
  class: string | null
  classBy: FactoryClassBy | null
  rank: number // its place among its project's queued items: lower starts first, then createdAt (the act rank)
  limits: { maxUsd: number; maxTurns: number; reviewers: number }
  views?: ViewState[] // its views' last builds, this run's; absent: none ran
  createdAt: number
  updatedAt: number
}
// Its run's builder; the reviewer of its seat under way, else of the last seat that had one.
export const builderOf = (i: Pick<FactoryItem, 'chats'>) => i.chats.find((c) => c.role === 'builder')
export const reviewerOf = (i: Pick<FactoryItem, 'chats' | 'review'>) =>
  i.chats.findLast((c) => c.role === 'reviewer' && (!i.review || c.seat === i.review.seat))
// The chat of the step it stands at: a project's step's has the step's id as its role, and keeps it while parked.
export const stepChatOf = (
  i: Pick<FactoryItem, 'chats' | 'review' | keyof Standing> & { hold?: unknown; waits?: unknown },
) => {
  const at = placeOf(i)
  return at === 'build'
    ? builderOf(i)
    : at === 'review'
      ? reviewerOf(i)
      : i.chats.find((c) => c.role === (at === 'plan' ? PLANNER_ROLE : i.step))
}
// The agent it is shown with: its run's builder, else the human's pick.
export const agentOf = (i: Pick<FactoryItem, 'chats' | 'pick'>): AgentKind | null =>
  builderOf(i)?.agent ?? i.pick ?? null
// What the Factory's counts read while it is closed (factory.counts): factory.list's items, decisions, lessons and
// projects cut to the fields that lane.ts factoryCounts, serve's needsOf and views.ts feed read. A factory.list result
// is one too.
export type CountedItem = Pick<
  FactoryItem,
  'project' | 'key' | 'run' | keyof Standing | 'waits' | 'chats' | 'review' | 'workspace' | 'views'
>
export type CountedProject = Pick<LineProject, 'signoff' | 'settingsError'> & {
  admission?: Pick<FactoryAdmission, 'lost'>
}
export interface FactoryCounted {
  items: CountedItem[]
  decisions: FactoryDecision[]
  lessons: Pick<FactoryLesson, 'id'>[]
  projects: Record<ProjectId, CountedProject>
}
// A list cut to FactoryCounted: hostd's factory.counts, the mock's.
export const counted = (r: {
  items: FactoryItem[]
  decisions: FactoryDecision[]
  lessons: Pick<FactoryLesson, 'id'>[]
  projects: Record<ProjectId, CountedProject>
}): FactoryCounted => ({
  items: r.items.map((i) => ({
    project: i.project,
    key: i.key,
    run: i.run,
    phase: i.phase,
    step: i.step,
    end: i.end,
    waits: i.waits,
    chats: i.chats,
    ...(i.review && { review: i.review }),
    workspace: i.workspace,
    ...(i.views && { views: i.views }),
  })),
  decisions: r.decisions,
  lessons: r.lessons.map((l) => ({ id: l.id })),
  projects: Object.fromEntries(
    Object.entries(r.projects).map(([id, { admission, signoff, settingsError }]) => [
      id,
      {
        ...(admission && { admission: { lost: admission.lost } }),
        ...(signoff && { signoff }),
        ...(settingsError !== undefined && { settingsError }),
      },
    ]),
  ),
})
// A project's outcomes over the last days (factory.metrics), by run (each enqueue of a key is one). closed: runs that
// reached their end then; held: kept of kept + escaped, its Wilson 95% interval (null with none); fpy: of the runs
// merged then, those kept with no defect sent back, no wait for the human and one review round; limited: of
// the runs that moved then, those parked on a limit; humanMin: minutes within the period that runs waited in
// a hold or on their builder's questions, pending ones up to now; inWindow: at their window now. All of these count
// the runs of kinds done by commits alone; kinds (absent: none): each document kind with runs that moved then, accepted (runs accepted then), rejected (the
// acceptor's rejects then), escaped (accepted runs escaped then) and the ended runs' dollars over accepted.
// daily: a day each of the period, oldest first, the last up to now (the sparks): kept, the runs that ended then and
// their dollars, fpy of the runs merged then, humanMin within it.
// released: the runs released in a tag then; reinspects: the inspections then past each run's first; rounds: the runs
// that went to pr then (prs) and their inspections (n). decisions: the journal's then, a decision each: the matters
// decide settled, the product's in effect, the human's (you); decide's answers not admitted on a matter the line
// decided (shadow; advice on the human's own go is none), and decide's dollars, its evals' too (usd).
// decide: the decide model and each question's latest eval of it (k agreed of n), admitted or not (absent: no model).
interface FactoryDay {
  kept: number
  usd: number
  fpy: { k: number; n: number }
  humanMin: number
}
// Minutes: the middle value of n, and the one that nine of ten do not pass.
export interface FactorySpread {
  n: number
  median: number
  p90: number
}
export interface FactoryMetrics {
  project: ProjectId
  days: number
  closed: { kept: number; escaped: number; closed: number; dropped: number }
  held: { k: number; n: number; lo: number; hi: number } | null
  usdPerKept: number | null // the closed runs' dollars (all of each run's, resolves included) over kept
  fpy: { k: number; n: number }
  defects: { k: number; n: number } // of the runs merged then, those that a later commit repaired
  lead: FactorySpread | null // from the go to the merge, of the runs merged then
  stays: ({ place: Place } & FactorySpread)[] // of the stays that ended then, a place each, but the window
  limited: { k: number; n: number }
  humanMin: number
  inWindow: number
  daily: FactoryDay[]
  kinds?: { kind: FactoryKind; accepted: number; rejected: number; escaped: number; usdPerAccepted: number | null }[]
  watchUsd?: number // the watch's dollars on decisions made then (absent: none)
  released: number
  reinspects: number
  rounds: { prs: number; n: number }
  decisions: { decide: number; product: number; you: number; shadow: number; usd: number }
  decide?: { model: string; questions: { q: DecideQuestion; k: number; n: number; admitted: boolean }[] }
}
// The model router (factory.route): by kind, each (agent, model) its finished runs had as builder in the last days: ok
// (kept, a document kind's accepted) of n (ended), the Wilson 95% interval, the ended runs' dollars over ok. best: the
// highest lower bound of those with n >= minN, the cheaper on a tie; none such: null. model null: the agent's default.
// usd: the ended runs' dollars.
export interface FactoryRouteModel {
  agent: AgentKind
  model: string | null
  k: number
  n: number
  lo: number
  hi: number
  usd: number
  usdPerOk: number | null
}
// A kind's builder models ranked as the router does (FactoryRoute): hostd's per project, a client's pooled over them.
export const rankRoute = (ms: Pick<FactoryRouteModel, 'agent' | 'model' | 'k' | 'n' | 'usd'>[], minN: number) => {
  const cost = (m: { usdPerOk: number | null }) => m.usdPerOk ?? Number.MAX_VALUE
  const models: FactoryRouteModel[] = ms
    .map((m) => {
      const [lo, hi] = wilson(m.k, m.n)
      return { ...m, lo, hi, usdPerOk: m.k ? m.usd / m.k : null }
    })
    .sort((a, b) => b.lo - a.lo || cost(a) - cost(b))
  return { models, best: models.find((m) => m.n >= minN && m.k > 0) ?? null } // none ok: no best
}
export interface FactoryRoute {
  project: ProjectId
  days: number
  minN: number
  kinds: { kind: FactoryKind; models: FactoryRouteModel[]; best: FactoryRouteModel | null }[]
  reviewers: FactoryReviewer[]
}
// A review model's verdicts of the router's days, the busiest first: judged, how many of them passed the work, and how
// many of these let through a defect that the human confirmed later (the pass of a run's last round).
export interface FactoryReviewer {
  agent: AgentKind
  model: string | null
  judged: number
  passed: number
  missed: number
}
// A lesson of a project's line (factory.lessons): worded by a decision model (the watch's, else the product's) from
// hostd's facts of a review's fail or an escape; numbered, deduped, counted and retired by hostd alone; active only
// once the human approves it (factory.lesson). id: never given again (L<id> in a builder's prompt). text: up to
// MAX_LESSON characters, a model's from agents' evidence (the human may edit it): untrusted. helped, harmed: the kept or
// accepted, the escaped runs whose builder named it ("lessons: L3, L7" in a commit, or a document's last message). A
// retired one left the prompt: harmed > helped with harmed >= 2, the human's reject or retire. source: the run it came from.
export interface FactoryLesson {
  id: number
  project: ProjectId
  text: string
  state: 'proposed' | 'active' | 'retired'
  helped: number
  harmed: number
  source: { key: string; run: number }
  ts: number
  updatedAt: number
}
export const MAX_LESSON = 500,
  MAX_LESSONS = 15 // a lesson's characters; active ones in a builder's prompt, the newest
export const OPEN_LESSON: readonly FactoryLesson['state'][] = ['proposed', 'active'] // not retired: deduped against
// A review round on the run's PR (factory.reviews): a GitHub review, oldest first, numbered from 1. reviewer: its
// author's login; sha: the commit it reviewed; changed: the paths changed since the previous round's sha (null: the
// first round, or git could not say). findings: its threads, each at path:line with its first comment (a reviewer's
// text, untrusted) and status: fixed (the code it points at changed since: outdated), declined (resolved as it
// stands), open. url: the review on GitHub, where the reviewer's conversation is.
interface ReviewFinding {
  path: string
  line: number | null
  text: string
  status: 'open' | 'fixed' | 'declined'
  url: string | null
}
export interface FactoryReview {
  round: number
  reviewer: string
  sha: string | null
  verdict: 'approve' | 'changes' | 'comment'
  ts: number
  changed: string[] | null
  findings: ReviewFinding[]
  url: string | null
}
// A readiness fact (factory.ready), the entry criterion hostd checks for every source: tracker (E1: the ticket read
// from the mapped tracker; detail: the tracker's name, else why not), factory (E8: a trusted [factory] in a git repo;
// detail: "", else why not), open (E2: todo or started; detail: its state), criteria (E3: a list under the description's
// "Acceptance criteria" heading; detail: how many), kind (E4: its "Kind: <name>" line names a kind of the project;
// detail: the name, "" none), blockers (E5: each blocked-by link's ticket done or canceled; detail: the open ones, "KEY
// state" comma-separated; not ready only by these, it is taken in and waits queued, checked again before it starts),
// line (E6: no item of its key on the line; detail: its state on the line, or "report"), epic (E7: no tickets under it;
// detail: how many). An unread ticket's row has the first two alone. detail is data: the client words it.
export interface FactoryFact {
  id: 'tracker' | 'factory' | 'open' | 'criteria' | 'kind' | 'blockers' | 'line' | 'epic'
  ok: boolean
  detail: string
}
// The gate's judgments on a ticket (factory.ready), each a decision model's (DD-39's decide()) where admitted, else the
// product's, then the human's; the human's own "to the line" is the human's go. answer, reason: a model's advice, null
// none asked; shadow: not admitted, advice only.
export const FACTORY_JUDGMENTS = ['one_task', 'clear', 'fits', 'injected', 'duplicate'] as const
export interface FactoryJudgment {
  id: (typeof FACTORY_JUDGMENTS)[number]
  answer: string | null
  reason: string | null
  shadow: boolean
}
// brief: the ticket's part of the prompt the builder gets (tickets.ts draftOf; tracker text, untrusted; read again at
// the run's first start). blocks: the factory's own parts of it, in the prompt's order, the brief between instruction
// (with why) and similar: lessons (the project's active ones), instruction (the line's), kind (the kind's own
// instruction, the owner's), why (the epic it serves and the project's goal), similar (past tasks like it); an empty
// one left out. ready: every fact ok but blockers.
export const READY_BLOCKS = ['lessons', 'instruction', 'kind', 'why', 'similar'] as const
export interface FactoryReadyRow {
  key: string
  title: string
  url: string
  kind: FactoryKind | null
  brief: string
  blocks: { id: (typeof READY_BLOCKS)[number]; text: string }[]
  facts: FactoryFact[]
  ready: boolean
}
// line: the factory's settings, not the ticket's: the builder a new chat of the first row's kind gets (route: the
// router's best, picked), the reviewers' pool in the order seats take it (reviewerOrder; []: every entry off), limits, wip and the items queued now, gate: the product role that decides
// first at the gate (null: the human), halted, protected (the globs whose paths a change touches need the human's
// accept). judgments: the gate's on the first row.
export interface FactoryReady {
  key: string
  title: string
  epic: boolean
  rows: FactoryReadyRow[]
  judgments: FactoryJudgment[]
  line: {
    agent: AgentKind
    model: string | null
    route: boolean
    reviewers: AgentConfig[]
    maxTurns: number
    maxUsd: number
    wip: number
    queued: number
    gate: string | null
    halted: boolean
    protected: string[]
  }
}
export interface FactoryLog {
  project: ProjectId
  key: string
  run: number
  ts: number
  from: Place | null
  to: Place
  reason: string | null
  code?: FactoryLogCode | null // what the reason is; none: a plain note
  // who decided the move: "the human", "rule <n>" (an autopass or write rule; "rule merge": [factory.merge];
  // "rule release": [factory.release]), "decide:<spec>", "opinion:<spec>", "product:<name>", "role:<name>"; null: the line's own.
  // p: the decide model's confidence (the lowest of the answers it applied), else null.
  by: string | null
  p: number | null
}
// One criterion's answer; text: the criterion, as hostd put it to the reviewer.
export interface FactoryCriterion {
  id: string
  text: string
  pass: boolean
  evidence: string
}
// A review's answer for one round (each opening of it is one); sha: the HEAD it reviewed.
export interface FactoryVerdict {
  run: number
  round: number
  sha: string | null
  pass: boolean
  criteria: FactoryCriterion[]
  notes: string
  ts: number
}
