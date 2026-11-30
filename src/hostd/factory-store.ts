import type { Database, SQLQueryBindings } from 'bun:sqlite'

// The factory line's tables (factory.ts): their schema, their rows, and the statements the line runs on them. Own data:
// rows are typed, never checked.
import {
  GATE,
  HELD,
  LIVE,
  LISTED_OUTCOMES,
  OFF_LINE,
  OPEN_LESSON,
  RUNNING,
  SYNCED,
  type AgentKind,
  type DecideQuestion,
  type FactoryAcceptor,
  type FactoryClassBy,
  type FactoryDecision,
  type FactoryEvent,
  type FactoryItem,
  type FactoryKind,
  type FactoryLesson,
  type FactoryState,
  type FactoryVerdict,
  type FactoryWhy,
  type FactoryWrite,
  type Params,
  type ProviderOut,
  type ViewState,
  type SessionId,
  type WorkspaceId,
  type ProjectId,
  whyText,
} from '../protocol.ts'
import { isDoc, notReady, unready } from './factory-policy.ts'
import { sqlIn, table } from './schema.ts'

// A constant list (states, outcomes) as SQL's IN list: never input.
// A journal row's matter: its item's run, subject, ask and criterion (journalSince's decision).
const MATTER = "key || ' ' || run || ' ' || subject || ' ' || at || ' ' || criterion"

export type Bind = SQLQueryBindings[]
// The factory tables' rows (createFactoryStore's columns), JSON columns as text: decoded where read.
export type ItemRow = {
  project: ProjectId
  key: string
  state: FactoryState
  prompt: string
  attempts: number
  turns: number
  cost_usd: number
  stall: number
  workspace: WorkspaceId | null
  session: SessionId | null
  reason: string | null
  why: string | null
  merge_why: string | null
  release_why: string | null
  run: number
  created_at: number
  updated_at: number
  sha: string | null
  reviewer: SessionId | null
  reviewer_agent: AgentKind | null
  reviewer_fallback: AgentKind | null
  round: number
  dirty: number | null
  base: string | null
  criteria: string | null
  review_sent: number
  review_turns: number
  seat: number
  comment: string | null
  watch: string | null
  ask: string | null
  wait_until: number | null
  waits: number
  held_until: number | null
  held_days: number | null
  spent: number
  pr_base: string | null
  merged_at: number | null
  source: FactoryItem['source']
  spawned_from: string | null
  acceptor: FactoryAcceptor
  max_usd: number | null
  max_turns: number | null
  file: number
  kind: FactoryKind
  doc: number | null
  blocked_by: string | null
  blocked: number
  asking: string | null
  answer: string | null
  roles: string | null
  role_sent: number
  role_turns: number
  asks: number
  asks_attempt: number
  dispute: string | null
  disputes: number
  dropped_criteria: string | null
  lowered: number
  accepted_by: string | null
  report: number
  lessons: string | null
  done: string
  builder_agent: AgentKind | null
  builder_model: string | null
  builder_asked: string | null
  pick_agent: AgentKind | null
  pick_model: string | null
  check_out: string | null
  release: string | null
  url: string | null
  acceptance: string | null
  ticket_at: string | null
  spec: string | null
  desc: string | null
  gate_by: string | null
  parent: string | null
  parent_title: string | null
  seen_at: string | null
  signed: string | null
  merge_wait: string | null
  release_wait: string | null
  writes: string | null
  rows: string | null
  views: string | null
  view_dir: string | null
  class: string | null
  class_by: FactoryClassBy | null
  rank: number
  already: string | null
}
export type RunRow = Pick<
  ItemRow,
  | 'project'
  | 'key'
  | 'run'
  | 'state'
  | 'spent'
  | 'reason'
  | 'workspace'
  | 'pr_base'
  | 'merged_at'
  | 'held_until'
  | 'session'
  | 'reviewer'
  | 'kind'
  | 'roles'
  | 'accepted_by'
  | 'lessons'
  | 'done'
  | 'builder_agent'
  | 'builder_model'
  | 'builder_asked'
  | 'ticket_at'
  | 'spec'
  | 'held_days'
> & { ts: number; prompt: string | null; writes?: undefined; ask?: undefined; asking?: undefined } // read off either row: a run has none
export type LogRow = {
  project: ProjectId
  key: string
  ts: number
  from_state: FactoryState | null
  to_state: FactoryState
  reason: string | null
  run: number
  by: string | null
  p: number | null
}
// Who decided a move, and the decide model's confidence (protocol.ts FactoryLog).
export type By = { by?: string | null; p?: number | null }
type VerdictRow = {
  project: ProjectId
  key: string
  run: number
  round: number
  seat: number
  sha: string | null
  pass: number
  criteria: string
  notes: string
  ts: number
}
export type DecisionRow = {
  id: number
  project: ProjectId
  key: string
  run: number
  subject: FactoryDecision['subject']
  at: number
  matter: string
  verdict: string | null
  reason: string | null
  text: string | null
  by: string
  watch: string | null
  outcome: FactoryDecision['outcome']
  pending: number
  sent: number
  turns: number
  watch_usd: number
  ts: number
  updated_at: number
  revises: number | null
  journal: string | null
  criterion: string
  question: DecideQuestion | null
  p: number | null
  hash: string | null
}
export type WatchEvalRow = {
  project: ProjectId
  model: string
  n: number
  agree: number
  at: number
  weekly: number
  watch_usd: number
  done: number
  question: DecideQuestion | ''
}
type ProductRow = {
  project: ProjectId
  workspace: WorkspaceId | null
  session: SessionId | null
  decision: number | null
}
export type LessonRow = {
  id: number
  project: ProjectId
  text: string
  state: FactoryLesson['state']
  helped: number
  harmed: number
  key: string
  run: number
  ts: number
  updated_at: number
}
export type TicketRow = {
  project: ProjectId
  key: string
  comment: string | null
  text: string | null
  version: string | null
}
type ResultRow = { project: ProjectId; key: string; run: number; round: number; text: string; ts: number }
type SearchRow = {
  project: ProjectId
  key: string
  run: number
  outcome: string
  text: string
  why: string
  more: string
}
type SeqRow = { project: ProjectId; n: number }
// A provider out for the host (ProviderOut; project: the one it went out in, whose env the probe reads).
export type Out = ProviderOut & { project: ProjectId }
// Its row, kept once back (until null, back_at then): one out again soon backs off from its waits.
type ProviderRow = Omit<Out, 'label' | 'until'> & { label: string | null; until: number | null; back_at: number | null }
export type ProviderWas = Pick<ProviderRow, 'until' | 'waits' | 'back_at'>
const outOf = ({ label, until, back_at: _, ...r }: ProviderRow): Out => ({
  ...r,
  ...(label && { label }),
  until: until!,
})
// factory_items' asking and dispute as written; dispute with the human's verdict on it (factory.dispute).
export type Asking = NonNullable<FactoryItem['asking']> & { by?: string }
export type Dispute = NonNullable<FactoryItem['dispute']> & { verdict?: 'keep' | 'drop'; note?: string; by?: string }
// ItemRow's JSON columns decoded, each from its text as stored (own data: no checks).
export const rolesIn = (s: string | null | undefined) => JSON.parse(s ?? '{}') as Record<string, SessionId> // role name: chat id
export const askingOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as Asking) : null)
export const alreadyOf = (r: Pick<ItemRow, 'already'>) =>
  r.already ? (JSON.parse(r.already) as { ref: string; evidence: string }) : null
