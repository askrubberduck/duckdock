// Settings layers, secrets and the bits of workspace setup they drive. See protocol.ts for the layers.
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { AGENT_EXE, AGENT_HOME, AGENTS, FACTORY_KIND, FACTORY_KINDS, FACTORY_WRITE_PARTS, MAX_KIND_CRITERIA, MAX_KIND_CRITERION, MAX_KIND_INSTRUCTION, MAX_ROLE_BRIEF, TRACKER_SECRETS, VIEW_NAME, WATCH_MODEL, DECIDE_QUESTIONS, type AgentKind, type EffectiveSettings, type HostSettings, type Notifications, type Params, type Project, type ProjectSettings, type Result, type SettingsSource, type SettingsView, type SyncedTrackers, type Trust, type TrustMode, STYLES, type Style } from "../protocol.ts";
import type { Db, ProjectRow } from "./db.ts";
import { cleanOrigin } from "./git.ts";
import { runFile, which } from "./proc.ts";
import { redact, redactStored, secretLines } from "./redact.ts";
import type { Trackers } from "../tickets.ts";

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;
const SECRET_REF = /\$\{secret:([^}]*)\}/g;
export const usesSecret = (v: string) => v.includes("${secret:");
// Env names that run code, redirect TLS/network or reach into git/tmux/the shell. Only the host and
// session layers may set them; the local layer may still set provider config (PROVIDER_ENV).
const EXEC_ENV = /^(PATH|HOME|SHELL|USER|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|LD_.*|DYLD_.*|BASH_ENV|ENV|ZDOTDIR|PROMPT_COMMAND|GIT_.*|SSL_CERT_.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|.*_PROXY|.*_proxy|TMUX.*|TERM.*|XDG_.*|PYTHON.*|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|EDITOR|VISUAL|PAGER|LESSOPEN|LESSCLOSE|.*ASKPASS|SHELLOPTS|BASHOPTS|PS4|npm_config_.*|NPM_CONFIG_.*|BUN_.*|CC|CXX|RUSTC_WRAPPER|RUSTC|TMPDIR|DOCKER_HOST|KUBECONFIG|SSH_AUTH_SOCK)$/;
const PROVIDER_ENV = /^(ANTHROPIC_.*|CLAUDE_.*|OPENAI_.*|CODEX_.*|AWS_.*|GOOGLE_.*)$/;
const BRANCH_PREFIX = /^(?!-)[A-Za-z0-9._\/-]{0,100}$/;
const BRANCH_PREFIX_RULE = "letters, digits, . _ / - (not leading -)";
const MAX_PROJECT_FILE = 256 << 10;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
export const inside = (root: string, p: string) => p === root || p.startsWith(root + sep);

// JSON merge patch (RFC 7386): objects merge, null deletes, anything else replaces. Also layers settings.
export function merge(a: unknown, b: unknown): any {
  if (!isObj(b)) return b;
  const out: Obj = isObj(a) ? { ...a } : {};
  for (const [k, v] of Object.entries(b)) {
    if (k === "__proto__") continue;
    if (v === null) delete out[k];
    else out[k] = merge(out[k], v);
  }
  return out;
}

// Validation: unknown keys and wrong values are errors, so typos surface instead of silently doing nothing; except in
// the project file, where they (say, a newer duckdock's format) are dropped into `dropping` and reported as a warning.
let dropping: string[] | undefined;
const keep = (v: Obj, k: string, f: () => void) => {
  if (!dropping) return f();
  try {
    f();
  } catch (e) {
    dropping.push((e as Error).message);
    delete v[k];
  }
};
type Check = (v: unknown, at: string) => void;
const bad = (at: string, what: string): never => {
  throw new Error(`${at} must be ${what}`);
};
const str: Check = (v, at) => void (typeof v !== "string" && bad(at, "a string"));
const bool: Check = (v, at) => void (typeof v !== "boolean" && bad(at, "true or false"));
const minutes: Check = (v, at) => void ((typeof v !== "number" || !(v > 0)) && bad(at, "a number of minutes over 0"));
const usd: Check = (v, at) => void ((typeof v !== "number" || !(v >= 0)) && bad(at, "a number, 0 or more"));
// A limit of 0 lets nothing run: refused, as a typo rather than a way to stop the line (factory.halt is).
const limitUsd: Check = (v, at) => void ((typeof v !== "number" || !(v > 0)) && bad(at, "a number over 0"));
const turns: Check = (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 1) && bad(at, "a whole number, 1 or more"));
const count: Check = (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 0) && bad(at, "a whole number, 0 or more"));
const env: Check = (v, at) => {
  if (!isObj(v)) bad(at, "a table of strings");
  for (const [k, x] of Object.entries(v as Obj)) {
    if (!ENV_NAME.test(k)) bad(`${at}.${k}`, "named like an environment variable");
    str(x, `${at}.${k}`);
  }
};
const shape = (fields: Record<string, Check>): Check => (v, at) => {
  if (!isObj(v)) bad(at, "a table");
  for (const [k, x] of Object.entries(v as Obj)) {
    const f = Object.hasOwn(fields, k) ? fields[k] : undefined;
    if (!f) {
      if (!dropping) throw new Error(`unknown setting ${at}.${k}`);
      dropping.push(`unknown setting ${at}.${k}`);
      delete (v as Obj)[k];
      continue;
    }
    keep(v as Obj, k, () => f(x, `${at}.${k}`));
  }
};
const agent = shape({
  binary: str,
  model: str,
  effort: str,
  defaultPermission: (v, at) => void (v !== "bypass" && v !== "ask" && bad(at, `"bypass" or "ask"`)),
  env,
});
const runScript = shape({ command: str, title: str, cwd: str, default: bool });
const branchPrefix: Check = (v, at) => void ((typeof v !== "string" || !BRANCH_PREFIX.test(v)) && bad(at, BRANCH_PREFIX_RULE));
const repoMap = shape({ tracker: (v, at) => void (v !== "linear" && v !== "jira" && bad(at, `"linear" or "jira"`)), team: str, project: str, jql: str,
  scope: (v, at) => void (v !== "free" && v !== "all" && bad(at, `"free" or "all"`)) });
