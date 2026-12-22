import { prOfWhy } from '../hostd/factory-policy.ts'
import { asksOf, waitsOf, type WaitFacts } from '../hostd/factory-waits.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
// A ticket on the line for the lane tests (client, app, TUI), and factoryItem, the mock's and the tests' items: DD-29, run 1 dropped after a failed review, run 2
// building after another, its builder asking the human; blocked by DD-27 (open) and DD-28 (done).
import {
  type AgentKind,
  FACTORY_CLASSES,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  LINE,
  type LineFacts,
  type Place,
  type ItemChat,
  type LineProject,
  type Project,
  type ProjectId,
  type Session,
  type SessionId,
  type Standing,
  standingAt,
  type StepId,
  type StepRow,
  stepsOf,
  type Workspace,
} from '../protocol.ts'
import type { Category, Ticket, TicketView } from '../tickets.ts'
import { fmt, type FmtCtx } from './fmt.ts'
import type { HostState } from './types.ts'

const T0 = Date.UTC(2026, 10, 3, 11, 0)
export const tk = (key: string, title: string, state: string, category: Category): Ticket => ({
  key,
  title,
  url: `https://example.atlassian.net/browse/${key}`,
  tracker: 'jira',
  state,
  category,
  updatedAt: new Date(T0).toISOString(),
})

export const view: TicketView = {
  ticket: tk('DD-29', 'Flakes under load', 'In Progress', 'started'),
  body: [
    'Four tests fail on timing under a full run.',
    '',
    '- [x] tui-palette esc hint',
    '- [x] new-chat form click',
    '- [ ] factory review',
    '',
    '## Acceptance criteria',
    '- [ ] Two consecutive full runs green',
    '- [ ] No timeout raised above 5 s',
    '- [ ] A regression test reproduces the leak',
    '- [ ] CI green on the reviewed sha',
  ].join('\n'),
  comments: [],
  parent: 'DD-25',
  fetchedAt: T0,
  blockedBy: [
    tk('DD-27', 'pr.test.ts over 5 s per test', 'In Progress', 'started'),
    tk('DD-28', 'test hostds outlive a killed run', 'Done', 'done'),
  ],
  children: [
    tk('DD-41', 'Split pr.test.ts by fixture', 'In Progress', 'started'),
    tk('DD-42', 'Harness waits on events', 'Done', 'done'),
  ],
  blocks: [tk('DD-38', 'Merge and release by rule', 'To Do', 'todo')],
  related: [tk('DD-26', 'Red main', 'Done', 'done')],
}

export const logRow = (
  run: number,
  m: number,
  from: Place | null,
  to: Place,
  reason: string | null = null,
  key = 'DD-29',
): FactoryLog => ({
  project: asProjectId('p1'),
  key,
  run,
  ts: T0 + m * 60_000,
  from,
  to,
  reason,
  by: null,
  p: null,
})
export const log: FactoryLog[] = [
  logRow(1, 0, null, 'queued'),
  logRow(1, 2, 'queued', 'build'),
  logRow(1, 30, 'build', 'check'),
  logRow(1, 31, 'check', 'review'),
  logRow(1, 40, 'review', 'build', 'review failed c3'),
  logRow(1, 45, 'build', 'dropped', 'by the human'),
  logRow(2, 60, null, 'queued'),
  logRow(2, 62, 'queued', 'build'),
  logRow(2, 80, 'build', 'check'),
  logRow(2, 81, 'check', 'review'),
  logRow(2, 90, 'review', 'build', 'review failed c3'),
  logRow(2, 91, 'build', 'build', 'asks human'),
]

// An item as the mock holds it: with the facts its waits and chats come of, as hostd's row. session, agent: its
// builder's (agent alone: the human's pick); reviewer, reviewerAgent, fallback: its seat's reviewer's.
export type LineItem = Omit<FactoryItem, 'steps' | 'waits' | 'chats' | 'pick' | 'pr'>
  & Omit<WaitFacts, 'chats' | 'pick' | 'asks'> & {
    asked: string | null
    session: SessionId | null
    reviewer: SessionId | null
    agent: AgentKind | null
    reviewerAgent: AgentKind | null
    fallback: AgentKind | null
  }
// Its place as a row's fields, for a lineItem's o. step: where a held one stands.
export const stand = (p: Place, step: StepId = 'build'): Standing & { hold: 0 | 1 } =>
  p === 'hold' ? { ...standingAt(step), hold: 1 } : { ...standingAt(p), hold: 0 }