export const askOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as NonNullable<FactoryItem['ask']>) : null)
// An item's why (why, merge_why, release_why: JSON); said: its columns, reason (the text) and why, as set writes them.
export const whyOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWhy) : null)
export const said = (w: FactoryWhy | null) => ({ reason: w && whyText(w), why: w && JSON.stringify(w) })
// A decision's verdict as its subject journals it (factory.gate's, factory.dispute's).
export const gateVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as Params<'factory.gate'>['verdict']
export const disputeVerdictOf = (d: Pick<DecisionRow, 'verdict'>) => d.verdict as Params<'factory.dispute'>['verdict']
export const writesOf = (s: string | null | undefined) => (s ? (JSON.parse(s) as FactoryWrite[]) : null)
export const keysOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // blocked_by, gate_by
export const viewStates = (s: string | null | undefined) => JSON.parse(s ?? '[]') as ViewState[]
export const droppedOf = (s: string | null | undefined) => JSON.parse(s ?? '[]') as string[] // dropped_criteria
export const toItem = (
  r: ItemRow,
  verdict?: FactoryVerdict,
  result: string | null = null,
): Omit<FactoryItem, 'limits'> => ({
  project: r.project,
  key: r.key,
  state: r.state,
  kind: r.kind,
  ...(isDoc(r) && { doc: true as const }),
  result,
  prompt: r.prompt,
  url: r.url ?? null,
  writes: writesOf(r.writes),
  attempts: r.attempts,
  turns: r.turns,
  stall: r.stall,
  costUsd: r.cost_usd,
  workspace: r.workspace,
  session: r.session,
  reviewer: r.reviewer ?? null,
  agent: r.builder_agent ?? r.pick_agent ?? null,
  reviewerAgent: r.reviewer_agent ?? null,
  fallback: r.reviewer_fallback ?? null,
  ...(verdict && { verdict }),
  reason: r.reason,
  why: whyOf(r.why) ?? (r.reason ? { code: 'other', args: { text: r.reason } } : null), // a row from before the codes: its text
  ...(notReady(whyOf(r.why)) && { notReady: true as const }),
  run: r.run,
  watch: r.watch ?? null,
  ask: askOf(r.ask),
  asking: askingOf(r.asking),
  dispute: r.dispute ? JSON.parse(r.dispute) : null,
  waitUntil: r.wait_until ?? null,
  heldUntil: r.held_until ?? null,
  sha: r.sha ?? null,
  signed: r.signed ?? null,
  mergeWhy: whyOf(r.merge_why),
  releaseWhy: whyOf(r.release_why),
  release: r.release ?? null,
  source: r.source,
  spawnedFrom: r.spawned_from ?? null,
  parent: r.parent ?? null,
  parentTitle: r.parent_title ?? null,
  blockedBy: keysOf(r.blocked_by),
  blocked: !!r.blocked,
  acceptor: r.acceptor,
  acceptedBy: r.accepted_by ?? null,
  report: !!r.report,
  maxUsd: r.max_usd ?? null,
  maxTurns: r.max_turns ?? null,
  class: r.class ?? null,
  classBy: r.class_by ?? null,
  rank: r.rank,
  ...(r.views && { views: viewStates(r.views) }),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

type Run = Pick<ItemRow, 'project' | 'key' | 'run'>

// The tables made, then their statements: each the line's one way to read or write that fact.
export function createFactoryStore(conn: Database) {
  // This store's writes so far (rev): every statement of it but a SELECT counts as it runs (a read written WITH … SELECT
  // counts too: a rebuild more, never one less), and it holds all the
  // factory's SQL (server.ts factorySeen's gate; another connection's writes show in PRAGMA data_version).
  let writes = 0
  const counted = new WeakMap<object, object>()
  const count = (st: object) => {
    let w = counted.get(st)
    if (!w)
      counted.set(
        st,
        (w = new Proxy(st, {
          get(t, k) {
            const v: unknown = Reflect.get(t, k, t)
            if (typeof v !== 'function') return v
            return ['run', 'get', 'all', 'values'].includes(k as string)
              ? (...a: unknown[]) => (writes++, v.apply(t, a))
              : v.bind(t)
          },
        })),
      )
    return w
  }
  const raw = new Proxy(conn, {
    get(t, k) {
      if (k === 'query' || k === 'prepare')
        return (sql: string) => ((st) => (/^\s*SELECT\b/i.test(sql) ? st : count(st)))(t[k](sql))
      if (k === 'run') return (...a: Parameters<Database['run']>) => (writes++, t.run(...a))
      const v: unknown = Reflect.get(t, k, t)
      return typeof v === 'function' ? v.bind(t) : v
    },
  })
  // sha: the candidate, claimed and then reviewed; it is what gets pushed. The review's facts: its chat, the
  // round (one per claimed → reviewing), dirty and base at its start, the criteria, and this round's messages sent
  // to the reviewer and turns of it counted (fewer turns than messages on an idle chat: a turn a restart cut short).
  // comment: the verdict table its PR is still owed (posted by step, never under a halt). watch, ask, wait_until:
  // FactoryItem's; waits: a queued one's unreadable ticket reads in a row (fresh's wait). held_until: heldUntil. spent: the run's
  // dollars, as cost_usd but never reset by a resolve. pr_base: the base branch its PR merged into (GitHub's); merged_at:
  // GitHub's merge time, the held window's start. source, spawned_from, acceptor, max_usd, max_turns: FactoryItem's
  // (source, spawnedFrom, ...). file: a proposal let go, its ticket still to be made before it starts. kind: FactoryItem's;
  // doc: a document kind's factory_results row handed in this working stint (none: not done yet). blocked_by: blockedBy,
  // a JSON list; blocked: blocked. asking: FactoryItem's, JSON; answer: its answer in, not yet sent to the builder
  // (redacted); roles: the item's role chats, JSON by role name; role_sent, role_turns: as review_*, for the open
  // question, or for the acceptance a role holds; asks: questions asked in the attempt asks_attempt (attempts then).
  // dispute: FactoryItem's, JSON, and the human's verdict on it (verdict, note) till the builder is told; disputes: the
  // run's; dropped_criteria: the texts the human dropped for the run, JSON. lowered: enqueued with acceptor human.
  // acceptor: the delivered document's (acceptorOf then); accepted_by, report: FactoryItem's acceptedBy, report.
  // lessons: the lesson ids its builder named (lessonIds), as of its last claim, JSON. done: its kind's ("commits",
  // "document") as it was put on the line or its kind set. pick_agent, pick_model: the human's builder at enqueue.
  // url, acceptance: its ticket's link and criteria (the description's, JSON; none: an FP-<n>'s, read from its prompt),
  // as the prompt was read; ticket_at, spec: the ticket's updatedAt and a hash of its kind and criteria as its run's first
  // start read them (none before it), desc a hash of its title and description then. gate_by: an FP-<n>'s blockers as
  // the gate set them (JSON), kept once it is filed as a ticket: no tracker link can name an FP-<n>. builder_agent,
  // builder_model: its builder chat's, set once one is made (the router's data): the model as the agent
  // last reported it, else as asked (builder_asked: the chat's model, else none) or the form a run
  // asked so reported. check_out: the round's check ([factory] check) passed, its output's tail; null: not run yet.
  // parent: FactoryItem's. seen_at: a proposed ticket's updatedAt as the gate last read it (a change: its facts again).
  // signed: the sha the human accepted for its merge (a resolve to pr, factory.accept on a pr item). merge_wait,
  // release_wait: what its merge, its release waits for by [factory.merge], [factory.release] (mergeWait, cut), as shown.
  // writes: a line chat's batch of tracker writes (FactoryWrite[], JSON), its checked rows (rows, JSON) written on its go
  // (file), never run.
  // views: FactoryItem.views, JSON; view_dir: its gate views' detached worktree, removed as it leaves the gate.
  // class, class_by: FactoryItem's class, classBy; kept when the key is enqueued again (one class an item).
  // rank: FactoryItem's, seeded by its ticket's priority; kept when the key is enqueued again (factory-gate.ts atGate).
  // reviewer_agent, reviewer_fallback: FactoryItem's reviewerAgent, fallback, set with its reviewer chat.
  // already: the builder's factory_already claim this working stint, JSON { ref, evidence } (redacted): its review checks
  // the base, a pass ends the item in already.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_items (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      state TEXT NOT NULL,
      prompt TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      stall INTEGER NOT NULL DEFAULT 0,
      workspace TEXT,
      session TEXT,
      reason TEXT,
      run INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      sha TEXT,
      reviewer TEXT,
      round INTEGER NOT NULL DEFAULT 0,
      dirty INTEGER,
      base TEXT,
      criteria TEXT,
      review_sent INTEGER NOT NULL DEFAULT 0,
      review_turns INTEGER NOT NULL DEFAULT 0,
      seat INTEGER NOT NULL DEFAULT 0,
      comment TEXT,
      watch TEXT,
      ask TEXT,
      wait_until INTEGER,
      waits INTEGER NOT NULL DEFAULT 0,
      held_until INTEGER,
      held_days INTEGER,
      spent REAL NOT NULL DEFAULT 0,
      pr_base TEXT,
      merged_at INTEGER,
      source TEXT NOT NULL DEFAULT 'human',
      spawned_from TEXT,
      acceptor TEXT NOT NULL DEFAULT 'human',
      max_usd REAL,
      max_turns INTEGER,
      file INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'code',
      doc INTEGER,
      blocked_by TEXT,
      blocked INTEGER NOT NULL DEFAULT 0,
      asking TEXT,
      answer TEXT,
      roles TEXT,
      role_sent INTEGER NOT NULL DEFAULT 0,
      role_turns INTEGER NOT NULL DEFAULT 0,
      asks INTEGER NOT NULL DEFAULT 0,
      asks_attempt INTEGER NOT NULL DEFAULT 0,
      dispute TEXT,
      disputes INTEGER NOT NULL DEFAULT 0,
      dropped_criteria TEXT,
      lowered INTEGER NOT NULL DEFAULT 0,
      accepted_by TEXT,
      report INTEGER NOT NULL DEFAULT 0,
      lessons TEXT,
      done TEXT NOT NULL DEFAULT 'commits',
      builder_agent TEXT,
      builder_model TEXT,
      builder_asked TEXT,
      pick_agent TEXT,
      pick_model TEXT,
      check_out TEXT,
      release TEXT,
      url TEXT,
      acceptance TEXT,
      ticket_at TEXT,
      spec TEXT,
      desc TEXT,
      gate_by TEXT,
      parent TEXT,
      parent_title TEXT,
      seen_at TEXT,
      signed TEXT,
      merge_wait TEXT,
      release_wait TEXT,
      why TEXT,
      merge_why TEXT,
      release_why TEXT,
      writes TEXT,
      rows TEXT,
      views TEXT,
      view_dir TEXT,
      class TEXT,
      class_by TEXT,
      rank REAL NOT NULL DEFAULT 5,
      reviewer_agent TEXT,
      reviewer_fallback TEXT,
      already TEXT,
      PRIMARY KEY (project, key)
    )
  `,
  )
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_log (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      ts INTEGER NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      reason TEXT,
      run INTEGER NOT NULL DEFAULT 1,
      by TEXT,
      p REAL
    )
  `,
  )
  // Append-only: each round's accepted verdicts, one a seat (its reviewers in turn, from 0). sha: the HEAD it reviewed.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_verdicts (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      round INTEGER NOT NULL,
      sha TEXT,
      pass INTEGER NOT NULL,
      criteria TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      ts INTEGER NOT NULL,
      seat INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  // A run's log and verdicts: factory.list reads them for each item. The log's key comes first: a project's reads
  // (listLog's last 500, movesIn) keep their table scan in rowid order, with no sort.
  raw.run('CREATE INDEX IF NOT EXISTS factory_log_item ON factory_log (key, project, run)')
  raw.run('CREATE INDEX IF NOT EXISTS factory_verdicts_run ON factory_verdicts (project, key, run)')
  // A key enqueued again replaces its row: the run it held is kept here, for metrics, and one still merged is held
  // here (state, reason: its landed SHA, and the window's columns, as factory_items').
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_runs (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      state TEXT NOT NULL,
      spent REAL NOT NULL,
      ts INTEGER NOT NULL,
      reason TEXT,
      workspace TEXT,
      pr_base TEXT,
      merged_at INTEGER,
      held_until INTEGER,
      session TEXT,
      reviewer TEXT,
      kind TEXT NOT NULL DEFAULT 'code',
      roles TEXT,
      accepted_by TEXT,
      lessons TEXT,
      prompt TEXT,
      done TEXT NOT NULL DEFAULT 'commits',
      builder_agent TEXT,
      builder_model TEXT,
      builder_asked TEXT,
      ticket_at TEXT,
      spec TEXT,
      held_days INTEGER
    )
  `,
  )
  // Append-only: each document a builder handed in (factory_result); round: the review rounds before it.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_results (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      round INTEGER NOT NULL,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL
    )
  `,
  )
  // FP-<n>'s last n: a key renamed by its ticket is never given again.
  table(raw, 'CREATE TABLE IF NOT EXISTS factory_seq (project TEXT PRIMARY KEY, n INTEGER NOT NULL)')
  // The journal (FactoryDecision): the product's decisions and the human's verdicts on the same matters. at: the
  // matter's own ts (its asking's or dispute's; 0: a proposal), what tells it from a later one on the same item; sent,
  // turns: as role_sent, role_turns, for the product's open matter.
  // journal: the journal as the watch saw it when the decision was made (journalOf, redacted): an eval asks it so.
  // criterion: a dispute decision's (its id), "" else: a matter is its item's run and subject, and a dispute's criterion.
  // A fast decision's (by decide:<model>): question, p, hash (of its state, the matter); journal: its question (an eval asks it so);
  // advice: asked on the human's own go, journaled only.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_decisions (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      subject TEXT NOT NULL,
      at INTEGER NOT NULL,
      matter TEXT NOT NULL,
      verdict TEXT,
      reason TEXT,
      text TEXT,
      by TEXT NOT NULL,
      watch TEXT,
      outcome TEXT NOT NULL,
      pending INTEGER NOT NULL DEFAULT 0,
      sent INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      watch_usd REAL NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revises INTEGER,
      journal TEXT,
      criterion TEXT NOT NULL DEFAULT '',
      question TEXT,
      p REAL,
      hash TEXT,
      advice INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  // Each run of the watch over the recorded set (FactoryWatchEval), made as it starts, its dollars added as they come;
  // done: run through. The latest done is the admission's, and the weekly's last time.
  // question: a decide model's run on it (decideEval), "" the watch's.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_watch_evals (
      project TEXT NOT NULL,
      model TEXT NOT NULL,
      n INTEGER NOT NULL,
      agree INTEGER NOT NULL,
      at INTEGER NOT NULL,
      weekly INTEGER NOT NULL DEFAULT 0,
      watch_usd REAL NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0,
      question TEXT NOT NULL DEFAULT ''
    )
  `,
  )
  // The project's product chat and its workspace; decision: the one last put to it (its turns' dollars go to its item).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_product (
      project TEXT PRIMARY KEY,
      workspace TEXT,
      session TEXT,
      decision INTEGER
    )
  `,
  )
  // Lessons (FactoryLesson; key, run: its source), ids never given again; their text searched (factory_lessons_fts, its
  // rowid the id) for a close one. factory_lesson_log: append-only, each change, and each lesson not made as a duplicate.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      text TEXT NOT NULL,
      state TEXT NOT NULL,
      helped INTEGER NOT NULL DEFAULT 0,
      harmed INTEGER NOT NULL DEFAULT 0,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `,
  )
  raw.run("CREATE VIRTUAL TABLE IF NOT EXISTS factory_lessons_fts USING fts5(text, tokenize = 'porter unicode61')")
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_lesson_log (
      project TEXT NOT NULL,
      lesson INTEGER NOT NULL,
      key TEXT,
      run INTEGER,
      ts INTEGER NOT NULL,
      what TEXT NOT NULL
    )
  `,
  )
  // The past tasks (one row a run that ended): its task, its outcome and why, for a builder's first message.
  raw.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS factory_search USING fts5(
      project UNINDEXED,
      key UNINDEXED,
      run UNINDEXED,
      outcome UNINDEXED,
      text,
      why,
      more,
      tokenize = 'porter unicode61'
    )
  `)
  // The ticket's status comment (statusOf), one a key across its runs: its id, the text and release version last sent.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_tickets (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      comment TEXT,
      text TEXT,
      version TEXT,
      PRIMARY KEY (project, key)
    )
  `,
  )
  // Append-only: the journal's events of a project, no item's (protocol.ts FactoryEvent; its row as is).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_events (
      project TEXT NOT NULL,
      ts INTEGER NOT NULL,
      what TEXT NOT NULL,
      text TEXT,
      by TEXT
    )
  `,
  )
  // The host's providers out (Out), and back (until null): a restart keeps both.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_providers (
      key TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      account TEXT NOT NULL,
      label TEXT,
      until INTEGER,
      reason TEXT NOT NULL,
      waits INTEGER NOT NULL,
      project TEXT NOT NULL,
      back_at INTEGER
    )
  `,
  )

  const get = (project: string, key: string) =>
    raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE project = ? AND key = ?').get(project, key)
  // project?: all projects' rows, else its own.
  const whereOf = (project: string | undefined) =>
    project === undefined ? (['', []] as const) : (['WHERE project = ?', [project]] as const)
  // The writes waiting at the gate or queued (mine's): their keys' versions move with the line's own writes.
  const PENDING = sqlIn(SYNCED)
  // A run in its held window, where a revert still escapes it: merged code, or a document a role accepted (held_until set).
  const HOLDS = "(state = 'merged' OR (state = 'accepted' AND held_until IS NOT NULL))"

  // A row's columns f set, updated_at now; where's ? bound to keys.
  const update = (table: string, f: Record<string, SQLQueryBindings>, where: string, ...keys: SQLQueryBindings[]) => {
    const sets = Object.keys(f)
      .map((k) => `${k} = ?`)
      .join(', ')
    return raw
      .query(`
        UPDATE ${table}
        SET ${sets}, updated_at = ?
        WHERE ${where}
      `)
      .run(...Object.values(f), Date.now(), ...keys)
  }

  return {
    rev: () => writes,
    get,
    must: (project: string, key: string) => {
      const r = get(project, key)
      if (!r) throw new Error(`no factory item ${key} in project ${project}`)
      return r
    },
    // An item's, a decision's, a lesson's columns f set, updated_at now.
    setItem: (r: Pick<ItemRow, 'project' | 'key'>, f: Record<string, SQLQueryBindings>) =>
      update('factory_items', f, 'project = ? AND key = ?', r.project, r.key),
    setDecision: (id: number, f: Record<string, SQLQueryBindings>) => update('factory_decisions', f, 'id = ?', id),
    setLesson: (id: number, f: Record<string, SQLQueryBindings>) => update('factory_lessons', f, 'id = ?', id),

    // factory_items: the line's items, one a key.
    itemsIn: (project: string) =>
      raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE project = ?').all(project),
    withAsk: () => raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE ask IS NOT NULL').all(),
    dropAsk: (r: Pick<ItemRow, 'project' | 'key'>) =>
      raw.query('UPDATE factory_items SET ask = NULL WHERE project = ? AND key = ?').run(r.project, r.key),
    building: () =>
      raw
        .query<Pick<ItemRow, 'project' | 'key' | 'views'>, Bind>(
          `SELECT project, key, views FROM factory_items WHERE views LIKE '%"building"%'`,
        )
        .all(),
    // The columns set without updated_at: the item did not move.
    setViews: (project: string, key: string, vs: ViewState[]) =>
      raw
        .query('UPDATE factory_items SET views = ? WHERE project = ? AND key = ?')
        .run(JSON.stringify(vs), project, key),
    setViewDir: (project: string, key: string, dir: string) =>
      raw.query('UPDATE factory_items SET view_dir = ? WHERE project = ? AND key = ?').run(dir, project, key),
    dropViewDir: (project: string, key: string) =>
      raw.query('UPDATE factory_items SET view_dir = NULL WHERE project = ? AND key = ?').run(project, key),
    setBuilderModel: (project: string, key: string, model: string) =>
      raw.query('UPDATE factory_items SET builder_model = ? WHERE project = ? AND key = ?').run(model, project, key),
    setWatch: (project: string, key: string, note: string | null) =>
      raw.query('UPDATE factory_items SET watch = ? WHERE project = ? AND key = ?').run(note, project, key),
    setReason: (project: string, key: string, w: FactoryWhy) =>
      raw
        .query('UPDATE factory_items SET reason = ?, why = ? WHERE project = ? AND key = ?')
        .run(whyText(w), JSON.stringify(w), project, key),
    setBlockers: (project: string, key: string, w: FactoryWhy, by: string | null) =>
      raw
        .query('UPDATE factory_items SET reason = ?, why = ?, blocked_by = ? WHERE project = ? AND key = ?')
        .run(whyText(w), JSON.stringify(w), by, project, key),
    setMergeWait: (project: string, key: string, w: FactoryWhy | null) =>
      raw
        .query('UPDATE factory_items SET merge_wait = ?, merge_why = ? WHERE project = ? AND key = ?')
        .run(w && whyText(w), w && JSON.stringify(w), project, key),
    setReleaseWait: (project: string, key: string, w: FactoryWhy) =>
      raw
        .query('UPDATE factory_items SET release_wait = ?, release_why = ? WHERE project = ? AND key = ?')
        .run(whyText(w), JSON.stringify(w), project, key),
    // A release found once: the rows changed (0: set already, or another run now).
    setRelease: (r: Run, tag: string) =>
      raw
        .query('UPDATE factory_items SET release = ? WHERE project = ? AND key = ? AND run = ? AND release IS NULL')
        .run(tag, r.project, r.key, r.run).changes,
    setReleased: (project: string, key: string, run: number, made: string) =>
      raw
        .query(`
          UPDATE factory_items
          SET release = ?, release_wait = NULL, release_why = NULL
          WHERE project = ? AND key = ? AND run = ? AND release IS NULL
        `)
        .run(made, project, key, run).changes,
    // The keys released in tag (factory.list releases).
    releasedIn: (project: string, tag: string) =>
      raw
        .query<{ n: number }, Bind>(
          'SELECT count(DISTINCT key) AS n FROM factory_items WHERE project = ? AND release = ?',
        )
        .get(project, tag)!.n,
    // factory_providers: the out ones (by until), one's row out or back, put out, back at a time.
    providersOut: () =>
      raw
        .query<ProviderRow, Bind>('SELECT * FROM factory_providers WHERE until IS NOT NULL ORDER BY key')
        .all()
        .map(outOf),
    providerOut: (key: string) =>
      ((r) => (r && r.until !== null ? outOf(r) : null))(
        raw.query<ProviderRow, Bind>('SELECT * FROM factory_providers WHERE key = ?').get(key),
      ),
    providerWas: (key: string) =>
      raw.query<ProviderWas, Bind>('SELECT until, waits, back_at FROM factory_providers WHERE key = ?').get(key)
      ?? null,
    putOut: (e: Out) =>
      raw
        .query(`
          INSERT OR REPLACE INTO factory_providers (
            key, agent, account, label, until, reason, waits, project, back_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `)
        .run(e.key, e.agent, e.account, e.label ?? null, e.until, e.reason, e.waits, e.project),
    providerBack: (key: string, at: number) =>
      raw.query('UPDATE factory_providers SET until = NULL, back_at = ? WHERE key = ?').run(at, key),
    // The running items (RUNNING): those a provider outage holds.
    running: () => raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE state IN (${sqlIn(RUNNING)})`).all(),
    // An item's chats: its builder's (any state), a working one's, a live one's, its reviewer's, its roles'.
    ofChat: (id: string) => raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE session = ?').all(id),
    workingOn: (id: string) =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE session = ? AND state = 'working'").all(id),
    liveOn: (id: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE session = ? AND state IN (${LIVE.map(() => '?').join(', ')})
        `)
        .all(id, ...LIVE),
    ofReviewer: (id: string) => raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE reviewer = ?').all(id),
    reviewingWith: (id: string) =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE reviewer = ? AND state = 'reviewing'").all(id),
    withRole: (id: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE EXISTS (SELECT 1 FROM json_each(roles) WHERE value = ?)
        `)
        .all(id),
    // A chat the line still needs: an item not off the line names it (builder, reviewer, role), or it is a product
    // chat. A prune keeps its events (server.ts pruneChats).
    namesChat: (id: string) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_items
          WHERE state NOT IN (${sqlIn(OFF_LINE)})
            AND (session = ?1 OR reviewer = ?1 OR EXISTS (SELECT 1 FROM json_each(roles) WHERE value = ?1))
          UNION ALL SELECT 1 FROM factory_product WHERE session = ?1
        `)
        .get(id),
    inWorkspace: (workspace: string) =>
      raw.query<Pick<ItemRow, 'state'>, Bind>('SELECT state FROM factory_items WHERE workspace = ?').all(workspace),
    // One model in one form: the latest form a builder that asked for it so (agent and model) reported.
    reportedModel: (project: string, agent: string, asked: string | null) =>
      raw
        .query<{ m: string | null }, Bind>(`
          SELECT builder_model AS m
          FROM (
            SELECT builder_model, builder_asked, builder_agent, updated_at AS t FROM factory_items
            WHERE project = ?1
            UNION ALL
            SELECT builder_model, builder_asked, builder_agent, ts FROM factory_runs
            WHERE project = ?1
          )
          WHERE builder_agent = ?2 AND builder_asked IS ?3 AND builder_model IS NOT builder_asked
          ORDER BY t DESC
          LIMIT 1
        `)
        .get(project, agent, asked)?.m,
    // A run's spent, its item's or its row's.
    spentOf: (project: string, key: string, run: number) =>
      raw
        .query<Pick<ItemRow, 'spent'>, Bind>(`
          SELECT spent FROM factory_items
          WHERE project = ?1 AND key = ?2 AND run = ?3
          UNION ALL
          SELECT spent FROM factory_runs
          WHERE project = ?1 AND key = ?2 AND run = ?3
        `)
        .get(project, key, run)?.spent,
    spawnTree: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'spawned_from' | 'max_usd' | 'state'>, Bind>(
          'SELECT key, spawned_from, max_usd, state FROM factory_items WHERE project = ?',
        )
        .all(project),
    // The project's other items, newest first (the gate's open tasks).
    othersOf: (project: string, key: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'prompt' | 'state'>, Bind>(`
          SELECT key, prompt, state FROM factory_items
          WHERE project = ? AND key != ?
          ORDER BY created_at DESC
        `)
        .all(project, key),
    onLine: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'state' | 'prompt'>, Bind>(`
          SELECT key, state, prompt FROM factory_items
          WHERE project = ? AND state NOT IN (${sqlIn(OFF_LINE)})
        `)
        .all(project),
    pendingWrites: (project: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE project = ? AND writes IS NOT NULL AND state IN (${PENDING})
        `)
        .all(project),
    humanClass: (project: string, key: string) =>
      raw
        .query<Pick<ItemRow, 'class'>, Bind>(`
          SELECT class FROM factory_items
          WHERE project = ? AND key = ? AND class_by = 'human'
        `)
        .get(project, key)?.class,
    // factory.rank's: a project's queued items (protocol.ts queueOf orders them), and a new place among them.
    queuedRanks: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'rank' | 'state' | 'blocked' | 'created_at'>, Bind>(
          "SELECT key, rank, state, blocked, created_at FROM factory_items WHERE project = ? AND state = 'queued'",
        )
        .all(project),
    setRank: (project: string, key: string, rank: number) =>
      raw.query('UPDATE factory_items SET rank = ? WHERE project = ? AND key = ?').run(rank, project, key),
    queuedCount: (project: string) =>
      raw
        .query<{ n: number }, Bind>("SELECT count(*) AS n FROM factory_items WHERE project = ? AND state = 'queued'")
        .get(project)!.n,
    // tick's and prPoll's: the items each pass acts on.
    toTick: () =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE state IN (${sqlIn(['queued', ...RUNNING, 'waiting-human'])})
          ORDER BY rank, created_at
        `)
        .all(),
    owingComment: () =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'pr' AND comment IS NOT NULL").all(),
    roleAccepts: () =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'delivered' AND acceptor LIKE 'role%'").all(),
    // Proposals a fact or the gate's clarify holds (factory-policy unready): prPoll reads their tickets again.
    unready: () =>
      raw
        .query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'proposed'")
        .all()
        .filter((r) => unready(r, whyOf(r.why))),
    // Parked for a blocker that will never land (blocks): prPoll looks again whether it still holds.
    deadBlocked: () =>
      raw
        .query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'waiting-human' AND blocked = 1")
        .all()
        .filter((r) => whyOf(r.why)?.code === 'blockerDead'),
    queuedBlocked: () =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'queued' AND blocked = 1").all(),
    // The merged runs held, the items' then the runs' rows.
    held: () => [
      ...raw
        .query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'merged' AND held_until IS NOT NULL")
        .all(),
      ...raw.query<RunRow, Bind>("SELECT * FROM factory_runs WHERE state = 'merged' AND held_until IS NOT NULL").all(),
    ],
    keptSince: (since: number) =>
      raw
        .query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'kept' AND release IS NULL AND merged_at > ?")
        .all(since),
    inPr: () => raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'pr'").all(),
    workingChats: () =>
      raw.query<ItemRow, Bind>("SELECT * FROM factory_items WHERE state = 'working' AND session IS NOT NULL").all(),
    // A held window's end moved by heldDays' change (prPoll's): daysOf, each project's heldDays now.
    reholdAll: (daysOf: (project: ProjectId) => number) => {
      for (const t of ['factory_items', 'factory_runs']) {
        for (const { project } of raw
          .query<{ project: ProjectId }, Bind>(`
            SELECT DISTINCT project FROM ${t}
            WHERE state IN (${sqlIn(HELD)}) AND held_days IS NOT NULL
          `)
          .all()) {
          const d = daysOf(project)
          raw
            .query(`
              UPDATE ${t}
              SET held_until = held_until + (? - held_days) * 86400000, held_days = ?
              WHERE project = ? AND state IN (${sqlIn(HELD)}) AND held_days IS NOT NULL AND held_days != ?
            `)
            .run(d, d, project, d)
        }
      }
    },
    // A new item at the gate (a ticket's, its draft; f: more columns), replacing its key's row.
    putGate: (
      project: string,
      key: string,
      prompt: string,
      url: string,
      run: number,
      source: string,
      spawned: string | null,
      now: number,
      f: Record<string, SQLQueryBindings>,
    ) => {
      const ks = Object.keys(f)
      raw
        .query(`
          INSERT OR REPLACE INTO factory_items (
            project, key, state, prompt, url, run, source, spawned_from,
            created_at, updated_at${ks.map((k) => `, ${k}`).join('')}
          )
          VALUES (?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?${ks.map(() => ', ?').join('')})
        `)
        .run(project, key, prompt, url, run, source, spawned, now, now, ...Object.values(f))
    },
    putResearch: (project: string, key: string, prompt: string, from: string, now: number) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, state, prompt, run, spawned_from, kind, done, file, created_at, updated_at
          )
          VALUES (?, ?, 'queued', ?, 1, ?, 'research', 'document', 1, ?, ?)
        `)
        .run(project, key, prompt, from, now, now),
    putProposal: (
      project: string,
      key: string,
      prompt: string,
      from: string,
      kind: string,
      done: string,
      now: number,
    ) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, state, prompt, run, source, spawned_from, kind, done, created_at, updated_at
          )
          VALUES (?, ?, 'proposed', ?, 1, 'agent', ?, ?, ?, ?, ?)
        `)
        .run(project, key, prompt, from, kind, done, now, now),
    // A line chat's write batch: the open one of its item, a new one.
    openBatch: (project: string, from: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE project = ? AND spawned_from = ? AND state = 'proposed' AND writes IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 1
        `)
        .get(project, from),
    putBatch: (project: string, key: string, prompt: string, from: string, writes: FactoryWrite[], t: number) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, state, prompt, run, source, spawned_from, kind, done, writes, created_at, updated_at
          )
          VALUES (?, ?, 'proposed', ?, 1, 'agent', ?, 'code', 'commits', ?, ?, ?)
        `)
        .run(project, key, prompt, from, JSON.stringify(writes), t, t),
    // An FP-<n>'s run under its ticket's key: its rows, and who waits for it, take the new key.
    rename: (r: Run, key: string) => {
      for (const t of ['factory_items', 'factory_log', 'factory_verdicts', 'factory_results', 'factory_decisions'])
        raw.query(`UPDATE ${t} SET key = ? WHERE project = ? AND key = ? AND run = ?`).run(key, r.project, r.key, r.run)
      for (const c of ['blocked_by', 'gate_by'])
        raw
          .query(`UPDATE factory_items SET ${c} = replace(${c}, ?, ?) WHERE project = ? AND ${c} IS NOT NULL`)
          .run(JSON.stringify(r.key), JSON.stringify(key), r.project) // who waits for it waits for its new key
      raw.query('UPDATE factory_items SET file = 0 WHERE project = ? AND key = ?').run(r.project, key)
    },
    // The key's newest held run: its item's, else one its key was enqueued again over.
    heldOf: (project: string, key: string) =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE project = ?1 AND key = ?2 AND ${HOLDS}`)
        .get(project, key)
      ?? raw
        .query<RunRow, Bind>(`
          SELECT * FROM factory_runs
          WHERE project = ? AND key = ? AND ${HOLDS}
          ORDER BY run DESC
          LIMIT 1
        `)
        .get(project, key),
    listItems: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<ItemRow, Bind>(`SELECT * FROM factory_items ${w[0]} ORDER BY rank, created_at`).all(...w[1])
    },

    // factory_runs: a key's earlier runs, kept as it was enqueued again.
    runsIn: (project: string) => raw.query<RunRow, Bind>('SELECT * FROM factory_runs WHERE project = ?').all(project),
    runStates: (project: string, key: string) =>
      raw
        .query<Pick<RunRow, 'run' | 'state'>, Bind>(
          'SELECT run, state FROM factory_runs WHERE project = ? AND key = ? ORDER BY run',
        )
        .all(project, key),
    runOf: (project: string, key: string, run: number) =>
      raw
        .query<RunRow, Bind>('SELECT * FROM factory_runs WHERE project = ? AND key = ? AND run = ?')
        .get(project, key, run),
    escapedRun: (project: string, key: string) =>
      raw
        .query<RunRow, Bind>(`
          SELECT * FROM factory_runs
          WHERE project = ? AND key = ? AND state = 'escaped'
          ORDER BY run DESC
          LIMIT 1
        `)
        .get(project, key),
    acceptedRuns: (id: string) =>
      raw
        .query<RunRow, Bind>(`
          SELECT * FROM factory_runs
          WHERE state = 'accepted'
            AND accepted_by IS NOT NULL
            AND EXISTS (SELECT 1 FROM json_each(roles) WHERE value = ?)
          ORDER BY ts DESC
        `)
        .all(id),
    reviewedRun: (id: string) => raw.query('SELECT 1 FROM factory_runs WHERE reviewer = ?').get(id),
    // A turn's dollars on the newest run whose chat (builder, reviewer, role) it is.
    chargeRun: (id: string, usd: number) =>
      raw
        .query(`
          UPDATE factory_runs
          SET spent = spent + ?
          WHERE rowid = (
            SELECT rowid FROM factory_runs
            WHERE session = ?2
              OR reviewer = ?2
              OR EXISTS (SELECT 1 FROM json_each(roles) WHERE value = ?2)
            ORDER BY ts DESC
            LIMIT 1
          )
        `)
        .run(usd, id),
    chargeRunOf: (r: Run, usd: number) =>
      raw
        .query('UPDATE factory_runs SET spent = spent + ? WHERE project = ? AND key = ? AND run = ?')
        .run(usd, r.project, r.key, r.run),
    setRunModel: (session: string, model: string) =>
      raw
        .query(`
          UPDATE factory_runs
          SET builder_model = ?
          WHERE rowid = (SELECT rowid FROM factory_runs WHERE session = ? ORDER BY ts DESC LIMIT 1)
        `)
        .run(model, session),
    // A held run's end on its row, if it is still from: the rows changed.
    setRunState: (r: Pick<RunRow, 'project' | 'key' | 'run' | 'state'>, to: FactoryState) =>
      raw
        .query('UPDATE factory_runs SET state = ? WHERE project = ? AND key = ? AND run = ? AND state = ?')
        .run(to, r.project, r.key, r.run, r.state).changes,
    // The item's run kept as its key is enqueued again.
    keepRun: (old: ItemRow) =>
      raw
        .query(`
          INSERT INTO factory_runs (
            project, key, run, state, spent, ts, reason, workspace, pr_base, merged_at, held_until,
            session, reviewer, kind, roles, accepted_by, lessons, prompt, done, builder_agent,
            builder_model, builder_asked, ticket_at, spec, held_days
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          old.project,
          old.key,
          old.run,
          old.state,
          old.spent,
          Date.now(),
          old.reason,
          old.workspace,
          old.pr_base,
          old.merged_at,
          old.held_until,
          old.session,
          old.reviewer,
          old.kind,
          old.roles,
          old.accepted_by,
          old.lessons,
          old.prompt,
          old.done,
          old.builder_agent,
          old.builder_model,
          old.builder_asked,
          old.ticket_at,
          old.spec,
          old.held_days,
        ),

    // factory_log: each move and note of an item's run.
    log: (r: Run, from: string | null, to: string, reason: string | null, w: By = {}) =>
      raw
        .query(`
          INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run, by, p)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, Date.now(), from, to, reason, r.run, w.by ?? null, w.p ?? null),
    logOf: (project: string) =>
      raw.query<LogRow, Bind>('SELECT * FROM factory_log WHERE project = ? ORDER BY rowid').all(project),
    movesIn: (project: string) =>
      raw
        .query<Pick<LogRow, 'key' | 'run' | 'to_state' | 'ts'>, Bind>(`
          SELECT key, run, to_state, ts FROM factory_log
          WHERE project = ? AND from_state IS NOT to_state
          ORDER BY rowid
        `)
        .all(project),
    // The last move to the run's to: its reason.
    movedTo: (r: Run, to: string) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = ? AND from_state IS NOT to_state
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run, to)?.reason as string | null | undefined,
    // The run's first move to working: when it started (null: never).
    runStart: (r: Run) =>
      raw
        .query<Pick<LogRow, 'ts'>, Bind>(`
          SELECT ts FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'working' AND from_state IS NOT to_state
          ORDER BY rowid
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.ts ?? null,
    // The run's PR, as its log names it: the last move into pr that opened it (no note into pr names a URL).
    prOf: (r: Run) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'pr' AND reason LIKE 'https://%'
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.reason as string | undefined,
    reasonsOf: (r: Run) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND reason IS NOT NULL
          ORDER BY rowid
        `)
        .all(r.project, r.key, r.run),
    // The rowid of the item's last move: what tells a send it moved meanwhile.
    lastMove: (r: Pick<ItemRow, 'project' | 'key'>) =>
      raw
        .query<{ n: number | null }, Bind>(`
          SELECT max(rowid) AS n FROM factory_log
          WHERE project = ? AND key = ? AND from_state IS NOT to_state
        `)
        .get(r.project, r.key)!.n,
    startedRun: (r: Run) =>
      raw
        .query("SELECT 1 FROM factory_log WHERE project = ? AND key = ? AND run = ? AND to_state = 'working'")
        .get(r.project, r.key, r.run),
    movedSince: (r: Run, to: FactoryState, ts: number) =>
      !!raw
        .query('SELECT 1 FROM factory_log WHERE project = ? AND key = ? AND run = ? AND to_state = ? AND ts > ?')
        .get(r.project, r.key, r.run, to, ts),
    // The week cap's runs: those a rule, the product or the decide model let go since, and the research the product made.
    // NOT INDEXED: the DISTINCT would walk factory_log_item and read each row through it, 3 times slower than a scan.
    goesSince: (project: string, since: number) =>
      raw
        .query<Pick<LogRow, 'key' | 'run'>, Bind>(`
          SELECT DISTINCT key, run FROM factory_log NOT INDEXED
          WHERE project = ?
            AND ts >= ?
            AND to_state = 'queued'
            AND (
              (
                from_state IN (${sqlIn([...GATE, 'dropped'])})
                AND (reason LIKE 'go by rule %' OR reason LIKE 'go by product:%' OR reason LIKE 'go by decide:%')
              )
              OR (from_state IS NULL AND reason LIKE 'research for % by product:%')
            )
        `)
        .all(project, since),
    // The project's merges (reason: the landed SHA; from pr, or a run's work landed outside the line), a later run's merge or the human's settle of a run, escapes since.
    merges: (project: string) =>
      raw
        .query<Pick<LogRow, 'key' | 'run' | 'reason'>, Bind>(`
          SELECT key, run, reason FROM factory_log
          WHERE project = ? AND to_state = 'merged' AND from_state IS NOT to_state
        `)
        .all(project),
    // An escape no longer blocks a release (R2) once a later run of its key merged or the human settled it.
    settledRun: (project: string, key: string, run: number) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ?
            AND key = ?
            AND (
              (run > ? AND to_state = 'merged' AND from_state IS NOT to_state)
              OR (run = ? AND reason = 'settled by the human')
            )
        `)
        .get(project, key, run, run),
    escapesSince: (project: string, since: number) =>
      raw
        .query<Pick<LogRow, 'key' | 'run'>, Bind>(`
          SELECT key, run FROM factory_log
          WHERE project = ? AND to_state = 'escaped' AND from_state IS NOT to_state AND ts > ?
        `)
        .all(project, since),
    proposals: (project: string, by: string) =>
      raw
        .query<{ n: number }, Bind>(`
          SELECT count(*) AS n FROM factory_log
          WHERE project = ? AND from_state IS NULL AND to_state = 'proposed' AND reason = ?
        `)
        .get(project, by)!.n,
    listLog: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<LogRow, Bind>(`
          SELECT * FROM (SELECT rowid, * FROM factory_log ${w[0]} ORDER BY rowid DESC LIMIT 500)
          ORDER BY rowid
        `)
        .all(...w[1])
    },

    // factory_events: one written, the waits and probes already written, the last 200 (of a project, else all), oldest first.
    putEvent: (project: ProjectId, what: FactoryEvent['what'], text: string | null, by: string | null = null) =>
      raw
        .query('INSERT INTO factory_events (project, ts, what, text, by) VALUES (?, ?, ?, ?, ?)')
        .run(project, Date.now(), what, text, by),
    // The wait last written since the project's latest candidate: a new candidate's first wait is written again.
    candidateWait: (project: ProjectId) =>
      raw
        .query<Pick<FactoryEvent, 'text'>, Bind>(`
          SELECT text FROM factory_events
          WHERE project = ?1
            AND what = 'wait'
            AND rowid > coalesce((SELECT max(rowid) FROM factory_events WHERE project = ?1 AND what = 'candidate'), 0)
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(project)?.text,
    // A provider's last probe or back event (any project's): a probe is written once an outage, its first still out.
    providerEvent: (key: string) =>
      raw
        .query<Pick<FactoryEvent, 'what'>, Bind>(`
          SELECT what FROM factory_events
          WHERE what IN ('probe', 'back') AND text = ?
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(key)?.what,
    listEvents: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<FactoryEvent, Bind>(`
          SELECT project, ts, what, text, by
          FROM (SELECT rowid, * FROM factory_events ${w[0]} ORDER BY rowid DESC LIMIT 200)
          ORDER BY rowid
        `)
        .all(...w[1])
    },

    // factory_verdicts, factory_results: the reviews' verdicts, the documents handed in.
    // The run's latest verdict; round and seat: that round's, that seat's.
    verdict: (r: Run, round?: number, seat?: number) =>
      raw
        .query<VerdictRow, Bind>(`
          SELECT * FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ?
            ${round === undefined ? '' : 'AND round = ?'}
            ${seat === undefined ? '' : 'AND seat = ?'}
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(
          ...[r.project, r.key, r.run, ...(round === undefined ? [] : [round]), ...(seat === undefined ? [] : [seat])],
        ),
    failedVerdicts: (r: Run) =>
      raw
        .query<Pick<VerdictRow, 'criteria' | 'notes'>, Bind>(`
          SELECT criteria, notes FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ? AND pass = 0
        `)
        .all(r.project, r.key, r.run),
    // The run's verdicts of this round at from, moved to to: a base update that left its patch as it was.
    carryVerdicts: (r: Run & Pick<ItemRow, 'round'>, from: string, to: string) =>
      raw
        .query(
          'UPDATE factory_verdicts SET sha = ? WHERE project = ? AND key = ? AND run = ? AND round = ? AND sha = ?',
        )
        .run(to, r.project, r.key, r.run, r.round, from),
    putVerdict: (
      r: Pick<ItemRow, 'project' | 'key' | 'run' | 'round' | 'seat' | 'sha'>,
      pass: number,
      criteria: string,
      notes: string,
    ) =>
      raw
        .query(`
          INSERT INTO factory_verdicts (project, key, run, round, seat, sha, pass, criteria, notes, ts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, r.round, r.seat, r.sha, pass, criteria, notes, Date.now()),
    resultText: (rowid: number) =>
      raw.query<Pick<ResultRow, 'text'>, Bind>('SELECT text FROM factory_results WHERE rowid = ?').get(rowid)?.text
      ?? null,
    // The document's row id.
    putResult: (r: Pick<ItemRow, 'project' | 'key' | 'run' | 'round'>, text: string) =>
      Number(
        raw
          .query('INSERT INTO factory_results (project, key, run, round, text, ts) VALUES (?, ?, ?, ?, ?, ?)')
          .run(r.project, r.key, r.run, r.round, text, Date.now()).lastInsertRowid,
      ),

    // factory_search: one row a run that ended, searched for a builder's first message.
    indexRun: (r: Run & { prompt: string | null }, to: string, why: string, more: string) => {
      raw.query('DELETE FROM factory_search WHERE project = ? AND key = ? AND run = ?').run(r.project, r.key, r.run)
      raw
        .query('INSERT INTO factory_search (project, key, run, outcome, text, why, more) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.project, r.key, r.run, to, r.prompt ?? '', why, more)
    },
    similar: (match: string, project: string, key: string) =>
      raw
        .query<Pick<SearchRow, 'key' | 'outcome' | 'text' | 'why'>, Bind>(`
          SELECT key, outcome, text, why FROM factory_search
          WHERE factory_search MATCH ? AND project = ? AND key != ?
          ORDER BY bm25(factory_search)
          LIMIT 3
        `)
        .all(match, project, key),

    // factory_tickets: the ticket's status comment, one a key.
    ticket: (project: string, key: string) =>
      raw.query<TicketRow, Bind>('SELECT * FROM factory_tickets WHERE project = ? AND key = ?').get(project, key),
    keepTicket: (project: string, key: string, vs: (string | null)[]) =>
      raw
        .query(`
          INSERT INTO factory_tickets (project, key, comment, text, version)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (project, key) DO UPDATE
          SET comment = excluded.comment, text = excluded.text, version = excluded.version
        `)
        .run(project, key, ...vs),

    // factory_seq: FP-<n>'s last n.
    seq: (project: string) =>
      raw.query<Pick<SeqRow, 'n'>, Bind>('SELECT n FROM factory_seq WHERE project = ?').get(project)?.n,
    setSeq: (project: string, n: number) =>
      raw.query('INSERT OR REPLACE INTO factory_seq (project, n) VALUES (?, ?)').run(project, n),

    // factory_lessons: lessons, their search and their log.
    lesson: (id: number, project: string) =>
      raw.query<LessonRow, Bind>('SELECT * FROM factory_lessons WHERE id = ? AND project = ?').get(id, project),
    lessonsOf: (project: string) =>
      raw.query<LessonRow, Bind>('SELECT * FROM factory_lessons WHERE project = ? ORDER BY id DESC').all(project),
    // The newest n active, in id order.
    activeLessons: (project: string, n: number) =>
      raw
        .query<Pick<LessonRow, 'id' | 'text'>, Bind>(`
          SELECT * FROM (
            SELECT id, text FROM factory_lessons
            WHERE project = ? AND state = 'active'
            ORDER BY id DESC
            LIMIT ?
          )
          ORDER BY id
        `)
        .all(project, n),
    openLessons: (project: string) =>
      raw
        .query<LessonRow, Bind>(`
          SELECT * FROM factory_lessons
          WHERE project = ? AND state IN (${sqlIn(OPEN_LESSON)})
          ORDER BY id
        `)
        .all(project),
    lessonsMatching: (match: string, project: string) =>
      raw
        .query<LessonRow, Bind>(`
          SELECT l.* FROM factory_lessons_fts f
          JOIN factory_lessons l ON l.id = f.rowid
          WHERE factory_lessons_fts MATCH ? AND l.project = ? AND l.state IN (${sqlIn(OPEN_LESSON)})
        `)
        .all(match, project),
    // One a builder named, past proposed.
    namedLesson: (id: number, project: string) =>
      raw
        .query<LessonRow, Bind>("SELECT * FROM factory_lessons WHERE id = ? AND project = ? AND state != 'proposed'")
        .get(id, project),
    // A proposed one and its search row: its id.
    putLesson: (r: Run, text: string, now: number) => {
      const id = Number(
        raw
          .query(`
            INSERT INTO factory_lessons (project, text, state, key, run, ts, updated_at)
            VALUES (?, ?, 'proposed', ?, ?, ?, ?)
          `)
          .run(r.project, text, r.key, r.run, now, now).lastInsertRowid,
      )
      raw.query('INSERT INTO factory_lessons_fts (rowid, text) VALUES (?, ?)').run(id, text)
      return id
    },
    setLessonText: (id: number, text: string) =>
      raw.query('UPDATE factory_lessons_fts SET text = ? WHERE rowid = ?').run(text, id),
    lessonLog: (l: Pick<LessonRow, 'project' | 'id'>, r: Pick<ItemRow, 'key' | 'run'> | null, what: string) =>
      raw
        .query('INSERT INTO factory_lesson_log (project, lesson, key, run, ts, what) VALUES (?, ?, ?, ?, ?, ?)')
        .run(l.project, l.id, r?.key ?? null, r?.run ?? null, Date.now(), what),
    listLessons: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<LessonRow, Bind>(`
          SELECT * FROM factory_lessons
          ${w[0] ? `${w[0]} AND` : 'WHERE'} state = 'proposed'
          ORDER BY id
        `)
        .all(...w[1])
    },

    // factory_product: the project's product chat.
    product: (project: string) =>
      raw.query<ProductRow, Bind>('SELECT * FROM factory_product WHERE project = ?').get(project),
    productOfChat: (id: string) =>
      raw.query<Pick<ProductRow, 'project'>, Bind>('SELECT project FROM factory_product WHERE session = ?').get(id)
        ?.project,
    setProductWorkspace: (project: string, ws: string) =>
      raw
        .query(`
          INSERT INTO factory_product (project, workspace)
          VALUES (?, ?)
          ON CONFLICT (project) DO UPDATE
          SET workspace = excluded.workspace, session = NULL
        `)
        .run(project, ws),
    setProductChat: (project: string, id: string) =>
      raw.query('UPDATE factory_product SET session = ? WHERE project = ?').run(id, project),
    setProductDecision: (project: string, id: number) =>
      raw.query('UPDATE factory_product SET decision = ? WHERE project = ?').run(id, project),
    dropProductChat: (id: string) => raw.query('UPDATE factory_product SET session = NULL WHERE session = ?').run(id),

    // factory_decisions: the journal.
    decision: (id: number) => raw.query<DecisionRow, Bind>('SELECT * FROM factory_decisions WHERE id = ?').get(id),
    // A matter journaled as asked of the product.
    askProduct: (r: Run, subject: string, at: number, matter: string, by: string, criterion: string, now: number) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, by, outcome, criterion, ts, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, 'asked', ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, subject, at, matter, by, criterion, now, now),
    // The human's own verdict on a matter: whatever the product had on it void, then the human's row.
    journalHuman: (
      r: Run,
      subject: string,
      matter: string,
      verdict: string,
      note: string | null,
      text: string | null,
      criterion: string,
      now: number,
    ) => {
      raw
        .query(`
          UPDATE factory_decisions
          SET pending = 0,
            outcome = CASE WHEN outcome IN ('asked', 'watching') THEN 'void' ELSE outcome END,
            updated_at = ?
          WHERE project = ?
            AND key = ?
            AND run = ?
            AND subject = ?
            AND criterion = ?
            AND (pending = 1 OR outcome IN ('asked', 'watching'))
        `)
        .run(now, r.project, r.key, r.run, subject, criterion)
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, text, by, outcome, criterion,
            ts, updated_at
          )
          VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'human', 'applied', ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, subject, matter, verdict, note, text, criterion, now, now)
    },
    // A fast decision's answer (by decide:<model>), in its columns' order.
    putFast: (d: {
      project: string
      key: string
      run: number
      subject: string
      at: number
      matter: string
      verdict: string
      reason: string
      by: string
      outcome: string
      criterion: string
      journal: string
      question: string
      p: number
      hash: string
      watch_usd: number
      advice: boolean
      now: number
    }) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, by, outcome, criterion,
            journal, question, p, hash, watch_usd, advice, ts, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          d.project,
          d.key,
          d.run,
          d.subject,
          d.at,
          d.matter,
          d.verdict,
          d.reason,
          d.by,
          d.outcome,
          d.criterion,
          d.journal,
          d.question,
          d.p,
          d.hash,
          d.watch_usd,
          d.advice ? 1 : 0,
          d.now,
          d.now,
        ),
    // A tracker write a [[factory.writes]] rule applied.
    putWrite: (r: Run, done: string, reason: string, by: string, t: number) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, by, outcome, criterion, ts, updated_at
          )
          VALUES (?, ?, ?, 'write', 0, ?, 'go', ?, ?, 'applied', '', ?, ?)
        `)
        .run(r.project, r.key, r.run, done, reason, by, t, t),
    // The product's revision of d0, watching: its id.
    putRevision: (
      d0: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'at' | 'matter' | 'id' | 'criterion'>,
      verdict: string,
      why: string,
      by: string,
      journal: string,
      now: number,
    ) =>
      Number(
        raw
          .query(`
            INSERT INTO factory_decisions (
              project, key, run, subject, at, matter, verdict, reason, by, outcome, revises,
              journal, criterion, ts, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'watching', ?, ?, ?, ?, ?)
          `)
          .run(
            d0.project,
            d0.key,
            d0.run,
            d0.subject,
            d0.at,
            d0.matter,
            verdict,
            why,
            by,
            d0.id,
            journal,
            d0.criterion,
            now,
            now,
          ).lastInsertRowid,
      ),
    revising: (id: number) =>
      raw.query("SELECT 1 FROM factory_decisions WHERE revises = ? AND (pending = 1 OR outcome = 'watching')").get(id),
    addWatchUsd: (id: number, usd: number) =>
      raw.query('UPDATE factory_decisions SET watch_usd = watch_usd + ? WHERE id = ?').run(usd, id),
    fastOf: (r: Run) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND question IS NOT NULL
          ORDER BY id
        `)
        .all(r.project, r.key, r.run),
    askedOf: (project: string) =>
      raw
        .query<DecisionRow, Bind>("SELECT * FROM factory_decisions WHERE project = ? AND outcome = 'asked' ORDER BY id")
        .all(project),
    // The product's and the watch's matters, all projects'.
    openMatters: () =>
      raw
        .query<Pick<DecisionRow, 'id' | 'project' | 'outcome'>, Bind>(`
          SELECT id, project, outcome FROM factory_decisions
          WHERE outcome IN ('asked', 'watching')
        `)
        .all(),
    // The journal's last n verdicts but one, oldest first.
    journal: (project: string, but: number, n: number) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM (
            SELECT * FROM factory_decisions
            WHERE project = ? AND verdict IS NOT NULL AND question IS NULL AND id != ?
            ORDER BY id DESC
            LIMIT ?
          )
          ORDER BY id
        `)
        .all(project, but, n),
    // The latest decision in effect on d's matter.
    inEffect: (d: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'criterion'>) =>
      raw
        .query<Pick<DecisionRow, 'id'>, Bind>(`
          SELECT id FROM factory_decisions
          WHERE project = ?
            AND key = ?
            AND run = ?
            AND subject = ?
            AND criterion = ?
            AND question IS NULL
            AND outcome IN ('applied', 'confirmed')
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(d.project, d.key, d.run, d.subject, d.criterion),
    // The watch's recorded set: the product's decisions the human answered, the latest 50 (escalations, and questions
    // only confirmed or rejected, left out).
    answered: (project: string) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ?
            AND by LIKE 'product:%'
            AND journal IS NOT NULL
            AND verdict IS NOT NULL
            AND verdict != 'escalate'
            AND (
              outcome IN ('confirmed', 'rejected')
              OR (outcome IN ('blocked', 'unsure', 'confirm') AND pending = 0 AND subject != 'question')
            )
          ORDER BY id DESC
          LIMIT 50
        `)
        .all(project),
    // The human's first verdict on d's matter after it.
    humanAfter: (d: DecisionRow) =>
      raw
        .query<Pick<DecisionRow, 'subject' | 'verdict' | 'reason'>, Bind>(`
          SELECT subject, verdict, reason FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = ? AND criterion = ? AND by = 'human' AND id > ?
          ORDER BY id
          LIMIT 1
        `)
        .get(d.project, d.key, d.run, d.subject, d.criterion, d.id),
    humanGate: (r: Run) =>
      raw
        .query<Pick<DecisionRow, 'verdict'>, Bind>(`
          SELECT verdict FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND by = 'human'
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run),
    // The decide model's answers on question q (its recorded set), the newest 200.
    fastOn: (project: string, q: string) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND question = ?
          ORDER BY id DESC
          LIMIT 200
        `)
        .all(project, q),
    advised: (r: Run) =>
      raw
        .query(`
          SELECT 1 FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND question IS NOT NULL
        `)
        .get(r.project, r.key, r.run),
    // The decide model's latest answer on question id at the run's gate.
    gateAnswer: (project: string, key: string, run: number, id: string) =>
      raw
        .query<Pick<DecisionRow, 'verdict' | 'p'>, Bind>(`
          SELECT verdict, p FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND question = ?
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(project, key, run, id),
    listDecisions: (project: string | undefined) => {
      const w = whereOf(project)
      // decide's answers on the current run of an item still on the line: the journal's older ones never read here.
      const fastLive = `question IS NOT NULL AND EXISTS (
            SELECT 1 FROM factory_items i
            WHERE i.project = factory_decisions.project AND i.key = factory_decisions.key
              AND i.run = factory_decisions.run AND i.state NOT IN (${sqlIn(OFF_LINE)})
          )`
      return raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          ${w[0] ? `${w[0]} AND` : 'WHERE'} (pending = 1 OR outcome IN (${sqlIn(LISTED_OUTCOMES)}) OR (${fastLive}))
          ORDER BY id
        `)
        .all(...w[1])
    },
    decisionsOf: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<DecisionRow, Bind>(`SELECT * FROM factory_decisions ${w[0]} ORDER BY id DESC`).all(...w[1])
    },
    // The journal since (FactoryMetrics decisions), a decision each: the matters decide settled (its answers in effect
    // on one ask), the product's in effect, the human's (their own, or a confirm or reject of the product's); decide's
    // answers not admitted on a matter the line decided (shadow; advice on the human's own go is none), and decide's
    // dollars, its evals' too.
    journalSince: (project: string, since: number) =>
      raw
        .query<{ decide: number; product: number; you: number; shadow: number; usd: number }, Bind>(`
          SELECT
            count(DISTINCT CASE WHEN question IS NOT NULL AND outcome = 'applied' THEN ${MATTER} END) AS decide,
            count(*) FILTER (WHERE by LIKE 'product:%' AND outcome = 'applied') AS product,
            count(*) FILTER (WHERE by = 'human' OR outcome IN ('confirmed', 'rejected')) AS you,
            count(*) FILTER (WHERE question IS NOT NULL AND outcome = 'shadow' AND advice = 0) AS shadow,
            coalesce(sum(watch_usd) FILTER (WHERE question IS NOT NULL), 0)
            + (SELECT coalesce(sum(watch_usd), 0) FROM factory_watch_evals WHERE project = ?1 AND at >= ?2 AND question != '') AS usd
          FROM factory_decisions
          WHERE project = ?1 AND ts >= ?2
        `)
        .get(project, since)!,
    // The watch's and the decide model's dollars since.
    watchUsd: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(`
          SELECT
            (SELECT coalesce(sum(watch_usd), 0) FROM factory_decisions WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(watch_usd), 0) FROM factory_watch_evals WHERE project = ?1 AND at >= ?2) AS n
        `)
        .get(project, since)!.n,

    // factory_watch_evals: the watch's and the decide model's runs over their recorded sets.
    watchEvals: (project: string) =>
      raw
        .query<WatchEvalRow, Bind>(`
          SELECT * FROM factory_watch_evals
          WHERE project = ? AND question = '' AND done = 1
          ORDER BY at DESC, rowid DESC
          LIMIT 2
        `)
        .all(project),
    decideEval: (project: string, q: string) =>
      raw
        .query<WatchEvalRow, Bind>(`
          SELECT * FROM factory_watch_evals
          WHERE project = ? AND question = ? AND done = 1
          ORDER BY at DESC, rowid DESC
          LIMIT 1
        `)
        .get(project, q),
    // An eval made as it starts: its rowid. q: the decide model's question, '' the watch's.
    putEval: (project: string, model: string, weekly: boolean, q: string) =>
      raw
        .query(`
          INSERT INTO factory_watch_evals (project, model, n, agree, at, weekly, question)
          VALUES (?, ?, 0, 0, ?, ?, ?)
        `)
        .run(project, model, Date.now(), weekly ? 1 : 0, q).lastInsertRowid,
    addEvalUsd: (row: number | bigint, usd: number) =>
      raw.query('UPDATE factory_watch_evals SET watch_usd = watch_usd + ? WHERE rowid = ?').run(usd, row),
    evalDone: (row: number | bigint, n: number, agree: number, at: number) =>
      raw
        .query('UPDATE factory_watch_evals SET n = ?, agree = ?, at = ?, done = 1 WHERE rowid = ?')
        .run(n, agree, at, row),
  }
}
export type FactoryStore = ReturnType<typeof createFactoryStore>