const repos: Check = (v, at) => {
  if (!isObj(v)) bad(at, "a table");
  for (const [k, x] of Object.entries(v as Obj)) {
    repoMap(x, `${at}.${k}`);
    if (!(x as Obj).tracker) bad(`${at}.${k}.tracker`, `"linear" or "jira"`);
  }
};
const trackers = shape({ linear: shape({}), jira: shape({ site: str, email: str }), repos });
const accountName = shape({ name: (v, at) => void ((typeof v !== "string" || v.length > 100) && bad(at, "a string of at most 100 characters")) });
const accounts: Check = (v, at) => {
  if (!isObj(v)) bad(at, "a table");
  for (const [k, x] of Object.entries(v as Obj)) {
    if (!/^[a-z]+:.+$/.test(k)) bad(`${at}.${k}`, "keyed agent:id");
    accountName(x, `${at}.${k}`);
  }
};
const style: Check = (v, at) => void (!STYLES.includes(v as Style) && bad(at, STYLES.join(", ")));
const typesafe = shape({ model: (v, at) => void ((typeof v !== "string" || !v.trim()) && bad(at, "a model name")),
  url: (v, at) => void ((typeof v !== "string" || !/^https?:\/\/\S+$/.test(v) || !URL.canParse(v)) && bad(at, "an http(s) URL")) });
