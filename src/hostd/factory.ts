// The factory line (protocol.ts factory.*): a human enqueues a ticket's prompt; hostd runs it in its own worktree
// chat and judges the chat's claim of done by artifacts (commits ahead, a clean tree), never by what the agent says.
// Only this file moves an item; the one agent tool here is the inspector's factory_verdict, checked like any input.
import { FACTORY_DEFAULTS as DEFAULTS, type AgentKind, type FactoryCriterion, type FactoryItem, type FactoryVerdict, type FactorySettings, type FactoryState, type Params, type Result, type Session, type SessionEvent } from "../protocol.ts";
import { type Db, titleOf } from "./db.ts";
import { gh } from "./gh.ts";
import { limits } from "./limits.ts";
import { runFile } from "./proc.ts";
import { priceOf } from "./prices.ts";
import type { Sessions } from "./sessions.ts";
import type { Settings } from "./settings.ts";

// Every move an item can make; anything else is refused (a bug, not an input).
const MOVES: Record<FactoryState, FactoryState[]> = {
  queued: ["working", "waiting-human"],
  working: ["claimed", "waiting-human"],
  claimed: ["inspecting", "pr", "waiting-human"],
  inspecting: ["pr", "working", "waiting-human"],
  "waiting-human": ["queued", "dropped"],
  pr: ["merged", "closed", "dropped"],
  merged: [],
  closed: [],
  dropped: [],
};
// Off the line: the key is free for a new run.
const DONE = new Set<FactoryState>(["merged", "closed", "dropped"]);
export const canMove = (from: FactoryState, to: FactoryState) => MOVES[from].includes(to);

const KEY = /^[A-Za-z][A-Za-z0-9]+-\d+$/;
const INSTRUCTION = "\n\n---\nduckdock factory: do the task above in this worktree. Commit your work on this branch with a clear message, leave no uncommitted changes, then stop. Do not push and do not open a PR: duckdock does that once it sees your commits.";

const REMIND = "duckdock factory: no verdict yet. Answer with the factory_verdict tool now: every criterion id once, with evidence for each pass.";

// A turn's dollars: the agent's own figure, else its tokens priced (codex reports tokens only).
const costOf = (e: Extract<SessionEvent, { type: "turn_end" }>) =>
  e.costUsd ?? (e.usage ?? []).reduce((n, u) => n + (u.costUsd ?? priceOf(u.model, u.tokens) ?? 0), 0);