// hostd's lineFacts of it, its project's rules from its settings.
export const factsIn = (i: LineItem, rules: { check: boolean; merge: boolean }): LineFacts => ({
  doc: !!i.doc,
  plan: i.step === 'plan' || !!FACTORY_CLASSES[i.class ?? '']?.plan,
  reviewers: i.limits.reviewers,
  ...rules,
  about: {
    kind: i.kind,
    class: i.class ?? null,
    source: i.source,
    labels: [],
    parent: i.parent,
    priority: null,
    touches: () => false,
    lines: null,
    steps: {},
    facts: {},
  },
})
// It as the wire has it. merges, decision: its project's and its run's, as the list holds them. check: its
// project has one; line: its project's.
export const shownItem = (
  i: LineItem,
  {
    check = true,
    line = LINE,
    ...o
  }: Partial<Pick<WaitFacts, 'merges' | 'decision'> & { check: boolean; line: readonly StepRow[] }> = {},
): FactoryItem => {
  const {
    hold: _o,
    advice: _z,
    own: _n,
    holdWhy: _y,
    asked: _q,
    ver: _v,
    busy: _b,
    asking: _a,
    dispute: _d,
    ask: _k,
    watch: _w,
    report: _r,
    defect: _f,
    blocked: _l,
    waitUntil: _u,
    limit: _m,
    merges: _h,
    mergeWhy: _g,
    releaseWhy: _e,
    decision: _c,
    session,
    reviewer,
    agent,
    reviewerAgent,
    fallback,
    ...rest
  } = i
  const chats: ItemChat[] = [
    ...(session ? [{ role: 'builder' as const, seat: 0, session, agent: agent ?? 'claude' }] : []),
    ...(reviewer || reviewerAgent
      ? [
          {
            role: 'reviewer' as const,
            seat: i.review?.seat ?? 0,
            agent: reviewerAgent ?? 'codex',
            ...(reviewer && { session: reviewer }),
            ...(fallback && { fallback }),
          },
        ]
      : []),
  ]
  const pick = session ? undefined : (agent ?? undefined),
    pr = prOfWhy(i.why)
  return {
    ...rest,
    steps: stepsOf(
      i,
      {
        ...factsIn(i, { check, merge: o.merges ?? i.merges }),
        verdict: i.verdict?.pass ?? null,
        checkFailed: i.why?.code === 'checkFailed',
      },
      line,
    ),
    chats,
    ...(pick && { pick }),
    ...(pr && { pr }),
    waits: waitsOf({ ...i, ...o, asks: asksOf(i, line), chats, pick }),
  }
}
// A fresh run's item, nothing spent or asked (the mock's, the lane tests'); o sets the rest. factoryItem: on the wire.
export const factoryItem = (...p: Parameters<typeof lineItem>): FactoryItem => shownItem(lineItem(...p))
export const lineItem = (
  project: ProjectId,
  key: string,
  place: Place,
  ts: number,
  o: Partial<LineItem> = {},
): LineItem => ({
  project,
  key,
  ...stand(place),
  advice: null,
  own: null,
  holdWhy: null,
  asked: null,
  kind: 'code',
  result: null,
  writes: null,
  prompt: `${key}: fix it`,
  attempts: 0,
  turns: 0,
  stall: 0,
  costUsd: 0,
  workspace: null,
  session: null,
  reviewer: null,
  agent: null,
  reviewerAgent: null,
  fallback: null,
  why: null,
  run: 1,
  ver: 1,
  busy: false,
  watch: null,
  ask: null,
  asking: null,
  dispute: null,
  waitUntil: null,
  limit: null,
  merges: false,
  mergeWhy: null,
  releaseWhy: null,
  decision: null,
  heldUntil: null,
  source: 'human',
  spawnedFrom: null,
  parent: null,
  parentTitle: null,
  url: null,
  blockedBy: [],
  blocked: false,
  acceptor: 'human',
  acceptedBy: null,
  report: false,
  defect: null,
  maxUsd: null,
  maxTurns: null,
  class: null,
  classBy: null,
  limits: { maxUsd: 10, maxTurns: 30, reviewers: 1 },
  rank: 5,
  createdAt: ts,
  updatedAt: ts,
  ...o,
})

export const item = (o: Partial<LineItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p1'), 'DD-29', 'build', T0, {
    prompt: `DD-29: Flakes under load\n\n${view.body}`,
    attempts: 1,
    turns: 12,
    costUsd: 1.3,
    run: 2,
    verdict: {
      run: 2,
      round: 1,
      sha: 'a1b2c3d',
      pass: false,
      ts: T0 + 90 * 60_000,
      notes: '',
      criteria: [
        { id: 'c1', text: '[ ] Two consecutive full runs green', pass: true, evidence: 'two logs' },
        { id: 'c2', text: '[ ] No timeout raised above 5 s', pass: true, evidence: 'diff' },
        {
          id: 'c3',
          text: '[ ] A regression test reproduces the leak',
          pass: false,
          evidence: 'no test fails on the old code',
        },
        {
          id: 'c5',
          text: 'tests and checks are not weakened (no stubs, skips, return true)',
          pass: true,
          evidence: 'none skipped',
        },
      ],
    },
    asking: { to: 'human', question: 'Fork the harness or patch bun?', ts: T0 + 91 * 60_000 },
    blockedBy: ['DD-27', 'DD-28'],
    updatedAt: T0 + 91 * 60_000,
    ...o,
  })