// watch.model, decide.model: protocol.ts WATCH_MODEL.
const decisionModel: Check = (v, at) => void ((typeof v !== "string" || !(v === "off" || WATCH_MODEL.test(v))) && bad(at, `"claude:<model>", "typesafe", "typesafe:<model>" or "off"${String(v).startsWith("codex:") ? " (not codex: codex exec is an agent with shell and file tools)" : ""}`));
const globs: Check = (v, at) => {
  if (!Array.isArray(v)) bad(at, "a list of globs");
  (v as unknown[]).forEach((x, i) => str(x, `${at}[${i}]`));
};
const agentKind: Check = (v, at) => void (!AGENTS.includes(v as AgentKind) && bad(at, AGENTS.join(", ")));
const factory = shape({
  auto: (v, at) => {
    if (!Array.isArray(v)) bad(at, "a list of rules");
    (v as unknown[]).forEach((x, i) => {
      shape({ from: (f, a) => void (f !== "agent" && f !== "chat" && f !== "tracker" && bad(a, `"agent", "chat" or "tracker"`)), maxUsd: limitUsd, maxTurns: turns })(x, `${at}[${i}]`);
      if ((x as Obj).from === undefined) bad(`${at}[${i}].from`, `"agent", "chat" or "tracker"`);
    });
  },
  // move is never a rule's: a move, a close, is always the human's.
  writes: (v, at) => {
    if (!Array.isArray(v)) bad(at, "a list of rules");
    const among = (xs: readonly string[]): Check => (l, a) => void ((!Array.isArray(l) || !l.length || l.some((x) => !xs.includes(x))) && bad(a, `a list of ${xs.map((x) => `"${x}"`).join(", ")}`));
    (v as unknown[]).forEach((x, i) => {
      shape({ ops: among(["edit", "comment", "link", "create"]), parts: among(FACTORY_WRITE_PARTS), on: (o, a) => void (o !== "own" && o !== "any" && bad(a, `"own" or "any"`)) })(x, `${at}[${i}]`);
      for (const f of ["ops", "on"]) if ((x as Obj)[f] === undefined) bad(`${at}[${i}].${f}`, "set");
    });
  },
  on: bool,
  weekUsd: (v, at) => void (v !== false && usd(v, at)),
  wip: count, maxTurns: turns, retries: count, stallTurns: count, heldDays: count, model: str, tracker: bool, check: str,
  maxUsd: limitUsd, protected: globs,
  agent: agentKind,
  inspector: (v, at) => void (v !== false && shape({ agent: agentKind, model: str })(v, at)),
  watch: shape({ silentMin: minutes, turnMin: minutes, repeats: count, model: decisionModel,
    pass: (v, at) => void ((typeof v !== "number" || !(v > 0.5 && v <= 1)) && bad(at, "a number over 0.5, at most 1")), blocks: turns,
    votes: (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 15) && bad(at, "a whole number from 1 to 15")),
    admit: (v, at) => void ((typeof v !== "number" || !(v > 0.5 && v <= 1)) && bad(at, "a number over 0.5, at most 1")),
    admitN: (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 50) && bad(at, "a whole number from 1 to 50")) }),
  decide: shape({ model: decisionModel,
    pass: (v, at) => {
      if (!isObj(v)) bad(at, `a table by question (${DECIDE_QUESTIONS.join(", ")})`);
      for (const [k, x] of Object.entries(v as Obj)) keep(v as Obj, k, () => {
        if (!(DECIDE_QUESTIONS as readonly string[]).includes(k)) throw new Error(`unknown setting ${at}.${k}`);
        if (typeof x !== "number" || !(x > 0.5 && x <= 1)) bad(`${at}.${k}`, "a number over 0.5, at most 1");
      });
    },
    admit: (v, at) => void ((typeof v !== "number" || !(v > 0.5 && v <= 1)) && bad(at, "a number over 0.5, at most 1")),
    admitN: (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 50) && bad(at, "a whole number from 1 to 50")),
    votes: (v, at) => void ((typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 15) && bad(at, "a whole number from 1 to 15")) }),
  // By document kind (code is the human's: its merge; a kind done by commits never reads its own); a role's name as
  // [roles] names one.
  accept: (v, at) => {
    if (!isObj(v)) bad(at, "a table");
    for (const [k, x] of Object.entries(v as Obj)) keep(v as Obj, k, () => {
      if (k !== "default" && (!FACTORY_KIND.test(k) || k === "code")) throw new Error(`unknown setting ${at}.${k}`); // code's is its merge
      if (typeof x !== "string" || !/^(human|role(\+report)?:[a-z][a-z0-9-]{0,39})$/.test(x)) bad(`${at}.${k}`, `"human", "role:<name>" or "role+report:<name>"`);
    });
  },
  // A built-in kind's done is fixed (code: commits, the rest a document); an owner's kind says its own.
  kinds: (v, at) => {
    if (!isObj(v)) bad(at, "a table of kinds");
    for (const [k, x] of Object.entries(v as Obj)) keep(v as Obj, k, () => {
      if (!FACTORY_KIND.test(k)) throw new Error(`${at}.${k}: a kind is named in lower case letters, digits and -, 2 to 31 of them`);
      shape({ done: (d, a) => void (d !== "commits" && d !== "document" && bad(a, `"commits" or "document"`)), agent: agentKind, model: str,
        instruction: (s, a) => void ((typeof s !== "string" || !s.trim() || s.length > MAX_KIND_INSTRUCTION) && bad(a, `a string of 1 to ${MAX_KIND_INSTRUCTION} characters`)),
        criteria: (c, a) => void ((!Array.isArray(c) || c.length > MAX_KIND_CRITERIA || c.some((y) => typeof y !== "string" || !y.trim() || y.length > MAX_KIND_CRITERION))
          && bad(a, `a list of up to ${MAX_KIND_CRITERIA} criteria, each 1 to ${MAX_KIND_CRITERION} characters`)) })(x, `${at}.${k}`);
      const done = (x as Obj).done, fixed = (FACTORY_KINDS as readonly string[]).includes(k) ? (k === "code" ? "commits" : "document") : null;
      if (fixed && done !== undefined && done !== fixed) bad(`${at}.${k}.done`, `"${fixed}" (a built-in kind's)`);
      if (!fixed && done === undefined) bad(`${at}.${k}.done`, "set");
    });
  },
  route: shape({ auto: bool, minN: turns }),
  merge: shape({ signoff: (v, at) => void (v !== "protected" && v !== "always" && bad(at, `"protected" or "always"`)), admin: bool }),
  release: shape({ test: str, recipe: str, signoff: bool }),
  intake: (v, at) => {
    shape({ status: (x, a) => void ((typeof x !== "string" || !x.trim() || x.length > 100) && bad(a, "a tracker status's name")) })(v, at);
    if ((v as Obj).status === undefined) bad(`${at}.status`, "set");
  },
  product: (v, at) => {
    shape({ role: (r, a) => void ((typeof r !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(r)) && bad(a, "a role's name")), gate: bool, disputes: bool, questions: bool,
      revise: shape({ maxItems: turns, maxUsd: limitUsd }), goal: (g, a) => void ((typeof g !== "string" || g.length > MAX_ROLE_BRIEF) && bad(a, `a string of at most ${MAX_ROLE_BRIEF} characters`)) })(v, at);
    if ((v as Obj).role === undefined) bad(`${at}.role`, "set");
  },
});
// A role's chat is read-only by claude's plan mode and denied tools (protocol.ts roles); codex's would only be told.
const roles: Check = (v, at) => {
  if (!isObj(v)) bad(at, "a table of roles");
  for (const [k, x] of Object.entries(v as Obj)) {
    keep(v as Obj, k, () => {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(k) || k === "human") throw new Error(`${at}.${k}: a role is named in lower case letters, digits and -, not "human"`);
      shape({ agent: (a, w) => void (a !== "claude" && bad(w, `"claude" (a codex role could write: its plan mode is not enforced)`)), model: str,
        brief: (b, w) => void ((typeof b !== "string" || !b.trim() || b.length > MAX_ROLE_BRIEF) && bad(w, `a string of 1 to ${MAX_ROLE_BRIEF} characters`)) })(x, `${at}.${k}`);
      for (const f of ["agent", "brief"]) if ((x as Obj)[f] === undefined) bad(`${at}.${k}.${f}`, "set");
    });
  }
};
const checkHostShape = shape({ agents: shape(Object.fromEntries(AGENTS.map((a) => [a, agent]))), env, branchPrefix, shell: str, accounts, plan: bool, style, factory, roles, typesafe });
const checkProjectShape = shape({
  scripts: shape({
    setup: str,
    teardown: str,
    runMode: str,
    run: (v, at) => {
      if (!isObj(v)) bad(at, "a table");
      for (const [k, x] of Object.entries(v as Obj)) {
        keep(v as Obj, k, () => {
          if (k === "setup" || k === "teardown") throw new Error(`${at}.${k}: "setup" and "teardown" are reserved names`);
          runScript(x, `${at}.${k}`);
          str((x as Obj).command, `${at}.${k}.command`);
        });
      }
    },
  }),
  env,
  files: globs,
  branchPrefix,
  prompt: str,
  autoArchiveOnMerge: bool,
  plan: bool,
  style,
  factory,
  roles,
  views: (v, at) => {
    if (!isObj(v)) bad(at, "a table of views");
    for (const [k, x] of Object.entries(v as Obj)) keep(v as Obj, k, () => {
      if (!VIEW_NAME.test(k)) throw new Error(`${at}.${k}: a view is named in lower case letters, digits and -, 1 to 31 of them`);
      shape({ agent: agentKind, model: str,
        at: (a, w) => void ((!Array.isArray(a) || a.some((y) => y !== "gate" && y !== "accept")) && bad(w, `a list of "gate", "accept"`)),
        keep: (d, w) => void ((typeof d !== "string" || !d || isAbsolute(d) || d.split("/").includes("..")) && bad(w, "a directory relative to the repo, without ..")),
        serve: (s, w) => void ((typeof s !== "string" || !s.includes("$PORT")) && bad(w, "a shell command with $PORT")),
        prompt: (s, w) => void ((typeof s !== "string" || !s.trim()) && bad(w, "a string")) })(x, `${at}.${k}`);
      for (const f of ["serve", "prompt"]) if ((x as Obj)[f] === undefined) bad(`${at}.${k}.${f}`, "set");
    });
  },
});
// An agent's home dir is passed as is to its chats, its sign-in check and its login, none of which expands
// anything: only a literal absolute path works in all three.
export const checkHost = (v: unknown): HostSettings => {
  checkHostShape(v, "host");
  const s = v as HostSettings;
  for (const a of AGENTS) {
    for (const [at, x] of [["env", s.env?.[AGENT_HOME[a]]], [`agents.${a}.env`, s.agents?.[a]?.env?.[AGENT_HOME[a]]]] as const) {
      if (x !== undefined && !/^\/[^$]*$/.test(x)) throw new Error(`host.${at}.${AGENT_HOME[a]}: an absolute path, without ~, $VAR or \${secret:…}`);
    }
  }
  return s;
};
// at: "project" (repo file, untrusted content) or "local" (written by the user over RPC).
// dropped: collects the project file's unknown keys, removed from v, instead of throwing.
export const checkProject = (v: unknown, at: "project" | "local" = "project", dropped?: string[]): ProjectSettings => {
  dropping = dropped;
  try {
    checkProjectShape(v, at);
  } finally {
    dropping = undefined;
  }
  const p = v as ProjectSettings;
  for (const k of Object.keys(p.env ?? {})) {
    if (EXEC_ENV.test(k) || (at === "project" && PROVIDER_ENV.test(k))) throw new Error(`${at}.env.${k} may only be set in host settings or per session`);
  }
  if (at === "project" && usesSecret(JSON.stringify(p))) throw new Error("project file may not reference secrets; set it in local settings");
  return p;
};
export const checkSessionOpts = (p: Obj) => {
  if (p.env !== undefined) env(p.env, "env");
  if (p.model !== undefined) str(p.model, "model");
  if (p.effort !== undefined) str(p.effort, "effort");
  if (p.fast !== undefined) bool(p.fast, "fast");
  if (p.plan !== undefined) bool(p.plan, "plan");
  if (p.options !== undefined) {
    if (!isObj(p.options)) bad("options", "a table of strings");
    for (const [k, x] of Object.entries(p.options as Obj)) str(x, `options.${k}`);
  }
  return { env: p.env as Record<string, string> | undefined, model: p.model as string | undefined, effort: p.effort as string | undefined, ...(p.fast && { fast: true }),
    ...(p.options !== undefined && Object.keys(p.options).length && { options: p.options as Record<string, string> }),
    ...(p.plan !== undefined && { plan: p.plan as boolean }) };
};

