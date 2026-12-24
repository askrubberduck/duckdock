import { isAbsolute } from 'node:path'

import { z } from 'zod'

import { AGENT_TRAITS } from './agents.ts'
import {
  AGENTS,
  DECISION_PROTOCOLS,
  CHANNEL_PICKS,
  FACTORY_CLASSES,
  FACTORY_GO_FROM,
  FACTORY_KIND,
  FACTORY_KINDS,
  FACTORY_WRITE_PARTS,
  levelsOf,
  FORGE_KINDS,
  LAYOUTS,
  MAX_KIND_CRITERIA,
  MAX_KIND_CRITERION,
  MAX_KIND_INSTRUCTION,
  LINE,
  MAX_GOAL,
  PERMISSIONS,
  STYLES,
  VIEW_NAME,
  type AgentKind,
  type ForemanKind,
  type Style,
} from './protocol.ts'
import { selfTest } from './rules.ts'
import { AGENTS_MODES, TRACKERS } from './tickets-shared.ts'

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
export const BRANCH_PREFIX = /^(?!-)[A-Za-z0-9._/-]{0,100}$/
export const BRANCH_PREFIX_RULE = 'letters, digits, . _ / - (not leading -)'

// A message is "<at> must be <what>"; one starting with :, . or a space follows <at>; at the root with no <at>, it is
// itself; UNKNOWN is "unknown setting <at>".
const UNKNOWN = 'unknown setting'
// A dropped key no schema knows (a retired setting): it changes nothing, so nobody hears of it.
export const unknownKey = (dropped: string) => dropped.startsWith(UNKNOWN)
const TABLE = { error: 'a table' }
// unset: what a required key's absence says.
export const rule = <T>(what: string, ok: (v: unknown) => boolean, unset = what) =>
  z.custom<T>(ok, { error: (i) => (i.input === undefined ? unset : what) })
// A rule on a zod type: z.toJSONSchema (mcp.ts's tool inputs) shows the type, a custom one has none. base fails with what too.
export const typed = <S extends z.ZodType>(
  base: (e: { error: string }) => S,
  what: string,
  ok: (v: z.output<S>) => boolean = () => true,
) => base({ error: what }).refine(ok, { error: what })
// An https link: an artifact's original, a kit's download.
export const httpsUrl = typed(
  (e) => z.string(e),
  'an https URL of up to 2000 characters',
  // the length first, and a pattern that cannot backtrack: an agent's 100 KB url must not stall the dispatch
  (v) => v.length <= 2000 && /^https:\/\/[^\s/\x00-\x1f\x7f][^\s\x00-\x1f\x7f]*$/.test(v),
)
const table = <S extends z.ZodRawShape>(s: S) => z.strictObject(s, TABLE).partial()
export const isObj = (v: unknown): v is Record<PropertyKey, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
export const isStr = (v: unknown): v is string => typeof v === 'string'
export const isNum = (v: unknown): v is number => typeof v === 'number'
export const quoted = (xs: readonly string[]) =>
  xs
    .map((x) => `"${x}"`)
    .join(', ')
    .replace(/, ([^,]*)$/, ' or $1')
export const oneOf = <const T extends readonly string[]>(xs: T, unset?: string) =>
  rule<T[number]>(quoted(xs), (v) => (xs as readonly unknown[]).includes(v), unset)
const among = <const T extends readonly string[]>(xs: T, unset?: string) =>
  rule<T[number][]>(
    `a list of ${xs.map((x) => `"${x}"`).join(', ')}`,
    (l) => Array.isArray(l) && !!l.length && l.every((x) => xs.includes(x)),
    unset,
  )

export const str = z.string({ error: 'a string' })
export const bool = z.boolean({ error: 'true or false' })
// The folder in a workspace where an agent puts its copies of Claude Docs (artifactDir): relative, inside the tree.
const artifactDir = rule<string>(
  'a folder inside the workspace: relative, without ., .., .git, //, a trailing / or the characters * ? [ ] ! \\',
  (v) =>
    isStr(v)
    && v.length <= 200
    && !/^[/~]|[\x00-\x1f*?[\]!\\]|\s$/.test(v)
    && v.split('/').every((x) => x !== '' && x !== '.' && x !== '..')
    && v.split('/')[0] !== '.git',
)
// The Labs' artifacts, on each layer (dock < project): artifactCopy, the agent copies its Claude Doc into
// artifactDir as md and publishes that file with the doc's link (default on); artifactDir, default ".duckdock/artifacts";
// commentWake, a thread note reaches its chat at once ("always", the default) or after its turn ("idle").
const artifactKeys = { artifactCopy: bool, artifactDir, commentWake: oneOf(['always', 'idle']) }
const minutes = rule<number>('a number of minutes over 0', (v) => isNum(v) && v > 0)
// A limit of 0 lets nothing run: refused, as a typo rather than a way to stop the line (factory.halt is).
const limitUsd = rule<number>('a number over 0', (v) => isNum(v) && v > 0)
export const whole = (v: unknown): v is number => isNum(v) && Number.isInteger(v)
const turns = rule<number>('a whole number, 1 or more', (v) => whole(v) && v >= 1)
const count = rule<number>('a whole number, 0 or more', (v) => whole(v) && v >= 0)
export const intRange = (lo: number, hi: number) =>
  rule<number>(`a whole number from ${lo} to ${hi}`, (v) => whole(v) && v >= lo && v <= hi)
// One setting: the project file drops it whole.
export const env = rule<Record<string, string>>('a table of strings', isObj).superRefine((e, ctx) => {
  const [k] = Object.entries(e).find(([k, x]) => !ENV_NAME.test(k) || !isStr(x)) ?? []
  if (k !== undefined)
    ctx.addIssue({
      code: 'custom',
      message: `.${k} must be ${ENV_NAME.test(k) ? 'a string' : 'named like an environment variable'}`,
    })
})
// Env names that run code, redirect TLS/network or reach into git/tmux/the shell. Only the host and session layers may set
// them; the local and repo layers may still set provider config (PROVIDER_ENV), the project file neither
// (hostd/settings-layers.ts checkProject).
export const EXEC_ENV =
  /^(PATH|HOME|SHELL|USER|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|LD_.*|DYLD_.*|BASH_ENV|ENV|ZDOTDIR|PROMPT_COMMAND|GIT_.*|SSL_CERT_.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|.*_PROXY|.*_proxy|TMUX.*|TERM.*|XDG_.*|PYTHON.*|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|EDITOR|VISUAL|PAGER|LESSOPEN|LESSCLOSE|.*ASKPASS|SHELLOPTS|BASHOPTS|PS4|npm_config_.*|NPM_CONFIG_.*|BUN_.*|CC|CXX|RUSTC_WRAPPER|RUSTC|TMPDIR|DOCKER_HOST|KUBECONFIG|SSH_AUTH_SOCK)$/
export const PROVIDER_ENV =
  /^(ANTHROPIC_.*|CLAUDE_.*|OPENAI_.*|CODEX_.*|AWS_.*|GOOGLE_.*|XAI_.*|GROK_.*|GEMINI_.*|OPENROUTER_.*|OPENCODE_.*|DUCKDOCK_.*)$/
