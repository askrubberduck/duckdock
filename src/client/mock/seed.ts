// The demo's data: its hosts, projects, workspaces and chats, the chats' scripted turns, PRs, models and usage.
import { isAgent } from '../../agents.ts'
import { Duration } from '../../lib/time.ts'
import { type ForgeInfo, forgeInfo, forgeKind, layoutOf, repoKey, VERSION, periodOf } from '../../protocol.ts'
import type {
  AgentProvider,
  Account,
  AgentEvent,
  AgentId,
  AgentKind,
  AgentOption,
  AgentUsage,
  ModelInfo,
  Params,
  Project,
  PullRequest,
  Result,
  Session,
  ProviderOut,
  SessionEvent,
  SessionStatus,
  UsageReport,
  UsageRow,
  Workspace,
} from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { parent, type HostState } from '../types.ts'

export type Step = [delayMs: number, e: AgentEvent]
export const todoList = (done: number): AgentEvent => ({
  type: 'todos',
  items: ['Read the handler', 'Fix the guard', 'Run the tests'].map((text, i) => ({
    text,
    status: i < done ? 'done' : i === done ? 'active' : 'pending',
  })),
})

export const PATCH_BRANCH = `diff --git a/src/app.ts b/src/app.ts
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
export const PATCH_TURN = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1,3 +1,4 @@
 # demo
 
-A demo.
+A demo server.
+Logs every request.
`