// Drops undefined values and empty tables.
const prune = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(isObj(v) && !Object.keys(v).length)));

// [scripts.setup] / [scripts.teardown] with a command, like a run script; the older `setup = "..."` too.
function duckdockFile(text: string): Obj {
  const t: Obj = Bun.TOML.parse(text);
  const s = t.scripts;
  if (isObj(s)) for (const k of ["setup", "teardown"]) if (isObj(s[k]) && Object.keys(s[k]).every((x) => x === "command")) s[k] = s[k].command;
  return t;
}

// Conductor: only scripts, env, file globs, branch prefix and the general prompt carry over.
const runs = (r: unknown) =>
  typeof r === "string"
    ? { run: { command: r } }
    : isObj(r)
      ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, isObj(v) ? prune({ command: v.command, cwd: v.cwd, default: v.default }) : { command: v }]))
      : undefined;
function conductorToml(text: string) {
  const t: Obj = Bun.TOML.parse(text);
  const s: Obj = isObj(t.scripts) ? t.scripts : {};
  const { local, ...flat } = isObj(t.environment_variables) ? t.environment_variables : ({} as Obj);
  return prune({
    scripts: prune({ setup: s.setup, teardown: s.archive, runMode: s.run_mode ?? t.run_mode, run: runs(s.run) }),
    env: { ...flat, ...(isObj(local) ? local : {}) },
    files: t.file_include_globs,
    branchPrefix: isObj(t.git) ? t.git.branch_prefix : undefined,
    prompt: isObj(t.prompts) ? t.prompts.general : undefined,
  });
}
function conductorJson(text: string) {
  const j = JSON.parse(text);
  const s: Obj = isObj(j?.scripts) ? j.scripts : {};
  return prune({ scripts: prune({ setup: s.setup, teardown: s.archive, run: typeof s.run === "string" ? runs(s.run) : undefined }) });
}