export const ENV_ONLY_HOST = 'may only be set in host settings or per session'
// The repo layer's env: no EXEC_ENV name.
const repoEnvSchema = env.superRefine((e, ctx) => {
  const k = Object.keys(e).find((k) => EXEC_ENV.test(k))
  if (k !== undefined) ctx.addIssue({ code: 'custom', message: `.${k} ${ENV_ONLY_HOST}` })
})
// The shared variables (dock.env): no EXEC_ENV name, and no agent's home dir: the hosts' differ.
const HOME_ENV = new Set(Object.values(AGENT_TRAITS).map((a) => a.homeEnv))
export const sharedEnvSchema = env.superRefine((e, ctx) => {
  const k = Object.keys(e).find((k) => EXEC_ENV.test(k) || HOME_ENV.has(k))
  if (k !== undefined) ctx.addIssue({ code: 'custom', message: `.${k} ${ENV_ONLY_HOST}` })
})
const globs = z.array(str, { error: 'a list of globs' })
const agentKind = rule<AgentKind>(AGENTS.join(', '), (v) => AGENTS.includes(v as AgentKind))
const style = rule<Style>(STYLES.join(', '), (v) => STYLES.includes(v as Style))
const branchPrefix = rule<string>(BRANCH_PREFIX_RULE, (v) => isStr(v) && BRANCH_PREFIX.test(v))
// A branch on origin new worktrees start from; hostd checks it with git (checkBranch) before use.
const baseBranch = rule<string>(`a branch name: ${BRANCH_PREFIX_RULE}`, (v) => isStr(v) && !!v && BRANCH_PREFIX.test(v))
export const upTo = (hi: number) =>
  rule<string>(`a string of at most ${hi} characters`, (v) => isStr(v) && v.length <= hi)
const filled = (hi: number, unset?: string) =>
  rule<string>(`a string of 1 to ${hi} characters`, (v) => isStr(v) && !!v.trim() && v.length <= hi, unset)

// A permission rule (rules.ts): a command's prefix (each word's alternatives) or a tool's name, and its answer. why: what
// the agent reads in a deny. match, notMatch: examples it is checked against as it parses. A repo's file may not allow
// (hostd/settings-layers.ts checkProject): that file is a trust boundary.
const wordList = z.array(str, { error: 'a list of words' })
export const permissionRule = z
  .strictObject(
    {
      tool: filled(200).optional(),
      prefix: z.array(z.array(str).min(1, 'a list of words'), { error: 'a list of word lists' }).min(1).optional(),
      decision: oneOf(['allow', 'ask', 'deny'], 'set'),
      why: upTo(500).optional(),
      match: z.array(wordList, { error: 'a list of word lists' }).optional(),
      notMatch: z.array(wordList, { error: 'a list of word lists' }).optional(),
    },
    TABLE,
  )
  .superRefine((r, ctx) => {
    if ((r.tool === undefined) === (r.prefix === undefined))
      return void ctx.addIssue({ code: 'custom', message: ': a rule names a tool or a prefix, one of them' })
    const f = selfTest(r)
    if (f)
      ctx.addIssue({
        code: 'custom',
        path: [f.at, f.i],
        message: f.at === 'match' ? ' must match the rule' : ' must not match the rule',
      })
  })
export type PermissionRule = z.infer<typeof permissionRule>
// Rules by name: a write adds, edits or drops one (a merge patch), never the list another writer changed meanwhile.
const RULE_KEY = /^[\w-]{1,40}$/
const rules = z.record(
  rule<string>(': a rule is named in letters, digits, _ and -, 1 to 40 of them', (k) => RULE_KEY.test(k as string)),
  permissionRule,
  TABLE,
)
const permissions = table({ rules })

const limitMode = oneOf(['manual', 'auto'])
export type LimitMode = z.infer<typeof limitMode>
// The release channel that duckdock writes into the agent's config (AGENT_TRAITS.channel, protocol.ts channelOf)
const channel = oneOf(CHANNEL_PICKS)
const agentSettings = table({
  limitMode,
  channel,
  binary: str, // executable path; default: PATH lookup
  off: bool, // turned off on this host: no new chat, no factory seat (agentOn); its running chats go on
  defaultPermission: oneOf(PERMISSIONS), // when session.create omits permission
  keepWarm: bool, // a new chat renews its prompt cache while it waits (AGENT_TRAITS keepWarm)
  env,
})
export type AgentSettings = z.infer<typeof agentSettings>

export const agentConfig = z.strictObject(
  { agent: agentKind, model: str.optional(), effort: str.optional(), fast: bool.optional() },
  TABLE,
)
export type AgentConfig = z.infer<typeof agentConfig>
// A decision provider's name (HostSettings.decision): never an agent's, nor a pick's key (merge takes model and
// builder whole at any depth).
const DECISION_NAME = /^[a-z][a-z0-9-]{0,39}$/
const decisionName = (v: unknown): v is string =>
  isStr(v)
  && DECISION_NAME.test(v)
  && !([...AGENTS, 'model', 'builder', 'effort', 'fast'] as readonly string[]).includes(v)
// A gate's model (permissions.review.model, factory.decide.model): claude or a decision provider by name (typesafe, or the host's
// [decision.<name>]; nothing checks it on a write: a name the host lacks answers unclear at the call), never an agent with tools (protocol.ts gateSpec);
// false turns a lower layer's off.
const gateConfig = agentConfig.extend({
  agent: rule<string>(
    '"claude" or a decision provider\'s name (not codex: codex exec is an agent with shell and file tools)',
    (v) => v === 'claude' || decisionName(v),
    'set',
  ),
})
export type GateConfig = z.infer<typeof gateConfig>
// How a chat starts subchats of any agent (session.start; protocol.ts spawnBounds). mode: off, refused; ask, the first
// task and each message wait for the human's Deliver; on (the default), they go at once. agents: whom, a model or effort
// left out is any (unset: every agent that is on). write: a start may ask to write (default no). max: its subchats not
// archived (MAX_STARTS). maxUsd: the chat's and its subchats' dollars, asked before a start and a message (none).
// native: the agent's own subagents (claude's Agent and Workflow, codex's spawn_agent): as-is (the default), they run
// unchecked; agent, they run in the agent and the bounds above hold for them too
// (sessions-peers.ts subagentWhy); duckdock, as agent, and duckdock picks the model of a start that names none by the
// task matrix (sessions-peers.ts subagentAsk). tasks: the task matrix picks a start that names a task (default off; a
// repo's file only turns it off).
const spawn = table({
  mode: oneOf(['off', 'ask', 'on']),
  agents: z.array(agentConfig, { error: 'a list of { agent, model, effort, fast }' }),
  write: bool,
  max: intRange(1, 50),
  maxUsd: limitUsd,
  native: oneOf(['as-is', 'agent', 'duckdock']),
  tasks: bool,
})
export type SpawnSettings = z.infer<typeof spawn>
// A task of the matrix (spawn.tasks): session.start's task picks its subchat by it (protocol.ts taskPick). when: when an agent
// takes it. models: in order (unset or empty: every agent that is on). other: only of another family than the
// chat's. write: its subchat writes, if the bounds let it. types: the agent's own subagent types that are this task
// (claude's Explore), without a model call (spawn.native duckdock). Each key over the lower layers', TASK_PRESETS the lowest.
const taskRow = table({
  when: str,
  types: z.array(str, { error: 'a list of subagent types' }),
  models: z.array(agentConfig, { error: 'a list of { agent, model, effort, fast }' }),
  other: bool,
  write: bool,
})
export type TaskRow = z.infer<typeof taskRow>
const tasks = z.record(
  rule<string>(': a task is named in lower case letters, digits and -, 1 to 31 of them', (k) =>
    VIEW_NAME.test(k as string),
  ),
  taskRow,
  TABLE,
)
const gateModel = z.union([z.literal(false), gateConfig])
// The foreman's model: its answer is free text, so claude alone, called without tools; false: no advice and no lessons.
const foremanLevel = (k: ForemanKind) => oneOf(levelsOf(k))
const foremanModel = z.union([
  z.literal(false),
  agentConfig.extend({ agent: rule<'claude'>('"claude"', (v) => v === 'claude', 'set') }),
])
// Every host's (dock.json) and each host's own over it (protocol.ts permissionsOf): the rules, and review.model, the gate model that answers an auto chat's asks (protocol.ts reviewVerdict);
// none or false: auto chats ask the human (a host's false: over every host's model). Never a repo's: its file would pick who allows its own agent's calls.
// review.agentRounds: the review rounds a chat's agent may start (session.review), the human's own uncounted;
// unset: REVIEW_AGENT_ROUNDS. codexServer: codex chats of one binary and env share one app-server
// (AdapterStart.shared); off, one each.
const dockPermissions = table({ rules, review: table({ model: gateModel, agentRounds: turns }) })
const hostPermissions = dockPermissions.extend({ codexServer: bool.optional() })