export const lineProject = (o: Partial<LineProject> = {}): LineProject => ({ held: 0, week: 0, mergeQueue: [], ...o })

// A decision on an item's matter (factory.list's decisions): the gate's of DD-1 in p1, run 1, by default.
export const decision = (o: Partial<FactoryDecision> = {}): FactoryDecision => ({
  id: 1,
  project: asProjectId('p1'),
  key: 'DD-1',
  run: 1,
  subject: 'gate',
  matter: 'm',
  verdict: null,
  reason: null,
  text: null,
  by: 'product:pm',
  watch: null,
  outcome: 'applied',
  pending: false,
  watchUsd: 0,
  ts: 0,
  updatedAt: 0,
  revises: null,
  ...o,
})
// Decide's unsure answer on the gate's class: no product asked, the go is the human's (DD-165).
export const unsureClass = (o: Partial<FactoryDecision> = {}) =>
  decision({ by: 'decide:typesafe', outcome: 'unsure', question: 'class', verdict: 'standard', p: 0.65, ...o })

// The line chats' kind lines (DD-173), of DD-29 (item) in project p1, from base (any chat): its builder b1 in review
// round 2 with a seat of 3 passed, asking the architect; its reviewer 2 (r2); the architect's role chat (a1); a review's
// reviewer of b1 (c1).
export function kindChats(base: Session) {
  const ws = { ...base.workspace, projectId: asProjectId('p1'), branch: 'dd-29-flakes' },
    chat = (id: string, o: Partial<Session>): Session => ({ ...base, id: asSessionId(id), workspace: ws, ...o }),
    b1 = asSessionId('b1'),
    title = 'DD-29 Flakes under load'
  const builder = chat('b1', {
    kind: 'builder',
    title,
    asking: {
      kind: 'question',
      by: 'role',
      who: 'architect',
      id: String(T0),
      since: T0,
      text: 'v1 columns?',
      project: ws.projectId,
      key: 'DD-29',
    },
  })
  const reviewer = chat('r2', {
    kind: 'reviewer',
    itemReviewOf: b1,
    title: `reviewer 2: ${title}`,
    check: { round: 2, pass: null },
  })
  const role = chat('a1', { kind: 'role', role: 'architect', title: 'architect' })
  const check = chat('c1', {
    kind: 'reviewer',
    reviewOf: b1,
    title: `review: ${title}`,
    check: { round: 1, pass: false },
  })
  return {
    builder,
    reviewer,
    role,
    check,
    all: [builder, reviewer, role, check],
    item: item({ ...stand('review'), session: b1, review: { round: 2, seat: 1, seats: 3 }, asking: null }),
  }
}

// A card's cells as one line of monospace text, for the tests to read: "BUILD     WAIT claude  probe 14:40".
export const fmtText = (i: FactoryItem, x?: FmtCtx) => {
  const f = fmt(i, x)
  return [f.phase.padEnd(8), f.cond && [f.cond, f.obj].filter(Boolean).join(' '), f.detail].filter(Boolean).join('  ')
}

// A host's rows as hostd lists them: a git project, its worktree workspace, a chat in it, and the host with them.
export const project = (id: string, path: string, o: Partial<Project> = {}): Project => ({
  id: asProjectId(id),
  path,
  name: path.split('/').pop()!,
  git: true,
  createdAt: 0,
  trustMode: 'ask',
  trustColor: 'grey',
  origin: null,
  approvedOrigin: null,
  layout: 'workspaces',
  ...o,
})
export const workspace = (id: string, p: Project, o: Partial<Workspace> = {}): Workspace => ({
  id: asWorkspaceId(id),
  projectId: p.id,
  name: id,
  repoPath: p.path,
  dir: `${p.path}/${id}`,
  mode: 'worktree',
  branch: id,
  baseBranch: null,
  ...o,
})
export const session = (id: string, w: Workspace, o: Partial<Session> = {}): Session => ({
  id: asSessionId(id),
  agent: 'claude',
  kind: 'chat',
  agentSessionId: null,
  status: 'idle',
  permission: 'ask',
  title: id,
  lastSeq: 0,
  replySeq: 0,
  createdAt: 0,
  workspace: w,
  ...o,
})
export const hostState = (
  name: string,
  projects: Project[],
  workspaces: Workspace[] = [],
  sessions: Session[] = [],
): HostState => ({ name, connected: true, projects, workspaces, sessions })