export function stat(patch: string) {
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
export const MODELS: Record<AgentKind, ModelInfo[]> = {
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
      name: 'Sol 6.1',
      efforts: [...E, 'ultra'],
      defaultEffort: 'medium',
      isDefault: true,
      fast: 'priority',
    },
    { id: 'gpt-6-astra', name: 'Astra 6', efforts: [...E, 'ultra'], defaultEffort: 'low' },
    { id: 'gpt-6-luna', name: 'Luna 6', efforts: E, defaultEffort: 'medium' },
    { id: 'gpt-5.6-terra', name: 'Terra 5.6', efforts: [...E, 'ultra'], defaultEffort: 'medium' },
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
    {
      id: 'gemini-4-argon',
      name: 'Argon 4',
      efforts: ['high', 'xhigh', 'medium', 'low'],
      defaultEffort: 'medium',
    },
    { id: 'gemini-3.8-flash', name: 'Flash 3.8', efforts: ['medium', 'high', 'low'], defaultEffort: 'medium' },
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', efforts: [] },
  ],
  grok: [
    {
      id: 'grok-4.7',
      name: 'Grok 4.7',
      efforts: ['xhigh', 'high', 'medium', 'low'], // grok lists the highest first
      defaultEffort: 'high',
      isDefault: true,
    },
  ],
}
// local: opencode without a login sees only its free models (then one provider: its default is known).
export const modelsOf = (host: string, agent: AgentId): Result<'agent.models'> => {
  if (!isAgent(agent)) return { models: [], error: `unknown agent ${agent}`, fetchedAt: Date.now() }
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
const OPTIONS: Record<AgentKind, AgentOption[] | null> = {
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
  codex: null,
  antigravity: null,
  grok: null,
}

// Plan limits as the adapters map them (fixtures: claude-usage.json, codex-rate-limits.json).
// opencode's catalog, a few of its 332: via is the first env name the agent's env sets (a key from duckdock or the
// host), saved a login of opencode's own (GitHub Copilot on local).
const CATALOG: Omit<AgentProvider, 'via' | 'saved'>[] = [
  { id: 'openrouter', name: 'OpenRouter', env: ['OPENROUTER_API_KEY'], login: false },
  { id: 'anthropic', name: 'Anthropic', env: ['ANTHROPIC_API_KEY'], login: false },
  { id: 'openai', name: 'OpenAI', env: ['OPENAI_API_KEY'], login: true },
  { id: 'deepseek', name: 'DeepSeek', env: ['DEEPSEEK_API_KEY'], login: false },
  { id: 'moonshotai', name: 'Moonshot AI', env: ['MOONSHOT_API_KEY'], login: false },
  { id: 'kimi-code-plan-global', name: 'Kimi For Coding (kimi.ai)', env: ['KIMI_API_KEY'], login: false },
  { id: 'zai', name: 'Z.AI', env: ['ZHIPU_API_KEY'], login: false },
  { id: 'alibaba', name: 'Alibaba', env: ['DASHSCOPE_API_KEY'], login: false },
  { id: 'minimax', name: 'MiniMax (minimax.io)', env: ['MINIMAX_API_KEY'], login: false },
  { id: 'github-copilot', name: 'GitHub Copilot', env: ['GITHUB_TOKEN'], login: true },
  { id: 'claude-agent', name: 'Claude Agent', env: [], login: true },
]
export const providersOf = (host: string, env: Record<string, string> = {}): AgentProvider[] =>
  CATALOG.map((p) => {
    const via = p.env.find((v) => env[v])
    return { ...p, ...(via && { via }), ...(host === 'local' && p.id === 'github-copilot' && { saved: true }) }
  })
export const usageOf = (host: string, agent: AgentKind): AgentUsage => {
  const at = (h: number) => Math.round((Date.now() + h * Duration.Hour) / Duration.Minute) * Duration.Minute
  if (host !== 'local')
    return {
      windows: [],
      error: agent === 'claude' ? 'not signed in' : `${agent} executable not found on PATH`,
      fetchedAt: Date.now(),
    }
  if (agent === 'claude')
    return {
      account: {
        id: 'me@example.com',
        kind: 'subscription',
        plan: 'Ultra',
        email: 'me@example.com',
        tier: 'default_claude_max_20x',
        billing: { type: 'stripe_subscription', since: at(-24 * 300), next: at(24 * 5), estimated: true },
      },
      windows: [
        { label: '5h', usedPercent: 42, resetsAt: at(2.3) },
        { label: 'week', usedPercent: 61, resetsAt: at(90) },
        { label: 'week:Fable', usedPercent: 18, resetsAt: at(90) },
      ],
      credits: { used: 12.4, limit: 50, currency: 'USD', source: 'claude extra usage' },
      fetchedAt: Date.now() - 2 * Duration.Minute,
    }
  if (agent === 'codex')
    return {
      account: {
        id: 'acc-me',
        kind: 'subscription',
        plan: 'plus',
        email: 'me@example.com',
        billing: { until: at(24 * 12) },
      },
      windows: [
        { label: '5h', usedPercent: 23, resetsAt: at(4) },
        { label: 'week', usedPercent: 87, resetsAt: at(51) },
      ],
      credits: { balance: '120', unlimited: false, source: 'codex' },
      fetchedAt: Date.now(),
    }
  if (agent === 'antigravity')
    return {
      account: { kind: 'subscription' },
      windows: [
        { label: '5h', usedPercent: 26, resetsAt: at(1) },
        { label: 'week', usedPercent: 6, resetsAt: at(160) },
        { label: '5h:Claude and GPT', usedPercent: 0, resetsAt: null },
        { label: 'week:Claude and GPT', usedPercent: 0, resetsAt: null },
      ],
      fetchedAt: Date.now(),
    }
  if (agent === 'grok')
    return {
      account: { kind: 'subscription', plan: 'SuperGrok' },
      windows: [{ label: 'week', usedPercent: 14, resetsAt: at(120) }],
      fetchedAt: Date.now(),
    }
  return { windows: [], error: 'no usage API for opencode', fetchedAt: Date.now() }
}

// demo's PRs: GitHub's stack main <- #41 <- #42 (workspace a3f9's branch) <- #43, a lone PR, a fork PR and a merged one.
// A host other than local has no gh login.
export const NO_GH = 'gh is not logged in; run `gh auth login` on this host'
export const ago = (h: number) => new Date(Date.now() - h * Duration.Hour).toISOString()
const pr = (number: number, head: string, base: string, title: string, o: Partial<PullRequest> = {}): PullRequest => ({
  number,
  forge: 'github',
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
const layer = (position: number) => ({ stack: { number: 47, position, size: 3, base: 'main' } })
export const DEMO_PRS: PullRequest[] = [
  pr(41, 'feat/logger', 'main', 'Add a logger module', { review: 'approved', ...layer(1) }),
  pr(42, 'dd/a3f9', 'feat/logger', 'Log every request', {
    ...layer(2),
    checks: 'pending',
    mergeable: 'blocked',
    review: 'required',
  }),
  pr(43, 'feat/log-rotate', 'dd/a3f9', 'Rotate log files', {
    ...layer(3),
    draft: true,
    checks: 'fail',
    mergeable: 'blocked',
  }),
  pr(44, 'fix/readme', 'main', 'Fix README typos', { checks: null, behind: true }),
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

export const rid = () => Math.random().toString(16).slice(2, 6)
// The mock's forges, picked and described as hostd's (forgeKind, forgeInfo).
const forgeOfOrigin = (origin: string | null): ForgeInfo | undefined => {
  const k = repoKey(origin)
  if (!k) return undefined
  return forgeInfo(forgeKind(k))
}
// Paths under /notes stand for plain (non-git) folders. Every git project's origin is me/<name> on GitHub, legacy's on
// GitLab.
export const project = (id: string, path: string, git = !path.includes('/notes')): Project => {
  const name = path.split('/').pop()!
  const origin = !git ? null : name === 'legacy' ? `git@gitlab.com:me/${name}.git` : `git@github.com:me/${name}.git`
  const forge = forgeOfOrigin(origin)
  return {
    id: asProjectId(id),
    path,
    name,
    git,
    createdAt: Date.now(),
    trustMode: 'ask',
    trustColor: 'grey',
    origin,
    approvedOrigin: origin,
    ...(forge && { forge }),
    layout: layoutOf(git),
  }
}
// Each host's folder tree at start (fs.list); "name*" is a git repo.
export const TREE: Record<string, string[]> = {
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
export const HOME = (host: string) => (host === 'local' ? '/Users/me' : '/home/me')
export const expand = (host: string, p: string) =>
  (p === '~' || p.startsWith('~/') ? HOME(host) + p.slice(1) : p).replace(/(.)\/+$/, '$1')
export const entry = (t: Record<string, string[]>, p: string) =>
  (t[parent(p)] ?? []).find((k) => k.replace('*', '') === p.split('/').pop())
export const isGit = (t: Record<string, string[]>, p: string) => !!entry(t, p)?.endsWith('*')
let nextPort = 41000
export const newPort = () => (nextPort += 10)
// Files outside any workspace that a chat may link.
export const OUTSIDE = ['~/docs/design.md']
export const FILES = [
  'README.md',
  'package.json',
  'src/app.ts',
  'src/log.ts',
  'src/lib/util.ts',
  'assets/logo.png',
  'data/big.log',
]
// branch null: a folder workspace, on main in a git project.
export function workspace(id: string, p: Project, branch: string | null): Workspace {
  return {
    id: asWorkspaceId(id),
    projectId: p.id,
    ticket: null,
    name: branch ? id : p.name,
    repoPath: p.path,
    dir: branch ? `${p.path}/.duckdock/${id}` : p.path,
    mode: branch ? 'worktree' : 'folder',
    branch: branch ?? (p.git ? 'main' : null),
    baseBranch: null,
    port: newPort(),
  }
}
export function session(
  id: string,
  agent: Session['agent'],
  status: SessionStatus,
  title: string,
  workspace: Workspace,
): Session {
  return {
    id: asSessionId(id),
    agent,
    agentSessionId: `${agent}-${id}-0000`,
    status,
    permission: 'ask',
    title,
    lastSeq: 0,
    replySeq: 0,
    createdAt: Date.now(),
    kind: 'chat',
    workspace,
  }
}

// speed: the scripted steps' pace, divided into their delays (tests set it to reach the demo's late steps sooner).
export const mockLimits = { speed: 1 }
// A tool.install's run on a mock host (hosts.ts): it says what it would run, then exits 0. A test sets its own.
export const mockInstall = {
  run: async (host: string, argv: string[], say: (s: string) => void): Promise<number> => {
    await new Promise((r) => setTimeout(r, 1000 / mockLimits.speed))
    say(`[mock ${host}] $ ${argv.join(' ')}\n`)
    return 0
  },
}
// out: providers a test puts out on the mock's hosts (none in the demo); factory.providerResume brings one back.
export const mockOut: { host: string; out: ProviderOut }[] = []

// A few weeks of made-up usage, the same on every call: two accounts, three projects (one removed), some work outside.
export const MOCK_ACCOUNTS: Account[] = [
  { id: 'me@example.com', agent: 'claude', kind: 'subscription', label: 'Ultra', email: 'me@example.com' },
  { id: 'key:1a2b3c4d', agent: 'codex', kind: 'apiKey', label: 'openai', name: 'Work key' },
]
export function usageReportOf(
  host: string,
  p: Params<'usage.report'>,
  names: Record<string, { name?: string }> = {},
): UsageReport {
  const rows = new Map<string, UsageRow>()
  const projects = host === 'local' ? ['demo', 'notes', 'legacy'] : ['app', 'demo']
  for (let ts = p.from, i = 0; ts < p.to; ts += Duration.Day, i++) {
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
          projectState: name === 'legacy' ? 'removed' : state === 'external' ? 'external' : 'live',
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
    ...(names[`${a.agent}:${a.id}`]?.name && { name: names[`${a.agent}:${a.id}`]!.name }),
  }))
  return { rows: [...rows.values()], accounts, missing: host === 'local' ? 2 : 0, scanning: false }
}

export function seedHosts() {
  const demo = project('p1', '/Users/me/code/demo')
  const app = project('p2', '/srv/app')
  const wa = { ...workspace('a3f9', demo, 'dd/a3f9'), baseBranch: 'feat/logger' } // #42's, over #41
  const wb = workspace('b004', demo, null)
  const wc = workspace('7c21', app, 'dd/7c21')
  const we = workspace('e441', demo, 'dd/e441') // default-named, its chat untitled: the first send names both
  const wf = workspace('f00d', demo, 'eng-142-fix-login-redirect') // MOCK_TICKETS' ENG-142
  wa.label = 'Request logging'
  wf.ticket = { key: 'ENG-142', tracker: 'linear' }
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
  const demo2 = {
    ...project('p5', '/home/me/src/demo'),
    origin: 'https://github.com/me/demo.git',
    approvedOrigin: 'https://github.com/me/demo.git',
  }
  const wd = workspace('d201', demo2, 'api-91-retry-failed-payouts')
  wd.ticket = { tracker: 'jira', key: 'API-91' } // MOCK_TICKETS' API-91: done with changes, no PR (Work's Needs you)
  wd.label = 'Benchmark on the big box'
  wd.diff = { added: 42, removed: 7, ahead: 2 }
  const hosts: HostState[] = [
    {
      name: 'local',
      home: HOME('local'),
      connected: true,
      version: VERSION,
      projects: [demo, notes, legacy],
      workspaces: [wa, wb, we, wf, wn, wl],
      sessions: [
        {
          ...session('a3f9', 'claude', 'working', 'add request logging', wa),
          createdAt: Date.now() - 37 * Duration.Minute,
          context: {
            used: 693_000,
            window: 1_000_000,
            compactAt: 963_000,
            parts: [
              { id: 'chat', tokens: 641_000 },
              { id: 'mcp', tokens: 20_000 },
              { id: 'system', tokens: 18_000 },
              { id: 'memory', tokens: 8_000 },
              { id: 'skills', tokens: 6_000 },
            ],
          },
          bg: 2, // bt1, bt2
          tasks: [
            {
              id: 'bt1',
              kind: 'bash',
              description: 'bun run dev --watch',
              status: 'running',
              startedAt: Date.now() - 12 * Duration.Minute,
            },
            {
              id: 'bt2',
              kind: 'agent',
              description: 'Run the slow suite',
              tool: 'ag2',
              status: 'running',
              startedAt: Date.now() - 3 * Duration.Minute,
            },
            {
              id: 'bt3',
              kind: 'bash',
              description: 'bun test',
              status: 'completed',
              startedAt: Date.now() - 20 * Duration.Minute,
              endedAt: Date.now() - 19 * Duration.Minute,
            },
          ],
        },
        { ...session('b004', 'codex', 'idle', 'explain build', wb), context: { used: 172_000, window: 200_000 } }, // warn
        { ...session('e441', 'claude', 'idle', 'e441', we), createdAt: Date.now() - 2 * Duration.Hour },
        {
          ...session('f00d', 'codex', 'idle', 'Fix the login redirect loop', wf),
          createdAt: Date.now() - 5 * Duration.Day,
        },
        {
          ...session('f00e', 'claude', 'idle', 'Review the session cookie flags', wf),
          kind: 'builder',
          factoryKey: 'ENG-166',
          createdAt: Date.now() - 4 * Duration.Day,
        },
        {
          ...session('f00f', 'claude', 'idle', 'CSV speed', wf),
          kind: 'builder',
          factoryKey: 'ENG-167',
          createdAt: Date.now() - 4 * Duration.Day - 1000,
        },
        {
          ...session('n001', 'claude', 'idle', 'summarise meeting notes', wn), // stays working
          // Session.mcp: one server down, one waiting for a sign-in (session.mcpRestart clears one)
          mcp: [
            { name: 'notion', state: 'failed', error: 'spawn notion-mcp ENOENT' },
            { name: 'linear', state: 'auth' },
          ],
          // Session.turnStat: its running turn's files so far, as its workspace.diff turn shows them (PATCH_TURN)
          turnStat: { turn: 1, stat: [{ path: 'README.md', added: 2, removed: 1 }] },
        },
        session('l001', 'codex', 'idle', 'port to node 22', wl), // its turn fails
      ],
    },
    {
      name: 'server-1',
      home: HOME('server-1'),
      connected: true,
      version: VERSION,
      projects: [app, demo2],
      workspaces: [wc, wh, wd],
      sessions: [
        {
          ...session('d201', 'codex', 'idle', 'Benchmark on the big box', wd),
          createdAt: Date.now() - 40 * Duration.Minute,
        },
        {
          ...session('7c21', 'claude', 'working', 'clean build dir', wc),
          context: { used: 192_000, window: 200_000, compactAt: 167_000 },
        }, // err
        {
          ...session('h1st', 'claude', 'idle', 'Long refactor, many turns', wh),
          createdAt: Date.now() - 3 * Duration.Day,
        },
      ],
    },
  ]
  return { hosts, demo, app, notes, legacy, wb }
}

// h1st's history: 140 turns of 5 events (700), an hour apart, ending three days ago.
export function h1stEvents(t0: number): SessionEvent[] {
  const evs: SessionEvent[] = []
  const add = (e: AgentEvent, ts: number) =>
    evs.push({ ...e, session: 'h1st', seq: evs.length + 1, ts } as SessionEvent)
  for (let n = 1; n <= 140; n++) {
    const ts = t0 + n * Duration.Minute
    add({ type: 'user', text: `step ${n}: move module ${n} to the new layout` }, ts)
    add({ type: 'tool_call', id: `h${n}`, name: 'Edit', input: { file_path: `src/mod${n}.ts` } }, ts + 1000)
    add({ type: 'tool_result', id: `h${n}`, output: 'ok', isError: false }, ts + 2000)
    add({ type: 'assistant_text', text: `Moved module ${n}.` }, ts + 3000)
    add({ type: 'turn_end', turn: n, costUsd: 0.01 }, ts + 4000)
  }
  // the factory's message (not the human's words), the chat's own message to another chat, then one waiting for the human
  const tf = t0 + 140 * Duration.Minute + 30_000
  add(
    {
      type: 'user',
      text: "duckdock factory: the project's check `bun run test` failed. Fix it, then finish.\n\n---\n(fail) router splits /v1 [2.1ms]\n---",
      origin: {
        kind: 'factory',
        note: 'check',
        bad: true,
        body: "the project's check `bun run test` failed. Fix it, then finish.\n\n---\n(fail) router splits /v1 [2.1ms]\n---",
      },
    },
    tf,
  )
  add(
    {
      type: 'message_sent',
      id: 'msg0',
      to: asSessionId('7c21'),
      toTitle: 'clean build dir',
      text: "Is build/ still needed? I'm moving the router.",
    },
    tf + 1500,
  )
  add({ type: 'assistant_text', text: 'Fixed the router test; asked the build chat about build/.' }, tf + 3000)
  add({ type: 'turn_end', turn: 141, costUsd: 0.01 }, tf + 4000)
  add(
    {
      type: 'message',
      id: 'msg1',
      from: asSessionId('7c21'),
      fromTitle: 'clean build dir',
      workspace: 'app',
      text: 'build/ is gone; rebase on main before the next push.',
    },
    t0 + 141 * Duration.Minute,
  )
  return evs
}

// The demo chats' scripted history and live activity.
export const demoPlays = (): [host: string, id: string, steps: Step[]][] => [
  [
    'local',
    'a3f9',
    [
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
        {
          type: 'tool_call',
          id: 't3',
          name: 'Bash',
          input: { command: 'bun test', description: 'Run the test suite' },
        },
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
            model: 'haiku',
          },
        },
      ],
      [300, { type: 'assistant_text', text: 'Searching handlers.', parent: 'ag1', model: 'haiku' }],
      [300, { type: 'tool_call', id: 's1', name: 'Glob', input: { pattern: 'src/**/*.ts' }, parent: 'ag1' }],
      [
        300,
        {
          type: 'tool_result',
          id: 's1',
          output: 'src/app.ts\nsrc/server.ts\nsrc/log.ts',
          isError: false,
          parent: 'ag1',
        },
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
        100,
        {
          type: 'tool_call',
          id: 'e1',
          name: 'Bash',
          input: { command: 'bun test e2e' },
          parent: 'ag2',
          model: 'sonnet',
        },
      ],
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
      [
        200,
        {
          type: 'artifact',
          path: 'README.md',
          title: 'Logging notes',
          note: 'How the logger works and where to call it.',
          url: 'https://claude.ai/artifact/demo', // the Claude Doc it was exported from
        },
      ],
      [
        100,
        { type: 'open_ask', url: 'http://localhost:5173/login', note: 'The login form after the fix.', by: 'agent' },
      ],
      [300, { type: 'turn_end', turn: 1, costUsd: 0.0412, diffstat: stat(PATCH_BRANCH), model: 'opus' }],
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
    ],
  ],
  [
    'server-1',
    '7c21',
    [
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
    ],
  ],
  [
    'local',
    'n001',
    [
      [0, { type: 'user', text: "summarise this week's meeting notes" }],
      [0, { type: 'status', status: 'working' }],
      [0, { type: 'turn_start', turn: 1 }],
      [600, { type: 'assistant_text', text: 'Reading the notes folder.' }],
      [400, { type: 'tool_call', id: 'n1', name: 'Bash', input: { command: 'sleep 3600' } }],
    ],
  ],
  [
    'local',
    'l001',
    [
      [0, { type: 'user', text: 'port the build to node 22' }],
      [0, { type: 'status', status: 'working' }],
      [0, { type: 'turn_start', turn: 1 }],
      [900, { type: 'error', message: 'codex exited with code 1' }],
      [0, { type: 'status', status: 'error' }],
    ],
  ],
]
