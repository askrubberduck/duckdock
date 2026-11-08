import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defaultNamed, DUCKS } from '../hostd/db.ts'
import { handoffText, handoffTitle } from '../hostd/handoff.ts'
import { checkImages } from '../hostd/images.ts'
import { checkHost, checkProject, effective, merge, SECRET_NAME, trustColor, trustState } from '../hostd/settings.ts'
import { periodOf } from '../hostd/usage.ts'
// In-memory Client for developing the TUI without hostd. Selected with DUCKDOCK_MOCK=1.
import {
  otherAgent,
  settled,
  midTurn,
  canMove,
  factoryOf,
  FACTORY_DEFAULTS,
  FACTORY_JUDGMENTS,
  FACTORY_PROTECTED,
  FACTORY_KINDS,
  GATE,
  HELD,
  OFF_LINE,
  classLimits,
  factoryClasses,
  originKey,
  PLAN_AGENTS,
  RUNNING,
  secretNames,
  VERSION,
} from '../protocol.ts'
import type {
  Account,
  AgentEvent,
  FactoryAdmission,
  FactoryDecision,
  FactoryItem,
  FactoryLesson,
  FactoryLog,
  FactoryState,
  FactoryVerdict,
  AgentKind,
  AgentOption,
  ImageMime,
  ImageRef,
  AgentUsage,
  BlobInfo,
  HostSettings,
  HostStatus,
  Method,
  ModelInfo,
  MovedChat,
  Params,
  PrCheck,
  Project,
  ProjectSettings,
  PullRequest,
  Result,
  Review,
  Session,
  SessionEvent,
  SessionStatus,
  SettingsSource,
  Trust,
  UsageReport,
  UsageRow,
  Workspace,
} from '../protocol.ts'
import { wilson } from '../stats.ts'
import {
  acceptanceOf,
  draftOf,
  kindOfBody,
  onLineOf,
  readyRowOf,
  type Status,
  type Ticket,
  type TicketView,
} from '../tickets-shared.ts'
import type { Tickets } from '../tickets.ts'
import type { CheckStep } from './deploy.ts'
import { factoryItem } from './lane-fixture.ts'
import { escapable } from './lane.ts'
import { aliasOf, blockError, extra, kv, type Resolved } from './sshconfig.ts'
import type { Client, ClientUpdate, HostState } from './types.ts'

type Step = [delayMs: number, e: AgentEvent]
const todoList = (done: number): AgentEvent => ({
  type: 'todos',
  items: ['Read the handler', 'Fix the guard', 'Run the tests'].map((text, i) => ({
    text,
    status: i < done ? 'done' : i === done ? 'active' : 'pending',
  })),
})

const PATCH_BRANCH = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,5 +1,9 @@
 import { serve } from "bun";
+import { log } from "./log.ts";
 
 serve({
-  fetch: () => new Response("hi"),
+  fetch: (req) => {
+    log(req.url);
+    return new Response("hi");
+  },
 });
diff --git a/src/log.ts b/src/log.ts
new file mode 100644
--- /dev/null
+++ b/src/log.ts
@@ -0,0 +1,3 @@
+export function log(msg: string) {
+  console.log(new Date().toISOString(), msg);
+}
`
const PATCH_TURN = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,3 +1,4 @@
 # demo
 
-A demo.
+A demo server.
+Logs every request.
`

function stat(patch: string) {
  return patch
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => {
      const lines = chunk.split('\n')
      return {
        path: lines[0]!.split(' b/')[1] ?? '',
        added: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
        removed: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
      }
    })
}

