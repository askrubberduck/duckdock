import { isAbsolute } from 'node:path'

import { z } from 'zod'

import { AGENT_TRAITS } from './agents.ts'
import {
  AGENTS,
  DECIDE_QUESTIONS,
  DECISION_PROTOCOLS,
  CHANNEL_PICKS,
  FACTORY_AUTO_FROM,
  FACTORY_KIND,
  FACTORY_KINDS,
  FACTORY_WRITE_PARTS,
  FORGE_KINDS,
  LAYOUTS,
  MAX_KIND_CRITERIA,
  MAX_KIND_CRITERION,
  MAX_KIND_INSTRUCTION,
  MAX_ROLE_BRIEF,
  PERMISSIONS,
  STYLES,
  VIEW_NAME,
  type AgentKind,
  type Style,
} from './protocol.ts'
import { selfTest } from './rules.ts'
import { AGENTS_MODES, TRACKERS } from './tickets-shared.ts'

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
export const BRANCH_PREFIX = /^(?!-)[A-Za-z0-9._/-]{0,100}$/
export const BRANCH_PREFIX_RULE = 'letters, digits, . _ / - (not leading -)'
const ROLE_NAME = /^[a-z][a-z0-9-]{0,39}$/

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
const fraction = rule<number>('a number over 0.5, at most 1', (v) => isNum(v) && v > 0.5 && v <= 1)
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
// A gate's model (watch.model, decide.model): claude or a decision provider by name (typesafe, or the host's
// [decision.<name>]; nothing checks it on a write: a name the host lacks answers unclear at the call), never an agent with tools (protocol.ts gateSpec);
// false turns a lower layer's off.
export const gateConfig = agentConfig.extend({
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
// native: the agent's own subagents (claude's Agent and Workflow, codex's spawn_agent), with the Labs' subagents on;
// as-is (the default), they run unchecked; agent, they run in the agent and the bounds above hold for them too
// (sessions-peers.ts subagentWhy); duckdock, as agent, and duckdock picks the model of a start that names none by the
// task matrix (sessions-peers.ts subagentAsk).
const spawn = table({
  mode: oneOf(['off', 'ask', 'on']),
  agents: z.array(agentConfig, { error: 'a list of { agent, model, effort, fast }' }),
  write: bool,
  max: intRange(1, 50),
  maxUsd: limitUsd,
  native: oneOf(['as-is', 'agent', 'duckdock']),
})
export type SpawnSettings = z.infer<typeof spawn>
// A task of the matrix (Labs): session.start's task picks its subchat by it (protocol.ts taskPick). when: when an agent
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
// Every host's (dock.json) and each host's own over it (protocol.ts permissionsOf): the rules, and review.model, the gate model that answers an auto chat's asks (protocol.ts reviewVerdict);
// none or false: auto chats ask the human (a host's false: over every host's model). Never a repo's: its file would pick who allows its own agent's calls.
// review.agentRounds: the review rounds a chat's agent may start (session.review), the human's own uncounted;
// unset: REVIEW_AGENT_ROUNDS. codexServer: codex chats of one binary and env share one app-server
// (AdapterStart.shared); off, one each.
const dockPermissions = table({ rules, review: table({ model: gateModel, agentRounds: turns }) })
const hostPermissions = dockPermissions.extend({ codexServer: bool.optional() })

const factoryAuto = z.strictObject(
  { from: oneOf(FACTORY_AUTO_FROM), maxUsd: limitUsd.optional(), maxTurns: turns.optional() },
  TABLE,
)
const factoryProduct = z.strictObject(
  {
    role: rule<string>("a role's name", (v) => isStr(v) && ROLE_NAME.test(v), 'set'),
    goal: upTo(MAX_ROLE_BRIEF).optional(),
    gate: bool.optional(),
    disputes: bool.optional(),
    questions: bool.optional(),
    revise: table({ maxItems: turns, maxUsd: limitUsd }).optional(),
  },
  TABLE,
)
// kinds: the owner's kinds of work, by name (FACTORY_KIND), and additions to the built-in ones (FACTORY_KINDS, their done
// fixed): done says what ends it, commits (a PR) or a document; instruction follows the builder's standard one,
// criteria the task's own for the reviewer (before the kind's two fixed ones); agent, model: the kind's builder,
// over the project's and the router's; class: its items' class (FactorySettings.classes), decide not asked.
// route: the model router (factory.route); auto: a new task of a kind without agent or model of its own gets the
// router's best model (a run on a project's model till one has minN finished runs).
const className = rule<string>("a class's name (FactorySettings.classes)", (v) => isStr(v) && FACTORY_KIND.test(v))
const factoryKindSettings = table({
  done: oneOf(['commits', 'document']),
  class: className,
  instruction: filled(MAX_KIND_INSTRUCTION),
  criteria: rule<string[]>(
    `a list of up to ${MAX_KIND_CRITERIA} criteria, each 1 to ${MAX_KIND_CRITERION} characters`,
    (c) =>
      Array.isArray(c)
      && c.length <= MAX_KIND_CRITERIA
      && c.every((y) => isStr(y) && !!y.trim() && y.length <= MAX_KIND_CRITERION),
  ),
  builder: agentConfig,
})
// merge: hostd merges a pr item by itself once all its facts hold (M1–M9, factory.ts mergeWait), checked each PR poll, the first one
// missing on its ticket's status ("Merge: waits for M3 (...)"); then gh pr ready and gh pr merge --squash
// --match-head-commit <sha> (--admin with admin). signoff: "protected" (default; the human's accept only where a
// protected path changed, M5), "always" (the human's accept on every one, M6: factory.accept accept on the pr item).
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
// human; role:<name>: that role's read-only chat accepts or rejects (factory_accept_verdict); role+report:<name>: as
// role:, and what it accepted waits in Needs you till the human has seen it (factory.accept seen).
export type FactoryAcceptor = 'human' | `role:${string}` | `role+report:${string}`
const acceptor = rule<FactoryAcceptor>(
  `"human", "role:<name>" or "role+report:<name>"`,
  (v) => isStr(v) && /^(human|role(\+report)?:[a-z][a-z0-9-]{0,39})$/.test(v),
)

// tracker: hostd moves the item's ticket (its key) to started when its chat starts and to done when its PR is merged,
// through the repo's mapped tracker (Trackers.repos); a failure is a log note, never a stop. Default on.
// tasks: the line's own models over the matrix's rows (TaskRow) code and review, in order, off: one left out; none: the
// row's, the Labs' tasks on or off (protocol.ts lineConfig). A layer's list replaces the lower one's whole. code: a new
// builder takes the first whose agent is on and not out. review: each of the item's class's reviewers in turn is a chat
// in its worktree, an entry of the builder's other family first; one out (DD-103) gives its seat to the next entry, none
// left: the item waits in reviewing.
// check: [scripts.run] names (scriptNames), run in the worktree in order as a code item enters reviewing;
// non-zero or past limits.factoryCheckMs: back to the builder with its output's tail (an attempt, as no commits);
// zero: the reviewer starts with that tail in its prompt. Unset: the reviewer runs the tests itself.
// protected: globs over the repo's paths; a claimed code item whose branch (git diff --name-only <merge-base>..HEAD) touches
// one goes to the human (waiting-human, the paths in its reason) before any reviewer or PR. [] guards none.
// watch: the watchdog's thresholds (FACTORY_WATCH), in minutes and calls; past one an item gets a note, nothing more.
// heldDays: a merged item's window (calendar days): kept once it passes without a revert of its landed SHA.
// auto: the owner's rules for a proposal (factory.propose) to pass the gate by itself; the first whose from matches
// decides, its limits capping the item's (min of both). None: every proposal waits for the human. weekUsd: the
// spent of the items a rule passed in the last 7 days, plus the candidate's maxUsd, stays within it, else it waits;
// false: no cap. A human's go is never capped.
// accept: who accepts a document kind's result (FactoryAcceptor), by kind (a built-in's or one of kinds), else default,
// else the human; a kind done by commits is always the human's (its merge). A role must be in [roles] (claude) when the document is delivered, else the human accepts.
// product: the project's product, a role of [roles], in one read-only chat of the project (its worktree workspace
// factory-product): what waits for the human goes to it first, by flag (each default on): gate (a proposal no auto rule
// let go), disputes, questions (a builder's to the human). Its verdict (factory.decide) is journaled (FactoryDecision)
// and takes effect as the human's would, only past the watch: none (watch.model unset), the human confirms each
// (factory.confirm). goal: the project's, in the product's brief and the watch's context.
// watch.model: the watch, a decision model apart from the product (GateConfig), each point one choice question (ok,
// no): it sees the decision, the journal and the goal, never a transcript. pass: the probability an answer needs (all
// "ok": in effect; any "no": blocked, to the human); blocks: blocked decisions in a row that pause the project's autopass (the human resumes it, factory.resume);
// votes: runs whose share of answers is the probability.
// product.revise: how heavy a product's revision of its own decision (factory.revise) may be to skip the human
// (FACTORY_REVISE): maxItems the items it touches (its item and those spawned from it, at any depth, on the line),
// maxUsd their maxUsd summed. Under half of both: watched as any decision; over either: the human's (factory.confirm);
// between: the watch is asked first whether it is safe without the human, a sure "ok" watches it as any decision.
// watch.admit, admitN: the watch decides alone only once admitted (FactoryAdmission): the project's latest eval
// (factory.watch_eval) on this very model, of at least admitN decisions, agreeing with the human on at least admit of
// them. Not admitted: it still answers (shadow, journaled), and every decision is the human's to confirm.
// decide: fast decisions, typed questions (DECIDE_QUESTIONS) answered by a decision model (model: GateConfig; a provider all in
// one call), before the product or the human:
// a proposal at the gate no rule let go (one_task, clear, fits, injected, duplicate), a dispute (keep), a builder's
// question to the human (route). pass: by question, the probability an answer needs to take effect (FACTORY_DECIDE.pass);
// unclear, a failure or less goes on to the product, then the human. A sure injected, or a dispute's sure drop, is the
// human's alone. admit, admitN: as watch's, by question (factory.decide_eval); not admitted, the answer is journaled
// only (shadow). votes: as watch's.
// from: whose proposals the rule lets go: a line builder's (agent), a dispatcher chat's (chat, factory.submit) or the
// tracker's (tracker, intake).
// intake: status, the mapped tracker's status name (any case) whose open tickets enter the gate by themselves (source
// tracker:<status>), polled with the PR poll from the repo's mapped listing (its scope: assigned to me by default);
// none read, or the listing failing: nothing enters. A key the line has had never enters so: the human enqueues it.
// classes: an item's class by name (FACTORY_KIND's form), under FACTORY_CLASSES key by key: its budget (maxUsd,
// maxTurns, over the project's) and its reviewers: how many pass it in turn (0: none, claimed goes straight to pr;
// a document kind's result always gets one). The gate sets an item's class once (decide's class question, else its
// kind's class, else class: the default, FACTORY_CLASS); a branch touching a protected path raises it to protectedClass
// (FACTORY_PROTECTED_CLASS). A class the classes lack has the project's limits and one reviewer.
// on: the line runs; unset, it runs where the project's own layers (file, local) have [factory]. The host's true turns
// it on in every project of the host; a project's false turns it off there.
const lineModels = z.array(agentConfig.extend({ off: bool.optional() }), {
  error: 'a list of { agent, model, effort, off }',
})
const factorySettings = table({
  on: bool,
  merge: factoryMerge,
  release: factoryRelease,
  auto: z.array(factoryAuto, { error: 'a list of rules' }),
  writes: z.array(factoryWriteRule, { error: 'a list of rules' }),
  protected: globs,
  weekUsd: rule<number | false>('a number, 0 or more', (v) => v === false || (isNum(v) && v >= 0)),
  heldDays: count,
  wip: count,
  proposals: count, // a builder run's factory_propose calls at most; 0 refuses them
  maxTurns: turns,
  maxUsd: limitUsd,
  classes: z.record(
    rule<string>(': a class is named in lower case letters, digits and -, 2 to 31 of them', (k) =>
      FACTORY_KIND.test(k as string),
    ),
    table({ maxUsd: limitUsd, maxTurns: turns, reviewers: count }),
    { error: 'a table of classes' },
  ),
  class: className,
  protectedClass: className,
  retries: count,
  stallTurns: count,
  tracker: bool,
  check: scriptNames,
  tasks: table({ code: lineModels, review: lineModels }),
  watch: table({
    silentMin: minutes,
    turnMin: minutes,
    repeats: count,
    model: gateModel,
    pass: fraction,
    blocks: turns,
    votes: intRange(1, 15),
    admit: fraction,
    admitN: intRange(1, 50),
  }),
  // By document kind (code is the human's: its merge; a kind done by commits never reads its own); a role's name as
  // [roles] names one.
  accept: z.record(
    rule<string>(UNKNOWN, (k) => k === 'default' || (FACTORY_KIND.test(k as string) && k !== 'code')),
    acceptor,
    TABLE,
  ),
  product: factoryProduct,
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
  decide: table({
    model: gateModel,
    pass: z.partialRecord(z.enum(DECIDE_QUESTIONS), fraction, {
      error: `a table by question (${DECIDE_QUESTIONS.join(', ')})`,
    }),
    admit: fraction,
    admitN: intRange(1, 50),
    votes: intRange(1, 15),
  }),
  route: table({ auto: bool, minN: turns }),
  intake: z.strictObject(
    { status: rule<string>("a tracker status's name", (v) => isStr(v) && !!v.trim() && v.length <= 100, 'set') },
    TABLE,
  ),
})
// A role's chat is read-only by claude's plan mode and denied tools (protocol.ts roles); codex's would only be told.
const factoryRole = agentConfig.extend({
  agent: rule<'claude'>(
    `"claude" (a codex role could write: its plan mode is not enforced)`,
    (v) => v === 'claude',
    'set',
  ),
  brief: filled(MAX_ROLE_BRIEF, 'set'),
})
const roles = z.record(
  rule<string>(
    `: a role is named in lower case letters, digits and -, not "human"`,
    (k) => ROLE_NAME.test(k as string) && k !== 'human',
  ),
  factoryRole,
  { error: 'a table of roles' },
)
export type FactoryKindSettings = z.infer<typeof factoryKindSettings>
export type FactoryMerge = z.infer<typeof factoryMerge>
export type FactoryRelease = z.infer<typeof factoryRelease>
export type FactoryWriteRule = z.infer<typeof factoryWriteRule>
export type FactorySettings = z.infer<typeof factorySettings>
export type FactoryRole = z.infer<typeof factoryRole>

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
  factory: factorySettings,
  // Roles for every project's line; a project role of the same name merges over the host's.
  roles,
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
export const syncedTrackers = table({
  linear: table({}),
  jira: z.strictObject({ site: str, email: str }, TABLE),
  repos,
})
export type SyncedTrackers = z.infer<typeof syncedTrackers>
// The client's own trackers.json (client/prefs.ts): the tokens, the repos' maps, the agents' mode (tickets-shared.ts).
const agentsMode = oneOf(AGENTS_MODES)
export const trackersFile = table({
  linear: z.strictObject({ apiKey: str }, TABLE),
  jira: z.strictObject({ site: str, email: str, token: str }, TABLE),
  repos,
  agents: agentsMode,
})
export type Trackers = z.infer<typeof trackersFile>
// trackers.set's patch, whatever the UI sent (tickets.ts patchTrackers): null clears an entry; a jira patch merges into
// the saved one (a new email keeps the token), checked whole once merged.
const nonEmpty = rule<string>('a non-empty string', (v) => isStr(v) && !!v.trim() && v.length <= 2000)
export const trackersPatch = z
  .object(
    {
      linear: z.object({ apiKey: nonEmpty }, TABLE).nullable(),
      jira: z.object({ site: str, email: str, token: str }, TABLE).partial().nullable(),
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
// detached worktree of origin's head, removed once it leaves the gate) and accept (an item entering reviewing, in its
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
  // editing its limits stops the line), or local settings (outside the repo). wip: items working, claimed, reviewing or waiting for the human at once in this project, its ceiling under the host's shared wip (a draft PR or a delivered document frees its place); maxTurns, maxUsd and
  // stallTurns (turns in a row that change no file) send an item to waiting-human; retries: defects (no commits,
  // uncommitted work, no result document) sent back to the chat before that; stallTurns counts code items only.
  factory: factorySettings,
  // The line's roles (factory.ask): by name, who answers a builder's question to it. Read-only chats in the item's
  // worktree: claude alone, in plan mode, asking (never bypass), without ROLE_DENIED_TOOLS. Not codex: its plan mode
  // is only instructions to the model, and its sandbox and approvals would let a role write, commit and push in the
  // builder's worktree. brief: who the role is and what it answers for. Gated as factory is.
  roles,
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
const archiveSettings = table({
  on: bool,
  to: oneOf(['mac', 'hub']),
  dir: rule<string>('an absolute path', (d) => isStr(d) && isAbsolute(d)),
  every: minutes,
  // days: a host's agent session files the archive holds whole are deleted from the host past this age; absent: never
  clean: rule<number>('a whole number of days, 1 to 3650', (v) => whole(v) && v >= 1 && v <= 3650),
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
// layer (hostd/settings-layers.ts effective). Its factory holds limits, classes, roles' and gates' picks: no on (a line is turned
// on per repository or per host, the human's 2026-11-17) and no wip (the host's shared places), both refused here. Kept
// apart from HostSettings, as SyncedTrackers.
export const dockSettings = table({
  limitMode,
  agents: z.partialRecord(z.enum(AGENTS), table({ channel }), TABLE), // every host's, under each host's own
  plan: bool, // new chats start in plan mode on every host; default true
  ...artifactKeys,
  stream: bool, // live text on every host; default false
  steer: bool, // steer mid-turn on every host; default true (protocol/turn.ts steersOn)
  groupSteps: bool, // a chat folds back-to-back steps into one line, in every client; default true (prefs.ts readGroupSteps)
  style, // the answer style on every host; default "askrubberduck"
  checkpoints, // every host's, under each host's own whole (hostd/settings.ts checkpoints)
  retentionDays, // every host's, under each host's own (hostd/settings.ts retentionDays)
  permissions: dockPermissions, // every host's, under each host's own (protocol.ts permissionsOf)
  spawn, // every host's, under each host's own
  tasks,
  factory: factorySettings.omit({ on: true, wip: true }),
  roles,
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
export const dockInput = dockSettings.loose()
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
// Returns v itself, as written. Strict: throws the first issue. dropped (the project file's lenient read): each issue's deepest table key
// there is deleted from v (inside an array's item, else the array's field whole; a missing key's table) and its message
// kept, until v parses.
export function parse<S extends z.ZodType>(schema: S, v: unknown, at: string, dropped?: string[]): z.output<S> {
  for (;;) {
    const r = schema.safeParse(v)
    if (r.success) return v as z.output<S>
    const issues = flat(r.error.issues)
    if (!dropped) throw new Error(say(at, issues[0]!))
    const cuts: PropertyKey[][] = []
    for (const i of issues) {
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
