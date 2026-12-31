// A factory item as hostd puts it on the wire, its counts, metrics, reviews and logs. Free of zod and node imports: the app bundles it.
import { wilson } from '../../lib/stats.ts'
import type { ProjectId, SessionId, WorkspaceId } from '../../schema/params/params.ts'
import type { AgentConfig } from '../../schema/settings.ts'
import type { AgentKind } from '../base.ts'
import type { HelperId } from '../helper.ts'
import { type FactoryKind, type FactoryWrite, type LineProject } from './line.ts'
import type { FactoryClassBy } from './models.ts'
import { type LineStep, type Place, placeOf, type Standing } from './steps.ts'
import type { Wait } from './waits.ts'
import type { FactoryLogCode, FactoryWhy } from './why.ts'

// A chat of an item's run, one a role and seat. seat: a reviewer's place in its round, from 0; the builder's is 0.
// session: absent, its chat is gone and only who it was is known. fallback: a reviewer's, the pool entry its seat takes
// first, out when the chat was made, so it went to agent (absent: none was out).
export interface ItemChat {
  role: 'builder' | 'reviewer'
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
  pick?: AgentKind // the builder set before the run: the human's at enqueue (agentOf); absent: none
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
  // (tracker:<status>, [factory.intake]); all but the human's untrusted text, read, never run, till go. spawnedFrom: the proposing item's key, or "chat <its title>". acceptedBy: who
  // accepted its document ("human").
  // class: its class (FACTORY_CLASSES), set once: the default,
  // and raised to FACTORY_PROTECTED_CLASS when its branch touches a protected path; classBy says which. The human's (the acts go and class)
  // is never changed by the line. null: not set yet. limits: its class's.
  source: 'human' | 'agent' | 'chat' | 'bot' | `tracker:${string}`
  bot?: HelperId // the bot that put it on the line
  spawnedFrom: string | null
  parent: string | null // its ticket's parent in the tracker (a subtask's, an epic child's), as read with the ticket
  parentTitle: string | null // that parent's title as the tracker gave it (untrusted text), null: none read
  // blockedBy: keys it waits for, its ticket's blocked-by links as last read (each check reads them again; an FP-<n>'s,
  // the gate's), each cleared by fact: a code item's landed SHA in origin/<the base it starts from>, a
  // document's accepted, a key off the line its ticket done in the repo's mapped tracker; an escaped, closed or dropped
  // one never clears (the item is held). Queued and not all cleared yet, it waits (blockers): it neither
  // starts nor holds a wip place (checked with the PR poll).
  blockedBy: string[]
  acceptedBy: string | null
  amended?: { id: string; from: string; to: string }[] // the ticket's criteria that the human changed for the run
  class: string | null
  classBy: FactoryClassBy | null
  rank: number // its place among its project's queued items: lower starts first, then createdAt (the act rank)
  limits: { maxUsd: number; maxTurns: number; reviewers: number }
  createdAt: number
  updatedAt: number
}
// Its run's builder; the reviewer of its seat under way, else of the last seat that had one.
export const builderOf = (i: Pick<FactoryItem, 'chats'>) => i.chats.find((c) => c.role === 'builder')
export const reviewerOf = (i: Pick<FactoryItem, 'chats' | 'review'>) =>
  i.chats.findLast((c) => c.role === 'reviewer' && (!i.review || c.seat === i.review.seat))
// The chat of the step it stands at: none at a project's step.
export const stepChatOf = (
  i: Pick<FactoryItem, 'chats' | 'review' | keyof Standing> & { hold?: unknown; waits?: unknown },
) => {
  const at = placeOf(i)
  return at === 'build' ? builderOf(i) : at === 'review' ? reviewerOf(i) : undefined
}
// The agent it is shown with: its run's builder, else the human's pick.
export const agentOf = (i: Pick<FactoryItem, 'chats' | 'pick'>): AgentKind | null =>
  builderOf(i)?.agent ?? i.pick ?? null