// kinds: the owner's kinds of work, by name (FACTORY_KIND), and additions to the built-in ones (FACTORY_KINDS, their done
// fixed): done says what ends it, commits (a PR) or a document; instruction follows the builder's standard one,
// criteria the task's own for the reviewer (before the kind's two fixed ones).
const factoryKindSettings = table({
  done: oneOf(['commits', 'document']),
  instruction: filled(MAX_KIND_INSTRUCTION),
  criteria: rule<string[]>(
    `a list of up to ${MAX_KIND_CRITERIA} criteria, each 1 to ${MAX_KIND_CRITERION} characters`,
    (c) =>
      Array.isArray(c)
      && c.length <= MAX_KIND_CRITERIA
      && c.every((y) => isStr(y) && !!y.trim() && y.length <= MAX_KIND_CRITERION),
  ),
})
// merge: hostd merges a pr item by itself once all its facts hold (M1–M9, factory.ts mergeWait), checked each PR poll, the first one
// missing on its ticket's status ("Merge: waits for M3 (...)"); then gh pr ready and gh pr merge --squash
// --match-head-commit <sha> (--admin with admin). signoff: "protected" (default; the human's accept only where a
// protected path changed, M5), "always" (the human's accept on every one, M6: the act sign on the pr item).
// The human's accept is on a sha: a resolve to pr records it on that one. Unset: nothing merges by itself. A started
// item's open blockers hold its merge. serial: a code item starts only while its project has no PR open. test: run on
// the head's PR head once it is on the base's head, after its setup, in a checkout of its own (M3).
// release: hostd cuts a release of the project by itself once its facts hold (R1–R5, factory.ts cut), checked each PR poll,
// on the candidate (origin's default branch head) in a worktree of its own: test there (its scripts after the setup, once a
// candidate), then recipe
// (a shell command, once a candidate); the version tag that contains the candidate goes to each included ticket.
// No recipe: the facts and "ready" alone. signoff: the human's factory.release_signoff on the candidate's sha too.
// Each included ticket's status says "Release: waits for R<n> (...)". Unset: nothing releases by itself.
// A factory run of the project's own scripts: names of [scripts.run.*], run in order (scripts.ts runNamed).
const scriptNames = z.array(str, { error: 'a list of [scripts.run] names' })
const factoryMerge = table({ signoff: oneOf(['protected', 'always']), admin: bool, serial: bool, test: scriptNames })
const factoryRelease = table({ test: scriptNames, recipe: str, signoff: bool })
// [[factory.writes]]: the owner's rule for a line chat's write to pass without the gate. ops: which (move never: a
// move, a close, is always the human's); parts: an edit's, all of its changed parts among them (unset: any); on: own
// (the item's ticket and its subtasks; a create's tickets under it), any. The first that matches decides; none: the gate.
const factoryWriteRule = z.strictObject(
  {
    ops: among(['edit', 'comment', 'link', 'create'], 'set'),
    parts: among(FACTORY_WRITE_PARTS).optional(),
    on: oneOf(['own', 'any'], 'set'),
  },
  TABLE,
)
// tracker: hostd moves the item's ticket (its key) to started when its chat starts and to done when its PR is merged,
// through the repo's mapped tracker (Trackers.repos); a failure is a log note, never a stop. Default on.
// tasks: the line's own models over the matrix's rows (TaskRow) code and review, in order, off: one left out; none: the
// row's, spawn.tasks on or off (protocol.ts lineConfig). A layer's list replaces the lower one's whole. code: a new
// builder takes the first whose agent is on and not out. review: each of the item's class's reviewers in turn is a chat
// in its worktree, an entry of the builder's other family first; one out (DD-103) gives its seat to the next entry, none
// left: the item waits at its review.
// check: [scripts.run] names (scriptNames), run in the worktree in order at a code item's check step;
// non-zero or past limits.factoryCheckMs: back to the builder with its output's tail (an attempt, as no commits);
// zero: the reviewer starts with that tail in its prompt. Unset: the reviewer runs the tests itself.
// protected: globs over the repo's paths; a built code item whose branch (git diff --name-only <merge-base>..HEAD) touches
// one waits for the human before its merge (M5). Unreviewed, or with a CI file changed (stopsPush): held before its PR,
// the paths in its reason. [] guards none.
// heldDays: a merged item's window (calendar days): kept once it passes without a revert of its landed SHA.
// weekUsd: the spent of the items that a rule with go passed in the last 7 days, plus the candidate's maxUsd, stays
// within it, else it waits; false: no cap. A human's go is never capped.
// goal: the project's, in each builder's task.
// foreman: a model without tools that advises the human on an item stopped by a failed review (factory-foreman.ts);
// model: unset, claude's default (it words the lessons of failed runs too); maxUsd: its dollars a day in the project (FOREMAN_USD), past them it gives no advice;
// levels: by kind of decision, who decides (FOREMAN_LEVELS; levelsOf). The human's layers alone: a repo's file sets none of it
// (checkProject).
// intake: status, the mapped tracker's status name (any case) whose open tickets enter the gate by themselves (source
// tracker:<status>), polled with the PR poll from the repo's mapped listing (its scope: assigned to me by default);
// none read, or the listing failing: nothing enters. A key the line has had never enters so: the human enqueues it.
// on: the line runs; unset, it runs where the project's file has [factory], or its local layer more of it than limits and
// the foreman. The host's true turns
// it on in every project of the host; a project's false turns it off there.
const lineModels = z.array(agentConfig.extend({ off: bool.optional() }), {
  error: 'a list of { agent, model, effort, off }',
})
// A step's condition (protocol/factory-when.ts whenOf): every key holds, one of a list is enough. source: whose proposal:
// a line builder's (agent), a dispatcher chat's (chat, factory.submit) or the tracker's (tracker, intake), or human. parent: a ticket's key. priority: the tracker's word. paths: globs over the branch's changed
// paths; lines: how many it changed. steps: the outcomes of the project's earlier steps; facts: what their commands wrote.
// not: the keys in it do not all hold.
const words = rule<string | string[]>('a word or a list of words', (v) =>
  isStr(v) ? !!v : Array.isArray(v) && !!v.length && v.every((x) => isStr(x) && !!x),
)
const range = table({ over: rule<number>('a number', isNum), under: rule<number>('a number', isNum) })
const plainWhen = table({
  kind: words,
  class: words,
  source: words,
  labels: words,
  parent: words,
  priority: words,
  paths: words,
  lines: range,
  steps: z.record(z.string(), words, TABLE),
  facts: z.record(z.string(), z.union([range, words]), TABLE),
})
const when = plainWhen.extend({ not: plainWhen.optional() })
// [[factory.rules]]: what the human decides ahead for the items that when matches; none: every item. The rules are read in their
// order, a later one wins, and class is read as an earlier rule set it.
// set: as the item goes on the line. class: never over the human's. reviewers: how many pass it in turn, in place of
// its class's; risk adds its own on top. maxUsd, maxTurns: under its class's. rank: before the rest of the queue.
// They are read again as its run starts, and the run keeps these: a later edit is for new runs. Each new commit reads the
// run's rules, with paths, lines, steps and facts known: class and reviewers may then go up, never down.
// go: a proposal passes the gate by itself, within weekUsd. None: every proposal waits for the human. source names whose
// (FACTORY_GO_FROM); what the gate cannot know yet (the class, the work) decides no go.
const factoryRule = table({
  when,
  set: table({
    class: oneOf(Object.keys(FACTORY_CLASSES)),
    reviewers: turns,
    maxUsd: limitUsd,
    maxTurns: turns,
    rank: oneOf(['first']),
  }),
  go: rule<true>('true or left out', (v) => v === true),
}).superRefine((r, ctx) => {
  const no = (path: string[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  if (!r.go) return Object.keys(r.set ?? {}).length ? undefined : no([], 'a rule with set or go')
  const from = [r.when?.source ?? []].flat()
  if (!from.length || !from.every((x) => (FACTORY_GO_FROM as readonly string[]).includes(x)))
    no(['when', 'source'], `${FACTORY_GO_FROM.map((x) => `"${x}"`).join(', ')} in a rule with go`)
  for (const k of ['class', 'paths', 'lines', 'steps', 'facts'] as const)
    for (const at of [['when'], ['when', 'not']])
      if ((at[1] ? r.when?.not : r.when)?.[k] !== undefined)
        no([...at, k], 'left out in a rule with go: the gate does not know it yet')
})
// A command on an event of the line: run ([scripts.run] names, in order, a minute for all) in the project's own checkout,
// beside the human's uncommitted work, never in the item's worktree; with a run step's env, DUCKDOCK_EVENT and
// DUCKDOCK_WHY (the code of the move's reason, FACTORY_WHY; empty for none, and with a step's outcome). on: held, queued,
// started, pr (its PR is out; again after a new commit), merged, ended, "ended:<end>", "step:<step>" (it got there),
// "step:<step>:<outcome>" (lineOf checks them); several at one move: one run, for the first in on. It runs
// beside the line, after the move: it holds and moves no item, and a failure is a line of the item's log alone. At most
// once an event: one that hostd's stop cut off, or that came while it was down or the line was halted, is never made up
// for. Two of a project's run at one time and 50 wait, more are left out.
const factoryHook = z.strictObject(
  {
    on: rule<string[]>('a list of events', (v) => Array.isArray(v) && !!v.length && v.every(isStr)),
    run: scriptNames,
  },
  TABLE,
)
// steps: the project's line, by name (protocol/factory-steps.ts lineOf puts them in order and refuses what makes no line):
// a built-in step (LINE) set up, or the project's own, with run. off: the line passes over it. minutes:
// how long an item may stand there before it is the human's. skip, row: the review's: no other builder for a
// diverged loop, the matrix row of its reviewers.
// question: the accept's words for the human (data: plain text).
// An own one's: title, its words on the screens (data: plain text). run: [scripts.run] names; every: seconds
// between two asks of a command that says not yet (exit 75: the whole run list runs again). outcomes: its words for how it went, on:
// where each leads, a step's name, "hold" or "end".
const STEP_NAME = /^[a-z][a-z0-9-]{0,30}$/
// What hides or turns text on a screen (\p{Cf}: a bidi override): no text of a project or an agent holds it.
export const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u
const line1 = (hi: number) =>
  rule<string>(`one line of 1 to ${hi} characters`, (v) => isStr(v) && !!v.trim() && v.length <= hi && !HIDDEN.test(v))
const factoryStep = table({
  after: str,
  before: str,
  off: bool,
  when,
  title: line1(40),
  minutes,
  skip: among(['diverge']),
  row: str,
  use: str,
  run: scriptNames,
  every: rule<number>('a number of seconds, 1 or more', (v) => isNum(v) && v >= 1),
  question: line1(500),
  outcomes: rule<string[]>(
    'a list of 1 to 6 different words in lower case letters, digits and -, up to 24 characters each',
    (v) =>
      Array.isArray(v)
      && v.length > 0
      && v.length <= 6
      && new Set(v).size === v.length
      && v.every((x) => isStr(x) && /^[a-z][a-z0-9-]{0,23}$/.test(x)),
  ),
  on: z.record(z.string(), str, TABLE),
})
const factorySettings = table({
  on: bool,
  steps: z.record(
    rule<string>(
      ': a step is named in lower case letters, digits and -, 1 to 31 of them, not "hold" or "end"',
      (k) => STEP_NAME.test(k as string) && k !== 'hold' && k !== 'end',
    ),
    factoryStep,
    TABLE,
  ),
  merge: factoryMerge,
  release: factoryRelease,
  rules: z.array(factoryRule, { error: 'a list of rules' }),
  hooks: z.array(factoryHook, { error: 'a list of hooks' }),
  auto: rule<never>('left out: use [[factory.rules]] with when = { source = "<from>" } and go = true', () => false),
  writes: z.array(factoryWriteRule, { error: 'a list of rules' }),
  protected: globs,
  weekUsd: rule<number | false>('a number, 0 or more', (v) => v === false || (isNum(v) && v >= 0)),
  heldDays: count,
  wip: count,
  proposals: count, // a builder run's factory_propose calls at most; 0 refuses them
  maxTurns: turns,
  maxUsd: limitUsd,
  tracker: bool,
  check: scriptNames,
  tasks: table({ code: lineModels, review: lineModels }),
  goal: upTo(MAX_GOAL),
  // A built-in kind's done is fixed (code: commits, the rest a document); an owner's kind says its own.
  kinds: z
    .record(
      rule<string>(': a kind is named in lower case letters, digits and -, 2 to 31 of them', (k) =>
        FACTORY_KIND.test(k as string),
      ),
      factoryKindSettings,
      { error: 'a table of kinds' },
    )
    .superRefine((kinds, ctx) => {
      for (const [k, x] of Object.entries(kinds)) {
        const fixed = (FACTORY_KINDS as readonly string[]).includes(k) ? (k === 'code' ? 'commits' : 'document') : null
        if (fixed && x.done !== undefined && x.done !== fixed)
          ctx.addIssue({ code: 'custom', path: [k, 'done'], message: `"${fixed}" (a built-in kind's)` })
        if (!fixed && x.done === undefined) ctx.addIssue({ code: 'custom', path: [k, 'done'], message: 'set' })
      }
    }),
  foreman: table({
    model: foremanModel,
    maxUsd: limitUsd,
    levels: table({
      gate: foremanLevel('gate'),
      question: foremanLevel('question'),
      dispute: foremanLevel('dispute'),
      review: foremanLevel('review'),
      hold: foremanLevel('hold'),
    } satisfies Record<ForemanKind, unknown>),
  }),
  intake: z.strictObject(
    { status: rule<string>("a tracker status's name", (v) => isStr(v) && !!v.trim() && v.length <= 100, 'set') },
    TABLE,
  ),
})
export type FactoryKindSettings = z.infer<typeof factoryKindSettings>
export type FactoryMerge = z.infer<typeof factoryMerge>
export type FactoryRelease = z.infer<typeof factoryRelease>
export type FactoryRule = z.infer<typeof factoryRule>
export type FactoryHook = z.infer<typeof factoryHook>
export type FactorySettings = z.infer<typeof factorySettings>
// The app's and a host's [factory]. decide.model: the classifier that names the task of a native subagent start
// (hostd/sessions-subagents.ts); false: rules only.
const hostFactory = factorySettings.extend({ decide: table({ model: gateModel }).optional() })
export type HostFactorySettings = z.infer<typeof hostFactory>

// A project MCP server's name: an agent's server key (codex's a dotted config key). The duckdock prefix is duckdock's
// own: opencode names a tool <server>_<tool>, and a duckdock… server would match the allow rules of duckdock's tools.
export const MCP_NAME = 'letters, digits, _ and - (up to 40), not starting with duckdock'
export const mcpName = rule<string>(MCP_NAME, (v) => isStr(v) && /^(?!duckdock)[A-Za-z0-9][\w-]{0,39}$/i.test(v))
const strs = z.array(str, { error: 'a list of strings' })
// A stdio MCP server this host runs for the chats of repos (git origins): its own, and as a hub its members' (hub.ts,
// mcp-relay.ts). env as an agent's, ${secret:…} included.
export const mcpServer = z.strictObject(
  { command: str, args: strs.optional(), env: env.optional(), repos: strs },
  TABLE,
)

// Each worktree's state, uncommitted and untracked files too, force-pushed to origin as
// refs/duckdock-checkpoints/auto-<workspace> every `every` minutes (15) while on (hostd/checkpoints.ts); off by default.
const checkpoints = table({ on: bool, every: minutes })
// How long hostd keeps a ONCE call's row after its run and a chat's events after its last one (hostd/server.ts);
// default RETENTION_DAYS. off: for good.
const retentionDays = rule<number | 'off'>(
  'a whole number of days, 30 or more, or "off"',
  (v) => v === 'off' || (whole(v) && v >= 30),
)
// A host group's id (protocol/groups.ts): a uuid the source mints (group.put), a brand of its own.
export const groupId = rule<string>('a group id', (v) => isStr(v) && /^[0-9a-f-]{36}$/.test(v)).brand<'GroupId'>()
export type GroupId = z.infer<typeof groupId>
export const hostSettings = table({
  // this host's group on the kits' source (protocol/groups.ts groupOf: none, or one gone, reads as its main)
  group: groupId,
  agents: z.partialRecord(z.enum(AGENTS), agentSettings, TABLE),
  env,
  branchPrefix, // default "duckdock/"
  shell: str, // runs project scripts (`<shell> -lc <command>`); default $SHELL, else /bin/sh
  // the human's facts of an account; key: `${agent}:${id}`. name: the usage report's; charge: a day the plan is
  // charged (YYYY-MM-DD), monthly from it, for a login that tells none (claude's); hidden: the accounts page folds it
  // into its hidden section
  accounts: z.record(
    rule<string>('keyed agent:id', (k) => /^[a-z]+:.+$/.test(k as string)),
    z.strictObject(
      {
        name: upTo(100).optional(),
        charge: rule<string>(
          'a date YYYY-MM-DD',
          (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)),
        ).optional(),
        hidden: bool.optional(),
      },
      TABLE,
    ),
    TABLE,
  ),
  // Under every project's own [factory] (file, local), merged key by key; its on (FactorySettings) turns the line on everywhere.
  // Its wip is no project's: the places all projects' items share on this host (none: no host limit, each project's own).
  factory: hostFactory,
  mcp: z.record(mcpName, mcpServer, TABLE), // project MCP servers, by name
  // The forge of each repository host that knownForge (protocol/forge.ts) does not name, by its host in lowercase: a
  // GitLab or a GHES of one's own.
  forges: z.record(
    rule<string>('a host name in lowercase', (h) => isStr(h) && /^[a-z0-9.-]{1,253}$/.test(h)),
    z.strictObject({ kind: z.enum(FORGE_KINDS) }, TABLE),
    TABLE,
  ),
  // the kit library's folder on this host, when it is the kits' source (hostd/kit-library.ts); default <home>/kits
  kits: table({ dir: rule<string>('an absolute path', (d) => isStr(d) && isAbsolute(d)) }),
  // the hub this host joined and its epoch (protocol.ts HubEpoch; hub.join, hub.leave a new epoch with no name): it
  // places this host's factory tickets
  hub: z.strictObject({ name: upTo(200).optional(), epoch: count }, TABLE),
  // Over every host's (dockSettings), whole: a host's checkpoints replace the app's, key by key merging none.
  checkpoints,
  retentionDays,
  // How this host answers its agents' approval requests (rules.ts); a project's own rules add to them.
  permissions: hostPermissions,
  spawn, // over every host's, key by key
  tasks,
  // The decision models a gate names (GateConfig.agent), by name: a protocol's API at url, its key the host secret of
  // that name, its default model; price: credits (the reply's credits header; none, unpriced) or tokens (priced).
  // typesafe needs no entry (protocol.ts providerOf fills its defaults); another needs url and key.
  decision: z.record(
    rule<string>("a name of lowercase letters, digits and -, not an agent's or a pick's key", decisionName),
    table({
      protocol: oneOf(DECISION_PROTOCOLS),
      url: rule<string>('an http(s) URL', (v) => isStr(v) && /^https?:\/\/\S+$/.test(v) && URL.canParse(v)),
      key: rule<string>('a secret name', (v) => isStr(v) && ENV_NAME.test(v)),
      price: oneOf(['credits', 'tokens']),
      model: rule<string>('a model name', (v) => isStr(v) && !!v.trim()),
    }),
    TABLE,
  ),
})
export type HostSettings = z.infer<typeof hostSettings>
export type DecisionSettings = NonNullable<HostSettings['decision']>[string]

export const tracker = oneOf(TRACKERS)
const repoMap = {
  tracker,
  team: str.optional(),
  project: str.optional(),
  jql: str.optional(),
  scope: oneOf(['free', 'all']).optional(),
}
const repos = z.record(z.string(), z.strictObject(repoMap, TABLE), TABLE)
// Trackers a client synced here (its agents setting "sync", tracker.sync): which are set, never a token; the tokens
// are the secrets TRACKER_SECRETS names. With both, hostd serves tracker.call itself. repos: the client's tracker per
// repo (by originKey) and its filter, so hostd routes and filters as the client would. Kept apart from HostSettings,
// so a rolled-back hostd never meets it there.
// host: the one whose gh or glab login an issue tracker goes through, '' this one; absent: its token.
export const syncedTrackers = table({
  linear: table({}),
  jira: z.strictObject({ site: str, email: str }, TABLE),
  github: z.strictObject({ site: str, host: str.optional() }, TABLE),
  gitlab: z.strictObject({ site: str, host: str.optional() }, TABLE),
  repos,
})
export type SyncedTrackers = z.infer<typeof syncedTrackers>
// The client's own trackers.json (client/prefs.ts): the tokens, the repos' maps, the agents' mode (tickets-shared.ts).
const agentsMode = oneOf(AGENTS_MODES)
// An issue tracker's access: a token, or the gh or glab login of host (its name in the client's list; '' on that host).
const issueSite = z
  .strictObject({ site: str, token: str.optional(), host: str.optional() }, TABLE)
  .refine((v) => (v.token === undefined) !== (v.host === undefined), { error: 'a table with a token or a host' })
export const trackersFile = table({
  linear: z.strictObject({ apiKey: str }, TABLE),
  jira: z.strictObject({ site: str, email: str, token: str }, TABLE),
  github: issueSite,
  gitlab: issueSite,
  repos,
  agents: agentsMode,
})
export type Trackers = z.infer<typeof trackersFile>
// trackers.set's patch, whatever the UI sent (tickets-config.ts patchTrackers): null clears an entry; a patch of a tracker with
// a site merges into the saved one (a new email keeps the token), checked whole once merged.
const nonEmpty = rule<string>('a non-empty string', (v) => isStr(v) && !!v.trim() && v.length <= 2000)
export const trackersPatch = z
  .object(
    {
      linear: z.object({ apiKey: nonEmpty }, TABLE).nullable(),
      jira: z.object({ site: str, email: str, token: str }, TABLE).partial().nullable(),
      github: z.object({ site: str, token: str, host: str }, TABLE).partial().nullable(),
      gitlab: z.object({ site: str, token: str, host: str }, TABLE).partial().nullable(),
      repos: z
        .record(
          z.string(),
          z
            .object(
              { ...repoMap, team: nonEmpty.optional(), project: nonEmpty.optional(), jql: nonEmpty.optional() },
              TABLE,
            )
            .nullable(),
          TABLE,
        )
        .refine((r) => !Object.hasOwn(r, ''), { error: ': a repo key must be non-empty' }),
      agents: agentsMode,
    },
    TABLE,
  )
  .partial()
export type TrackersPatch = z.infer<typeof trackersPatch>

const runScript = z.strictObject(
  {
    command: str,
    title: str.optional(), // shown instead of the id; blank: none
    cwd: str.optional(),
    default: bool.optional(),
  },
  TABLE,
)
// A view: an agent chat (agent, model; claude by default) builds files in a directory from prompt, with {ticket}, {range}
// (base..sha; empty at the gate) and {stage} put in, after keep (a directory relative to the repo) is copied there from
// the project's own checkout; then serve (a shell command, in that directory, with $PORT and env PORT) shows them on a
// host port, opened through the host's tunnel. at: the factory stages it runs by itself, gate (a proposed item, in a
// detached worktree of origin's head, removed once it leaves the gate) and accept (an item entering its review, in its
// worktree). The gate's runs by itself only for an item the owner put on the line (source human or chat): its chat runs
// with bypass on the ticket's text, untrusted till the human's go, so a tracker's or a builder's proposal gets one only
// by the human's view.run or view.open, the click its consent. A view's failure never moves its item: only its state
// (FactoryItem.views) says so. What it writes must be
// gitignored: an item's worktree it leaves dirty parks the item ("worktree changed during review").
const viewSettings = z.strictObject(
  {
    at: rule<('gate' | 'accept')[]>(
      `a list of "gate", "accept"`,
      (a) => Array.isArray(a) && a.every((y) => y === 'gate' || y === 'accept'),
    ).optional(),
    agent: agentKind.optional(),
    model: str.optional(),
    keep: rule<string>(
      'a directory relative to the repo, without ..',
      (d) => isStr(d) && !!d && !isAbsolute(d) && !d.split('/').includes('..'),
    ).optional(),
    serve: rule<string>('a shell command with $PORT', (s) => isStr(s) && s.includes('$PORT'), 'set'),
    prompt: rule<string>('a string', (s) => isStr(s) && !!s.trim(), 'set'),
  },
  TABLE,
)
export type ViewSettings = z.infer<typeof viewSettings>
export const projectSettings = table({
  scripts: table({
    setup: str,
    teardown: str,
    runMode: str,
    run: z.record(
      rule<string>(`: "setup" and "teardown" are reserved names`, (k) => k !== 'setup' && k !== 'teardown'),
      runScript,
      TABLE,
    ),
  }),
  env,
  files: globs, // globs of gitignored files copied into new worktrees
  branchPrefix,
  prompt: str, // general instructions, appended to the agent's system prompt
  // pr.list archives (workspace.archive) an idle, clean worktree workspace whose branch's PR it finds merged, with
  // no open PR left on that branch; a busy or dirty one gets a notice instead. Off by default; branches stay.
  autoArchiveOnMerge: bool,
  // A new worktree's branch starts at origin/<baseBranch>, fetched first; unset: origin/HEAD's branch, else main or
  // master; a repo without origin: its HEAD.
  baseBranch,
  // workspace.archive deletes the workspace's branch when duckdock made it (its tip kept for workspace.restore).
  deleteBranchOnArchive: bool,
  // A new worktree's own git config sets push.autoSetupRemote: a plain git push sets its upstream. Default true.
  pushUpstream: bool,
  plan: bool, // over every host's plan
  ...artifactKeys,
  style, // over every host's style
  layout: oneOf(LAYOUTS), // Project.layout: the sidebar lists its chats or its workspaces; unset, by git (layoutOf)
  subchats: bool, // Project.subchats: a chats layout lists a chat's subchats under it; unset, off
  feed: bool, // Project.feed: false, its chats are out of the feed (Session.feedOff 'project'); unset, on
  // The factory line (factory.*): absent, nothing can be enqueued. From the project file while trusted (an agent
  // editing its limits stops the line), or local settings (outside the repo). wip: items running before their PR or waiting for the human at once in this project, its ceiling under the host's shared wip (a draft PR or a delivered document frees its place); maxTurns and maxUsd
  // hold an item.
  factory: factorySettings,
  permissions, // rules over the host's: a repo's file may only ask or deny
  tasks, // over the host's
  spawn, // over the host's, key by key; a repo's file only narrows it (spawnBounds)
  // Views (view.run, view.open), by name (VIEW_NAME). Gated as factory is.
  views: z.record(
    rule<string>(': a view is named in lower case letters, digits and -, 1 to 31 of them', (k) =>
      VIEW_NAME.test(k as string),
    ),
    viewSettings,
    { error: 'a table of views' },
  ),
})
export type ProjectSettings = z.infer<typeof projectSettings>
// The hosts' archive (src/archive.ts, client/archive-run.ts): off by default. to: where it lies, this client's disk
// ("mac", under dir) or the hub. every: minutes between runs (15). clean: off by default (the human, 2026-11-22). hosts: by alias, a host's own on and its extra paths
// (absolute, or ~/ for the host's home); a host not listed is archived while on.
export const archivePath = rule<string>(
  'a path under / or ~/ (not either itself, nor /proc, /sys or /dev), without ..',
  (p) => isStr(p) && /^(\/|~\/)[^/]/.test(p) && !/^\/(proc|sys|dev)(\/|$)/.test(p) && !p.split('/').includes('..'),
)
const days = rule<number>('a whole number of days, 1 to 3650', (v) => whole(v) && v >= 1 && v <= 3650)
const archiveSettings = table({
  on: bool,
  to: oneOf(['mac', 'hub']),
  dir: rule<string>('an absolute path', (d) => isStr(d) && isAbsolute(d)),
  every: minutes,
  // days: a host's agent session files the archive holds whole are deleted from the host past this age; absent: never
  clean: days,
  // a host's clean over the one above (off: never there; archive-rule.ts archiveClean)
  hosts: z.record(
    z.string(),
    table({
      on: bool,
      paths: z.array(archivePath, { error: 'a list of paths' }),
      clean: rule<number | 'off'>(
        'a whole number of days, 1 to 3650, or "off"',
        (v) => v === 'off' || (whole(v) && v >= 1 && v <= 3650),
      ),
    }),
    TABLE,
  ),
})
export type ArchiveSettings = z.infer<typeof archiveSettings>
// The app layer: the client's dock.json (client/prefs.ts), the same on every host (settings.dock), under each host's own
// layer (hostd/settings-layers.ts effective). Its factory holds limits and gates' picks: no on (a line is turned
// on per repository or per host, the human's 2026-11-17) and no wip (the host's shared places), both refused here. Kept
// apart from HostSettings, as SyncedTrackers.
export const dockSettings = table({
  limitMode,
  agents: z.partialRecord(z.enum(AGENTS), table({ channel }), TABLE), // every host's, under each host's own
  plan: bool, // new chats start in plan mode on every host; default true
  ...artifactKeys,
  stream: bool, // live text on every host; default false
  suggest: bool, // a paid next-message suggestion after each turn (AGENT_TRAITS suggest) on every host; default false
  steer: bool, // steer mid-turn on every host; default true (protocol/turn.ts steersOn)
  groupSteps: bool, // a chat folds back-to-back steps into one line, in every client; default true (prefs.ts prefsNow)
  style, // the answer style on every host; default "askrubberduck"
  checkpoints, // every host's, under each host's own whole (hostd/settings.ts checkpoints)
  retentionDays, // every host's, under each host's own (hostd/settings.ts retentionDays)
  archivedDays: days, // an archived workspace is removed this long after its archive (hostd/prune.ts); absent: never
  permissions: dockPermissions, // every host's, under each host's own (protocol.ts permissionsOf)
  spawn, // every host's, under each host's own
  tasks,
  factory: hostFactory.omit({ on: true, wip: true }),
  branchPrefix,
  autoArchiveOnMerge: bool,
  deleteBranchOnArchive: bool,
  pushUpstream: bool,
  // Every host's MCP servers, under each host's own of the name (hostd/settings.ts mcp). Its env names secrets
  // (${secret:…}) that each host resolves from its own; a value itself is never written here.
  mcp: z.record(mcpName, mcpServer, TABLE),
  // The repo layer: by repository (originKey of a project's origin), its settings on every host that has it, between
  // the host's and the project file (hostd/settings-layers.ts effective). Every project key: the file may set each of them, so
  // none is a host's by nature; a host's own (a checkout's trust, its local layer) stays on the host. It applies to a copy
  // its host trusts only. on included: a line turns on per repository, by on alone. Its env: repoEnvSchema's names.
  repos: z.record(z.string(), projectSettings.extend({ env: repoEnvSchema.optional() }), TABLE),
  archive: archiveSettings,
  // Every host's variables, under each host's own (hostd/settings.ts envOver). A value may name a secret
  // (${secret:…}), which each host resolves from its own; one that a host lacks leaves the variable out there.
  env: sharedEnvSchema,
})
export type DockSettings = z.infer<typeof dockSettings>
// dock.json as hostd takes it (settings.dock): a top-level key this build does not know (a newer client's) is left
// out and named (knownDock), never a refusal of the rest. A known key's bad value still refuses.
export const dockInput = z.preprocess((v) => (dropRetired(v, 'dock'), v), dockSettings.loose())
// [factory] keys retired, by table (kinds: each kind's): their values are constants or built in now. A shim
// before 0.11.0: a repo's file or a 0.10 client's dock.json that sets one still parses (dropRetired), a patch that sets
// one is refused (refuseRetired). project: before 0.14.0, a project's own layers alone (its file, repos, local);
// before 0.14.0 in each layer too: accept, the table [roles], the built-in step plan (setsPlan), steps.accept.ask, and a
// project's own steps with ask or agent (gatesIn).
const RETIRED = {
  factory: [
    'classes',
    'class',
    'protectedClass',
    'retries',
    'stallTurns',
    'route',
    'builder',
    'reviewers',
    'product',
    'watch',
    'accept',
  ],
  project: ['decide'],
  decide: ['pass', 'admit', 'admitN', 'votes'],
  kind: ['class', 'builder'],
}
// [factory.steps.plan] as a built-in step's settings: a project's own step of that name says what it is.
const setsPlan = (steps: Record<PropertyKey, unknown>) =>
  isObj(steps.plan) && Object.keys(steps.plan).every((k) => ['off', 'when', 'minutes', 'use'].includes(k))
// The project's own steps with ask or agent, by name: their gates are gone. LINE's row and question are its own steps'.
const gatesIn = (steps: unknown) =>
  isObj(steps)
    ? Object.entries(steps).flatMap(([k, s]) =>
        !LINE.some((x) => x.id === k)
        && isObj(s)
        && s.run === undefined
        && ['ask', 'agent', 'row', 'instruction', 'write'].some((x) => Object.hasOwn(s, x))
          ? [k]
          : [],
      )
    : []
// v and its repos.<origin>, each with its path from at; own: a project's own layer.
const layersIn = (v: unknown, at: string): [Record<PropertyKey, unknown>, string, boolean][] =>
  isObj(v)
    ? [
        [v, at, at === 'project' || at === 'local'],
        ...(isObj(v.repos) ? Object.entries(v.repos) : []).flatMap(
          ([o, r]): [Record<PropertyKey, unknown>, string, boolean][] =>
            isObj(r) ? [[r, `${at}.repos.${o}`, true]] : [],
        ),
      ]
    : []
// Each retired key of v's [factory] tables and [roles] (repos.<origin>'s too): its table and its path from at.
const retiredIn = (v: unknown, at: string) => {
  const out: [Record<PropertyKey, unknown>, string, string][] = []
  const scan = (t: unknown, p: string, ks: string[]) => {
    if (isObj(t)) for (const k of ks) if (Object.hasOwn(t, k)) out.push([t, k, `${p}.${k}`])
  }
  for (const [l, a, own] of layersIn(v, at)) {
    scan(l, a, ['roles'])
    const f = l.factory,
      p = `${a}.factory`
    if (!isObj(f)) continue
    scan(f, p, RETIRED.factory)
    if (isObj(f.steps)) {
      scan(f.steps, `${p}.steps`, [...(setsPlan(f.steps) ? ['plan'] : []), ...gatesIn(f.steps)])
      scan(f.steps.accept, `${p}.steps.accept`, ['ask'])
    }
    if (own) scan(f, p, RETIRED.project)
    else scan(f.decide, `${p}.decide`, RETIRED.decide)
    for (const [k, x] of isObj(f.kinds) ? Object.entries(f.kinds) : []) scan(x, `${p}.kinds.${k}`, RETIRED.kind)
  }
  return out
}
// [factory.product] before 0.12.0: its goal is factory.goal now.
const fromProduct = (f: Record<PropertyKey, unknown>) => {
  const goal = isObj(f.product) && f.product.goal
  if (goal && f.goal === undefined) f.goal = goal
}
// steps.review.skip's "race" before 0.12.0: no item races any more.
const fromRace = (f: Record<PropertyKey, unknown>) => {
  const s = isObj(f.steps) && f.steps.review
  if (!isObj(s) || !Array.isArray(s.skip) || !s.skip.includes('race')) return
  s.skip = s.skip.filter((x) => x !== 'race')
  if (!(s.skip as unknown[]).length) delete s.skip // a list is never empty
}
// The hooks without the events that are gone.
const unhook = (f: Record<PropertyKey, unknown>, isGone: (e: string) => boolean) => {
  if (!Array.isArray(f.hooks)) return
  f.hooks = f.hooks.filter((x) => {
    if (!isObj(x) || !Array.isArray(x.on)) return true
    const was = x.on.length
    x.on = x.on.filter((e) => !isGone(String(e)))
    return !was || (x.on as unknown[]).length > 0 // a list is never empty
  })
}
// The built-in step plan before 0.14.0: a step after it stands before the build, and no hook hears of it.
const fromPlan = (f: Record<PropertyKey, unknown>) => {
  const steps = isObj(f.steps) ? f.steps : {}
  if (Object.hasOwn(steps, 'plan') && !setsPlan(steps)) return
  for (const s of Object.values(steps))
    if (isObj(s) && s.after === 'plan') {
      delete s.after
      s.before = 'build'
    }
  unhook(f, (e) => /^step:plan(:|$)/.test(e))
}
// A project's own steps with ask or agent, before 0.14.0: they go, and each merge of the layer's waits for the human
// instead. A step beside one takes its side, an outcome that led to one is the human's, a condition loses what read it (the
// step runs more, never less), a rule goes, no hook hears of it. What went, by path.
const fromGates = (f: Record<PropertyKey, unknown>): string[] => {
  const steps = isObj(f.steps) ? f.steps : {},
    gone = gatesIn(steps),
    said: string[] = []
  if (!gone.length) return said
  const { when: _, ...merge } = isObj(steps.merge) ? steps.merge : {}
  steps.merge = { ...merge, off: true }
  const isGone = (k: unknown) => gone.includes(k as string)
  const reads = (w: unknown): boolean =>
    isObj(w) && ((isObj(w.steps) && Object.keys(w.steps).some(isGone)) || reads(w.not))
  for (const [k, s] of Object.entries(steps)) {
    if (!isObj(s) || isGone(k)) continue
    // one may stand beside another; past their number they stand in a circle, which lineOf refuses
    for (const _ of gone) {
      const side = ['after', 'before'].find((x) => isGone(s[x]))
      if (!side) break
      const to = steps[s[side] as string] as Record<PropertyKey, unknown>
      delete s[side]
      for (const x of ['after', 'before']) if (to[x] !== undefined) s[x] = to[x]
    }
    if (isObj(s.on)) for (const [w, goal] of Object.entries(s.on)) if (isGone(goal)) s.on[w] = 'hold'
    if (!isObj(s.when) || !reads(s.when)) continue
    said.push(`steps.${k}.when`)
    if (reads(s.when.not)) delete s.when.not
    const read = s.when.steps
    if (isObj(read)) {
      for (const x of Object.keys(read)) if (isGone(x)) delete read[x]
      if (!Object.keys(read).length) delete s.when.steps
    }
    if (!Object.keys(s.when).length) delete s.when
  }
  for (const k of gone) (delete steps[k], said.push(`steps.${k}`))
  if (Array.isArray(f.rules))
    f.rules = f.rules.filter((x, i) => !(isObj(x) && reads(x.when)) || (said.push(`rules[${i}]`), false))
  unhook(f, (e) => gone.some((k) => e === `step:${k}` || e.startsWith(`step:${k}:`)))
  return said
}
const GATE = '(retired: the line has no ask or agent steps, each merge waits for you until you '
export const isGate = (dropped: string) => dropped.includes(GATE)
// Deletes each from v; their paths, said as retired.
export const dropRetired = (v: unknown, at: string) => {
  const gates = layersIn(v, at).flatMap(([{ factory: f }, p]) => {
    if (!isObj(f)) return []
    fromProduct(f)
    fromRace(f)
    fromPlan(f)
    // hostd takes the steps out of its own layers itself, and merge.off stays there
    const until = at === 'host' || at === 'local' ? 'clear factory.steps.merge.off)' : 'remove them)'
    return fromGates(f).map((x) => `${p}.factory.${x} ${GATE}${until}`)
  })
  return [...gates, ...retiredIn(v, at).map(([t, k, p]) => (delete t[k], `${p} (retired)`))]
}
// A patch's: one set (not null, which a 0.10 client's clear sends) refuses it.
export const refuseRetired = (patch: unknown, at: string) => {
  const hit = retiredIn(patch, at).find(([t, k]) => t[k] !== null)
  if (hit) throw new Error(`${hit[2]} is retired`)
}
export const knownDock = (d: z.infer<typeof dockInput>): { dock: DockSettings; unknown: string[] } => {
  const unknown = Object.keys(d).filter((k) => !Object.hasOwn(dockSettings.shape, k))
  const dock = { ...d }
  for (const k of unknown) delete dock[k]
  return { dock, unknown }
}

type Issue = { path: PropertyKey[]; message: string }
// A union's failure reads as its last option's: false | {…} as the table. One with no option tried (a discriminated
// union's unknown tag) reads as its own message.
const flat = (issues: readonly z.core.$ZodIssue[], pre: PropertyKey[] = []): Issue[] =>
  issues.flatMap((i): Issue[] => {
    const path = [...pre, ...i.path]
    if (i.code === 'invalid_union' && i.errors.length) return flat(i.errors.at(-1)!, path)
    if (i.code === 'unrecognized_keys') return i.keys.map((k) => ({ path: [...path, k], message: UNKNOWN }))
    return [{ path, message: i.code === 'invalid_key' ? (i.issues[0]?.message ?? i.message) : i.message }]
  })
const say = (at: string, { path, message }: Issue) => {
  const p = path.reduce<string>(
    (a, k) => (typeof k === 'number' ? `${a}[${k}]` : a ? `${a}.${String(k)}` : String(k)),
    at,
  )
  return message === UNKNOWN
    ? `${UNKNOWN} ${p}`
    : /^[:. ]/.test(message)
      ? p + message
      : p
        ? `${p} must be ${message}`
        : message
}
// The [factory] tables that make the line (lineOf), a repository's of dock.json too: an issue's table, by its path.
const LINE_TABLES: readonly PropertyKey[] = ['steps', 'rules', 'hooks']
const lineTable = (path: PropertyKey[]) => {
  const n = path[0] === 'repos' ? 2 : 0
  return path[n] === 'factory' && LINE_TABLES.includes(path[n + 1]!) ? path.slice(0, n + 2) : null
}
// Whether a settings patch sets any of them: what it writes must parse then.
export const touchesLine = (patch: unknown) =>
  isObj(patch) && isObj(patch.factory) && Object.keys(patch.factory).some((k) => LINE_TABLES.includes(k))
// Returns v itself, as written. Strict: throws the first issue. dropped (the project file's lenient read): each issue's deepest table key
// there is deleted from v (inside an array's item, else the array's field whole; a missing key's table) and its message
// kept, until v parses. A table that makes the factory's line (LINE_TABLES) is never repaired so: a key less could let
// more through. It stays in v as written, not checked past that, and its issues go to line (EffectiveSettings.lineError:
// no reader of the tables goes past it); none given: the first throws. line alone: strict but for those tables.
export function parse<S extends z.ZodType>(
  schema: S,
  v: unknown,
  at: string,
  dropped?: string[],
  line?: string[],
): z.output<S> {
  const held: [Record<PropertyKey, unknown>, PropertyKey, unknown][] = []
  for (;;) {
    const r = schema.safeParse(v)
    if (r.success) {
      for (const [o, k, x] of held) o[k] = x
      return v as z.output<S>
    }
    const issues = flat(r.error.issues)
    if (!dropped && !line) throw new Error(say(at, issues[0]!))
    const cuts: PropertyKey[][] = []
    for (const i of issues) {
      const table = lineTable(i.path)
      if (table) {
        if (!line) throw new Error(say(at, i))
        line.push(say(at, i))
        const k = table.at(-1)!,
          o = table.slice(0, -1).reduce<unknown>((o, k) => (o as Record<PropertyKey, unknown>)[k], v)
        if (isObj(o) && Object.hasOwn(o, k)) (held.push([o, k, o[k]]), delete o[k])
        continue
      }
      if (!dropped) throw new Error(say(at, i))
      let n = 0
      for (let o: unknown = v, d = 0; d < i.path.length; d++) {
        const k = i.path[d]!
        if (Array.isArray(o) && typeof k === 'number' && k < o.length) o = o[k]
        else if (isObj(o) && Object.hasOwn(o, k)) {
          o = o[k]
          n = d + 1
        } else break
      }
      const cut = i.path.slice(0, n)
      if (!cut.length) throw new Error(say(at, i))
      if (cuts.some((c) => c.length <= cut.length && c.every((k, j) => k === cut[j]))) continue
      cuts.push(cut)
      dropped.push(say(at, i))
    }
    for (const c of cuts) {
      const o = c.slice(0, -1).reduce<unknown>((o, k) => (o as Record<PropertyKey, unknown> | undefined)?.[k], v)
      if (isObj(o)) delete o[c.at(-1)!]
    }
  }
}