type Row = Record<string, any>;
const toItem = (r: Row, verdict?: FactoryVerdict): FactoryItem => ({
  project: r.project, key: r.key, state: r.state, prompt: r.prompt, attempts: r.attempts, turns: r.turns, costUsd: r.cost_usd,
  workspace: r.workspace, session: r.session, inspector: r.inspector ?? null, ...(verdict && { verdict }), reason: r.reason, run: r.run,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

// What the inspector judges: the prompt's bullets under an "Acceptance criteria" heading (else the task itself),
// and two that always hold. ids c1, c2, ... in that order.
export function criteriaOf(prompt: string): { id: string; text: string }[] {
  const lines = prompt.split("\n");
  const at = lines.findIndex((l) => /^\s*(#+\s*)?acceptance criteria\s*:?\s*$/i.test(l));
  const own: string[] = [];
  for (const l of at < 0 ? [] : lines.slice(at + 1)) {
    if (/^\s*#/.test(l)) break; // the next heading
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(l);
    if (m) own.push(m[1]!.trim());
  }
  return [...(own.length ? own : ["the task in the prompt is done"]),
    "tests and checks are not weakened (no stubs, skips, return true)", "changes stay within the task (Out of scope untouched)"]
    .map((text, i) => ({ id: `c${i + 1}`, text }));
}
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const tableOf = (v: FactoryVerdict) => [
  `duckdock factory inspection, round ${v.round} at ${v.sha ?? "?"}: ${v.pass ? "all criteria pass" : "failed"}`, "",
  "| | Criterion | Evidence |", "|---|---|---|",
  ...v.criteria.map((c) => `| ${c.pass ? "pass" : "FAIL"} | ${cell(c.text)} | ${cell(c.evidence)} |`),
  ...(v.notes.trim() ? ["", v.notes.trim()] : []),
].join("\n");

// track: moves the ticket, through the trackers (trackers.ts move); null when nothing was sent.
export function createFactory(db: Db, sessions: Sessions, settings: Settings, track: (project: string, key: string, state: "started" | "done") => Promise<unknown>) {
  const raw = db.raw;
  raw.run(`CREATE TABLE IF NOT EXISTS factory_items (
    project TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, stall INTEGER NOT NULL DEFAULT 0, workspace TEXT, session TEXT,
    reason TEXT, run INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project, key))`);
  raw.run(`CREATE TABLE IF NOT EXISTS factory_log (
    project TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL, reason TEXT, run INTEGER NOT NULL DEFAULT 1)`);
  // Append-only: each round's accepted verdict. sha: the HEAD it inspected.
  raw.run(`CREATE TABLE IF NOT EXISTS factory_verdicts (
    project TEXT NOT NULL, key TEXT NOT NULL, run INTEGER NOT NULL, round INTEGER NOT NULL, sha TEXT, pass INTEGER NOT NULL,
    criteria TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL)`);
  for (const t of ["factory_items", "factory_log"]) {
    if (!(raw.query(`PRAGMA table_info(${t})`).all() as Row[]).some((c) => c.name === "run")) raw.run(`ALTER TABLE ${t} ADD COLUMN run INTEGER NOT NULL DEFAULT 1`);
  }
  // sha: the candidate, claimed and then inspected; it is what gets pushed. The inspection's facts: its chat, the
  // round (one per claimed → inspecting), dirty and base at its start, the criteria, and this round's messages sent
  // to the inspector and turns of it counted (fewer turns than messages on an idle chat: a turn a restart cut short).
  // comment: the verdict table its PR is still owed (posted by step, never under a halt).
  const cols = (raw.query("PRAGMA table_info(factory_items)").all() as Row[]).map((c) => c.name);
  for (const [c, d] of [["sha", "TEXT"], ["inspector", "TEXT"], ["round", "INTEGER NOT NULL DEFAULT 0"], ["dirty", "INTEGER"], ["base", "TEXT"],
    ["criteria", "TEXT"], ["inspect_sent", "INTEGER NOT NULL DEFAULT 0"], ["inspect_turns", "INTEGER NOT NULL DEFAULT 0"], ["comment", "TEXT"]] as const) if (!cols.includes(c)) raw.run(`ALTER TABLE factory_items ADD COLUMN ${c} ${d}`);
  const log = (r: Row, from: string | null, to: string, reason: string | null) =>
    raw.query("INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, ?, ?, ?, ?)").run(r.project, r.key, Date.now(), from, to, reason, r.run);
  // A chat the line starts is marked in its own row (sessions.create's factory), for good: replaced or orphaned, it
  // stays a factory one. Never from factory_items.session: that id outlives its chat, and ids come back.

  const get = (project: string, key: string) => raw.query("SELECT * FROM factory_items WHERE project = ? AND key = ?").get(project, key) as Row | null;
  const must = (project: string, key: string) => {
    const r = get(project, key);
    if (!r) throw new Error(`no factory item ${key} in project ${project}`);
    return r;
  };
  const set = (r: Row, f: Record<string, unknown>) => {
    const ks = Object.keys(f);
    raw.query(`UPDATE factory_items SET ${ks.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE project = ? AND key = ?`)
      .run(...(Object.values(f) as any[]), Date.now(), r.project, r.key);
    Object.assign(r, f);
  };
  const move = (r: Row, to: FactoryState, reason: string | null, f: Record<string, unknown> = {}) => {
    r.state = must(r.project, r.key).state; // as stored: a turn_end may have parked it while r's holder awaited
    if (!canMove(r.state, to)) throw new Error(`factory item ${r.key} cannot go from ${r.state} to ${to}`);
    log(r, r.state, to, reason);
    set(r, { ...f, state: to, reason });
  };
  const halted = (project: string) => !!(db.settings(`factory:${project}`) as { halted?: boolean }).halted;
  // From the gated layers each time: a project file edited since trust (an agent raising its limits) drops them.
  const config = (project: string): (typeof DEFAULTS & FactorySettings) | null => {
    try {
      const f = settings.effective(project).factory;
      return f ? { ...DEFAULTS, ...f } : null;
    } catch {
      return null; // a broken trusted file
    }
  };
  // The item's ticket follows it, on the side: a tracker failure is a log note, the item goes on.
  // ponytail: not persisted; a hostd stopped mid-call loses that move. A pending-moves table if that bites.
  const ticket = (r: Row, state: "started" | "done") => {
    const c = config(r.project);
    if (!c || c.tracker === false) return; // factory settings gone: the line no longer acts on the tracker
    const at = { ...r };
    void track(r.project, r.key, state).catch((e) => void (!down && log(at, at.state, at.state, `tracker: ${(e as Error)?.message ?? e}`)));
  };
  // After an await, before the act that follows it: the item as step would judge it now. Moved or halted: no act (a
  // later step sees it); over a limit: parked. An act already under way is not called back (protocol.ts factory.halt).
  const still = (r: Row, state: FactoryState) => {
    const now = must(r.project, r.key);
    if (now.state !== state || halted(r.project)) return false;
    const over = overOf(now, config(r.project));
    return over ? (park(r, over), false) : true;
  };
  // The item's limits as counted so far; stall only for the builder's turns.
  const overOf = (r: Row, c: ReturnType<typeof config>, stall?: number) =>
    !c ? "no factory settings (is the project file still trusted?)" : r.turns >= c.maxTurns ? `${c.maxTurns} turns` : r.cost_usd > c.maxUsd ? `over $${c.maxUsd}`
      : stall !== undefined && stall >= c.stallTurns ? `${stall} turns without a file change` : null;
  const park = (r: Row, reason: string) => void (canMove(must(r.project, r.key).state, "waiting-human") && move(r, "waiting-human", reason));

  // One judgment or start per item at a time; a trigger meanwhile is dropped (the next turn_end judges again).
  const busy = new Set<string>();
  let down = false; // hostd stopping: the db closes under work in flight
  const serial = async (r: Row, f: () => Promise<unknown>) => {
    const k = `${r.project}\n${r.key}`;
    if (busy.has(k) || down) return;
    busy.add(k);
    try {
      await f();
    } catch (e) {
      if (down) return;
      const now = get(r.project, r.key);
      if (now && now.state !== "pr" && !DONE.has(now.state)) park(now, `factory: ${(e as Error)?.message ?? e}`);
    } finally {
      busy.delete(k);
    }
  };

  // Its worktree, then its chat; each saved as made, so a restart between them makes neither twice.
  const start = (r: Row) => serial(r, async () => {
    const c = config(r.project);
    if (!c || halted(r.project)) return;
    if (r.state === "queued") {
      // Started once a run: back from waiting-human, its ticket already is (and Jira may have no transition to it).
      const again = raw.query("SELECT 1 FROM factory_log WHERE project = ? AND key = ? AND run = ? AND to_state = 'working'").get(r.project, r.key, r.run);
      move(r, "working", null);
      if (!again) ticket(r, "started");
    }
    const was = chat(r);
    if (r.session && (!was || was.status === "error")) set(r, { session: null }); // failed or gone: a new chat, in the same worktree
    if (!r.workspace) {
      const label = titleOf(r.prompt).replace(new RegExp(`^${r.key}:\\s*`), ""); // the prompt's first line: KEY: title (tickets.ts draftOf)
      const w = await sessions.workspaceCreate({ project: r.project, mode: "worktree", name: r.key.toLowerCase() + (r.run > 1 ? `-${r.run}` : ""), ...(label && { label }) }); // a run's own branch: an earlier run's may live on
      set(r, { workspace: w.id });
    }
    if (!r.session) {
      const s = await sessions.create({ workspace: r.workspace, agent: c.agent ?? "claude", permission: "bypass", plan: false, ...(c.model && { model: c.model }) }, undefined, { factory: true });
      set(r, { session: s.id });
      await sessions.send({ session: s.id, text: r.prompt + INSTRUCTION });
      return;
    }
    await judgeNow(r); // back from waiting-human, or a restart: its chat is idle with whatever it left
  });

  // The item's chat, only while it is the one the line started: a removed chat's id can come back as another chat.
  const chat = (r: Row) => {
    const s = r.session ? db.get(r.session) : null;
    return s && s.workspace.id === r.workspace && db.sessionOpts(s.id).factory ? s : null;
  };

  async function judgeNow(r: Row) {
    const s = chat(r);
    if (!s) return gone(r);
    if (s.status !== "idle") return; // a queued message runs: its turn_end judges
    const st = await sessions.workspaceStatus({ id: r.workspace });
    if (!chat(r) || must(r.project, r.key).state !== "working") return; // removed or parked meanwhile
    const c = config(r.project);
    if (!c) return park(r, "no factory settings (is the project file still trusted?)");
    if (st.ahead && st.dirty === 0) {
      move(r, "claimed", st.head?.sha ?? null, { sha: st.head?.sha ?? null }); // the candidate: what held and revert are traced back to
      return step(r);
    }
    const defect = !st.ahead ? "no commits on the branch" : `${st.dirty} uncommitted change(s)`;
    if (r.attempts >= c.retries || halted(r.project)) return park(r, `defect: ${defect}`);
    set(r, { attempts: r.attempts + 1, reason: `retry: ${defect}` });
    log(r, r.state, r.state, `retry: ${defect}`);
    await sessions.send({ session: s.id, text: `duckdock factory: not done yet: ${defect}. Commit your work on this branch, leave the tree clean, then stop.` });
  }

  // Past its claim the line acts here alone (tick, each turn_end and a halt's end call it). Each call reads the item as
  // stored now, its limits, the halt and its inspector chat, and acts on that; every act after an await is preceded
  // by still(). What changed meanwhile is the next call's to see.
  async function step(at: Row) {
    const r = get(at.project, at.key);
    if (r?.state === "pr" && r.comment && !halted(r.project)) return comment(r);
    if (!r || (r.state !== "claimed" && r.state !== "inspecting")) return;
    const c = config(r.project);
    const over = overOf(r, c);
    if (over) return park(r, over);
    if (halted(r.project)) return; // claimed and inspecting wait for the halt to end
    if (r.state === "claimed") {
      if (c!.inspector === false) return pr(r);
      const st = await sessions.workspaceStatus({ id: r.workspace });
      if (!still(r, "claimed")) return;
      // Only a clean tree is inspected: HEAD then names its content, which a count of dirty paths never would.
      if (st.dirty) return park(r, `${st.dirty} uncommitted change(s) after the claim`);
      move(r, "inspecting", null, { round: r.round + 1, sha: st.head?.sha ?? null, dirty: st.dirty ?? 0, base: st.baseSha ?? st.baseBranch,
        criteria: JSON.stringify(criteriaOf(r.prompt)), inspect_sent: 0, inspect_turns: 0 });
      return again(r);
    }
    const s = inspectorOf(r);
    if (!s || s.status === "error") { // its first round, or the one before failed: a new chat, the other agent family by default
      const builder: AgentKind = chat(r)?.agent ?? c!.agent ?? "claude";
      const i = c!.inspector || {};
      const n = await sessions.create({ workspace: r.workspace, agent: i.agent ?? (builder === "claude" ? "codex" : "claude"), permission: "bypass", plan: false, ...(i.model && { model: i.model }) },
        undefined, { factory: true, inspector: true });
      set(r, { inspector: n.id });
      return again(r);
    }
    if (s.status !== "idle") return; // a turn runs: its turn_end calls again
    const v = verdictOf(r, r.round);
    if (r.inspect_turns < r.inspect_sent) { // a turn a restart cut short: no turn_end, its cost unknown
      if (v) return park(r, "hostd restarted before the inspector's verdict turn ended");
      set(r, { inspect_turns: r.inspect_sent }); // it counts as one
    }
    if (v) return settle(r, v);
    if (r.inspect_sent && r.inspect_turns >= 2) return park(r, "the inspector gave no verdict");
    const text = r.inspect_sent ? REMIND : briefOf(r);
    set(r, { inspect_sent: r.inspect_sent + 1 }); // first: a verdict is taken only while a sent turn is unfinished
    await sessions.send({ session: s.id, text });
  }
  const again = (r: Row) => void setTimeout(() => void serial(r, () => step(r))); // once this call has let go of the item

  const briefOf = (r: Row) => {
    const range = `${r.base ?? "the base branch"}...${r.sha ?? "HEAD"}`;
    return `duckdock factory: inspect the work on ${r.key} in this worktree, made by another agent from this task:\n\n---\n${r.prompt}\n---\n\n`
      + `The work: the branch's commits, \`git diff ${range}\` (\`git log ${range.replace("...", "..")}\`).\n\n`
      + `Criteria:\n${(JSON.parse(r.criteria) as { id: string; text: string }[]).map((x) => `- ${x.id}: ${x.text}`).join("\n")}\n\n`
      + "Read only: change no file, and do not commit, stash, reset or check out. Run the tests and checks. Then answer with the factory_verdict tool: every criterion id exactly once, pass true or false, with evidence (what you ran or read) for each pass.";
  };
  const inspectorOf = (r: Row) => {
    const s = r.inspector ? db.get(r.inspector) : null;
    return s && s.workspace.id === r.workspace && db.sessionOpts(s.id).inspector ? s : null;
  };
  const verdictOf = (r: Row, round?: number): FactoryVerdict | undefined => {
    const v = raw.query(`SELECT * FROM factory_verdicts WHERE project = ? AND key = ? AND run = ? ${round === undefined ? "" : "AND round = ?"} ORDER BY rowid DESC LIMIT 1`)
      .get(...([r.project, r.key, r.run, ...(round === undefined ? [] : [round])] as any[])) as Row | null;
    return v ? { run: v.run, round: v.round, sha: v.sha, pass: !!v.pass, criteria: JSON.parse(v.criteria), notes: v.notes, ts: v.ts } : undefined;
  };

  // The round's verdict, its turn over and counted: void if the worktree moved since the inspection began; a pass
  // gets the PR, a fail goes back to the builder with what failed.
  async function settle(r: Row, v: FactoryVerdict) {
    const st = await sessions.workspaceStatus({ id: r.workspace });
    if (!still(r, "inspecting")) return;
    if ((st.head?.sha ?? null) !== v.sha || st.dirty) return park(r, "worktree changed during inspection");
    if (v.pass) return pr(r, v);
    const failed = v.criteria.filter((x) => !x.pass);
    const what = `inspection failed: ${failed.map((x) => x.id).join(", ")}`;
    if (r.attempts >= config(r.project)!.retries) return park(r, what);
    const s = chat(r);
    if (!s) return gone(r);
    move(r, "working", what, { attempts: r.attempts + 1, stall: 0 });
    await sessions.send({ session: s.id, text: `duckdock factory: an inspection of your work found these criteria not met:\n\n${failed.map((x) => `- ${x.id}: ${x.text}\n  ${x.evidence || "(no evidence given)"}`).join("\n")}${v.notes.trim() ? `\n\nThe inspector's notes: ${v.notes.trim()}` : ""}\n\nFix them on this branch, commit, leave the tree clean, then stop.` });
  }

  // The candidate SHA itself is pushed, never HEAD: a commit made since it was judged stays out of the PR. A halt or
  // park during the push stops it short of the PR; step tries again once the item is back.
  async function pr(r: Row, v?: FactoryVerdict) {
    const from: FactoryState = r.state;
    const w = db.workspace(r.workspace);
    if (!w?.branch) return park(r, "the workspace has no branch");
    if (!r.sha) return park(r, "no candidate SHA");
    const h = settings.hostEnv();
    const push = await runFile(["git", "push", "origin", `${r.sha}:refs/heads/${w.branch}`], { cwd: w.dir, env: { ...h.env, GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 60_000 });
    if (push.code !== 0) throw new Error(`git push: ${settings.redact(push.stderr.trim() || `exit ${push.code}`, h.secrets)}`);
    if (!still(r, from)) return;
    const out = await gh(w.dir, ["pr", "create", "--draft", "--fill", "--head", w.branch], h.env).catch((e) => Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets))));
    move(r, "pr", out.trim().split("\n").findLast(Boolean) ?? null, { comment: v ? tableOf(v) : null });
    if (v) again(r); // a new act: the halt is looked at again first
  }
  // A gh failure is a log note; the PR stands without its table.
  async function comment(r: Row) {
    const h = settings.hostEnv(), body: string = r.comment;
    set(r, { comment: null }); // once: a failure is not retried
    await gh(db.workspace(r.workspace)!.dir, ["pr", "comment", r.reason, "--body", body], h.env)
      .catch((e) => log(r, "pr", "pr", `pr comment: ${settings.redact(String(e?.message ?? e), h.secrets)}`));
  }

  // The ref goes with its chat: kept, start would judge a chat that is no more, and its id may come back as another.
  const gone = (r: Row) => {
    set(r, { session: null });
    park(r, "its chat was removed");
  };
  // Only a working item needs the human; any other lets go of the ref (start makes a new chat).
  function onRemoved(id: string) {
    if (down) return;
    for (const r of raw.query("SELECT * FROM factory_items WHERE session = ?").all(id) as Row[]) {
      if (r.state === "working") gone(r);
      else set(r, { session: null });
    }
    for (const r of raw.query("SELECT * FROM factory_items WHERE inspector = ?").all(id) as Row[]) {
      set(r, { inspector: null });
      if (r.state === "inspecting") park(r, "its inspector chat was removed");
    }
    setTimeout(tick); // a wip place may be free
  }

  // Only the item whose chat it is: a stale row can hold the same id.
  const bySession = (id: string) =>
    (raw.query("SELECT * FROM factory_items WHERE session = ? AND state = 'working'").all(id) as Row[]).find((r) => chat(r)) ?? null;

  // all: whatever its state (its turns count on the item even after it moved on).
  const byInspector = (id: string, all = false) =>
    (raw.query(`SELECT * FROM factory_items WHERE inspector = ? ${all ? "" : "AND state = 'inspecting'"}`).all(id) as Row[]).find((r) => inspectorOf(r)) ?? null;

  // The inspector's turn, counted on the item (not for stalls); then step acts on what it left.
  function onInspectorTurn(r: Row, e: Extract<SessionEvent, { type: "turn_end" }>) {
    set(r, { turns: r.turns + 1, cost_usd: r.cost_usd + costOf(e), ...(r.state === "inspecting" && { inspect_turns: r.inspect_turns + 1 }) });
    const over = overOf(r, config(r.project));
    if (over) return park(r, over);
    again(r); // after the turn's own end: hostd sets the chat idle right after this event
  }

  // After each turn: the limits, then the artifacts.
  function onEvent(e: SessionEvent) {
    if (e.type !== "turn_end" || down) return;
    const q = byInspector(e.session, true);
    if (q) return onInspectorTurn(q, e);
    const r = bySession(e.session);
    if (!r) return;
    const stall = e.diffstat?.length ? 0 : r.stall + 1;
    set(r, { turns: r.turns + 1, cost_usd: r.cost_usd + costOf(e), stall });
    const over = overOf(r, config(r.project), stall);
    if (over) return park(r, over);
    // After the turn's own end: hostd sets the chat idle right after this event.
    setTimeout(() => void serial(r, () => judgeNow(r)));
  }
  // A chat that fails or asks for approval needs the human.
  function onSession(s: Session) {
    if ((s.status !== "error" && s.status !== "needs-approval") || down) return;
    const r = bySession(s.id);
    if (r) park(r, `chat ${s.status}`);
    const q = byInspector(s.id);
    if (q) park(q, `inspector chat ${s.status}`);
  }

  // Queued items start while their project has room (wip); claimed and inspecting ones step (after a halt, a restart).
  function tick() {
    if (down) return;
    const items = raw.query("SELECT * FROM factory_items WHERE state IN ('queued', 'working', 'claimed', 'inspecting', 'waiting-human') ORDER BY created_at").all() as Row[];
    for (const r of raw.query("SELECT * FROM factory_items WHERE state = 'pr' AND comment IS NOT NULL").all() as Row[]) void serial(r, () => step(r));
    for (const r of items) {
      if (r.state === "claimed" || r.state === "inspecting") void serial(r, () => step(r));
      else if (r.state === "working" && !r.session) void start(r); // a restart between worktree and chat
      else if (r.state === "queued") {
        const c = config(r.project);
        // Finished before started: one waiting for the human holds its place too, while it has a chat.
        const running = items.filter((x) => x.project === r.project && x.state !== "queued" && (x.state !== "waiting-human" || x.session)).length;
        if (c && running < c.wip) void start(r); // it is working before start's first await: counted for the next one
      }
    }
  }
  // An item in pr follows its PR, as GitHub has it: merged (with the landed SHA) or closed unmerged. reason: its URL.
  // gh failing (missing, logged out, offline) leaves it in pr till a later poll.
  function prPoll() {
    if (down) return;
    for (const r of raw.query("SELECT * FROM factory_items WHERE state = 'pr'").all() as Row[]) {
      const dir = db.project(r.project)?.path;
      if (!dir || !r.reason) continue;
      void serial(r, async () => {
        const h = settings.hostEnv();
        const v = JSON.parse(await gh(dir, ["pr", "view", r.reason, "--json", "state,mergeCommit"], h.env).catch(() => "{}"));
        if (v.state === "MERGED") (move(r, "merged", typeof v.mergeCommit?.oid === "string" ? v.mergeCommit.oid : null), ticket(r, "done"));
        else if (v.state === "CLOSED") move(r, "closed", r.reason);
      });
    }
  }
  const prTimer = setInterval(prPoll, limits.prPollMs);
  prTimer.unref();
  setTimeout(prPoll); // a restart: no wait of a whole interval

  // A restart left working chats idle (sessions marks them so): judged as they are. Inspections: tick's step.
  for (const r of raw.query("SELECT * FROM factory_items WHERE state = 'working' AND session IS NOT NULL").all() as Row[]) void serial(r, () => judgeNow(r));
  const timer = setInterval(tick, 2000);
  timer.unref();
  setTimeout(tick);

  return {
    holds: (session: string) => db.sessionOpts(session).factory === true, // a chat the line started
    onEvent,
    onSession,
    onRemoved,
    stop() {
      down = true;
      clearInterval(timer);
      clearInterval(prTimer);
    },
    enqueue(p: Params<"factory.enqueue">): FactoryItem {
      const proj = db.project(p.project);
      if (!proj) throw new Error(`no project ${p.project}`);
      if (!proj.git) throw new Error(`project ${proj.name} is not a git repo`);
      if (typeof p.key !== "string" || !KEY.test(p.key)) throw new Error("key must be a ticket key, like ENG-123");
      if (typeof p.prompt !== "string" || !p.prompt.trim()) throw new Error("prompt must be a non-empty string");
      if (!config(proj.id)) throw new Error(`project ${proj.name} has no factory settings ([factory] in its settings)`);
      const key = p.key.toUpperCase();
      const old = get(proj.id, key);
      if (old && !DONE.has(old.state)) throw new Error(`${key} is already on the line (${old.state})`);
      // Lines only tell items apart by key: one task put on twice under two keys would run twice.
      const norm = (s: string) => s.trim().replace(/\s+/g, " ");
      const same = (raw.query("SELECT key, state, prompt FROM factory_items WHERE project = ? AND state NOT IN ('merged', 'closed', 'dropped')").all(proj.id) as Row[]).find((r) => norm(r.prompt) === norm(p.prompt));
      if (same) throw new Error(`the same task is ${same.key} (${same.state})`);
      const now = Date.now();
      const run = (old?.run ?? 0) + 1; // the earlier runs' log rows stay, under their run
      raw.query("INSERT OR REPLACE INTO factory_items (project, key, state, prompt, run, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?, ?)").run(proj.id, key, p.prompt, run, now, now);
      log({ project: proj.id, key, run }, null, "queued", null);
      setTimeout(tick);
      return toItem(must(proj.id, key));
    },
    list(p: Params<"factory.list">): Result<"factory.list"> {
      const w = p.project === undefined ? ["", []] as const : ["WHERE project = ?", [p.project]] as const;
      const items = (raw.query(`SELECT * FROM factory_items ${w[0]} ORDER BY created_at`).all(...w[1]) as Row[]).map((r) => toItem(r, verdictOf(r)));
      const log = (raw.query(`SELECT * FROM (SELECT rowid, * FROM factory_log ${w[0]} ORDER BY rowid DESC LIMIT 500) ORDER BY rowid`).all(...w[1]) as Row[])
        .map((r) => ({ project: r.project, key: r.key, ts: r.ts, from: r.from_state, to: r.to_state, reason: r.reason, run: r.run }));
      const ps = db.projects();
      return { items, log, halted: ps.filter((x) => halted(x.id)).map((x) => x.id), configured: Object.fromEntries(ps.map((x) => [x.id, config(x.id)]).filter(([, c]) => c)) };
    },
    halt(p: Params<"factory.halt">) {
      if (!db.project(p.project)) throw new Error(`no project ${p.project}`);
      db.setSettings(`factory:${p.project}`, { halted: !!p.on });
      if (!p.on) setTimeout(tick);
      return {};
    },
    resolve(p: Params<"factory.resolve">): FactoryItem {
      const r = must(p.project, typeof p.key === "string" ? p.key.toUpperCase() : "");
      if (p.to !== "queued" && p.to !== "dropped") throw new Error(`to must be "queued" or "dropped"`);
      // pr: only dropped (its PR taken over outside the line); merged and closed come from GitHub alone.
      if (r.state !== "waiting-human" && !(r.state === "pr" && p.to === "dropped")) throw new Error(`${r.key} is ${r.state}; only a waiting-human item is resolved, or a pr one dropped`);
      move(r, p.to, "by the user", p.to === "queued" ? { attempts: 0, turns: 0, cost_usd: 0, stall: 0, ...(!chat(r) && { session: null }) } : {});
      if (p.to === "queued") setTimeout(tick);
      return toItem(r);
    },
    // The inspector's answer: only its own item's, while inspecting, once a round. Checked whole before it is
    // stored; an error goes back to the tool, which may call again.
    async verdict(p: Params<"factory.verdict">) {
      const id = sessions.caller(p.token);
      const r = byInspector(id);
      if (!r) throw new Error("factory_verdict: this chat inspects no item now");
      if (verdictOf(r, r.round)) throw new Error("factory_verdict: this round already has its verdict");
      // Only within a turn this round sent it: a call held from an earlier round, or after its turn, judges nothing.
      if (r.inspect_turns >= r.inspect_sent) throw new Error("factory_verdict: no inspection turn of this round is under way");
      const want: { id: string; text: string }[] = JSON.parse(r.criteria ?? "[]");
      if (!Array.isArray(p.criteria)) throw new Error("factory_verdict: criteria must be a list");
      const seen = new Map<string, FactoryCriterion>();
      for (const x of p.criteria as unknown[]) {
        const o = x as Record<string, unknown>;
        if (!o || typeof o !== "object" || typeof o.id !== "string" || typeof o.pass !== "boolean") throw new Error("factory_verdict: each criterion is { id, pass, evidence }");
        const w = want.find((y) => y.id === o.id);
        if (!w) throw new Error(`factory_verdict: no criterion ${o.id}`);
        if (seen.has(o.id)) throw new Error(`factory_verdict: criterion ${o.id} given twice`);
        const evidence = typeof o.evidence === "string" ? o.evidence.trim() : "";
        if (o.pass && !evidence) throw new Error(`factory_verdict: criterion ${o.id} passes without evidence`);
        seen.set(o.id, { id: o.id, text: w.text, pass: o.pass, evidence });
      }
      const missing = want.filter((y) => !seen.has(y.id)).map((y) => y.id);
      if (missing.length) throw new Error(`factory_verdict: missing criteria ${missing.join(", ")}`);
      if (p.notes !== undefined && typeof p.notes !== "string") throw new Error("factory_verdict: notes must be a string");
      const criteria = want.map((y) => seen.get(y.id)!);
      raw.query("INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, notes, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(r.project, r.key, r.run, r.round, r.sha, criteria.every((x) => x.pass) ? 1 : 0, JSON.stringify(criteria), p.notes ?? "", Date.now());
      return {}; // acted on once its turn ends and is counted (step)
    },
  };
}