// What the Factory's counts read while it is closed (factory.counts): factory.list's items, causes and
// projects cut to the fields that client/factory/lane.ts needsYou and serve's needsOf read. A factory.list result
// is one too.
type CountedItem = Pick<FactoryItem, 'project' | 'key' | 'run' | keyof Standing | 'waits' | 'chats' | 'review'>
export type CountedProject = Pick<LineProject, 'signoff' | 'settingsError' | 'foreman'>
export interface FactoryCounted {
  items: CountedItem[]
  causes: Pick<FactoryCause, 'id'>[]
  offers: Pick<FactoryOffer, 'id'>[]
  projects: Record<ProjectId, CountedProject>
}
// A list cut to FactoryCounted: hostd's factory.counts, the mock's.
export const counted = (r: {
  items: FactoryItem[]
  causes: Pick<FactoryCause, 'id'>[]
  offers: Pick<FactoryOffer, 'id'>[]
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
  })),
  causes: r.causes.map((c) => ({ id: c.id })),
  offers: r.offers.map(({ id }) => ({ id })),
  projects: Object.fromEntries(
    Object.entries(r.projects).map(([id, { signoff, settingsError, foreman }]) => [
      id,
      {
        ...(signoff && { signoff }),
        ...(settingsError !== undefined && { settingsError }),
        ...(foreman !== undefined && { foreman }),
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
// human's rejects then), escaped (accepted runs escaped then) and the ended runs' dollars over accepted.
// released: the runs released in a tag then; reinspects: the inspections then past each run's first; rounds: the runs
// that went to pr then (prs) and their inspections (n). you: the human's decisions in the journal then.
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
  usd: number // the closed runs' dollars (all of each run's, resolves included)
  usdPerKept: number | null // usd over kept
  fpy: { k: number; n: number }
  lead: FactorySpread | null // from the go to the merge, of the runs merged then
  stays: ({ place: Place } & FactorySpread)[] // of the stays that ended then, a place each, but the window
  limited: { k: number; n: number }
  humanMin: number
  inWindow: number
  kinds?: { kind: FactoryKind; accepted: number; rejected: number; escaped: number; usdPerAccepted: number | null }[]
  released: number
  reinspects: number
  rounds: { prs: number; n: number }
  you: number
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
}
// A cause that made the reviews of several tasks fail, with the change that the foreman's model proposes against it
// (factory.cause): form, a check that the project runs or a rule for its agents; task: the text of the task that a yes
// puts on the line. All words are a model's from agents' evidence: untrusted. was: the form of an earlier change that landed (landed: when)
// and did not stop it. fails: the tasks that count, one entry each, oldest first; quote: the reviewer's evidence. trail:
// the last tasks that a review judged, oldest first; after: those past the landed change. updatedAt: which text it is.
export type CauseMark = 'cause' | 'other' | 'pass' // failed for it, failed for another cause, passed
export interface FactoryCause {
  id: number
  project: ProjectId
  name: string
  question: string
  form: 'check' | 'rule'
  change: string
  task: string
  was: 'check' | 'rule' | null
  landed: number | null
  fails: { key: string; title: string; what: string; quote: string; ts: number }[]
  trail: { before: CauseMark[]; after: CauseMark[] | null }
  ts: number
  updatedAt: number
}
// A cause that two tasks or more failed for, in the project's list (factory.causes). state: asks, its proposal waits for
// the human; going, its change is on the line (item); landed, that change is in the project; declined, the human said
// no; open, nothing was made against it. form, landed: the last change that landed, and when: the
// trail starts anew from it. fails: every task that failed for it.
export interface FactoryCauseSeen extends Pick<FactoryCause, 'id' | 'project' | 'name' | 'landed' | 'fails' | 'trail'> {
  state: 'asks' | 'going' | 'landed' | 'declined' | 'open'
  form: FactoryCause['form'] | null
  item: string | null
}
// What the foreman proposes by itself (factory.offer): task, a new task for the line (its first line the title); rule, a
// sentence that joins the instructions of the project's agents (ProjectSettings.agentRules), for what the human keeps
// asking; first, a queued task (key) that others wait for goes to the head of its queue (waits: how many; place: its
// own, from 1). question, why, task, rule: a model's words, untrusted. quotes: what it rests on, hostd's own copy, the
// human's words or the line's (title: the task's), oldest first. updatedAt: which text it is.
export type FactoryOffer = {
  id: number
  project: ProjectId
  quotes: { from: 'human' | 'line'; title?: string; text: string; ts: number }[]
  usd: number
  ts: number
  updatedAt: number
} & (
  | { kind: 'task'; question: string; why: string; task: string }
  | { kind: 'rule'; question: string; rule: string }
  | { kind: 'first'; key: string; title: string; waits: number; place: number }
)
// What hostd does to a task on the human's word in the talk, or on their button there: put a queued one first, or the
// act of that name (ACTS) on its wait. Each has a way back, and none ends a task: a drop stays on the task's own card.
export const TALK_DOES = ['first', 'requeue', 'stop', 'defer'] as const
export type TalkDo = (typeof TALK_DOES)[number]
// One question of the human's to the foreman about every line of the host, and its answer (factory.chat). ask, say: the human's
// words and the model's, say untrusted, '' till ready. failed: no answer came. acts: steps that the human may press:
// open a task that waits for them, or a step of TALK_DOES on one (factory.chat_do). did: the task that hostd put first, on
// their order or button; done: false, it could not. order: a standing order that the foreman may keep, once they say so; no project: for every one.
export interface FactoryLineTalk {
  id: number
  ts: number
  ask: string
  say: string
  state: 'asked' | 'ready' | 'failed'
  acts: { do: 'open' | TalkDo; project: ProjectId; key: string; title: string; seen?: string }[] // seen: the task as the answer read it
  did: { project: ProjectId; key: string; title: string; done: boolean; do?: Exclude<TalkDo, 'first'> } | null
  order: { project?: ProjectId; text: string; until?: number; state: 'open' | 'kept' | 'left' } | null
}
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
// detail: the name, "" none: the foreman says it), blockers (E5: each blocked-by link's ticket done or canceled; detail: the open ones, "KEY
// state" comma-separated; not ready only by these, it is taken in and waits queued, checked again before it starts),
// line (E6: no item of its key on the line; detail: its state on the line), epic (E7: no tickets under it;
// detail: how many). writes: red, and the foreman writes them. An unread ticket's row has the first two alone. detail is data: the client words it.
export interface FactoryFact {
  id: 'tracker' | 'factory' | 'open' | 'criteria' | 'kind' | 'blockers' | 'line' | 'epic'
  ok: boolean
  detail: string
  writes?: true
}
// brief: the ticket's part of the prompt the builder gets (trackers/shared.ts draftOf; tracker text, untrusted; read again at
// the run's first start). blocks: the factory's own parts of it, in the prompt's order, the brief between instruction
// (with why) and similar: instruction (the line's), kind (the kind's own
// instruction, the owner's), why (the epic it serves and the project's goal), similar (past tasks like it); an empty
// one left out. ready: every fact ok but blockers.
export const READY_BLOCKS = ['instruction', 'kind', 'why', 'similar'] as const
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
// router's best, picked), the reviewers' pool in the order seats take it (reviewerOrder; []: every entry off), limits, wip and the items queued now, halted,
// protected (the globs whose paths a change touches need the human's accept).
export interface FactoryReady {
  key: string
  title: string
  epic: boolean
  rows: FactoryReadyRow[]
  line: {
    agent: AgentKind
    model: string | null
    route: boolean
    reviewers: AgentConfig[]
    maxTurns: number
    maxUsd: number
    wip: number
    queued: number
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
  // who decided the move: "the human", "rule <n>" (a write rule; "rule merge": [factory.merge];
  // "rule release": [factory.release]); null: the line's own.
  by: string | null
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