const PROJECT_FILES = [
  [".duckdock/settings.toml", "duckdock", duckdockFile],
  [".conductor/settings.toml", "conductor", conductorToml],
  ["conductor.json", "conductor.json", conductorJson],
] as const;

// parsed: the file as parsed, before validation (settings is null when that fails, error says why).
type ProjectFile = { settings: ProjectSettings | null; parsed?: Obj; source: SettingsSource; error?: string; warning?: string; text?: string; hash?: string };

// Repo content, so a link, FIFO, device or huge file must neither hang hostd nor read anything
// outside the project. null: absent.
function readBounded(dir: string, rel: string): Buffer | null {
  const path = join(dir, rel);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw new Error(code === "ELOOP" ? "is a symlink" : (e as Error).message);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("is not a regular file");
    if (st.size > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`);
    const real = realpathSync(path);
    const rst = statSync(real); // a parent swapped for a link resolves elsewhere
    if (!inside(realpathSync(dir), real) || rst.dev !== st.dev || rst.ino !== st.ino) throw new Error("resolves outside the project");
    const buf = Buffer.alloc(MAX_PROJECT_FILE + 1);
    let n = 0;
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0; ) n += r;
    if (n > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

// First file found wins; a broken one is reported, not skipped. hash identifies the exact content
// (and which file it came from) for trust. Never throws: an untrusted file must not break the project.
export function readProjectFile(dir: string): ProjectFile {
  for (const [rel, source, parse] of PROJECT_FILES) {
    let raw: Buffer | null;
    try {
      raw = readBounded(dir, rel);
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}` };
    }
    if (!raw) continue;
    const text = raw.toString("utf8");
    const hash = createHash("sha256").update(`${source}\0`).update(raw).digest("hex");
    let parsed: Obj;
    try {
      parsed = parse(text);
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}`, text, hash };
    }
    try {
      const dropped: string[] = [];
      const settings = checkProject(structuredClone(parsed), "project", dropped); // a copy: parsed stays as read
      return { settings, parsed, source, text, hash, ...(dropped.length && { warning: `ignored ${dropped.join("; ")}` }) };
    } catch (e) {
      return { settings: null, parsed, source, error: `${rel}: ${(e as Error).message}`, text, hash };
    }
  }
  return { settings: null, source: null };
}

// Pure trust rules, shared with the mock client. approved: the hash the user approved, if any.
export const trustState = (mode: TrustMode, source: SettingsSource, hash: string | null | undefined, approved: string | undefined): Trust["state"] =>
  mode === "trusted" ? "trusted" : !hash ? "none" : !approved ? "untrusted" : approved === hash ? "trusted" : "changed";
export const trustColor = (mode: TrustMode, source: SettingsSource, state: Trust["state"]): Project["trustColor"] =>
  mode === "unsafe" ? "red" : state === "trusted" ? "green" : !source ? "grey" : "yellow";

// Each style's rule, before the project's prompt so that one (and the repo's or the human's own) wins.
export const STYLE_TEXT: Record<Style, string> = {
  askrubberduck: "duckdock writing rule. Write to the human in the language they write to you, else in the task's language. "
    + "Follow Simplified Technical English, in that language too: one idea per sentence, sentences of at most 20 words, active voice, "
    + "the imperative for steps, one term for one thing. No filler, no preamble, no recap, no hedging. "
    + "Address the human as \"you\"; in the third person call them \"the human\" (in Russian «человек»), never the user or the owner. "
    + "A question states the fact you lack, why it blocks you and the options; nothing more. "
    + "The project's instructions below, the repo's agent files (CLAUDE.md, AGENTS.md) and the human's own instructions take precedence over this rule.",
  none: "",
};

// The host's factory reaches every project; the line runs where factory.on says so, else where the project's own
// layers have a [factory]. No factory in the result: no line.
export const effective = (host: HostSettings, project?: ProjectSettings | null, local?: ProjectSettings): EffectiveSettings => {
  const { factory: hf, ...h } = host;
  const { factory: own, ...e } = merge(merge({ branchPrefix: "duckdock/", ...h }, project ?? {}), local ?? {});
  const f = merge(hf ?? {}, own ?? {});
  return (f.on ?? !!own) ? { ...e, factory: f } : e;
};

// $DUCKDOCK_HOME/secrets.json, 0600: {NAME: {value, updatedAt}}. Values only ever leave through resolve().
export function secretStore(home: string) {
  const path = join(home, "secrets.json");
  type Data = Record<string, { value: string; updatedAt: number }>;
  const read = (): Data => {
    let mode: number;
    try {
      mode = statSync(path).mode;
    } catch {
      return {};
    }
    if (mode & 0o077) {
      console.warn(`duckdock hostd: ${path} was readable by group/others; setting it to 0600`);
      chmodSync(path, 0o600);
    }
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Error(`${path} is not valid JSON; fix or remove it`); // never the parser's message: it quotes the content
    }
  };
  const write = (d: Data) => {
    const tmp = `${path}.tmp`;
    rmSync(tmp, { force: true });
    const fd = openSync(tmp, "wx", 0o600); // created 0600, never wider
    try {
      try {
        writeFileSync(fd, JSON.stringify(d));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, path);
    } catch (e) { rmSync(tmp, { force: true }); throw e; } // the secrets never left beside it
  };
  let cached = { key: "-", values: {} as Record<string, string> };
  const name = (n: unknown) => {
    if (typeof n !== "string" || !SECRET_NAME.test(n)) throw new Error(`secret name must match ${SECRET_NAME.source}`);
    return n;
  };
  return {
    set(p: Params<"secret.set">) {
      if (typeof p.value !== "string") throw new Error("value must be a string");
      write({ ...read(), [name(p.name)]: { value: p.value, updatedAt: Date.now() } });
      return {};
    },
    delete(p: Params<"secret.delete">) {
      const { [name(p.name)]: _, ...rest } = read();
      write(rest);
      return {};
    },
    list: (): Result<"secret.list"> => Object.entries(read()).map(([name, s]) => ({ name, updatedAt: s.updatedAt })),
    // Every stored value by name, for redaction: an agent can read secrets.json (or any other chat's env) as well
    // as its own. Re-read when the file changes; {} while it is unreadable.
    values(): Record<string, string> {
      let key = "";
      try {
        const st = statSync(path);
        key = `${st.mtimeMs}:${st.size}:${st.ino}`;
      } catch {}
      if (key !== cached.key) {
        let d: Data = {};
        try {
          d = key ? read() : {};
        } catch {}
        cached = { key, values: Object.fromEntries(Object.entries(d).flatMap(([n, x]) => (typeof x?.value === "string" ? [[n, x.value]] : []))) };
      }
      return cached.values;
    },
    // Replaces ${secret:NAME}; a missing one is an error naming it, never the value. used: the
    // values substituted, by name, for redacting them from agent output.
    resolve(e: Record<string, string>, used: Record<string, string> = {}) {
      let d: Data | null = null;
      return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v.replace(SECRET_REF, (_, n: string) => {
        d ??= read();
        if (!Object.hasOwn(d, n)) throw new Error(`missing secret ${n} (used by env ${k}); add it with secret.set`);
        return (used[n] = d[n]!.value);
      })]));
    },
  };
}

// A notification to every client.
export type Broadcast = <M extends keyof Notifications>(m: M, p: Notifications[M]) => void;

export function createSettings(db: Db, home: string, broadcast: Broadcast) {
  const secrets = secretStore(home);
  const host = (): HostSettings => db.settings("host");
  const project = (id: string) => {
    const p = db.project(id);
    if (!p) throw new Error(`no project ${id}`);
    return p;
  };
  const modeOf = (projectId: string): TrustMode => db.settings(`mode:${projectId}`).mode ?? "ask";
  const trustOf = (projectId: string, file: ProjectFile): Trust => ({
    state: trustState(modeOf(projectId), file.source, file.hash, db.settings(`trust:${projectId}`).hash),
    hash: file.hash ?? null,
    source: file.source,
  });
  // Last trustColor and views each project was shown with; any re-read that changes them notifies every client.
  const colors = new Map<string, string>();
  // Read once per project per hostd run (the app groups projects across hosts by it): a later set-url shows after a restart.
  const origins = new Map<string, string | null>();
  const originOf = (p: ProjectRow) => {
    if (!origins.has(p.id)) {
      let o = "";
      try {
        if (p.git) o = Bun.spawnSync(["git", "remote", "get-url", "origin"], { cwd: p.path, stderr: "ignore" }).stdout.toString().trim();
      } catch {} // the folder is gone
      origins.set(p.id, o ? cleanOrigin(o) : null);
    }
    return origins.get(p.id)!;
  };
  const view = (p: ProjectRow, file = readProjectFile(p.path)): Project => {
    const trustMode = modeOf(p.id);
    const state = trustOf(p.id, file).state, color = trustColor(trustMode, file.source, state);
    const views = Object.keys({ ...(trustMode !== "unsafe" && state === "trusted" && file.settings?.views), ...(db.settings(`local:${p.id}`) as ProjectSettings).views });
    const v = { ...p, trustMode, trustColor: color, origin: originOf(p), ...(views.length && { views }) };
    const seen = `${color} ${views}`;
    if (colors.has(p.id) && colors.get(p.id) !== seen) broadcast("project", v);
    colors.set(p.id, seen);
    return v;
  };
  // The project file is repo content: until the user trusts this exact content (settings.trust) only
  // a valid branchPrefix applies, and nothing else in it, broken or not, affects the project.
  const layers = (projectId: string) => {
    const p = project(projectId);
    const file = readProjectFile(p.path);
    const mode = view(p, file).trustMode;
    const trust = trustOf(projectId, file);
    let gated: ProjectSettings | null = null;
    let warning = file.warning;
    if (mode === "unsafe") {} // ignored entirely
    else if (trust.state === "trusted") gated = file.settings;
    else if (file.parsed?.branchPrefix !== undefined) {
      const bp = file.parsed.branchPrefix;
      if (typeof bp === "string" && BRANCH_PREFIX.test(bp)) gated = { branchPrefix: bp };
      // A file that parsed already warned of it.
      else if (!file.settings) warning = [warning, `branchPrefix ignored: must be ${BRANCH_PREFIX_RULE}`].filter(Boolean).join("; ");
    }
    return { host: host(), local: db.settings(`local:${projectId}`) as ProjectSettings, file, trust, gated, warning, mode };
  };
  // Backstop: a trusted file that no longer validates (say, a newly denied env name, or any error
  // in trusted mode) is an error.
  const strict = (projectId: string) => {
    const l = layers(projectId);
    if (l.mode !== "unsafe" && l.trust.state === "trusted" && l.file.error) throw new Error(`project settings: ${l.file.error}`);
    return l;
  };

  // What an adapter start gets from the layers. Throws on a missing secret. secrets: the resolved
  // values by name, never sent anywhere; hostd redacts them from agent output.
  function spawn(a: AgentKind, projectId: string, s: { env?: Record<string, string>; model?: string; effort?: string; fast?: boolean; options?: Record<string, string>; plan?: boolean }) {
    const l = strict(projectId);
    const ag = l.host.agents?.[a] ?? {}, eff = effective(l.host, l.gated, l.local);
    const used: Record<string, string> = {};
    return {
      env: secrets.resolve({ ...l.host.env, ...ag.env, ...l.gated?.env, ...l.local.env, ...s.env }, used),
      binary: ag.binary,
      model: s.model ?? ag.model,
      effort: s.effort ?? ag.effort,
      ...(s.fast && { fast: true }),
      ...(s.options && { options: s.options }),
      ...(s.plan && { plan: true }),
      instructions: [STYLE_TEXT[eff.style ?? "askrubberduck"], eff.prompt].filter(Boolean).join("\n\n") || undefined,
      trusted: l.mode !== "unsafe" && l.trust.state === "trusted",
      secrets: used,
    };
  }
  // The one redactor for what leaves hostd: every stored secret, plus extra (values resolved for a chat, which may
  // since have been rotated or deleted from the store).
  const redactAll = <T>(v: T, extra: Record<string, string> = {}): T => redact(v, secrets.values(), extra);
  // Text hostd stored redacted, redacted again on its way out (redact.ts).
  const redactStoredAll = <T>(v: T, extra: Record<string, string> = {}): T => redactStored(v, secrets.values(), extra);

  return {
    secretSet: secrets.set,
    secretDelete: secrets.delete,
    secretList: secrets.list,
    secretValue: (name: string): string | undefined => secrets.values()[name], // host-side callers' own (the factory watch's key); never sent
    redact: redactAll,
    redactStored: redactStoredAll,
    // What redactAll matches (redact.ts safeAt).
    secretLines: (extra: Record<string, string> = {}) => secretLines(secrets.values(), extra),

    get(p: Params<"settings.get">): SettingsView {
      if (p.project === undefined) return { host: host(), effective: effective(host()), source: null };
      const l = layers(p.project);
      return {
        host: l.host,
        local: l.local,
        effective: effective(l.host, l.gated, l.local),
        source: l.file.source,
        trust: l.trust,
        ...(l.file.text !== undefined && { fileText: l.file.text }),
        ...(l.file.error && { error: l.file.error }),
        ...(l.gated?.factory && { fileFactory: true as const }),
        ...(l.warning && { warning: l.warning }),
      };
    },
    setHost(p: Params<"settings.setHost">) {
      const v = checkHost(merge(host(), p.patch));
      db.setSettings("host", v);
      return v;
    },
    setLocal(p: Params<"settings.setLocal">) {
      const v = checkProject(merge(db.settings(`local:${project(p.project).id}`), p.patch), "local");
      db.setSettings(`local:${p.project}`, v);
      return v;
    },
    // hash: the one settings.get showed; a file changed since then is refused.
    trust(p: Params<"settings.trust">) {
      const l = layers(project(p.project).id);
      if (l.file.error) throw new Error("fix the project settings file before trusting it");
      if (!l.trust.hash) throw new Error("project has no settings file to trust");
      if (p.hash !== l.trust.hash) throw new Error("project settings file changed since it was shown; review it again");
      db.setSettings(`trust:${p.project}`, { hash: p.hash });
      view(project(p.project), l.file);
      return trustOf(p.project, l.file);
    },
    untrust(p: Params<"settings.untrust">) {
      db.deleteSettings(`trust:${project(p.project).id}`);
      const file = readProjectFile(project(p.project).path);
      view(project(p.project), file);
      return trustOf(p.project, file);
    },
    view: (p: ProjectRow) => view(p),
    // What spawn's trusted would say now: a running adapter started otherwise is restarted (sessions.ts).
    trusted(projectId: string) {
      try {
        const l = layers(projectId);
        return l.mode !== "unsafe" && l.trust.state === "trusted";
      } catch {
        return false;
      }
    },
    setTrust(p: Params<"project.setTrust">) {
      const row = project(p.project);
      if (p.mode !== "trusted" && p.mode !== "ask" && p.mode !== "unsafe") throw new Error(`mode must be "trusted", "ask" or "unsafe"`);
      if (p.mode === "ask") db.deleteSettings(`mode:${row.id}`);
      else db.setSettings(`mode:${row.id}`, { mode: p.mode });
      colors.delete(row.id); // notified below either way
      const v = view(row);
      broadcast("project", v);
      return v;
    },

    // Gated by trust: what workspace setup and (later) scripts may use.
    effective: (projectId: string) => {
      const l = strict(projectId);
      return effective(l.host, l.gated, l.local);
    },
    defaultPermission: (a: AgentKind, projectId: string) => (modeOf(projectId) === "unsafe" ? "ask" : host().agents?.[a]?.defaultPermission),
    spawn,
    // agent.models: what an agent of this project, else one from the host layers alone, starts with.
    // trusted: the project file is trusted (green); only then does a listing read the project's own config.
    listEnv(a: AgentKind, projectId?: string) {
      if (projectId !== undefined) return spawn(a, projectId, {});
      const h = host();
      const used: Record<string, string> = {};
      return { env: secrets.resolve({ ...h.env, ...h.agents?.[a]?.env }, used), binary: h.agents?.[a]?.binary, secrets: used, trusted: false };
    },
    // The agent's executable: its settings path, else hostd's PATH lookup (what host.status reports).
    exe: (a: AgentKind) => host().agents?.[a]?.binary ?? which(AGENT_EXE[a]) ?? undefined,
    syncTrackers(p: Params<"tracker.sync">) {
      if (p.trackers === null) db.deleteSettings("trackers");
      else (trackers(p.trackers, "trackers"), db.setSettings("trackers", p.trackers));
      return {};
    },
    // The trackers a client synced (tracker.sync), each only with its token stored: what tracker.call serves itself.
    // Never sent anywhere.
    trackers(): Trackers {
      const t: SyncedTrackers = db.settings("trackers"), v = secrets.values();
      const key = v[TRACKER_SECRETS.linear], token = v[TRACKER_SECRETS.jira];
      return { ...(t.linear && key && { linear: { apiKey: key } }), ...(t.jira && token && { jira: { ...t.jira, token } }), ...(t.repos && { repos: t.repos }) };
    },
    // The host env layer, secrets resolved: what host-side tools (gh) run with. secrets: for redacting their output.
    hostEnv() {
      const used: Record<string, string> = {};
      return { env: secrets.resolve({ ...host().env }, used), secrets: used };
    },
    // Project scripts: the commands come from the gated settings (effective), the env from the same
    // layers as an agent's minus agent/session ones. Secrets resolve here: they can only come from the
    // host and local layers (checkProject refuses them in the repo file), which the user wrote, and the
    // command is repo content the user approved (or trusted) and chose to run.
    // withSecrets false (setup/teardown, which run unasked): entries using a secret are left out.
    scriptEnv(projectId: string, withSecrets: boolean) {
      const l = strict(projectId);
      const all = { ...l.host.env, ...l.gated?.env, ...l.local.env };
      if (!withSecrets) return { env: Object.fromEntries(Object.entries(all).filter(([, v]) => !usesSecret(v))), secrets: {} };
      const used: Record<string, string> = {};
      return { env: secrets.resolve(all, used), secrets: used };
    },
  };
}
export type Settings = ReturnType<typeof createSettings>;

const MAX_COPY_FILES = 1000;
const MAX_COPY_BYTES = 100 << 20;

// Copies gitignored files matching globs from the project into a fresh worktree. Tracked files,
// symlinks, non-regular files, anything resolving outside either root, files already present and
// anything past the caps are skipped (counted in skipped), and so are own(real) files (duckdock's own, in a repo holding them).
export async function copyIgnored(src: string, dst: string, globs: string[], own = (_real: string) => false) {
  const root = realpathSync(src);
  const droot = realpathSync(dst);
  const found = new Set<string>();
  for (const g of globs) {
    if (isAbsolute(g) || g.split("/").includes("..")) continue;
    for await (const f of new Bun.Glob(g).scan({ cwd: root, dot: true, onlyFiles: true, followSymlinks: false })) {
      if (f !== ".git" && !f.startsWith(".git/")) found.add(f);
    }
  }
  const copied: string[] = [];
  let skipped = 0;
  if (!found.size) return { copied, skipped };
  // Without --no-index, tracked files never count as ignored.
  const out = (await runFile(["git", "check-ignore", "-z", "--stdin"], { cwd: root, stdin: [...found].join("\0") + "\0" })).stdout; // exit 1 = none ignored
  let bytes = 0;
  // One fd for check and copy: the path can't be swapped for a link or FIFO in between.
  const copyOne = (from: string, to: string) => {
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      const real = realpathSync(from);
      const rst = statSync(real); // a parent swapped for a link resolves elsewhere
      if (!st.isFile() || !inside(root, real) || own(real) || rst.dev !== st.dev || rst.ino !== st.ino) return false;
      if (copied.length >= MAX_COPY_FILES || bytes + st.size > MAX_COPY_BYTES) return false;
      let d = dirname(to);
      while (!existsSync(d)) d = dirname(d);
      if (!inside(droot, realpathSync(d))) return false; // a tracked symlinked dir in the worktree
      mkdirSync(dirname(to), { recursive: true });
      const out = openSync(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, st.mode & 0o777);
      try {
        writeFileSync(out, readFileSync(fd));
      } finally {
        closeSync(out);
      }
      bytes += st.size;
      return true;
    } finally {
      closeSync(fd);
    }
  };
  for (const rel of out.split("\0").filter(Boolean)) {
    let ok = false;
    try {
      ok = copyOne(join(root, rel), join(droot, rel));
    } catch {} // exists, vanished, unreadable
    if (ok) copied.push(rel);
    else skipped++;
  }
  return { copied, skipped };
}