// Shaped like real listings (adapters/fixtures/*-models.json, opencode-providers.json).
const E = ['low', 'medium', 'high', 'xhigh', 'max']
const MODELS: Record<AgentKind, ModelInfo[]> = {
  claude: [
    { id: 'opus', name: 'Opus 5.5', efforts: E, isDefault: true, fast: 'fast' },
    { id: 'fable', name: 'Fable 5.1', efforts: E },
    { id: 'sonnet', name: 'Sonnet 5.5', efforts: E },
    { id: 'haiku', name: 'Haiku 5.5', efforts: E },
    { id: 'claude-opus-4-6', name: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', efforts: [] },
  ],
  codex: [
    {
      id: 'gpt-6.1-sol',
      name: 'GPT-6.1-Sol',
      efforts: [...E, 'ultra'],
      defaultEffort: 'medium',
      isDefault: true,
      fast: 'priority',
    },
    { id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: [...E, 'ultra'], defaultEffort: 'low' },
    { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: E, defaultEffort: 'medium' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', efforts: [...E, 'ultra'], defaultEffort: 'medium' },
  ],
  opencode: [
    {
      id: 'openai/gpt-5.6-terra-pro',
      name: 'GPT-5.6 Terra Pro',
      provider: 'OpenAI',
      efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    },
    { id: 'openai/gpt-5.4', name: 'GPT-5.4', provider: 'OpenAI', efforts: ['none', 'low', 'medium', 'high', 'xhigh'] },
    { id: 'opencode/big-pickle', name: 'Big Pickle', provider: 'OpenCode', efforts: [] },
    { id: 'opencode/cat-jam-free', name: 'Cat Jam Free', provider: 'OpenCode', efforts: E },
  ],
  antigravity: [
    { id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)', efforts: [] },
    { id: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash (Medium)', efforts: [] },
  ],
}
// local: opencode without a login sees only its free models (then one provider: its default is known).
const modelsOf = (host: string, agent: AgentKind): Result<'agent.models'> => {
  if (host !== 'local' && agent !== 'claude')
    return { models: [], error: `${agent} executable not found on PATH`, fetchedAt: Date.now() }
  const models =
    host === 'local' && agent === 'opencode'
      ? MODELS.opencode
          .filter((m) => m.provider === 'OpenCode')
          .map((m) => (m.id === 'opencode/big-pickle' ? { ...m, isDefault: true } : m))
      : MODELS[agent]
  return { models, ...(OPTIONS[agent] && { options: OPTIONS[agent] }), fetchedAt: Date.now() }
}
const OPTIONS: Partial<Record<AgentKind, AgentOption[]>> = {
  claude: [
    {
      id: 'agent',
      name: 'Agent',
      values: [
        { id: 'code-reviewer', name: 'code-reviewer', description: 'Reviews diffs for bugs' },
        { id: 'Explore', name: 'Explore', description: 'Read-only search' },
      ],
    },
    {
      id: 'outputStyle',
      name: 'Output style',
      values: ['default', 'Explanatory', 'Learning'].map((s) => ({ id: s, name: s })),
      default: 'default',
    },
  ],
  opencode: [
    {
      id: 'agent',
      name: 'Agent',
      values: [
        { id: 'build', name: 'build' },
        { id: 'plan', name: 'plan', description: 'Disallows all edit tools' },
      ],
      default: 'build',
    },
  ],
}

// Plan limits as the adapters map them (fixtures: claude-usage.json, codex-rate-limits.json).
const HOUR = 3600_000
const usageOf = (host: string, agent: AgentKind): AgentUsage => {
  const at = (h: number) => Math.round((Date.now() + h * HOUR) / 60_000) * 60_000
  if (host !== 'local')
    return {
      windows: [],
      error: agent === 'claude' ? 'not signed in' : `${agent} executable not found on PATH`,
      fetchedAt: Date.now(),
    }
  if (agent === 'claude')
    return {
      account: { kind: 'subscription', plan: 'max', email: 'me@example.com' },
      windows: [
        { label: '5h', usedPercent: 42, resetsAt: at(2.3) },
        { label: 'week', usedPercent: 61, resetsAt: at(90) },
        { label: 'week:Fable', usedPercent: 18, resetsAt: at(90) },
      ],
      credits: { used: 12.4, limit: 50, currency: 'USD', source: 'claude extra usage' },
      fetchedAt: Date.now() - 120_000,
    }
  if (agent === 'codex')
    return {
      account: { kind: 'subscription', plan: 'plus', email: 'me@example.com' },
      windows: [
        { label: '5h', usedPercent: 23, resetsAt: at(4) },
        { label: 'week', usedPercent: 87, resetsAt: at(51) },
      ],
      credits: { balance: '120', unlimited: false, source: 'codex' },
      fetchedAt: Date.now(),
    }
  return { windows: [], error: 'no usage API for opencode', fetchedAt: Date.now() }
}

// demo's PRs: a stack main <- #41 <- #42 (workspace a3f9's branch) <- #43, a lone PR, a fork PR and a merged one.
const ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString()
const pr = (number: number, head: string, base: string, title: string, o: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title,
  url: `https://github.com/me/demo/pull/${number}`,
  author: 'me',
  head,
  base,
  state: 'open',
  draft: false,
  crossRepo: false,
  review: null,
  checks: 'pass',
  mergeable: 'clean',
  updatedAt: ago(number - 40),
  ...o,
})
const DEMO_PRS: PullRequest[] = [
  pr(41, 'feat/logger', 'main', 'Add a logger module', { review: 'approved' }),
  pr(42, 'dd/a3f9', 'feat/logger', 'Log every request', {
    checks: 'pending',
    mergeable: 'blocked',
    review: 'required',
  }),
  pr(43, 'feat/log-rotate', 'dd/a3f9', 'Rotate log files', { draft: true, checks: 'fail', mergeable: 'blocked' }),
  pr(44, 'fix/readme', 'main', 'Fix README typos', { checks: null }),
  pr(45, 'patch-1', 'main', 'Support Windows paths', { crossRepo: true, author: 'someone', mergeable: 'conflict' }),
  pr(40, 'dd/old-cleanup', 'main', 'Remove dead code', {
    state: 'merged',
    checks: null,
    mergeable: 'unknown',
    mergedAt: ago(30),
  }),
  // the Work board: ENG-151's PR without a workspace (in review), and a done ticket's (merged; the tracker lists it no more)
  pr(46, 'me/eng-151-rate-limit-the-webhook-endpoint', 'main', 'Rate-limit the webhook endpoint', {
    checks: 'pending',
    review: 'required',
  }),
  pr(39, 'eng-137-session-cookie-flags', 'main', 'Harden the session cookie flags', {
    state: 'merged',
    checks: null,
    mergeable: 'unknown',
    mergedAt: ago(52),
  }),
]

// Tickets for the Ticket source, badge and tab, whatever trackers.json says.
const ticket = (
  key: string,
  title: string,
  state: string,
  category: Ticket['category'],
  h: number,
  o: Partial<Ticket> = {},
): Ticket => ({
  key,
  title,
  state,
  category,
  tracker: key.startsWith('API') ? 'jira' : 'linear',
  assignee: 'Me',
  updatedAt: ago(h),
  url: key.startsWith('API')
    ? `https://acme.atlassian.net/browse/${key}`
    : `https://linear.app/acme/issue/${key.toLowerCase()}`,
  ...o,
})
const MOCK_TICKETS: Ticket[] = [
  ticket('ENG-142', 'Fix the login redirect loop', 'In Progress', 'started', 2, {
    priority: 2,
    branch: 'eng-142-fix-login-redirect',
  }),
  ticket('ENG-151', 'Rate-limit the webhook endpoint', 'Todo', 'todo', 5, {
    priority: 3,
    branch: 'me/eng-151-rate-limit-the-webhook-endpoint',
  }),
  ticket('API-88', 'Paginate the audit log export', 'To Do', 'todo', 26),
  ticket('API-91', 'Retry failed payouts', 'In Review', 'started', 50),
]
// A ticket's view, as the tracker would give it (the line's mock reads it too, for factory.enqueue): with the edits
// made (mockTickets' edit), then those made elsewhere, as <DUCKDOCK_HOME>/duckdock-mock/tracker.json has them
// ({key: {title?, body?}}: a test's stand-in for someone else's write).
const mockEdits = new Map<string, { title?: string; body?: string }>()
const mockView = (key: string): TicketView => {
  let ext: { title?: string; body?: string } | undefined
  try {
    ext = JSON.parse(readFileSync(join(process.env.DUCKDOCK_HOME ?? '', 'duckdock-mock', 'tracker.json'), 'utf8'))[key]
  } catch {}
  const e = { ...mockEdits.get(key), ...ext },
    v = baseView(key)
  return {
    ...v,
    ticket: { ...v.ticket, ...(e.title !== undefined && { title: e.title }) },
    ...(e.body !== undefined && { body: e.body }),
  }
}
const baseView = (key: string): TicketView => {
  // an epic a breakdown filled: not in the listing (not assigned), its children are
  if (key === 'ENG-150')
    return {
      ticket: ticket('ENG-150', 'Webhooks you can trust', 'In Progress', 'started', 30),
      body: 'Signed, rate-limited, retried webhooks.',
      comments: [],
      children: MOCK_TICKETS.slice(0, 2),
      fetchedAt: Date.now(),
    }
  // done: the listing has it no more (open tickets only), its merged PR's card still reads it
  if (key === 'ENG-137')
    return {
      ticket: ticket('ENG-137', 'Harden the session cookie flags', 'Done', 'done', 52),
      body: 'Set `Secure`, `HttpOnly` and `SameSite=Lax` on the session cookie.',
      comments: [{ author: 'Dana', body: 'Shipped in #39.', createdAt: ago(50) }],
      fetchedAt: Date.now(),
    }
  const x = MOCK_TICKETS.find((t) => t.key === key)
  // a factory item's ticket the listing has not (another assignee's): its page reads it
  if (!x && /^ENG-16\d$/.test(key))
    return {
      ticket: ticket(key, 'Export the audit log', 'In Progress', 'started', 20),
      body: '## Acceptance criteria\n- [ ] the export has every column',
      comments: [],
      fetchedAt: Date.now(),
    }
  if (!x) throw new Error(`linear: no issue ${key}`)
  const body = `Kind: code\n\nUsers who sign in from a deep link land on \`/login\` again.\n\n- Repro: open \`/settings\` signed out\n- Expected: back to \`/settings\` after sign-in\n\n## Acceptance criteria\n- a deep link signed out lands back on its page after sign-in`
  return {
    ticket: x,
    body,
    priority: x.priority === 2 ? 'High' : 'Medium',
    labels: ['auth', 'web'],
    reporter: 'Dana',
    createdAt: ago(72),
    comments: [
      { author: 'Dana', body: 'Seen on Safari too.', createdAt: ago(30) },
      { author: 'Me', body: 'Looks like the `next` param is dropped.', createdAt: ago(3) },
    ],
    ...(key === 'ENG-151' && { blockedBy: [MOCK_TICKETS[0]!] }),
    ...(MOCK_TICKETS.slice(0, 2).includes(x) && { parent: 'ENG-150', parentTitle: 'Webhooks you can trust' }),
    fetchedAt: Date.now(),
  }
}
const MOCK_STATUSES: Status[] = [
  { id: 's1', name: 'Todo', category: 'todo' },
  { id: 's2', name: 'In Progress', category: 'started' },
  { id: 's3', name: 'Done', category: 'done' },
]
export const mockTickets = (): Tickets => ({
  list: async (_origin?: string, q = '') => ({
    tickets: MOCK_TICKETS.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(q.trim().toLowerCase())),
    fetchedAt: Date.now(),
  }),
  view: async (key: string) => mockView(key),
  test: async () => ({ user: 'Me (mock)' }),
  comment: async () => ({ id: 'mock' }),
  link: async () => ({}),
  edit: async (key: string, e: { title?: string; body?: string }) => (
    mockEdits.set(key, { ...mockEdits.get(key), ...e }),
    {}
  ),
  release: async (_key: string, version: string) => ({ version }),
  move: async (_key: string, to: 'started' | 'done') => ({ state: to === 'done' ? 'Done' : 'In Progress' }),
  statuses: async () => MOCK_STATUSES,
  moveTo: async (_key: string, status: string) => ({
    state: MOCK_STATUSES.find((x) => x.id === status)?.name ?? 'Todo',
  }),
  mappedRepo: () => true,
  mapped: () => true,
  create: async (items) => ({
    created: items.map((x, i) => ({
      ref: x.ref,
      key: `ENG-${200 + i}`,
      url: `https://linear.app/acme/issue/eng-${200 + i}`,
    })),
  }),
  clear() {},
})

const rid = () => Math.random().toString(16).slice(2, 6)
// Paths under /notes stand for plain (non-git) folders. Every git project's origin is me/<name> on GitHub.
const project = (id: string, path: string): Project => {
  const name = path.split('/').pop()!,
    git = !path.includes('/notes')
  return {
    id,
    path,
    name,
    git,
    createdAt: Date.now(),
    trustMode: 'ask',
    trustColor: 'grey',
    origin: git ? `git@github.com:me/${name}.git` : null,
  }
}
// Folder tree for fs.list, the same on every host; "name*" is a git repo.
const TREE: Record<string, string[]> = {
  '/': ['Users', 'home', 'srv'],
  '/Users': ['me'],
  '/home': ['me'],
  '/srv': ['app*', 'data'],
  '/Users/me': ['code', 'notes', 'Documents', '.config'],
  '/Users/me/code': ['demo*', 'legacy*', 'web*', 'scratch', 'tools'],
  '/Users/me/code/tools': ['lint*', 'deploy*'],
  '/home/me': ['src', '.cache'],
  '/home/me/src': ['api*', 'worker*', 'sandbox'],
}
const HOME = (host: string) => (host === 'local' ? '/Users/me' : '/home/me')
const expand = (host: string, p: string) =>
  (p === '~' || p.startsWith('~/') ? HOME(host) + p.slice(1) : p).replace(/(.)\/+$/, '$1')
const entry = (p: string) =>
  (TREE[p.slice(0, p.lastIndexOf('/')) || '/'] ?? []).find((k) => k.replace('*', '') === p.split('/').pop())
const isGit = (p: string) => !!entry(p)?.endsWith('*')
let nextPort = 41000
const FILES = [
  'README.md',
  'package.json',
  'src/app.ts',
  'src/log.ts',
  'src/lib/util.ts',
  'assets/logo.png',
  'data/big.log',
]
// branch null: a folder workspace, on main in a git project.
function workspace(id: string, p: Project, branch: string | null): Workspace {
  return {
    id,
    projectId: p.id,
    name: branch ? id : p.name,
    repoPath: p.path,
    dir: branch ? `${p.path}/.duckdock/${id}` : p.path,
    mode: branch ? 'worktree' : 'folder',
    branch: branch ?? (p.git ? 'main' : null),
    baseBranch: null,
    port: (nextPort += 10),
  }
}
function session(
  id: string,
  agent: Session['agent'],
  status: SessionStatus,
  title: string,
  workspace: Workspace,
): Session {
  return {
    id,
    agent,
    agentSessionId: `${agent}-${id}-0000`,
    status,
    permission: 'ask',
    title,
    lastSeq: 0,
    createdAt: Date.now(),
    workspace,
  }
}

// speed: the scripted steps' pace, divided into their delays (tests set it to reach the demo's late steps sooner).
export const mockLimits = { speed: 1 }

// A few weeks of made-up usage, the same on every call: two accounts, three projects (one removed), some work outside.
const MOCK_ACCOUNTS: Account[] = [
  { id: 'me@example.com', agent: 'claude', kind: 'subscription', label: 'max', email: 'me@example.com' },
  { id: 'key:1a2b3c4d', agent: 'codex', kind: 'apiKey', label: 'openai', name: 'Work key' },
]
function usageReportOf(
  host: string,
  p: Params<'usage.report'>,
  names: Record<string, { name: string }> = {},
): UsageReport {
  const rows = new Map<string, UsageRow>()
  const projects = host === 'local' ? ['demo', 'notes', 'legacy'] : ['app', 'demo']
  for (let ts = p.from, i = 0; ts < p.to; ts += 86_400_000, i++) {
    const day = (i * 7 + host.length) % 11 // a quiet day now and then
    if (day === 3) continue
    for (const [j, name] of projects.entries()) {
      const a = MOCK_ACCOUNTS[(i + j) % 2]!,
        k = 1 + ((i * 3 + j * 5) % 7)
      const model = a.agent === 'claude' ? (j % 2 ? 'sonnet' : 'opus') : 'gpt-6.1-sol'
      const state = name === 'legacy' ? 'removed' : i % 9 === 0 && j === 1 ? 'external' : 'live'
      const period = periodOf(ts, p.by, p.tz),
        key = [period, name, a.id, model, state].join('|')
      const r =
        rows.get(key)
        ?? ({
          period,
          project: { id: state === 'external' ? null : name, name, path: `/Users/me/code/${name}` },
          agent: a.agent,
          account: a.id,
          model,
          state,
          sessions: 0,
          sessionIds: [],
          messages: 0,
          tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
          costUsd: 0,
          unpriced: false,
          estimated: a.kind === 'subscription',
          assumed: i < 4,
        } as UsageRow)
      for (let n = 0; n < 1 + (k % 3); n++) r.sessionIds.push(`${host}-${name}-${i}-${n}`)
      r.sessions = r.sessionIds.length
      r.messages += k * 6
      r.tokens.in += k * 12_000
      r.tokens.out += k * 4_100
      r.tokens.cacheRead += k * 180_000
      r.tokens.cacheWrite += k * 9_000
      if (model === 'gpt-6.1-sol' && i % 13 === 0) r.unpriced = true // a day of a model without a price
      else r.costUsd += k * (model === 'opus' ? 1.9 : 0.6)
      rows.set(key, r)
    }
  }
  const accounts = MOCK_ACCOUNTS.map((a) => ({
    ...a,
    ...(names[`${a.agent}:${a.id}`] && { name: names[`${a.agent}:${a.id}`]!.name }),
  }))
  return { rows: [...rows.values()], accounts, missing: host === 'local' ? 2 : 0, scanning: false }
}

export function createMockClient(): Client {
  const demo = { ...project('p1', '/Users/me/code/demo'), views: ['floorplan', 'graphify'] }
  const app = project('p2', '/srv/app')
  const wa = workspace('a3f9', demo, 'dd/a3f9')
  const wb = workspace('b004', demo, null)
  const wc = workspace('7c21', app, 'dd/7c21')
  const we = workspace('e441', demo, 'dd/e441') // default-named, its chat untitled: the first send names both
  const wf = workspace('f00d', demo, 'eng-142-fix-login-redirect') // MOCK_TICKETS' ENG-142
  wa.label = 'Request logging'
  wf.label = 'Fix the login redirect loop'
  wc.label = 'clean build dir'
  wa.setup = { state: 'ok', code: 0 }
  wc.setup = { state: 'failed', code: 1 } // shows the failed-setup flag
  const notes = project('p3', '/Users/me/notes')
  const wn = workspace('n001', notes, null)
  const legacy = project('p4', '/Users/me/code/legacy')
  const wl = workspace('l001', legacy, null)
  const wh = workspace('h1st', app, 'dd/h1st') // a long chat: older pages load on scroll (loadOlder)
  wh.label = 'Long refactor'
  // demo cloned on server-1 too (its origin in https form): the app shows one demo with both hosts' workspaces
  const demo2 = { ...project('p5', '/home/me/src/demo'), origin: 'https://github.com/me/demo.git' }
  const wd = workspace('d201', demo2, 'api-91-retry-failed-payouts') // MOCK_TICKETS' API-91: done with changes, no PR (Work's Needs you)
  wd.label = 'Benchmark on the big box'
  wd.diff = { added: 42, removed: 7, ahead: 2 }
  const hosts: HostState[] = [
    {
      name: 'local',
      connected: true,
      version: VERSION,
      projects: [demo, notes, legacy],
      workspaces: [wa, wb, we, wf, wn, wl],
      sessions: [
        {
          ...session('a3f9', 'claude', 'working', 'add request logging', wa),
          createdAt: Date.now() - 37 * 60_000,
          context: { used: 693_000, window: 1_000_000, compactAt: 963_000 },
          bg: 2, // bt1, bt2
          tasks: [
            {
              id: 'bt1',
              kind: 'bash',
              description: 'bun run dev --watch',
              status: 'running',
              startedAt: Date.now() - 12 * 60_000,
            },
            {
              id: 'bt2',
              kind: 'agent',
              description: 'Run the slow suite',
              tool: 'ag2',
              status: 'running',
              startedAt: Date.now() - 3 * 60_000,
            },
            {
              id: 'bt3',
              kind: 'bash',
              description: 'bun test',
              status: 'completed',
              startedAt: Date.now() - 20 * 60_000,
              endedAt: Date.now() - 19 * 60_000,
            },
          ],
        },
        { ...session('b004', 'codex', 'idle', 'explain build', wb), context: { used: 172_000, window: 200_000 } }, // warn
        { ...session('e441', 'claude', 'idle', 'e441', we), createdAt: Date.now() - 2 * HOUR },
        {
          ...session('f00d', 'codex', 'idle', 'Fix the login redirect loop', wf),
          createdAt: Date.now() - 5 * 24 * HOUR,
        },
        {
          ...session('f00e', 'claude', 'idle', 'Review the session cookie flags', wf),
          createdAt: Date.now() - 4 * 24 * HOUR,
        },
        { ...session('f00f', 'claude', 'idle', 'CSV speed', wf), createdAt: Date.now() - 4 * 24 * HOUR - 1000 },
        session('n001', 'claude', 'idle', 'summarise meeting notes', wn), // stays working
        session('l001', 'codex', 'idle', 'port to node 22', wl), // its turn fails
      ],
    },
    {
      name: 'server-1',
      connected: true,
      version: VERSION,
      projects: [app, demo2],
      workspaces: [wc, wh, wd],
      sessions: [
        { ...session('d201', 'codex', 'idle', 'Benchmark on the big box', wd), createdAt: Date.now() - 40 * 60_000 },
        {
          ...session('7c21', 'claude', 'working', 'clean build dir', wc),
          context: { used: 192_000, window: 200_000, compactAt: 167_000 },
        }, // err
        {
          ...session('h1st', 'claude', 'idle', 'Long refactor, many turns', wh),
          createdAt: Date.now() - 3 * 24 * HOUR,
        },
      ],
    },
  ]
  const H = (host: string) => hosts.find((h) => h.name === host)!
  const ws = (host: string, id: string) => {
    const w = H(host).workspaces.find((x) => x.id === id)
    if (!w) throw new Error(`no workspace ${host}/${id}`)
    return w
  }
  const dropWorkspace = (host: string, id: string) => {
    const h = H(host)
    for (const s of h.sessions) if (s.workspace.id === id) log.delete(s.id)
    h.sessions = h.sessions.filter((s) => s.workspace.id !== id)
    h.workspaces = h.workspaces.filter((w) => w.id !== id)
  }
  const log = new Map<string, SessionEvent[]>()
  const gone: Session[] = [] // removed chats: workspace.history offers them back
  const blob = (token: string) => join(tmpdir(), `dd-mock-blob-${token.replace(/[^\w-]/g, '')}`) // a file: the TUI's ticket edit opens it in $VISUAL
  const usage = new Map<string, AgentUsage>() // "host/agent", once a live update came
  const turns = new Map<string, number>()
  const listeners = new Set<(u: ClientUpdate) => void>()
  // local's factory line on demo (p1): no agents run, so items move only by the human's calls.
  const fItems: FactoryItem[] = [],
    fLog: FactoryLog[] = [],
    fHalted = new Set<string>(),
    fPaused = new Set<string>(),
    fDecisions: FactoryDecision[] = [],
    fAdmission: Record<string, FactoryAdmission> = {},
    fLessons: FactoryLesson[] = []
  // [factory.release]: the candidate (origin's main head) waiting for the human's sign-off (R5); signed: no longer offered.
  const fCandidate = 'a81f3c9e5d2b7046c1e8f9a3d5b7c2e40f6a8d19'
  let fSigned = false
  const fMove = (i: FactoryItem, to: FactoryState, reason: string | null) => {
    if (!canMove(i.state, to)) throw new Error(`factory item ${i.key} cannot go from ${i.state} to ${to}`)
    fLog.push({ project: i.project, key: i.key, run: i.run, ts: Date.now(), from: i.state, to, reason })
    Object.assign(i, { state: to, reason, updatedAt: Date.now() })
  }
  {
    const at = Date.now() - 40 * 60_000,
      item = (key: string, state: FactoryState, o: Partial<FactoryItem> = {}): FactoryItem =>
        factoryItem('p1', key, state, at, {
          url: key.startsWith('FP-') ? null : `https://linear.app/acme/issue/${key.toLowerCase()}`,
          ...o,
        })
    // An inspection: the task's criteria and the two fixed ones, one failed.
    const verdict = (round: number, pass: boolean): FactoryVerdict => ({
      run: 1,
      round,
      sha: '9e1c2b7a',
      pass,
      notes: pass ? '' : "Fine apart from the export's speed.",
      ts: at,
      criteria: [
        {
          id: 'c1',
          text: 'the export writes the v1 CSV columns',
          pass: true,
          evidence: 'bun test src/export.test.ts: 12 pass',
        },
        {
          id: 'c2',
          text: 'the export runs under 1 s for 10k rows',
          pass,
          evidence: pass ? 'timed 0.6 s on the fixture' : 'timed 1.8 s on the fixture',
        },
        { id: 'c3', text: 'legacy_id stays in the header', pass: true, evidence: 'read src/export.ts:41' },
        {
          id: 'c4',
          text: 'tests and checks are not weakened (no stubs, skips, return true)',
          pass: true,
          evidence: 'git diff: no test removed or skipped',
        },
        {
          id: 'c5',
          text: 'changes stay within the task (Out of scope untouched)',
          pass: true,
          evidence: 'git diff --stat: src/export.ts, src/export.test.ts',
        },
      ],
    })
    fItems.push(
      item('ENG-160', 'pr', {
        views: [
          { name: 'floorplan', state: 'ready', stage: 'accept' },
          { name: 'graphify', state: 'building', stage: 'accept' },
        ],
        turns: 6,
        costUsd: 1.84,
        reason: 'https://github.com/me/demo/pull/48',
        sha: '7c41d0e2a9b85f3361c0e4d7a2b9f8e1c5d3a604',
        signed: null,
        mergeWait: "waits for M6 (the human's accept on 7c41d0e2a9b8)",
      }),
      item('ENG-161', 'waiting-human', {
        workspace: 'w-eng-161',
        turns: 12,
        costUsd: 3.1,
        attempts: 2,
        reason: 'no commits after 2 retries',
        inspector: 'b004',
        verdict: verdict(2, false),
      }),
      item('ENG-162', 'queued', { blockedBy: ['ENG-157'], class: 'standard', classBy: 'default' }),
      item('ENG-158', 'merged', {
        turns: 9,
        costUsd: 2.4,
        run: 2,
        reason: '3f2a9c1e7b5d4f60a8c2e9d1b3f5a7c9e0d2b4f6',
        heldUntil: at + 7 * 86_400_000,
        releaseWait: `waits for R5 (the human's sign-off on ${fCandidate.slice(0, 12)})`,
      }),
      item('ENG-163', 'working', {
        turns: 3,
        costUsd: 0.6,
        session: 'a3f9',
        ask: {
          id: 'q1',
          ts: at,
          questions: [
            {
              text: 'Keep the old /login route as a redirect?',
              options: [{ label: 'Yes' }, { label: 'No' }],
              custom: true,
            },
          ],
        },
      }),
      item('ENG-157', 'kept', { turns: 5, costUsd: 1.2, reason: null }),
      // reverted in its window: it blocks the release (R2) till settled
      item('ENG-159', 'escaped', { turns: 4, costUsd: 0.9, reason: 'reverted in 5d1e0a9c', unsettled: true }),
      // the gate: a builder's proposal, untrusted text for the human to read
      item('FP-1', 'proposed', {
        views: [{ name: 'floorplan', state: 'building', stage: 'gate' }],
        source: 'agent',
        spawnedFrom: 'ENG-163',
        reason: 'no auto rule matches',
        prompt:
          'Extract the session store\n\nThe /login fix needs the session store out of the router first.\n\nAcceptance criteria:\n- the router no longer reads cookies',
      }),
      // a research item's document, waiting for the human's acceptance
      item('ENG-164', 'delivered', {
        kind: 'research',
        doc: true,
        turns: 2,
        costUsd: 0.9,
        prompt: 'ENG-164: why are logins slow?',
        result:
          '## Findings\n\n- The session lookup runs **twice** per request (`router.ts`).\n- p95 login: 840 ms, of it 610 ms in the lookup.\n\n## Recommendation\n\nCache the lookup per request.',
      }),
      // a dependent: queued till its blocker's commit is in main
      item('ENG-165', 'queued', { blockedBy: ['ENG-160'], blocked: true, reason: 'waits for ENG-160 (pr)' }),
      // a builder's question to the human (factory.ask), its role having given no answer; its builder: chat f00e (the
      // chat's ticket lane: pin, task card, the answer)
      item('ENG-166', 'working', {
        turns: 4,
        costUsd: 0.8,
        session: 'f00e',
        asking: {
          to: 'human',
          question: 'Should the export keep the v1 CSV columns, or may it drop `legacy_id`?',
          ts: at + 30 * 60_000,
          unanswered: 'architect',
        },
      }),
      // a builder's dispute of a criterion its inspection failed (factory_dispute), for the human's keep or drop; its
      // builder: chat f00f (the chat's ^a gives /factory's dispute block)
      item('ENG-167', 'working', {
        turns: 5,
        costUsd: 1.1,
        attempts: 1,
        session: 'f00f',
        dispute: {
          criterion: 'c2',
          text: 'the export runs under 1 s for 10k rows',
          why: 'The task fixes the CSV columns; speed is another ticket (ENG-150).',
          evidence: [
            'timed 1.8 s on the fixture',
            ...Array.from({ length: 40 }, (_, i) => `run ${i + 1}: ${(1.7 + (i % 3) / 10).toFixed(1)} s`),
            'median 1.8 s over 40 runs',
          ].join('\n'),
          ts: at + 35 * 60_000,
        },
      }),
      // a document a role accepted under role+report: the human sees it
      item('ENG-168', 'accepted', {
        kind: 'plan',
        doc: true,
        turns: 3,
        costUsd: 0.7,
        acceptor: 'role+report:architect',
        acceptedBy: 'role:architect',
        report: true,
        heldUntil: at + 7 * 86_400_000,
        reason: 'accepted by role:architect: covers the migration',
        prompt: 'ENG-168: plan the v2 export',
        result: '## Plan\n\n1. Add the v2 writer beside v1.\n2. Switch the default after a release.',
      }),
      // the product's go, no watch: the human confirms it; its go on a duplicate, blocked by the watch
      item('FP-2', 'proposed', {
        source: 'agent',
        spawnedFrom: 'ENG-163',
        reason: 'product suggests go',
        prompt: 'Extract the cookie parser\n\nThe store needs it as a module.',
      }),
      item('FP-3', 'proposed', {
        source: 'agent',
        spawnedFrom: 'ENG-166',
        reason: 'product go blocked by the watch (journal): a dupe',
        prompt: 'Cache the session lookup\n\nLogins look up the session twice.',
      }),
      // its second inspection under way; the first one's verdict stands meanwhile
      item('ENG-169', 'inspecting', {
        views: [
          {
            name: 'floorplan',
            state: 'failed',
            stage: 'accept',
            log: 'floorplan: node: command not found\nserve.mjs exited 127',
          },
        ],
        parent: 'ENG-150',
        parentTitle: 'Webhooks you can trust',
        turns: 7,
        costUsd: 1.6,
        attempts: 1,
        inspector: 'b004',
        verdict: verdict(1, false),
      }),
    )
    for (const i of fItems)
      fLog.push({ project: 'p1', key: i.key, run: 1, ts: at, from: null, to: i.state, reason: i.reason })
    const dec = (
      o: Partial<FactoryDecision> & Pick<FactoryDecision, 'key' | 'subject' | 'outcome'>,
    ): FactoryDecision => ({
      id: 0,
      project: 'p1',
      run: 1,
      matter: '',
      verdict: null,
      reason: null,
      text: null,
      by: 'product:pm',
      watch: null,
      pending: false,
      watchUsd: 0,
      ts: at,
      updatedAt: at,
      revises: null,
      ...o,
    })
    fDecisions.push(
      ...[
        dec({
          key: 'FP-0',
          subject: 'gate',
          outcome: 'applied',
          matter: 'Cache the session lookup',
          verdict: 'kill',
          reason: "the same as ENG-164's recommendation, done there",
          watch: { point: 'loop', answer: 'ok', p: 0.97, reason: 'all in order', model: 'typesafe' },
          watchUsd: 0.004,
        }),
        dec({
          key: 'ENG-150',
          subject: 'dispute',
          outcome: 'applied',
          by: 'human',
          matter: 'c3: the export streams rows',
          verdict: 'keep',
        }),
        dec({
          key: 'FP-2',
          subject: 'gate',
          outcome: 'confirm',
          pending: true,
          matter: 'Extract the cookie parser',
          verdict: 'go',
          reason: 'the store needs it; small and in scope of the goal',
        }),
        dec({
          key: 'FP-3',
          subject: 'gate',
          outcome: 'blocked',
          pending: true,
          matter: 'Cache the session lookup',
          verdict: 'go',
          reason: 'logins are slow',
          watchUsd: 0.006,
          watch: {
            point: 'journal',
            answer: 'no',
            p: 0.96,
            reason: 'FP-0, the same task, was killed as done in ENG-164',
            model: 'typesafe',
          },
        }),
      ].map((d, n) => ({ ...d, id: n + 1, ts: at + n * 60_000, updatedAt: at + n * 60_000 })),
    )
    // the product's revision of its kill, rejected by the human
    fDecisions.push({
      ...dec({
        key: 'FP-0',
        subject: 'gate',
        outcome: 'rejected',
        matter: 'Cache the session lookup',
        verdict: 'go',
        reason: 'ENG-164 left the cache out after all',
        revises: 1,
      }),
      id: 5,
      ts: at + 30_000,
      updatedAt: at + 30_000,
    })
    const model = 'typesafe'
    // the line's lessons: one active with its counts, two proposed for the human, one retired by its harm
    const lesson = (
      id: number,
      state: FactoryLesson['state'],
      text: string,
      helped = 0,
      harmed = 0,
    ): FactoryLesson => ({
      id,
      project: 'p1',
      text,
      state,
      helped,
      harmed,
      source: { key: 'ENG-157', run: 1 },
      ts: at,
      updatedAt: at,
    })
    fLessons.push(
      lesson(
        1,
        'active',
        'Run the login e2e suite before committing a router change: unit tests miss redirects.',
        3,
        0,
      ),
      lesson(2, 'retired', 'Mock the session store in router tests.', 0, 2),
      lesson(
        3,
        'proposed',
        'Keep an old route as a 301 for one release before removing it: clients cache the old URL.',
      ),
      lesson(4, 'proposed', "Never touch the CSV export's columns."),
    )
    fAdmission.p1 = { model, eval: { model, n: 10, agree: 9, at, weekly: false }, admitted: true, lost: false }
    fLog.push(
      ...[
        'asked architect: Keep the old /login route as a redirect, or drop it?',
        'answered by architect after 3m: Keep it one release as a 301; clients cache the old URL.',
      ].map((reason, n) => ({
        project: 'p1',
        key: 'ENG-163',
        run: 1,
        ts: at + (n + 1) * 3 * 60_000,
        from: 'working' as const,
        to: 'working' as const,
        reason,
      })),
      ...['asked architect: Should the export keep the v1 CSV columns?', 'to human: role gave no answer'].map(
        (reason, n) => ({
          project: 'p1',
          key: 'ENG-166',
          run: 1,
          ts: at + (n + 1) * 15 * 60_000,
          from: 'working' as const,
          to: 'working' as const,
          reason,
        }),
      ),
    )
  }
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u))
  const facMarks = new Map<string, string>() // by host: factory.list as last said
  {
    // h1st's history: 140 turns of 5 events (700), an hour apart, ending three days ago.
    const h1st = hosts[1]!.sessions.find((x) => x.id === 'h1st')!,
      t0 = h1st.createdAt
    const evs: SessionEvent[] = []
    const add = (e: AgentEvent, ts: number) =>
      evs.push({ ...e, session: 'h1st', seq: evs.length + 1, ts } as SessionEvent)
    for (let n = 1; n <= 140; n++) {
      const ts = t0 + n * 60_000
      add({ type: 'user', text: `step ${n}: move module ${n} to the new layout` }, ts)
      add({ type: 'tool_call', id: `h${n}`, name: 'Edit', input: { file_path: `src/mod${n}.ts` } }, ts + 1000)
      add({ type: 'tool_result', id: `h${n}`, output: 'ok', isError: false }, ts + 2000)
      add({ type: 'assistant_text', text: `Moved module ${n}.` }, ts + 3000)
      add({ type: 'turn_end', turn: n, costUsd: 0.01 }, ts + 4000)
    }
    // the factory's message (not the human's words), the chat's own message to another chat, then one waiting for the human
    const tf = t0 + 140 * 60_000 + 30_000
    add(
      {
        type: 'user',
        text: "duckdock factory: the project's check `bun run test` failed. Fix it, then finish.\n\n---\n(fail) router splits /v1 [2.1ms]\n---",
      },
      tf,
    )
    add(
      {
        type: 'tool_call',
        id: 'sm1',
        name: 'mcp__duckdock__session_message',
        input: { session: '7c21', text: "Is build/ still needed? I'm moving the router." },
      },
      tf + 1000,
    )
    add(
      {
        type: 'message_sent',
        id: 'msg0',
        to: '7c21',
        toTitle: 'clean build dir',
        text: "Is build/ still needed? I'm moving the router.",
      },
      tf + 1500,
    )
    add(
      {
        type: 'tool_result',
        id: 'sm1',
        output: "Queued for the human's approval in chat clean build dir.",
        isError: false,
      },
      tf + 2000,
    )
    add({ type: 'assistant_text', text: 'Fixed the router test; asked the build chat about build/.' }, tf + 3000)
    add({ type: 'turn_end', turn: 141, costUsd: 0.01 }, tf + 4000)
    add(
      {
        type: 'message',
        id: 'msg1',
        from: '7c21',
        fromTitle: 'clean build dir',
        workspace: 'app',
        text: 'build/ is gone; rebase on main before the next push.',
      },
      t0 + 141 * 60_000,
    )
    log.set('h1st', evs)
    h1st.lastSeq = evs.length
    turns.set('h1st', 141)
  }

  const find = (host: string, id: string) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) throw new Error(`no session ${host}/${id}`)
    return { h, s }
  }
  // hostd's rules (sessions.ts retitle, cleanName); chats share their workspace's object.
  const retitle = (s: Session, title: string) => {
    s.title = title
    if (!s.workspace.label && defaultNamed(s.workspace)) s.workspace.label = title
    emit({ type: 'hosts' })
  }
  const name = (v: string, k: string) => {
    const x = v.replace(/\s+/g, ' ').trim()
    if (!x || x.length > 100) throw new Error(`${k} must be 1 to 100 characters`)
    return x
  }
  const reviews = new Map<string, Review>() // by the reviewed chat
  const push = (host: string, id: string, e: AgentEvent) => {
    const h = hosts.find((x) => x.name === host)
    const s = h?.sessions.find((x) => x.id === id)
    if (!h || !s) return // removed meanwhile
    const ev = { ...e, session: id, seq: ++s.lastSeq, ts: Date.now() } as SessionEvent
    const arr = log.get(id) ?? []
    arr.push(ev)
    log.set(id, arr)
    if (e.type === 'status') s.status = e.status
    if (e.type === 'todos') s.todos = e.items
    if (e.type === 'tool_call' && e.name === 'mcp__duckdock__factory_ask' && !s.asking) {
      // hostd's factory.ask: the item asks, its chat's row says so (one open at a time)
      const { question, options } = e.input as {
          question: string
          options?: { label: string; description?: string }[]
        },
        asking = { to: 'human', question, ...(options && { options }), ts: Date.now() }
      fItems.push({
        ...fItems.find((x) => x.key === 'ENG-166')!,
        key: `ENG-${170 + fItems.length}`,
        project: s.workspace.projectId,
        session: id,
        asking,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      s.asking = { ...asking, project: s.workspace.projectId, key: fItems.at(-1)!.key }
    }
    if (e.type === 'cleared') delete s.todos
    if (e.type === 'turn_end' && s.context)
      s.context = { ...s.context, used: Math.min(s.context.window, s.context.used + 8_000) }
    emit({ type: 'event', host, event: ev })
    if (e.type === 'turn_end' && host === 'local' && s.agent !== 'opencode') {
      // a running chat's rate-limit update
      const u = usage.get(`${host}/${s.agent}`) ?? usageOf(host, s.agent)
      const windows = u.windows.map((w) =>
        w.label === '5h' ? { ...w, usedPercent: Math.min(100, (w.usedPercent ?? 0) + 3) } : w,
      )
      const next = { ...u, windows, fetchedAt: Date.now(), live: true }
      usage.set(`${host}/${s.agent}`, next)
      emit({ type: 'usage', host, agent: s.agent, usage: next })
    }
    emit({ type: 'hosts' })
  }
  const timers = new Map<string, Timer[]>()
  const play = (host: string, id: string, steps: Step[]) => {
    let t = 0
    const arr = timers.get(id) ?? []
    for (const [d, e] of steps) arr.push(setTimeout(() => push(host, id, e), (t += d / mockLimits.speed)))
    timers.set(id, arr)
  }
  const modelNow = (host: string, id: string) => {
    const s = H(host).sessions.find((x) => x.id === id)
    return s && (s.model ?? MODELS[s.agent].find((m) => m.isDefault)?.id)
  }
  const shells = new Map<string, (() => void)[]>() // session -> running "sleep" shells' ends
  const pics = new Map<string, { mime: ImageMime; data: string }>() // "session/id" -> a sent image
  // "write <path>": the turn writes that file (workspace.diff then lists it) and runs on a while after.
  const turn = (host: string, id: string, text: string, prompt = true, images?: ImageRef[]): Step[] => {
    const n = (turns.get(id) ?? 0) + 1
    turns.set(id, n)
    const wrote = /^write (\S+)$/.exec(text)?.[1]
    return [
      ...(prompt ? ([[0, { type: 'user', text, ...(images?.length && { images }) }]] as Step[]) : []),
      [0, { type: 'status', status: 'working' }],
      [0, { type: 'turn_start', turn: n }],
      [400, { type: 'tool_call', id: `r${n}`, name: 'Read', input: { file_path: 'src/app.ts' } }],
      [
        300,
        { type: 'tool_result', id: `r${n}`, output: 'import { serve } from "bun";\n\nserve({ ... })', isError: false },
      ],
      // "plan …": claude's plan, asking for approval
      ...(text.startsWith('plan ')
        ? ([
            [
              300,
              {
                type: 'approval_request',
                id: `pl${n}`,
                tool: 'ExitPlanMode',
                input: { plan: '## Plan\n\n1. **Wrap** fetch in src/app.ts' },
              },
            ],
            [0, { type: 'status', status: 'needs-approval' }],
          ] as Step[])
        : text.startsWith('ask ')
          ? ([
              // "ask …": the agent's questions (one choice, several, a typed one)
              [
                300,
                {
                  type: 'question',
                  id: `q${n}`,
                  questions: [
                    {
                      header: 'Target',
                      text: 'Which build to clean?',
                      options: [{ label: 'debug' }, { label: 'release', description: 'the shipped one' }],
                    },
                    {
                      text: 'What runs after?',
                      options: [{ label: 'lint' }, { label: 'test' }, { label: 'bench' }],
                      multi: true,
                    },
                    { text: 'Output dir?', options: [{ label: 'dist' }, { label: 'build' }], custom: true },
                  ],
                },
              ],
              [0, { type: 'status', status: 'needs-approval' }],
            ] as Step[])
          : ([
              // "todos …": the agent's task list, one item done and the next in progress ("todos done": all done)
              ...(text.startsWith('todos ')
                ? ([
                    [300, { type: 'tool_call', id: `td${n}`, name: 'TodoWrite', input: { todos: [] } }],
                    [
                      0,
                      {
                        type: 'tool_result',
                        id: `td${n}`,
                        output: 'Todos have been modified successfully.',
                        isError: false,
                      },
                    ],
                    [0, todoList(0)],
                    [300, todoList(text === 'todos done' ? 3 : 1)],
                  ] as Step[])
                : []),
              // "line …": the chat as a factory line's builder asks the human (factory_ask; push puts its item on the line);
              // "line twice": then asks again, refused (one is open already); "line pick": with options
              ...(text.startsWith('line ')
                ? ([
                    [
                      300,
                      {
                        type: 'tool_call',
                        id: `fa${n}`,
                        name: 'mcp__duckdock__factory_ask',
                        input: {
                          to: 'human',
                          question: 'Keep the v1 CSV columns?',
                          ...(text === 'line pick' && {
                            options: [
                              { label: 'Keep them', description: 'v1 readers go on' },
                              { label: 'Drop legacy_id' },
                            ],
                          }),
                        },
                      },
                    ],
                    [200, { type: 'tool_result', id: `fa${n}`, output: '{}', isError: false }],
                    ...(text === 'line twice'
                      ? [
                          [
                            200,
                            {
                              type: 'tool_call',
                              id: `fb${n}`,
                              name: 'mcp__duckdock__factory_ask',
                              input: { to: 'human', question: 'Or drop them?' },
                            },
                          ],
                          [
                            200,
                            {
                              type: 'tool_result',
                              id: `fb${n}`,
                              output: 'factory_ask: a question is open already: end your turn, its answer comes next',
                              isError: true,
                            },
                          ],
                        ]
                      : []),
                  ] as Step[])
                : []),
              ...(wrote
                ? ([
                    [
                      2500,
                      {
                        type: 'tool_call',
                        id: `mw${n}`,
                        name: 'Write',
                        input: { file_path: wrote, content: 'written\n' },
                        kind: 'edit',
                        locations: [{ path: wrote }],
                      },
                    ],
                    [
                      300,
                      {
                        type: 'tool_result',
                        id: `mw${n}`,
                        output: `File created successfully at: ${wrote}`,
                        isError: false,
                        diff: [
                          { path: wrote, write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+written'] }] },
                        ],
                      },
                    ],
                    [8000, { type: 'assistant_text', text: 'Still working.' }],
                  ] as Step[])
                : []),
              [400, { type: 'assistant_text', text: `echo: ${text}` }],
              [
                200,
                {
                  type: 'turn_end',
                  turn: n,
                  costUsd: 0.0123 * n,
                  diffstat: stat(PATCH_TURN),
                  model: modelNow(host, id),
                },
              ],
              [0, { type: 'status', status: 'idle' }],
            ] as Step[])),
    ]
  }

  // Scripted history and live activity.
  play('local', 'b004', [...turn('local', 'b004', 'how does the build work?')])
  play('local', 'a3f9', [
    [0, { type: 'user', text: 'add request logging to the server' }],
    [0, { type: 'status', status: 'working' }],
    [0, { type: 'turn_start', turn: 1 }],
    [300, { type: 'assistant_text', text: "I'll add a small logger and call it from the fetch handler." }],
    [
      600,
      {
        type: 'thinking',
        text: 'A module of its own keeps the logger reusable by the other handlers.\n\nThen app.ts wraps **fetch** so every request is logged once, before the handler runs.',
      },
    ],
    [
      1500,
      {
        type: 'tool_call',
        id: 't1',
        name: 'Write',
        input: {
          file_path: 'src/log.ts',
          content: 'export const log = (msg: string) =>\n  console.log(`[${new Date().toISOString()}] ${msg}`);\n',
        },
        kind: 'edit',
        locations: [{ path: 'src/log.ts' }],
      },
    ],
    [800, { type: 'tool_result', id: 't1', output: 'File created successfully at: src/log.ts', isError: false }],
    [
      1500,
      {
        type: 'tool_call',
        id: 't2',
        name: 'Edit',
        input: {
          file_path: 'src/app.ts',
          old_string: 'import { serve } from "bun";\n\nserve({ fetch: handle });',
          new_string:
            'import { serve } from "bun";\nimport { log } from "./log.ts";\n\nserve({\n  fetch: (req) => (log(`${req.method} ${new URL(req.url).pathname}`), handle(req)),\n});',
        },
        kind: 'edit',
        locations: [{ path: 'src/app.ts' }],
      },
    ],
    [
      800,
      {
        type: 'tool_result',
        id: 't2',
        output: 'The file src/app.ts has been updated successfully.',
        isError: false,
        diff: [
          {
            path: 'src/app.ts',
            hunks: [
              {
                oldStart: 1,
                newStart: 1,
                lines: [
                  ' import { serve } from "bun";',
                  '+import { log } from "./log.ts";',
                  ' ',
                  '-serve({ fetch: handle });',
                  '+serve({',
                  '+  fetch: (req) => (log(`${req.method} ${new URL(req.url).pathname}`), handle(req)),',
                  '+});',
                ],
              },
              {
                oldStart: 41,
                newStart: 44,
                lines: [' export default {', '-  port: 3000,', '+  port: Number(process.env.PORT ?? 3000),', ' };'],
              },
            ],
          },
        ],
      },
    ],
    [
      600,
      {
        type: 'tool_call',
        id: 't6',
        name: 'mcp__github__get_pull_request',
        input: { owner: 'askrubberduck', repo: 'duckdock', pull_number: 42, include: 'files,reviews,checks' },
      },
    ],
    [
      500,
      {
        type: 'tool_result',
        id: 't6',
        output: '{"number":42,"state":"open","title":"Request logging"}',
        isError: false,
      },
    ],
    [
      1500,
      { type: 'tool_call', id: 't3', name: 'Bash', input: { command: 'bun test', description: 'Run the test suite' } },
    ],
    [
      1000,
      { type: 'tool_result', id: 't3', output: 'Exit code 1\nerror: 1 test failed\n  expected 200', isError: true },
    ],
    [400, { type: 'thinking', text: 'The failing test checks /health, which this change does not touch.' }],
    [300, { type: 'tool_call', id: 't4', name: 'Grep', input: { pattern: 'logger' } }],
    [0, { type: 'tool_call', id: 't5', name: 'Read', input: { file_path: 'src/server.ts' } }],
    [
      300,
      {
        type: 'tool_result',
        id: 't5',
        output: '     1→export function serve() {\n     2→  return Bun.serve({ fetch })\n     3→}',
        isError: false,
      },
    ],
    [200, { type: 'tool_result', id: 't4', output: 'src/log.ts:1\nsrc/app.ts:3', isError: false }],
    [
      300,
      {
        type: 'tool_call',
        id: 'ag1',
        name: 'Agent',
        input: {
          description: 'Check other handlers',
          prompt: 'Find fetch handlers without logging',
          subagent_type: 'Explore',
        },
      },
    ],
    [300, { type: 'assistant_text', text: 'Searching handlers.', parent: 'ag1' }],
    [300, { type: 'tool_call', id: 's1', name: 'Glob', input: { pattern: 'src/**/*.ts' }, parent: 'ag1' }],
    [
      300,
      { type: 'tool_result', id: 's1', output: 'src/app.ts\nsrc/server.ts\nsrc/log.ts', isError: false, parent: 'ag1' },
    ],
    [300, { type: 'tool_call', id: 's2', name: 'Grep', input: { pattern: 'fetch\\(' }, parent: 'ag1' }],
    [300, { type: 'tool_result', id: 's2', output: 'src/server.ts:2', isError: false, parent: 'ag1' }],
    [300, { type: 'tool_call', id: 's3', name: 'Read', input: { file_path: 'src/server.ts' }, parent: 'ag1' }],
    [300, { type: 'tool_result', id: 's3', output: 'export function serve() {}', isError: false, parent: 'ag1' }],
    [
      500,
      {
        type: 'tool_result',
        id: 'ag1',
        output:
          '[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n  ## Handlers\n  \n  Only **src/server.ts** has a `fetch` handler; it now logs.',
        isError: false,
      },
    ],
    [
      300,
      {
        type: 'tool_call',
        id: 'ag2',
        name: 'Agent',
        input: { description: 'Run the slow suite', prompt: 'Run the e2e tests', run_in_background: true },
      },
    ],
    [200, { type: 'tool_result', id: 'ag2', output: 'Async agent launched successfully.', isError: false }],
    [300, { type: 'progress', text: 'Bash bun test e2e', tools: 4, parent: 'ag2' }],
    [
      1500,
      {
        type: 'assistant_text',
        text: [
          'Logging is in place; one **pre-existing** test fails (*unrelated*). The logger lives in `src/log.ts`:',
          '',
          '```ts',
          'export const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);',
          '```',
          '',
          '| file | change | строк |',
          '| --- | --- | ---: |',
          '| src/log.ts | new | 2 |',
          '| src/app.ts | calls `log` | 14 |',
          '',
          '- request method and path',
          '  - with the query string dropped',
          '- response status',
          '',
          '> The failing test expects 200 from `/health`, which predates this change.',
          '',
          '### Change',
          '',
          '```diff',
          '@@ -1,3 +1,6 @@',
          ' import { serve } from "bun";',
          '+import { log } from "./log.ts";',
          '-serve({ fetch: handle });',
          '+serve({ fetch: (req) => (log(req.url), handle(req)) });',
          '```',
          '',
          '---',
          '',
          'See [Bun.serve](https://bun.sh/docs/api/http) for the handler shape.',
        ].join('\n'),
      },
    ],
    [300, { type: 'turn_end', turn: 1, costUsd: 0.0412, diffstat: stat(PATCH_BRANCH) }],
    [0, { type: 'status', status: 'idle' }],
    [
      2000,
      {
        type: 'tool_result',
        id: 'ag2',
        output: 'e2e suite: 48 passed, 0 failed\nslowest: checkout.spec.ts (12s)',
        isError: false,
      },
    ], // its task_notification
  ])
  turns.set('a3f9', 1)
  play('server-1', '7c21', [
    [0, { type: 'user', text: 'clean the build dir and rebuild' }],
    [0, { type: 'turn_start', turn: 1 }],
    [500, { type: 'assistant_text', text: 'I need to remove the old build output first.' }],
    [
      1500,
      {
        type: 'approval_request',
        id: 'ap1',
        tool: 'Bash',
        input: { command: 'rm -rf build' },
        always: 'Bash commands starting with rm -rf',
      },
    ],
    [0, { type: 'status', status: 'needs-approval' }],
  ])
  turns.set('7c21', 1)
  play('local', 'n001', [
    [0, { type: 'user', text: "summarise this week's meeting notes" }],
    [0, { type: 'status', status: 'working' }],
    [0, { type: 'turn_start', turn: 1 }],
    [600, { type: 'assistant_text', text: 'Reading the notes folder.' }],
    [400, { type: 'tool_call', id: 'n1', name: 'Bash', input: { command: 'sleep 3600' } }],
  ])
  play('local', 'l001', [
    [0, { type: 'user', text: 'port the build to node 22' }],
    [0, { type: 'status', status: 'working' }],
    [0, { type: 'turn_start', turn: 1 }],
    [900, { type: 'error', message: 'codex exited with code 1' }],
    [0, { type: 'status', status: 'error' }],
  ])

  // server-1 drops for 8s every 60s to exercise the disconnected look.
  const s1 = hosts[1]!
  setInterval(() => {
    s1.connected = false
    emit({ type: 'hosts' })
    setTimeout(() => {
      s1.connected = true
      emit({ type: 'hosts' })
    }, 8000)
  }, 60000)

  // Project files (no parsing): demo asks for approval, app is approved, legacy is unsafe, notes has none.
  const files = new Map<
    string,
    { source: SettingsSource; text: string; settings: ProjectSettings | null; error?: string; warning?: string }
  >([
    [
      'p1',
      {
        source: 'duckdock',
        text: '[scripts]\nsetup = "bun install"\nrun.dev = { command = "bun run dev", default = true }\nrun.test = { command = "bun test" }\n\n[env]\nLOG_LEVEL = "debug"\n',
        settings: {
          scripts: {
            setup: 'bun install',
            run: { dev: { command: 'bun run dev', default: true }, test: { command: 'bun test' } },
          },
          env: { LOG_LEVEL: 'debug' },
        },
      },
    ],
    [
      'p2',
      {
        source: 'conductor.json',
        text: '{ "scripts": { "setup": "make deps" } }\n',
        settings: { scripts: { setup: 'make deps' } },
      },
    ],
    [
      'p4',
      {
        source: 'duckdock',
        text: '[scripts]\nbogus = "rm -rf /"\n',
        settings: { scripts: {} },
        warning: 'ignored unknown setting project.scripts.bogus',
      },
    ],
  ])
  const approved = new Map<string, string>() // project -> approved hash
  const hashOf = (id: string) => {
    const f = files.get(id)
    return f ? Bun.hash(`${f.source}\0${f.text}`).toString(16) : null
  }
  const trustOf = (p: Project): Trust => {
    const source = files.get(p.id)?.source ?? null
    const hash = hashOf(p.id)
    return { state: trustState(p.trustMode, source, hash, approved.get(p.id)), hash, source }
  }
  const recolor = (p: Project) => {
    const t = trustOf(p)
    p.trustColor = trustColor(p.trustMode, t.source, t.state)
    emit({ type: 'hosts' })
    return p
  }
  const proj = (host: string, id: string) => {
    const p = H(host).projects.find((x) => x.id === id)
    if (!p) throw new Error(`no project ${id}`)
    return p
  }
  approved.set('p2', hashOf('p2')!)
  legacy.trustMode = 'unsafe'
  ;[demo, app, notes, legacy].forEach(recolor)

  // local: models per agent, so the app seeds its loadout from them once.
  const hostSettings = new Map<string, HostSettings>([
    [
      'local',
      {
        env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' },
        agents: {
          claude: { model: 'opus' },
          codex: { model: 'gpt-6.1-sol', env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' } },
        },
      },
    ],
  ])
  // The factory line: local's demo runs one, server-1's app is set up with nothing on it, legacy is not set up.
  const localSettings = new Map<string, ProjectSettings>([
    ['local/p1', { factory: { wip: 1, merge: { signoff: 'always' }, release: { test: 'bun test', signoff: true } } }],
    ['server-1/p2', { factory: { wip: 2, agent: 'codex' } }],
  ]) // "host/project"
  const secrets = new Map<string, Map<string, number>>() // host -> name -> updatedAt; values are dropped
  const secretsOf = (host: string) => secrets.get(host) ?? secrets.set(host, new Map()).get(host)!

  // Scripts: one "dev" run script per workspace that prints a line a second while running.
  const scriptLogs = new Map<string, string>() // "host/workspace/name"
  const running = new Map<string, Timer>()
  const exits = new Map<string, number | null>()
  const times = new Map<string, { startedAt: number; endedAt?: number }>()
  const RUN = [
    { name: 'dev', title: 'Dev server', command: 'bun run dev', default: true },
    { name: 'test', command: 'bun test', default: false },
  ]
  const scriptOut = (host: string, workspace: string, name: string, chunk: string, delay = 0) =>
    setTimeout(() => {
      const k = `${host}/${workspace}/${name}`
      scriptLogs.set(k, (scriptLogs.get(k) ?? '') + chunk)
      emit({ type: 'script', host, workspace, name, chunk })
    }, delay)
  // Workspace.running, as hostd keeps it
  const counted = (host: string, workspace: string) => {
    const w = ws(host, workspace),
      n = [...running.keys()].filter((k) => k.startsWith(`${host}/${workspace}/`)).length
    if (n) w.running = n
    else delete w.running
    emit({ type: 'hosts' })
  }
  const stopScript = (host: string, workspace: string, name: string) => {
    const k = `${host}/${workspace}/${name}`
    if (!running.has(k)) return
    clearInterval(running.get(k))
    running.delete(k)
    exits.set(k, null)
    times.get(k)!.endedAt = Date.now()
    counted(host, workspace)
    emit({ type: 'scriptExit', host, workspace, name, code: null, ...times.get(k) })
  }

  const syncs = new Map<string, { ahead: number; behind: number }>() // workspace.git's moves, by host/workspace
  const handlers: { [M in Method]: (host: string, p: Params<M>) => Result<M> } = {
    'host.info': () => ({
      version: 'mock',
      platform: process.platform,
      tools: {
        git: '2',
        tmux: '3',
        gh: '2.102.0',
        codegraph: '0.9.9',
        graphify: null,
        floorplan: '0.6.3',
        claude: '2',
        codex: '0.1',
        opencode: 'opencode v2.0.32',
        antigravity: '1.4.8',
      },
    }),
    'host.shutdown': () => ({}),
    'host.system': (host) => ({
      hostname: `${host}.mock`,
      os: 'Mock OS 1.0',
      kernel: '1.0.0',
      arch: 'arm64',
      cpus: 8,
      cpuModel: 'Mock CPU',
      load: [0.42, 0.3, 0.2],
      memTotal: 16 * 2 ** 30,
      memAvailable: 6 * 2 ** 30,
      uptimeS: 86400,
      ips: [{ iface: 'en0', address: '192.168.1.42' }],
      hostd: { version: 'mock', pid: 4242, startedAt: Date.now() - 3600_000 },
    }),
    'git.signing': () => ({ on: true, format: 'ssh', key: '~/.ssh/id_ed25519.pub' }),
    'project.add': (host, p) => {
      const h = H(host)
      const path = expand(host, p.path)
      if (!path.startsWith('/')) throw new Error(`path must be absolute or start with ~: ${p.path}`)
      let x = h.projects.find((x) => x.path === path)
      if (!x) h.projects.push((x = { ...project(rid(), path), ...(entry(path) && { git: isGit(path) }) }))
      emit({ type: 'hosts' })
      return x
    },
    'project.list': (host) => H(host).projects,
    'project.match': (host, p) =>
      H(host).projects.filter((x) => x.origin && originKey(x.origin) === originKey(p.origin)),
    'project.clone': (host, p) => {
      if (!p.url) throw new Error('url must be a git URL')
      const h = H(host)
      const path = expand(host, p.path)
      if (h.projects.some((x) => x.path === path) || entry(path)) throw new Error(`${p.path} exists already`)
      const x = { ...project(rid(), path), origin: p.url }
      h.projects.push(x)
      emit({ type: 'hosts' })
      return x
    },
    'fs.list': (host, p) => {
      const path = expand(host, p.path ?? '~')
      const kids = TREE[path] ?? (entry(path) ? [] : null)
      if (!kids) throw new Error(`no such directory: ${p.path}`)
      const dirs = kids.map((k) => ({ name: k.replace('*', ''), git: k.endsWith('*') }))
      return {
        path,
        home: HOME(host),
        git: isGit(path),
        truncated: false,
        dirs: dirs.sort((a, b) => Number(b.git) - Number(a.git)),
      }
    },
    'project.remove': (host, p) => {
      const h = H(host)
      const inside = h.workspaces.filter((w) => w.projectId === p.id)
      if (inside.length && !p.force) throw new Error('project has workspaces; pass force')
      inside.forEach((w) => dropWorkspace(host, w.id))
      h.projects = h.projects.filter((x) => x.id !== p.id)
      emit({ type: 'hosts' })
      return {}
    },
    'project.branches': (host, p) => {
      const x = proj(host, p.project)
      if (!x.git) throw new Error(`not a git repo root: ${x.path}`)
      if (x.id !== demo.id) return { local: ['main'], remote: ['main'] }
      return {
        local: ['dd/a3f9', 'main', 'feat/logger'],
        remote: ['feat/log-rotate', 'dd/a3f9', 'feat/logger', 'fix/readme', 'main'],
      }
    },
    'project.rename': (host, p) => {
      const x = proj(host, p.id)
      x.name = name(p.name, 'name')
      emit({ type: 'hosts' })
      return x
    },
    'project.setTrust': (host, p) => {
      const x = proj(host, p.project)
      if (!['trusted', 'ask', 'unsafe'].includes(p.mode)) throw new Error(`mode must be "trusted", "ask" or "unsafe"`)
      x.trustMode = p.mode
      return recolor(x)
    },
    'workspace.create': (host, p) => {
      const h = H(host)
      const proj = h.projects.find((x) => x.id === p.project)
      if (!proj) throw new Error(`no project ${p.project}`)
      if (p.mode === 'worktree' && !proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      if (p.mode === 'folder' && h.workspaces.some((w) => w.projectId === proj.id && w.mode === 'folder'))
        throw new Error('already has a folder workspace')
      const id = rid()
      const duck = DUCKS.find((d) => !h.workspaces.some((w) => w.projectId === proj.id && w.name === d)) ?? id // hostd's duckName, roughly
      let branch = p.mode === 'worktree' ? (p.branch ?? `dd/${p.name ?? duck}`) : null
      if (p.pr !== undefined) {
        const x = (proj.id === demo.id ? DEMO_PRS : []).find((x) => x.number === p.pr)
        if (!x) throw new Error(`no pull requests found for ${p.pr}`)
        if (x.state !== 'open') throw new Error(`PR #${p.pr} is ${x.state}`)
        branch = x.crossRepo ? `pr/${x.number}` : x.head
      }
      const taken = branch && h.workspaces.find((w) => w.projectId === proj.id && w.branch === branch)
      if (taken) return { ...taken, existing: true as const }
      const w: Workspace = {
        ...workspace(id, proj, branch),
        ...(p.mode === 'worktree' && { name: p.name || (p.pr ? `pr-${p.pr}` : duck) }),
      }
      h.workspaces.push(w)
      if (w.mode === 'worktree') {
        w.setup = { state: 'running' }
        scriptOut(host, w.id, 'setup', '$ bun install\n', 300)
        scriptOut(host, w.id, 'setup', 'installed 42 packages\n', 1200)
        setTimeout(() => {
          w.setup = { state: 'ok', code: 0 }
          emit({ type: 'scriptExit', host, workspace: w.id, name: 'setup', code: 0 })
          emit({ type: 'hosts' })
        }, 1500)
      }
      emit({ type: 'hosts' })
      return w
    },
    'workspace.list': (host, p) => H(host).workspaces.filter((w) => !p.project || w.projectId === p.project),
    'workspace.remove': (host, p) => {
      const w = ws(host, p.id)
      const busy = H(host).sessions.filter((s) => s.workspace.id === w.id && midTurn(s.status)).length
      if (busy && !p.force) throw new Error(`workspace busy: ${busy} chat(s) working; pass force to remove anyway`)
      dropWorkspace(host, p.id)
      emit({ type: 'hosts' })
      return {}
    },
    'workspace.archive': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived already`)
      const chats = H(host).sessions.filter((s) => s.workspace.id === w.id)
      const busy = chats.filter((s) => midTurn(s.status)).length
      if (busy && !p.force) throw new Error(`workspace busy: ${busy} chat(s) working; pass force to archive anyway`)
      for (const s of chats) {
        timers.get(s.id)?.forEach(clearTimeout)
        if (midTurn(s.status)) {
          push(host, s.id, { type: 'error', message: 'stopped: workspace archived' })
          push(host, s.id, { type: 'status', status: 'idle' })
        }
      }
      RUN.forEach((r) => stopScript(host, w.id, r.name))
      w.archivedAt = Date.now()
      delete w.port
      if (p.movedTo) w.movedTo = p.movedTo
      emit({ type: 'hosts' })
      return w
    },
    'workspace.restore': (host, p) => {
      const w = ws(host, p.id)
      if (!w.archivedAt) throw new Error(`workspace ${w.name} is not archived`)
      delete w.archivedAt
      delete w.movedTo
      w.port = nextPort += 10
      emit({ type: 'hosts' })
      return w
    },
    // The mock tree is always dirty (workspace.status), so a switch needs force.
    'workspace.switch': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const chats = H(host).sessions.filter((s) => s.workspace.id === w.id)
      const busy = chats.filter((s) => midTurn(s.status)).length
      if (busy) throw new Error(`workspace busy: ${busy} chat(s) working`)
      let to = p.branch
      if (p.pr !== undefined) {
        const x = (w.projectId === demo.id ? DEMO_PRS : []).find((x) => x.number === p.pr)
        if (!x) throw new Error(`no pull requests found for ${p.pr}`)
        if (x.state !== 'open') throw new Error(`PR #${p.pr} is ${x.state}`)
        to = x.crossRepo ? `pr/${x.number}` : x.head
      }
      if (!to) throw new Error('pass branch or pr')
      if (to === w.branch) return w
      const other = H(host).workspaces.find((x) => x.projectId === w.projectId && x.branch === to && !x.archivedAt)
      if (other) return { ...other, existing: true as const }
      if (!p.force) throw new Error('uncommitted changes; commit or archive first')
      const from = w.branch
      w.branch = to
      for (const s of chats) push(host, s.id, { type: 'branch_switch', from, to })
      emit({ type: 'hosts' })
      return w
    },
    'workspace.diff': (host, p) => {
      ws(host, p.id)
      // A stack's lower PR as base: only this PR's own part.
      const written = H(host)
        .sessions.filter((s) => s.workspace.id === p.id)
        .flatMap((s) =>
          (log.get(s.id) ?? []).flatMap((e) =>
            e.type === 'tool_call'
            && e.id.startsWith('mw')
            && log.get(s.id)!.some((r) => r.type === 'tool_result' && r.id === e.id)
              ? [(e.input as { file_path: string }).file_path]
              : [],
          ),
        )
      // first: a refresh lists them before the file picked
      const patch =
        written
          .map(
            (f) =>
              `diff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+written\n`,
          )
          .join('')
        + (p.turn === undefined && p.commit === undefined && !p.uncommitted && (!p.base || p.base === 'main')
          ? PATCH_BRANCH
          : PATCH_TURN)
      const commits = [
        { sha: 'c2'.padEnd(40, '0'), subject: 'wire the panel', at: Date.now() - 60_000 },
        { sha: 'c1'.padEnd(40, '0'), subject: 'start', at: Date.now() - 3_600_000 },
      ]
      if (p.turn !== undefined || p.commit !== undefined || p.uncommitted || p.pr !== undefined)
        return { patch, stat: stat(patch), commits }
      return {
        patch,
        stat: stat(patch).map((x) => ({ ...x, revertable: true })),
        at: { base: '0000000', head: '1111111', branch: ws(host, p.id).branch },
        commits,
      }
    },
    'workspace.revert': (host, p) => (ws(host, p.id), {}),
    'workspace.files': (host, p) => (ws(host, p.id), { files: FILES, truncated: false }),
    'workspace.read': (host, p) => {
      ws(host, p.id)
      if (!FILES.includes(p.path)) throw new Error(`no such file: ${p.path}`)
      if (p.path.endsWith('.png')) return { path: p.path, size: 4096, binary: true, truncated: false, text: null }
      const big = p.path.endsWith('.log')
      const text = big ? 'line\n'.repeat(2000) : `// mock contents of ${p.path}\nexport const x = 1;\n`
      return { path: p.path, size: big ? 3 << 20 : text.length, binary: false, truncated: big, text }
    },
    'workspace.status': (host, p) => {
      const w = ws(host, p.id)
      return {
        branch: w.branch,
        baseBranch: w.branch && 'main',
        baseSha: w.mode === 'worktree' ? 'abc1234' : null,
        ahead: w.mode === 'worktree' ? 1 : null,
        behind: w.mode === 'worktree' ? 0 : null,
        dirty: 2,
        sessions: H(host)
          .sessions.filter((s) => s.workspace.id === w.id)
          .map((s) => ({
            id: s.id,
            agent: s.agent,
            title: s.title,
            status: s.status,
            costUsd: (log.get(s.id) ?? []).reduce((n, e) => n + (e.type === 'turn_end' ? (e.costUsd ?? 0) : 0), 0),
          })),
        origin: proj(host, w.projectId).origin ?? null,
        upstream: w.branch && `origin/${w.branch}`,
        sync: w.branch ? { ...(syncs.get(`${host}/${w.id}`) ?? { ahead: 0, behind: 2 }) } : null,
        fetchedAt: Date.now() - 5 * 60_000,
        head: {
          sha: '4f2c1d0e9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2',
          subject: 'mock: the last commit',
          at: Date.now() - 3600_000,
        },
        op: null,
        conflicts: [],
      }
    },
    // pull takes what is behind, push sends what is ahead.
    'workspace.git': (host, p) => {
      const k = `${host}/${ws(host, p.id).id}`,
        sync = syncs.get(k) ?? { ahead: 0, behind: 2 }
      if (p.op === 'pull') sync.behind = 0
      if (p.op === 'push') sync.ahead = 0
      syncs.set(k, sync)
      return handlers['workspace.status'](host, p)
    },
    // A round answered at once: a REJECT with two findings, the first of the round before fixed.
    'workspace.review': (host, p) => {
      const w = ws(host, p.id)
      const target = p.session
        ? find(host, p.session).s
        : H(host)
            .sessions.filter((s) => s.workspace.id === w.id && !s.reviewOf)
            .at(-1)
      if (!target) throw new Error(`workspace ${w.name} has no chat to review`)
      const r = handlers['session.create'](host, {
        workspace: w.id,
        agent: otherAgent(target.agent),
        permission: 'bypass',
        plan: false,
      })
      r.reviewOf = target.id
      const v: Review = reviews.get(target.id) ?? { session: target.id, workspace: w.id, rounds: [] }
      r.title = `review r${v.rounds.length + 1}: ${target.title}` // as hostd titles it
      for (const f of v.rounds.flatMap((x) => x.findings))
        if (f.state === 'open') Object.assign(f, { state: 'fixed', sha: '9a0e3b1c' })
      const n = v.rounds.length + 1
      v.rounds.push({
        round: n,
        sha: `4f1c2a${n}0e9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2`,
        reviewer: r.id,
        agent: r.agent,
        pass: false,
        notes: '',
        since: n > 1 ? '2 commit(s), 3 file(s)' : null,
        posted: true,
        ts: Date.now(),
        criteria: [
          { id: 'c1', text: 'the task in the prompt is done', pass: false, evidence: 'the retry loop never ends' },
          {
            id: 'c2',
            text: 'tests and checks are not weakened (no stubs, skips, return true)',
            pass: true,
            evidence: 'bun test: 12 pass',
          },
        ],
        findings: [
          { id: `r${n}f1`, file: 'src/app.ts', line: 3, text: 'retries without a cap', state: 'open' },
          { id: `r${n}f2`, file: 'src/log.ts', line: 1, text: 'console.log left in', state: 'open' },
        ],
      })
      reviews.set(target.id, v)
      w.review = { session: target.id, round: n, pass: false }
      push(host, target.id, { type: 'review', review: structuredClone(v) })
      emit({ type: 'hosts' })
      return r
    },
    'workspace.review_dismiss': (host, p) => {
      const v = reviews.get(p.session),
        f = v?.rounds.flatMap((x) => x.findings).find((x) => x.id === p.finding)
      if (!v || !f || f.state !== 'open') throw new Error(`no open finding ${p.finding}`)
      if (!p.reason.trim()) throw new Error('a dismissal needs a reason')
      Object.assign(f, { state: 'dismissed', reason: p.reason.trim() })
      push(host, p.session, { type: 'review', review: structuredClone(v) })
      return v
    },
    'session.create': (host, p) => {
      const id = rid()
      const w = ws(host, p.workspace)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const s = session(id, p.agent, 'idle', w.name, w)
      s.agentSessionId = null
      if (p.model) s.model = p.model
      if (p.effort) s.effort = p.effort
      if (p.fast) s.fast = true
      if (
        PLAN_AGENTS.includes(p.agent)
        && (p.plan ?? handlers['settings.get'](host, { project: w.projectId }).effective.plan ?? true)
      )
        s.plan = true
      // hostd's default: ask in an unsafe project, else the agent's defaultPermission, else bypass
      s.permission =
        p.permission
        ?? (proj(host, w.projectId).trustMode === 'unsafe'
          ? 'ask'
          : (hostSettings.get(host)?.agents?.[p.agent]?.defaultPermission ?? 'bypass'))
      H(host).sessions.push(s)
      emit({ type: 'hosts' })
      if (p.prompt || p.images?.length)
        handlers['session.send'](host, {
          session: id,
          text: p.prompt ?? '',
          ...(p.images?.length && { images: p.images }),
        })
      return s
    },
    'session.handoff': (host, p) => {
      const { s: src } = find(host, p.session)
      if (midTurn(src.status)) throw new Error(`session ${src.id} is working; finish or interrupt the turn first`)
      const text = handoffText({
        agent: src.agent,
        model: modelNow(host, src.id),
        events: log.get(src.id) ?? [],
        status: ' M src/app.ts\n?? src/log.ts\n',
        diff: src.workspace.branch ? stat(PATCH_BRANCH) : null,
        prompt: p.prompt,
      })
      const s = handlers['session.create'](host, {
        workspace: src.workspace.id,
        agent: p.agent,
        permission: p.permission,
        model: p.model,
        effort: p.effort,
        fast: p.fast,
      })
      s.title = handoffTitle(src, p.agent)
      s.handoffFrom = src.id
      push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      play(host, s.id, turn(host, s.id, text))
      return s
    },
    // Files are not modeled: a new workspace is workspace.create's.
    'session.rewind': (host, p) => {
      const { s } = find(host, p.session)
      if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
      if (midTurn(s.status)) throw new Error(`session ${s.id} is working; finish or interrupt the turn first`)
      if (p.seq >= s.lastSeq || !log.get(s.id)?.some((e) => e.seq === p.seq))
        throw new Error(`seq must be an event of session ${s.id} before its last`)
      s.agentSessionId = null
      delete s.context
      push(host, s.id, { type: 'rewound', to: p.seq })
      return s
    },
    'session.fork': (host, p) => {
      const { s: src } = find(host, p.session)
      if (midTurn(src.status)) throw new Error(`session ${src.id} is working; finish or interrupt the turn first`)
      if (!log.get(src.id)?.some((e) => e.seq === p.seq)) throw new Error(`seq must be an event of session ${src.id}`)
      const w = p.newWorkspace
        ? handlers['workspace.create'](host, { project: src.workspace.projectId, mode: 'worktree' })
        : src.workspace
      const s = handlers['session.create'](host, {
        workspace: w.id,
        agent: src.agent,
        permission: src.permission,
        model: src.model,
        effort: src.effort,
        fast: src.fast,
      })
      s.title = src.title.endsWith(' · fork') ? src.title : `${src.title} · fork`
      s.handoffFrom = src.id
      log.set(
        s.id,
        log
          .get(src.id)!
          .filter((e) => e.seq <= p.seq)
          .map((e) => ({ ...e, session: s.id })),
      )
      s.lastSeq = p.seq
      push(host, s.id, { type: 'forked', from: src.id, at: p.seq })
      push(host, src.id, { type: 'handoff', to: s.id, agent: s.agent })
      return s
    },
    'workspace.history': (host, p) => {
      const w = ws(host, p.id)
      return gone
        .filter((s) => s.workspace.id === w.id && s.agentSessionId)
        .map((s) => ({ agent: s.agent, agentSessionId: s.agentSessionId!, title: s.title, at: s.createdAt }))
    },
    'session.import': (host, p) => {
      const was = gone.findIndex((x) => x.agentSessionId === p.agentSessionId)
      const s = session(
        rid(),
        p.agent,
        'idle',
        was >= 0 ? gone[was]!.title : `imported ${p.agentSessionId.slice(0, 8)}`,
        p.workspace ? ws(host, p.workspace) : wb,
      )
      if (was >= 0) gone.splice(was, 1)
      s.agentSessionId = p.agentSessionId
      s.permission = p.permission ?? hostSettings.get(host)?.agents?.[p.agent]?.defaultPermission ?? 'bypass'
      hosts.find((h) => h.name === host)!.sessions.push(s)
      emit({ type: 'hosts' })
      setTimeout(
        () => push(host, s.id, { type: 'assistant_text', text: '(imported transcript tail) Done refactoring.' }),
        100,
      )
      return s
    },
    'session.configure': (host, p) => {
      const { s } = find(host, p.session)
      for (const k of ['model', 'effort'] as const) {
        if (p[k] === null) delete s[k]
        else if (p[k] !== undefined) s[k] = p[k]
      }
      if (p.fast) s.fast = true
      else if (p.fast !== undefined) delete s.fast
      if (p.plan) s.plan = true
      else if (p.plan !== undefined) delete s.plan
      if (p.options) {
        const o = { ...s.options }
        for (const [k, v] of Object.entries(p.options)) v === null ? delete o[k] : (o[k] = v)
        if (Object.keys(o).length) s.options = o
        else delete s.options
      }
      emit({ type: 'hosts' })
      return s
    },
    'pr.list': (host, p) => {
      if (host !== 'local')
        return { prs: [], error: 'gh is not logged in; run `gh auth login` on this host', fetchedAt: Date.now() }
      const x = proj(host, p.project)
      if (!x.git)
        return {
          prs: [],
          error: 'fatal: not a git repository (or any of the parent directories): .git',
          fetchedAt: Date.now(),
        }
      return { prs: x.id === demo.id ? DEMO_PRS : [], fetchedAt: Date.now() }
    },
    'pr.view': (host, p) => {
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number)
      if (!x) return { body: '', checks: [], error: `no pull requests found for ${p.number}`, fetchedAt: Date.now() }
      const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
      const checks: PrCheck[] =
        x.checks === null
          ? []
          : [
              {
                name: 'test',
                state: x.checks === 'pending' ? 'pending' : x.checks,
                startedAt: at(3),
                ...(x.checks !== 'pending' && { completedAt: at(1) }),
                url: `${x.url}/checks`,
              },
              { name: 'Validate PR title', state: 'pass', startedAt: at(5), completedAt: at(4.9) },
              { name: 'lint', state: 'pass', startedAt: at(5), completedAt: at(4) },
              { name: 'deploy preview', state: 'skipped' },
            ]
      return {
        body: `${x.title}.\n\n- **Why:** the logs had no request ids.\n- **How:** a \`requestId\` field on every line.\n\nRefs #${x.number - 1}.`,
        checks,
        fetchedAt: Date.now(),
      }
    },
    'pr.ready': (host, p) => {
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number)
      if (!x?.draft) throw new Error(`PR #${p.number} is not a draft`)
      x.draft = false
      return {}
    },
    'pr.merge': (host, p) => {
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number)
      if (x?.state !== 'open' || x.draft) throw new Error(`PR #${p.number} is not open and ready`)
      Object.assign(x, { state: 'merged', mergedAt: new Date().toISOString() })
      return {}
    },
    'pr.checkLog': (host, p) => (
      proj(host, p.project),
      {
        tail: "test\tRun tests\t  FAIL  src/log.test.ts > adds a requestId to every line\ntest\tRun tests\t  AssertionError: expected undefined to be 'r-1'\ntest\tRun tests\t##[error]Process completed with exit code 1.",
      }
    ),
    'agent.models': (host, p) => modelsOf(host, p.agent),
    'agent.usage': (host, p) => (
      p.refresh && usage.delete(`${host}/${p.agent}`),
      usage.get(`${host}/${p.agent}`) ?? usageOf(host, p.agent)
    ),
    'usage.report': (host, p) => usageReportOf(host, p, hostSettings.get(host)?.accounts),
    'session.deliver': (host, p) => {
      // the relayed text is logged, no agent runs
      find(host, p.session)
      const evs = log.get(p.session) ?? [],
        done = new Set(evs.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
      const m = evs.find((e) => e.type === 'message' && !done.has(e.id) && (p.id === undefined || e.id === p.id))
      if (m?.type !== 'message')
        throw new Error(
          p.id === undefined ? `no message waiting in session ${p.session}` : `no pending message ${p.id}`,
        )
      if (p.deliver) push(host, p.session, { type: 'user', text: m.text, relay: m.id })
      push(host, p.session, { type: 'message_resolved', id: m.id, delivered: p.deliver })
      return {}
    },
    'session.peers': () => [],
    'session.message': () => {
      throw new Error('no agents in mock mode')
    }, // chat messages: no agents here
    'session.start': () => {
      throw new Error('no agents in mock mode')
    },
    'session.read': () => {
      throw new Error('no agents in mock mode')
    },
    'session.review': () => {
      throw new Error('no agents in mock mode')
    },
    'session.review_read': () => {
      throw new Error('no agents in mock mode')
    },
    'factory.submit': () => {
      throw new Error('no agents in mock mode')
    },
    'factory.list': (host, p) => {
      const ids = hosts
        .find((h) => h.name === host)!
        .projects.map((x) => x.id)
        .filter((id) => !p.project || id === p.project) // ids are unique across hosts
      return {
        items: fItems.filter((i) => ids.includes(i.project)),
        log: fLog.filter((l) => ids.includes(l.project)),
        halted: [...fHalted].filter((id) => ids.includes(id)),
        paused: [...fPaused].filter((id) => ids.includes(id)),
        decisions: fDecisions.filter((d) => ids.includes(d.project) && d.pending),
        admission: Object.fromEntries(Object.entries(fAdmission).filter(([id]) => ids.includes(id))),
        lessons: fLessons.filter((l) => ids.includes(l.project) && l.state === 'proposed'),
        providers: [], // no agent runs here: none goes out
        ...(!fSigned && ids.includes('p1') && { signoff: { p1: fCandidate } }),
        configured: Object.fromEntries(
          ids
            .map((id) => [id, handlers['settings.get'](host, { project: id }).effective.factory])
            .filter(([, f]) => f)
            .map(([id, f]) => [id, factoryOf({ ...FACTORY_DEFAULTS, ...(f as object) })]),
        ),
      }
    },
    'factory.halt': (host, p) => (p.on ? fHalted.add(p.project) : fHalted.delete(p.project), {}),
    'factory.ready': (host, p) => {
      const f = handlers['settings.get'](host, { project: p.project }).effective.factory ?? {},
        no = handlers['settings.get'](host, { project: p.project }).effective.factory
          ? ''
          : 'this project has no factory settings ([factory] in its settings)'
      const v = mockView(p.key),
        kinds = [...FACTORY_KINDS, ...Object.keys(f.kinds ?? {})]
      const rowOf = (key: string) => ({
        ...readyRowOf(mockView(key), kinds, onLineOf(fItems.find((i) => i.project === p.project && i.key === key)), no),
        blocks: [
          {
            id: 'instruction' as const,
            text: 'duckdock factory: do the task below in this worktree. Commit your work on this branch with a clear message, leave no uncommitted changes, then stop.',
          },
        ],
      })
      const rows = v.children
        ? v.children.filter((x) => x.category === 'todo' || x.category === 'started').map((x) => rowOf(x.key))
        : [rowOf(p.key)]
      const agent = f.agent ?? 'claude'
      return {
        key: p.key,
        title: v.ticket.title,
        epic: !!v.children,
        rows,
        judgments: FACTORY_JUDGMENTS.map((id) => ({ id, answer: null, reason: null, shadow: true })),
        line: {
          agent,
          model: f.model ?? null,
          route: false,
          inspector: f.inspector === false ? false : (f.inspector?.agent ?? otherAgent(agent)),
          maxTurns: f.maxTurns ?? FACTORY_DEFAULTS.maxTurns,
          maxUsd: f.maxUsd ?? FACTORY_DEFAULTS.maxUsd,
          wip: f.wip ?? FACTORY_DEFAULTS.wip,
          queued: fItems.filter((i) => i.project === p.project && i.state === 'queued').length,
          gate: f.product?.role ?? null,
          halted: fHalted.has(p.project),
          protected: f.protected ?? FACTORY_PROTECTED,
        },
      }
    },
    'factory.enqueue': (host, p) => {
      if (!handlers['settings.get'](host, { project: p.project }).effective.factory)
        throw new Error('this project has no factory settings')
      const v = mockView(p.key),
        open = v.children?.filter((x) => x.category === 'todo' || x.category === 'started')
      if (open) {
        // an epic: its open children, each as its own enqueue
        const items: FactoryItem[] = [],
          skipped: { key: string; reason: string }[] = []
        for (const x of open)
          try {
            items.push(
              ...handlers['factory.enqueue'](host, { ...p, key: x.key }).items.map((i) =>
                Object.assign(i, { parent: i.parent ?? p.key }),
              ),
            )
          } catch (e) {
            skipped.push({ key: x.key, reason: (e as Error).message })
          }
        return { items, skipped }
      }
      const old = fItems.find((i) => i.key === p.key),
        kind = kindOfBody(v.body)
      // at the gate: the human's go (hostd's put, gated)
      if (old && GATE.includes(old.state)) return (fMove(old, 'queued', 'by the human'), { items: [old], skipped: [] })
      if (old && !OFF_LINE.includes(old.state)) throw new Error(`${p.key} is on the line already`)
      if (old?.report)
        throw new Error(
          `${p.key} waits for you to see its acceptance by ${String(old.acceptedBy).replace(/^role:/, '')}`,
        )
      if (v.ticket.category !== 'todo' && v.ticket.category !== 'started')
        throw new Error(`${p.key} is ${v.ticket.state} in the tracker: only an open ticket goes on the line`)
      if (!kind) throw new Error(`${p.key} has no "Kind: <name>" line in its description: add one`)
      if (!acceptanceOf(v.body).length)
        throw new Error(
          `${p.key} has no list under an "Acceptance criteria" heading in its description: add its criteria`,
        )
      const blockedBy = (v.blockedBy ?? []).map((x) => x.key)
      const done = handlers['settings.get'](host, { project: p.project }).effective.factory?.kinds?.[kind]?.done
      const i = factoryItem(p.project, p.key, 'queued', Date.now(), {
        kind,
        // a built-in kind's done is fixed (hostd kindsOf): code commits, the rest documents
        ...(kind !== 'code'
          && ((FACTORY_KINDS as readonly string[]).includes(kind) || done !== 'commits') && {
            doc: true as const,
          }),
        prompt: draftOf(v),
        url: v.ticket.url,
        run: (old?.run ?? 0) + 1,
        parent: v.parent ?? null,
        parentTitle: v.parentTitle ?? null,
        blockedBy,
        blocked: !!blockedBy.length,
      })
      fItems.splice(0, fItems.length, ...fItems.filter((x) => x.key !== p.key), i)
      fLog.push({ project: p.project, key: p.key, run: i.run, ts: Date.now(), from: null, to: 'queued', reason: null })
      return { items: [i], skipped: [] }
    },
    'factory.resolve': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !(i.state === 'waiting-human' || (i.state === 'pr' && p.to === 'dropped')))
        throw new Error(`${p.key} is not waiting for you`)
      fMove(i, p.to, p.to === 'pr' ? 'https://github.com/me/demo/pull/49' : 'by the human')
      return i
    },
    'factory.stop': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !RUNNING.includes(i.state)) throw new Error(`${p.key} is not running`)
      fMove(i, 'waiting-human', 'stopped by the human')
      return Object.assign(i, { ask: null })
    },
    // ENG-160's PR: two review rounds, the first's findings fixed but one; none for the rest (no PR this run)
    'factory.reviews': (host, p) =>
      p.key !== 'ENG-160'
        ? []
        : [
            {
              round: 1,
              reviewer: 'codex-reviewer',
              sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
              verdict: 'changes',
              ts: Date.now() - 30 * 60_000,
              changed: null,
              url: 'https://github.com/me/demo/pull/48#pullrequestreview-1',
              findings: [
                {
                  path: 'src/export.ts',
                  line: 41,
                  text: 'legacy_id is dropped from the header',
                  status: 'fixed',
                  url: null,
                },
                { path: 'src/export.test.ts', line: 12, text: 'no test covers 10k rows', status: 'open', url: null },
              ],
            },
            {
              round: 2,
              reviewer: 'codex-reviewer',
              sha: '9c41d02aa1b2c3d4e5f60718293a4b5c6d7e8f90',
              verdict: 'approve',
              ts: Date.now() - 10 * 60_000,
              changed: ['src/export.ts', 'src/export.test.ts'],
              url: 'https://github.com/me/demo/pull/48#pullrequestreview-2',
              findings: [],
            },
          ],
    'factory.escape': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !escapable(i))
        throw new Error(
          `${p.key} is ${!i ? 'not on the line' : HELD.includes(i.state) ? 'past its held window' : i.state}; only a merged run or a document a role accepted, in its held window, escapes`,
        )
      fMove(i, 'escaped', p.reason)
      return i
    },
    'factory.release_signoff': (host, p) => {
      if (p.project === 'p1' && fCandidate.startsWith(p.sha)) {
        fSigned = true
        for (const i of fItems)
          if (i.releaseWait?.startsWith('waits for R5')) i.releaseWait = `ready at ${fCandidate.slice(0, 12)}`
      }
      return {}
    },
    'factory.settle': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'escaped') throw new Error(`${p.key} has no escaped run to settle`)
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: 'settled by the human',
      })
      return Object.assign(i, { unsettled: undefined })
    },
    // Only what the items show: the demo has no history to count from.
    'factory.metrics': (host, p) =>
      [...new Set(handlers['factory.list'](host, p).items.map((i) => i.project))].map((project) => {
        const its = fItems.filter((i) => i.project === project),
          n = (s: FactoryState) => its.filter((i) => i.state === s).length
        const k = n('kept'),
          all = k + n('escaped'),
          [lo, hi] = wilson(k, all)
        return {
          project,
          days: p.days ?? 7,
          closed: { kept: k, escaped: n('escaped'), closed: n('closed'), dropped: n('dropped') },
          held: all ? { k, n: all, lo, hi } : null,
          usdPerKept: k
            ? its.filter((i) => i.state === 'kept' || i.state === 'escaped').reduce((t, i) => t + i.costUsd, 0) / k
            : null,
          fpy: { k, n: all },
          limited: { k: 0, n: all },
          humanMin: 0,
          inWindow: n('merged'),
        }
      }),
    'factory.route': (host, p) =>
      [...new Set(handlers['factory.list'](host, p).items.map((i) => i.project))].map((project) => ({
        project,
        days: 30,
        minN: 5,
        auto: false,
        kinds: [],
      })), // no history
    'factory.verdict': () => {
      throw new Error('no inspector chats in the demo')
    },
    'factory.propose': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.result': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.ask': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.role_answer': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.answer': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'working' || i.asking?.to !== 'human') throw new Error(`${p.key} asks the human nothing now`)
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: `answered by human after ${Math.round((Date.now() - i.asking.ts) / 60_000)}m: ${p.text.trim().slice(0, 300)}`,
      })
      const s = H(host).sessions.find((x) => x.id === i.session && x.asking?.key === i.key)
      if (s) {
        // its chat's question closed, the answer the builder's next message (hostd's reply)
        delete s.asking
        play(
          host,
          s.id,
          turn(
            host,
            s.id,
            `duckdock factory: the human's answer to your question:\n\n---\n${p.text.trim()}\n---\n\nCarry on with your task.`,
          ),
        )
      }
      return Object.assign(i, { asking: null, updatedAt: Date.now() })
    },
    'factory.dispute_open': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.accept_verdict': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.decide': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.confirm': (host, p) => {
      const d = fDecisions.find((x) => x.id === p.decision && x.project === p.project && x.pending)
      if (!d) throw new Error(`decision ${p.decision} waits for no confirmation`)
      const i = fItems.find((x) => x.project === d.project && x.key === d.key)
      if (p.ok && i && d.subject === 'gate' && d.verdict === 'go' && GATE.includes(i.state))
        fMove(i, 'queued', `by the human (${d.by}): ${d.reason}`)
      return Object.assign(d, { outcome: p.ok ? 'confirmed' : 'rejected', pending: false, updatedAt: Date.now() })
    },
    'factory.decisions': (host, p) => {
      const q = p.query?.trim().toLowerCase() ?? '',
        ids = hosts.find((h) => h.name === host)!.projects.map((x) => x.id)
      return fDecisions
        .filter(
          (d) =>
            ids.includes(d.project)
            && (!p.project || d.project === p.project)
            && (!q
              || [d.key, d.verdict, d.reason, d.matter, d.by, d.outcome].some((x) => x?.toLowerCase().includes(q))),
        )
        .reverse()
    },
    'factory.resume': (host, p) => (fPaused.delete(p.project), {}),
    'factory.providerResume': (host, p) => {
      throw new Error(`no provider ${p.key.slice(0, 100)} out`) // none is (factory.list)
    },
    'factory.revise': () => {
      throw new Error('no line agents in the demo')
    },
    'factory.watch_eval': (host, p) => {
      const a = fAdmission[p.project]
      if (!a) throw new Error(`project ${p.project} has no watch ([factory.watch] model)`)
      a.eval = { model: a.model, n: 10, agree: 9, at: Date.now(), weekly: false }
      Object.assign(a, { admitted: true, lost: false })
      return a.eval
    },
    'factory.decide_eval': () => [],
    'factory.lessons': (host, p) => fLessons.filter((l) => l.project === p.project).reverse(),
    'factory.lesson': (host, p) => {
      const l = fLessons.find((x) => x.id === p.id && x.project === p.project)
      if (!l || l.state !== (p.verdict === 'retire' ? 'active' : 'proposed'))
        throw new Error(`no lesson ${p.id} to ${p.verdict}`)
      return Object.assign(l, {
        state: p.verdict === 'approve' ? 'active' : 'retired',
        ...(p.text?.trim() && { text: p.text.trim() }),
        updatedAt: Date.now(),
      })
    },
    'factory.dispute': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (i?.state !== 'working' || !i.dispute) throw new Error(`${p.key} has no open dispute`)
      const note = p.note?.trim()
      fLog.push({
        project: i.project,
        key: i.key,
        run: i.run,
        ts: Date.now(),
        from: i.state,
        to: i.state,
        reason: `dispute ${p.verdict === 'keep' ? 'kept' : 'dropped'} by the human${note ? `: ${note}` : ''}`,
      })
      if (p.verdict === 'drop')
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `criterion dropped: ${i.dispute.text}`,
        })
      return Object.assign(i, { dispute: null, updatedAt: Date.now() })
    },
    'factory.accept': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (p.verdict === 'seen') {
        if (i?.state !== 'accepted' || !i.report) throw new Error(`${p.key} has no acceptance by a role to see`)
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: 'seen by the human',
        })
        return Object.assign(i, { report: false })
      }
      if (i?.state === 'pr' && p.verdict === 'accept' && i.sha) {
        // [factory.merge]: the human's accept on its sha
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `accepted by the human at ${i.sha.slice(0, 12)}`,
        })
        return Object.assign(i, { signed: i.sha, mergeWait: null })
      }
      if (i?.state !== 'delivered') throw new Error(`${p.key} is not delivered`)
      const note = p.note?.trim()
      if (p.verdict === 'accept')
        (fMove(i, 'accepted', note ? `by the human: ${note}` : 'by the human'), (i.acceptedBy = 'human'))
      else {
        fMove(i, 'working', note ? `rejected: ${note}` : 'rejected by the human')
        i.attempts++
      }
      return i
    },
    'factory.class': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i) throw new Error(`${p.key} is not on the line`)
      if (OFF_LINE.includes(i.state)) throw new Error(`${i.key} is ${i.state}: its class is settled`)
      const ks = Object.keys(factoryClasses())
      if (!ks.includes(p.class)) throw new Error(`class must be one of ${ks.join(', ')}`)
      return Object.assign(i, { class: p.class, classBy: 'human' as const, limits: classLimits(p.class) })
    },
    'factory.gate': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key)
      if (!i || !GATE.includes(i.state)) throw new Error(`${p.key} is not at the gate`)
      const note = p.note?.trim()
      if (p.verdict === 'clarify') {
        if (!note) throw new Error('clarify needs a note: what to clarify')
        fLog.push({
          project: i.project,
          key: i.key,
          run: i.run,
          ts: Date.now(),
          from: i.state,
          to: i.state,
          reason: `clarify: ${note}`,
        })
        return Object.assign(i, { reason: `clarify: ${note}` })
      }
      if ((p.kind || p.blockedBy) && !i.key.startsWith('FP-'))
        throw new Error(`${i.key}'s kind and blockers are its ticket's: edit the ticket`)
      if (p.kind) i.kind = p.kind
      if (p.class !== undefined && p.verdict !== 'go') throw new Error(`class goes with go, not ${p.verdict}`)
      if (p.class !== undefined && !Object.hasOwn(factoryClasses(), p.class))
        throw new Error(`class must be one of ${Object.keys(factoryClasses()).join(', ')}`)
      if (p.class) Object.assign(i, { class: p.class, classBy: 'human', limits: classLimits(p.class) })
      if (p.verdict === 'research') {
        const key = `FP-${fItems.filter((x) => x.key.startsWith('FP-')).length + 1}`
        fItems.push({
          ...i,
          key,
          state: 'queued',
          kind: 'research',
          doc: true,
          source: 'human',
          spawnedFrom: i.key,
          reason: null,
          prompt: `Research: ${i.prompt.split('\n')[0]}\n\n${i.prompt}`,
          url: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        fLog.push({
          project: i.project,
          key,
          run: 1,
          ts: Date.now(),
          from: null,
          to: 'queued',
          reason: `research for ${i.key}`,
        })
        if (i.state === 'proposed') fMove(i, 'deferred', `after ${key}`)
        return i
      }
      fMove(i, p.verdict === 'go' ? 'queued' : p.verdict === 'defer' ? 'deferred' : 'dropped', note || 'by the human')
      if (p.verdict === 'go' && p.blockedBy?.length) Object.assign(i, { blockedBy: p.blockedBy, blocked: true })
      return i
    },
    // the Work board's $: ENG-142 over two branches, API-91 on server-1, one branch naming no ticket
    'usage.byBranch': (host) =>
      host === 'local'
        ? [
            { branch: 'eng-142-fix-login-redirect', costUsd: 3.42, turns: 18, estimated: false, unpriced: false },
            { branch: 'eng-142-first-try', costUsd: 0.58, turns: 4, estimated: false, unpriced: false },
            { branch: 'dd/a3f9', costUsd: 1.1, turns: 6, estimated: false, unpriced: false },
          ]
        : [{ branch: 'api-91-retry-failed-payouts', costUsd: 2.07, turns: 11, estimated: true, unpriced: false }], // codex: from the price table
    'session.list': (host) => hosts.find((h) => h.name === host)!.sessions,
    'session.send': (host, p) => {
      const { s } = find(host, p.session)
      if (s.status === 'released') throw new Error('session is released')
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      const title =
        s.title === s.workspace.name && p.text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 60)
      if (title) retitle(s, title)
      const refs = checkImages(p.images).map(({ mime, buf }) => {
        const ref = { id: createHash('sha256').update(buf).digest('hex'), mime, bytes: buf.length }
        pics.set(`${s.id}/${ref.id}`, { mime, data: buf.toString('base64') })
        return ref
      })
      play(host, p.session, turn(host, p.session, p.text, true, refs))
      return {}
    },
    // Echoes the command; "false…" fails, "sleep…" runs until session.interrupt, printing "tick n" every 300 ms.
    'session.shell': (host, p) => {
      const { s } = find(host, p.session)
      if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
      if (!p.command.trim()) throw new Error('command must be a non-empty string')
      const id = Math.random().toString(16).slice(2, 10)
      push(host, s.id, { type: 'shell', id, command: p.command })
      const end = () =>
        push(host, s.id, {
          type: 'shell_end',
          id,
          output: `[mock] ${p.command}\nline 2\nline 3`,
          exitCode: p.command.startsWith('false') ? 1 : 0,
        })
      if (p.command.startsWith('sleep')) {
        let n = 0
        const tick = setInterval(
          () =>
            emit({
              type: 'output',
              host,
              session: s.id,
              id,
              tail: Array.from({ length: ++n }, (_, i) => `tick ${i + 1}`)
                .slice(-10)
                .join('\n'),
            }),
          300,
        )
        shells.set(s.id, [
          ...(shells.get(s.id) ?? []),
          () => (clearInterval(tick), push(host, s.id, { type: 'shell_end', id, output: '', exitCode: null })),
        ])
      } else setTimeout(end, 500)
      return { id }
    },
    'session.image': (host, p) => {
      const x = pics.get(`${find(host, p.session).s.id}/${p.id}`)
      if (!x) throw new Error(`no image ${p.id} in session ${p.session}`)
      return x
    },
    'session.rename': (host, p) => {
      const { s } = find(host, p.session)
      retitle(s, name(p.title, 'title'))
      return s
    },
    'session.remote': (host, p) => {
      const { s } = find(host, p.session)
      if (p.on) s.remote = `https://claude.ai/code/cse_mock${s.id}`
      else delete s.remote
      emit({ type: 'hosts' })
      return s
    },
    'workspace.rename': (host, p) => {
      const w = ws(host, p.id)
      w.label = name(p.label, 'label')
      emit({ type: 'hosts' })
      return w
    },
    'session.compact': (host, p) => {
      const { s } = find(host, p.session)
      if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
      if (!s.context) throw new Error(`session ${s.id} has no context to compact yet`)
      const n = (turns.get(s.id) ?? 0) + 1
      turns.set(s.id, n)
      play(host, s.id, [
        [0, { type: 'user', text: '/compact' }],
        [0, { type: 'status', status: 'working' }],
        [0, { type: 'turn_start', turn: n }],
        [1200, { type: 'turn_end', turn: n, costUsd: 0.05, model: modelNow(host, s.id) }],
        [0, { type: 'status', status: 'idle' }],
      ])
      setTimeout(
        () => ((s.context = { ...s.context!, used: Math.round(s.context!.window * 0.04) }), emit({ type: 'hosts' })),
        1250,
      )
      return {}
    },
    'session.commands': (host, p) => {
      const { s } = find(host, p.session)
      if (s.agent === 'codex' || s.status === 'released') return { commands: [] }
      return {
        commands: [
          { name: 'review', description: 'Review the current changes', argumentHint: '[pr]' },
          { name: 'init', description: 'Write an AGENTS.md for this repository' },
          { name: 'compact', description: 'Clear history but keep a summary in context' },
        ],
      }
    },
    'agent.commands': (_, p) => ({
      commands:
        p.agent === 'codex'
          ? []
          : [
              { name: 'review', description: 'Review the current changes', argumentHint: '[pr]' },
              { name: 'init', description: 'Write an AGENTS.md for this repository' },
            ],
      fetchedAt: Date.now(),
    }),
    'session.taskOutput': (host, p) => {
      const x = find(host, p.session).s.tasks?.find((x) => x.id === p.task)
      if (!x) throw new Error(`no task ${p.task} in session ${p.session}`)
      const n = Math.floor((Date.now() - x.startedAt) / 1000)
      const text =
        x.kind === 'agent'
          ? 'Reading src/log.ts\nGrep: "email" in src/\n3 matches; checking each'
          : x.status === 'running'
            ? Array.from(
                { length: 30 },
                (_, i) =>
                  `[dev] ${new Date(Date.now() - (30 - i) * 1000).toISOString().slice(11, 19)} GET /health 200 ${(n % 7) + (i % 5)}ms`,
              ).join('\n')
            : 'bun test v1.3.0\n\n 42 pass\n 0 fail\nRan 42 tests across 9 files. [1.2s]'
      return { text, truncated: x.status === 'running' }
    },
    'session.dump': (_, p) => ({ path: `/tmp/event-${p.session}-${p.seq}.txt` }),
    'session.stopTask': (host, p) => {
      const { s } = find(host, p.session),
        x = s.tasks?.find((x) => x.id === p.task)
      if (x?.status !== 'running') throw new Error(`no running task ${p.task} in session ${p.session}`)
      Object.assign(x, { status: 'stopped', endedAt: Date.now() })
      s.bg = s.tasks!.filter((x) => x.status === 'running').length || undefined
      emit({ type: 'hosts' })
      return {}
    },
    'session.interrupt': (host, p) => {
      const { s } = find(host, p.session)
      shells.get(s.id)?.forEach((f) => f())
      shells.delete(s.id)
      if (s.status === 'working') {
        timers.get(p.session)?.forEach(clearTimeout)
        push(host, p.session, { type: 'error', message: 'interrupted by user' })
        push(host, p.session, { type: 'turn_end', turn: turns.get(p.session) ?? 0 })
        push(host, p.session, { type: 'status', status: 'idle' })
      }
      return {}
    },
    'session.approve': (host, p) => {
      find(host, p.session)
      play(host, p.session, [
        [0, { type: 'approval_resolved', id: p.id, decision: p.decision }],
        ...(p.message ? ([[0, { type: 'user', text: p.message }]] as Step[]) : []),
        [0, { type: 'status', status: 'working' }],
        ...(p.decision === 'deny' || p.decision === 'never'
          ? ([[300, { type: 'assistant_text', text: 'OK, leaving the build dir alone.' }]] as Step[])
          : ([
              [300, { type: 'tool_call', id: p.id, name: 'Bash', input: { command: 'rm -rf build' } }],
              [300, { type: 'tool_result', id: p.id, output: '', isError: false }],
              [300, { type: 'assistant_text', text: 'Build dir removed and rebuilt.' }],
            ] as Step[])),
        [200, { type: 'turn_end', turn: 1, costUsd: 0.02, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      return {}
    },
    'session.answer': (host, p) => {
      find(host, p.session)
      for (const i of fItems) if (i.session === p.session && i.ask?.id === p.id) i.ask = null // the line's question, answered
      play(host, p.session, [
        [0, { type: 'answered', id: p.id, answers: p.answers }],
        [0, { type: 'status', status: 'working' }],
        [
          300,
          {
            type: 'assistant_text',
            text: p.answers
              ? `Going with ${p.answers.map((a) => a.join(', ') || 'none').join('; ')}.`
              : "OK, I won't ask.",
          },
        ],
        [200, { type: 'turn_end', turn: turns.get(p.session) ?? 1, costUsd: 0.01, diffstat: [] }],
        [0, { type: 'status', status: 'idle' }],
      ])
      return {}
    },
    'session.events': (host, p) => {
      find(host, p.session)
      const evs = (log.get(p.session) ?? []).filter((e) => e.seq > p.since && (p.before == null || e.seq < p.before))
      return p.limit ? evs.slice(-p.limit) : evs
    },
    'session.release': (host, p) => {
      const { s } = find(host, p.session)
      push(host, p.session, { type: 'status', status: 'released' })
      return { agentSessionId: s.agentSessionId, dir: s.workspace.dir }
    },
    'session.reclaim': (host, p) => {
      find(host, p.session)
      push(host, p.session, { type: 'status', status: 'idle' })
      return {}
    },
    'session.remove': (host, p) => {
      const { h, s } = find(host, p.session)
      gone.push(s) // workspace.history lists it again
      h.sessions = h.sessions.filter((s) => s.id !== p.session)
      log.delete(p.session)
      emit({ type: 'hosts' })
      return {}
    },
    'host.status': (host): HostStatus => {
      const tools: HostStatus['tools'] = {
        git: { path: '/usr/bin/git', version: 'git version 2.47.0' },
        tmux: { path: '/usr/bin/tmux', version: 'tmux 3.5a' },
        codegraph: {
          path: '/usr/local/bin/codegraph',
          version: '0.9.9',
          via: { by: 'npm', pkg: '@colbymchenry/codegraph' },
        },
        graphify: null,
        floorplan: { path: '/Users/me/.claude/plugins/cache/floorplan/floorplan/0.6.3', version: '0.6.3' },
        gh:
          host === 'local'
            ? {
                path: '/opt/homebrew/bin/gh',
                version: 'gh version 2.102.0 (2026-09-30)',
                via: { by: 'brew', pkg: 'gh', cask: false },
              }
            : null,
        claude: { path: '/usr/local/bin/claude', version: '2.1.0 (Claude Code)' },
        codex:
          host === 'local'
            ? {
                path: '/opt/homebrew/bin/codex',
                version: 'codex-cli 0.50.0',
                via: { by: 'brew', pkg: 'codex', cask: true },
              }
            : null,
        opencode: host === 'local' ? { path: '/opt/homebrew/bin/opencode', version: 'opencode v2.0.32' } : null,
        antigravity: host === 'local' ? { path: '/opt/homebrew/bin/agy', version: '1.4.8' } : null,
      }
      const home = HOME(host)
      const files = {
        claude: `${home}/.claude/settings.json`,
        codex: `${home}/.codex/config.toml`,
        opencode: `${home}/.config/opencode/opencode.json`,
      }
      const v = (a: AgentKind): [string, string][] => (tools[a] ? [['version', tools[a]!.version!]] : [])
      return host === 'local'
        ? {
            tools,
            agents: {
              claude: {
                auth: 'ok',
                detail: 'claude.ai (max)',
                warning: "ANTHROPIC_API_KEY is set in hostd's environment; it overrides the subscription login",
                info: [
                  ...v('claude'),
                  ['provider', 'firstParty'],
                  ['login', 'claude.ai (max)'],
                  ['org', 'Example Org'],
                  ['email', 'me@example.com'],
                ],
                configFile: files.claude,
              },
              codex: {
                auth: 'ok',
                detail: 'Logged in using ChatGPT',
                info: [...v('codex'), ['login', 'Logged in using ChatGPT']],
                configFile: files.codex,
              },
              opencode: {
                auth: 'missing',
                detail:
                  'no integrations (duckdock env and secrets are not seen here); run `opencode auth login` on this host',
                info: [...v('opencode'), ['credentials', '0'], ['envKeys', '0']],
                configFile: files.opencode,
              },
              antigravity: { auth: 'ok', detail: 'signed in', info: v('antigravity') },
            },
            gh: {
              auth: 'ok',
              detail: 'octocat',
              info: [
                ['version', tools.gh!.version!],
                ['account', 'octocat'],
                ['credentials', 'keyring'],
              ],
            },
          }
        : {
            tools,
            agents: {
              claude: {
                auth: 'missing',
                detail: 'not logged in; run `claude auth login` on this host',
                info: v('claude'),
                configFile: files.claude,
              },
              codex: { auth: 'unknown', detail: 'codex not found' },
              opencode: { auth: 'unknown', detail: 'opencode not found' },
              antigravity: { auth: 'unknown', detail: 'agy not found' },
            },
            gh: { auth: 'unknown', detail: 'gh not found' },
          }
    },
    'tool.updates': (host) => ({
      latest: host === 'local' ? { claude: '2.1.5', codex: '0.52.0' } : { claude: '2.1.5' },
      fetchedAt: Date.now(),
    }),
    'settings.get': (host, p) => {
      const h = hostSettings.get(host) ?? {}
      if (!p.project) return { host: h, effective: effective(h), source: null }
      const x = proj(host, p.project)
      const f = files.get(x.id)
      const trust = trustOf(x)
      const local = localSettings.get(`${host}/${p.project}`) ?? {}
      const gated = x.trustMode !== 'unsafe' && trust.state === 'trusted' ? f?.settings : null
      return {
        host: h,
        local,
        effective: effective(h, gated, local),
        source: f?.source ?? null,
        trust,
        ...(f && { fileText: f.text }),
        ...(f?.error && { error: f.error }),
        ...(gated?.factory && { fileFactory: true as const }),
        ...(f?.warning && { warning: f.warning }),
        ...(x.id === 'p1'
          && trust.state !== 'trusted' && { warning: 'branchPrefix ignored: must be a valid git ref prefix' }),
      }
    },
    'settings.setHost': (host, p) => {
      const v = checkHost(merge(hostSettings.get(host) ?? {}, p.patch))
      hostSettings.set(host, v)
      return v
    },
    'settings.setLocal': (host, p) => {
      const v = checkProject(merge(localSettings.get(`${host}/${proj(host, p.project).id}`) ?? {}, p.patch), 'local')
      localSettings.set(`${host}/${p.project}`, v)
      return v
    },
    'settings.trust': (host, p) => {
      const x = proj(host, p.project)
      if (files.get(x.id)?.error) throw new Error('fix the project settings file before trusting it')
      if (!hashOf(x.id)) throw new Error('project has no settings file to trust')
      if (p.hash !== hashOf(x.id)) throw new Error('project settings file changed since it was shown; review it again')
      approved.set(x.id, p.hash)
      return trustOf(recolor(x))
    },
    'settings.untrust': (host, p) => {
      const x = proj(host, p.project)
      approved.delete(x.id)
      return trustOf(recolor(x))
    },
    'secret.set': (host, p) => {
      if (!SECRET_NAME.test(p.name)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
      return (secretsOf(host).set(p.name, Date.now()), {})
    },
    'secret.delete': (host, p) => (secretsOf(host).delete(p.name), {}),
    'secret.list': (host) => [...secretsOf(host)].map(([name, updatedAt]) => ({ name, updatedAt })),
    // No agents run here to call trackers.
    'tracker.offer': () => ({}),
    'tracker.sync': () => ({}),
    'tracker.answer': () => ({}),
    'tracker.call': () => {
      throw new Error('no trackers in mock mode')
    },
    // A view builds at once here; its serve is the workspace's last port (else 20009).
    'view.run': (host, p) => {
      const i = fItems.find((x) => x.project === p.project && x.key === p.key),
        s = {
          name: p.name,
          state: 'ready' as const,
          stage: i ? (i.state === 'proposed' ? ('gate' as const) : ('accept' as const)) : ('manual' as const),
        }
      if (i) i.views = [...(i.views ?? []).filter((x) => x.name !== p.name), s]
      return s
    },
    'view.open': (host, p) => (
      handlers['view.run'](host, p),
      { port: (H(host).workspaces.find((w) => w.id === p.workspace)?.port ?? 20000) + 9 }
    ),
    'script.run': (host, p) => {
      const w = ws(host, p.workspace)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const name = p.name ?? 'dev'
      const s = RUN.find((r) => r.name === name)
      if (!s) throw new Error(`no run script ${name}`)
      stopScript(host, w.id, name)
      const k = `${host}/${w.id}/${name}`
      scriptLogs.set(k, '')
      times.set(k, { startedAt: Date.now() })
      let n = 0
      scriptOut(host, w.id, name, `$ ${s.command}\n`)
      running.set(
        k,
        setInterval(() => {
          if (name === 'dev')
            return scriptOut(host, w.id, name, `\x1b[32mlistening\x1b[0m on http://localhost:${w.port} (tick ${++n})\n`)
          scriptOut(host, w.id, name, '\x1b[1m3 pass\x1b[0m, 0 fail\n')
          clearInterval(running.get(k))
          running.delete(k)
          exits.set(k, 0)
          times.get(k)!.endedAt = Date.now()
          counted(host, w.id)
          emit({ type: 'scriptExit', host, workspace: w.id, name, code: 0, ...times.get(k) })
        }, 1000),
      )
      counted(host, w.id)
      return { ...s, running: true, ...times.get(k) }
    },
    'script.stop': (host, p) => (ws(host, p.workspace), stopScript(host, p.workspace, p.name), {}),
    'script.list': (host, p) => {
      const w = ws(host, p.workspace)
      return {
        run: RUN.map((s) => {
          const k = `${host}/${w.id}/${s.name}`
          return { ...s, running: running.has(k), ...(exits.has(k) && { code: exits.get(k) }), ...times.get(k) }
        }),
      }
    },
    'script.log': (host, p) => {
      const w = ws(host, p.workspace)
      const name = p.name ?? 'setup'
      const fallback =
        name === 'setup' && w.setup?.state === 'failed' ? '$ bun install\nerror: lockfile out of date\n' : ''
      return { text: scriptLogs.get(`${host}/${w.id}/${name}`) ?? fallback, truncated: false }
    },
    // Mock blobs are a single chunk each: read returns all of it.
    // A fake bundle; the chats blob is real.
    'workspace.export': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const chats = H(host).sessions.filter((s) => s.workspace.id === w.id)
      const busy = chats.filter((s) => midTurn(s.status)).length
      if (busy) throw new Error(`workspace busy: ${busy} chat(s) working`)
      const made = (text: string): BlobInfo => {
        const token = rid()
        writeFileSync(blob(token), text)
        return { token, size: text.length, sha256: 'mock' }
      }
      const moved: MovedChat[] =
        p.chats === false
          ? []
          : chats.map((s) => ({
              id: s.id,
              agent: s.agent,
              permission: s.permission,
              title: s.title,
              createdAt: s.createdAt,
              opts: {},
              events: log.get(s.id) ?? [],
            }))
      return {
        bundle: made('bundle'),
        chats: made(JSON.stringify(moved)),
        meta: {
          workspace: w.id,
          name: w.name,
          ...(w.label && { label: w.label }),
          branch: w.branch!,
          baseBranch: w.baseBranch,
          headSha: 'abc1234',
          checkpoint: 'def5678',
          tree: '0123abc',
          ownsBranch: true,
          origin: proj(host, w.projectId).origin ?? null,
          secretNames: secretNames(hostSettings.get(host) ?? {}),
          envDropped: [],
          lastSeqs: Object.fromEntries(chats.map((s) => [s.id, s.lastSeq])),
        },
      }
    },
    // Diverged: the project here has a workspace on that branch (live: overwrite is refused as checked out). No revive.
    'workspace.import': (host, p) => {
      const h = H(host)
      const x = proj(host, p.project)
      let text = ''
      try {
        text = readFileSync(blob(p.chats.token), 'utf8')
      } catch {}
      const chats = JSON.parse(text || '[]') as MovedChat[]
      rmSync(blob(p.bundle.token), { force: true })
      rmSync(blob(p.chats.token), { force: true })
      let branch = p.meta.branch
      const there = h.workspaces.find((w) => w.projectId === x.id && w.branch === branch)
      if (there && !p.onDiverged) throw new Error(`diverged: branch ${branch} here has commits the moved one lacks`)
      if (there && p.onDiverged === 'overwrite' && !there.archivedAt)
        throw new Error(`branch ${branch} is checked out in another worktree here`)
      if (there && p.onDiverged === 'rename') branch = `${branch}-moved-1`
      const w: Workspace = {
        ...workspace(rid(), x, branch),
        name: p.meta.name,
        ...(p.meta.label && { label: p.meta.label }),
        movedFrom: { host: p.fromHost, workspace: p.meta.workspace },
      }
      h.workspaces.push(w)
      for (const c of chats) {
        const s: Session = {
          ...session(rid(), c.agent, 'idle', c.title, w),
          agentSessionId: null,
          movedFrom: { host: p.fromHost, session: c.id },
        }
        h.sessions.push(s)
        // Not push: a live event for a chat no one subscribed to yet would make the app subscribe past its history.
        s.lastSeq = (c.events.at(-1)?.seq ?? 0) + 1
        log.set(s.id, [
          ...c.events.map((e) => ({ ...e, session: s.id })),
          { type: 'moved', fromHost: p.fromHost, session: s.id, seq: s.lastSeq, ts: Date.now() },
        ])
      }
      emit({ type: 'hosts' })
      return w
    },
    'blob.read': (_, p) => {
      let data: string
      try {
        data = readFileSync(blob(p.token)).toString('base64')
      } catch {
        throw new Error('no such blob')
      }
      rmSync(blob(p.token), { force: true })
      return { data, eof: true }
    },
    'blob.write': (_, p) => {
      const token = p.token ?? rid()
      appendFileSync(blob(token), Buffer.from(p.data, 'base64'))
      return { token, path: blob(token) }
    },
  }

  return {
    hosts: () => hosts,
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async call(host, method, params) {
      await Bun.sleep(30)
      if (!hosts.find((h) => h.name === host)?.connected) throw new Error(`${host} is disconnected`)
      const r = (handlers[method] as (h: string, p: typeof params) => Result<typeof method>)(host, params)
      // As hostd: factory {project} once a factory.* call changed the line (a read changes nothing: no read loop).
      const project = (params as { project?: string }).project
      if (method.startsWith('factory.') && project) {
        const m = JSON.stringify(handlers['factory.list'](host, {}))
        if (facMarks.get(host) !== m) (facMarks.set(host, m), emit({ type: 'factory', host, project }))
      }
      return r
    },
    async interactive(host, argv) {
      if (argv[1] === 'has-session') return 1 // tmux gone: native reclaims
      if (argv[0] === 'sh' && argv[2]?.includes('VISUAL'))
        return Bun.spawn(argv, { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited // $VISUAL here, as on a host
      return Bun.spawn(['sh', '-c', 'echo "[mock $0] \\$ $*"; sleep 1', host, ...argv], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      }).exited
    },
    async addHost(name) {
      if (!hosts.some((h) => h.name === name))
        hosts.push({ name, connected: true, projects: [], workspaces: [], sessions: [] })
      emit({ type: 'hosts' })
    },
    async removeHost(name) {
      const i = hosts.findIndex((h) => h.name === name)
      if (i >= 0) hosts.splice(i, 1)
      emit({ type: 'hosts' })
    },
  }
}

// Add host and Settings › Connection without ssh: made-up ~/.ssh/config aliases, duckdock's own blocks in memory. A
// check fails at connect for ~/.ssh/id_rsa (the host takes no such key) and passes otherwise.
export function mockSsh() {
  const own = new Map([
    [
      'server-1',
      'Host server-1\n  HostName 10.0.4.12\n  User me\n  Port 2222\n  IdentityFile ~/.ssh/id_ed25519\n  ProxyJump bastion\n  ServerAliveInterval 15',
    ],
  ])
  const config: Record<string, Partial<Resolved>> = {
    bastion: { user: 'me', hostname: 'bastion.example.com', port: 22, identity: '~/.ssh/id_ed25519' },
    'build-box': { user: 'me', hostname: 'build-box.lan', port: 22, identity: '~/.ssh/id_ed25519', jump: 'bastion' },
    'staging-db': {
      user: 'deploy',
      hostname: '10.0.9.40',
      port: 22,
      identity: '~/.ssh/deploy_ed25519',
      jump: 'bastion',
    },
    'mac-mini': { user: 'me', hostname: 'mac-mini.local', port: 22 },
    pi: { user: 'pi', hostname: '192.168.1.31', port: 2201, identity: '~/.ssh/id_ed25519' },
  }
  const fields = (raw: string): Partial<Resolved> => {
    const v = (k: string) =>
      raw
        .split('\n')
        .map(kv)
        .find((x) => x?.key === k)?.value
    return {
      hostname: v('hostname'),
      user: v('user') ?? 'me',
      port: Number(v('port') ?? 22),
      identity: v('identityfile'),
      jump: v('proxyjump'),
    }
  }
  const of = (a: string) => (own.has(a) ? fields(own.get(a)!) : config[a])
  return {
    hosts: async () =>
      [...own.keys(), ...Object.keys(config)].map((alias) => ({ alias, own: own.has(alias), ...of(alias) })),
    get: async (alias: string) => {
      if (own.has(alias)) return { raw: own.get(alias)!, own: true, bin: extra(own.get(alias)!, 'bin') }
      const r = config[alias] ?? { hostname: alias }
      return {
        raw: [
          `Host ${alias}`,
          `  HostName ${r.hostname}`,
          r.user && `  User ${r.user}`,
          r.port && r.port !== 22 && `  Port ${r.port}`,
          r.identity && `  IdentityFile ${r.identity}`,
          r.jump && `  ProxyJump ${r.jump}`,
        ]
          .filter(Boolean)
          .join('\n'),
        own: false,
      }
    },
    set: async (alias: string, raw: string) => {
      const e = blockError(raw),
        was = own.get(alias)
      if (e || aliasOf(raw) !== alias)
        throw new Error(e ? `line ${e.line}: invalid` : `the block is for ${aliasOf(raw)}`)
      own.set(alias, raw)
      return was
    },
    unset: async (alias: string, raw?: string) => void (raw === undefined ? own.delete(alias) : own.set(alias, raw)),
    // No ssh; mock hosts never reach the user's hosts file. Fails as a check would, for ~/.ssh/id_rsa.
    deploy: async (alias: string, log: (s: string) => void) => {
      await Bun.sleep(200) // a deploy takes a while: a second add meets the first in flight
      if (of(alias)?.identity === '~/.ssh/id_rsa')
        throw new Error(`ssh ${alias} uname -sm: Permission denied (publickey).`)
      log(`[mock] deployed to ${alias}`)
    },
    // signal: cancelled, the steps stop with nothing more emitted.
    check: async (target: { alias?: string; raw?: string }, emit: (s: CheckStep) => void, signal?: AbortSignal) => {
      const alias = target.raw ? aliasOf(target.raw) : target.alias!
      const r = (target.raw ? fields(target.raw) : of(alias)) ?? { hostname: alias, user: 'me', port: 22 }
      const out = (s: CheckStep) => !signal?.aborted && (emit(s), true)
      const nap = (ms: number) =>
        new Promise<void>((ok) => {
          const t = setTimeout(ok, ms)
          signal?.addEventListener('abort', () => (clearTimeout(t), ok()), { once: true })
        })
      const step = async (s: CheckStep['step'], ms: number, detail: string) =>
        out({ step: s, state: 'run' }) && (await nap(ms), out({ step: s, state: 'ok', ms, detail }))
      if (!(await step('resolve', 38, `${r.user}@${r.hostname}:${r.port}${r.jump ? ` via ${r.jump}` : ''}`)))
        return false
      if (r.identity === '~/.ssh/id_rsa') {
        out({ step: 'connect', state: 'run' })
        await nap(1200)
        out({
          step: 'connect',
          state: 'fail',
          ms: 1200,
          why: 'Permission denied (publickey).',
          detail: `$ ssh ${alias} true\n${r.user}@${r.hostname}: Permission denied (publickey).`,
        })
        return false
      }
      return (
        !!(await step('connect', 812, ''))
        && !!(await step('platform', 64, 'Linux x86_64'))
        && !!(await step('hostd', 210, alias === 'staging-db' ? VERSION : ''))
      )
    },
    keys: async () => [
      { path: '~/.ssh/deploy_ed25519', agent: false },
      { path: '~/.ssh/id_ed25519', agent: true },
      { path: '~/.ssh/id_rsa', agent: false },
    ],
  }
}
