// The factory line (protocol.ts factory.*): a human enqueues a ticket's prompt; hostd runs it in its own worktree
// chat and judges the chat's claim of done by artifacts (commits ahead, a clean tree), never by what the agent says.
// Only this file moves an item; no agent tool reaches it.
import { FACTORY_DEFAULTS as DEFAULTS, type FactoryItem, type FactorySettings, type FactoryState, type Params, type Result, type Session, type SessionEvent } from "../protocol.ts";
import { type Db, titleOf } from "./db.ts";
import { gh } from "./gh.ts";
import { limits } from "./limits.ts";
import type { Sessions } from "./sessions.ts";
import type { Settings } from "./settings.ts";

// Every move an item can make; anything else is refused (a bug, not an input).
const MOVES: Record<FactoryState, FactoryState[]> = {
  queued: ["working", "waiting-human"],
  working: ["claimed", "waiting-human"],
  claimed: ["pr", "waiting-human"],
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

type Row = Record<string, any>;
const toItem = (r: Row): FactoryItem => ({
  project: r.project, key: r.key, state: r.state, prompt: r.prompt, attempts: r.attempts, turns: r.turns, costUsd: r.cost_usd,
  workspace: r.workspace, session: r.session, reason: r.reason, run: r.run, createdAt: r.created_at, updatedAt: r.updated_at,
});

// track: moves the ticket, through the trackers (trackers.ts move); null when nothing was sent.
export function createFactory(db: Db, sessions: Sessions, settings: Settings, track: (project: string, key: string, state: "started" | "done") => Promise<unknown>) {
  const raw = db.raw;
  raw.run(`CREATE TABLE IF NOT EXISTS factory_items (
    project TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, stall INTEGER NOT NULL DEFAULT 0, workspace TEXT, session TEXT,
    reason TEXT, run INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project, key))`);
  raw.run(`CREATE TABLE IF NOT EXISTS factory_log (
    project TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, from_state TEXT, to_state TEXT NOT NULL, reason TEXT, run INTEGER NOT NULL DEFAULT 1)`);
  for (const t of ["factory_items", "factory_log"]) {
    if (!(raw.query(`PRAGMA table_info(${t})`).all() as Row[]).some((c) => c.name === "run")) raw.run(`ALTER TABLE ${t} ADD COLUMN run INTEGER NOT NULL DEFAULT 1`);
  }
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
      move(r, "claimed", st.head?.sha ?? null); // the candidate: what held and revert are traced back to
      return pr(r);
    }
    const defect = !st.ahead ? "no commits on the branch" : `${st.dirty} uncommitted change(s)`;
    if (r.attempts >= c.retries || halted(r.project)) return park(r, `defect: ${defect}`);
    set(r, { attempts: r.attempts + 1, reason: `retry: ${defect}` });
    log(r, r.state, r.state, `retry: ${defect}`);
    await sessions.send({ session: s.id, text: `duckdock factory: not done yet: ${defect}. Commit your work on this branch, leave the tree clean, then stop.` });
  }

  async function pr(r: Row) {
    if (halted(r.project)) return; // claimed waits for the halt to end
    const w = db.workspace(r.workspace);
    if (!w?.branch) return park(r, "the workspace has no branch");
    await sessions.workspaceGit({ id: w.id, op: "push" });
    const h = settings.hostEnv();
    const out = await gh(w.dir, ["pr", "create", "--draft", "--fill", "--head", w.branch], h.env).catch((e) => Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets))));
    move(r, "pr", out.trim().split("\n").findLast(Boolean) ?? null);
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
    setTimeout(tick); // a wip place may be free
  }

  // Only the item whose chat it is: a stale row can hold the same id.
  const bySession = (id: string) =>
    (raw.query("SELECT * FROM factory_items WHERE session = ? AND state = 'working'").all(id) as Row[]).find((r) => chat(r)) ?? null;

  // After each turn: the limits, then the artifacts.
  function onEvent(e: SessionEvent) {
    if (e.type !== "turn_end" || down) return;
    const r = bySession(e.session);
    if (!r) return;
    const stall = e.diffstat?.length ? 0 : r.stall + 1;
    set(r, { turns: r.turns + 1, cost_usd: r.cost_usd + (e.costUsd ?? 0), stall });
    const c = config(r.project);
    const over = !c ? "no factory settings (is the project file still trusted?)"
      : r.turns >= c.maxTurns ? `${c.maxTurns} turns`
      : r.cost_usd > c.maxUsd ? `over $${c.maxUsd}`
      : stall >= c.stallTurns ? `${stall} turns without a file change`
      : null;
    if (over) return park(r, over);
    // After the turn's own end: hostd sets the chat idle right after this event.
    setTimeout(() => void serial(r, () => judgeNow(r)));
  }
  // A chat that fails or asks for approval needs the human.
  function onSession(s: Session) {
    if ((s.status !== "error" && s.status !== "needs-approval") || down) return;
    const r = bySession(s.id);
    if (r) park(r, `chat ${s.status}`);
  }

  // Queued items start while their project has room (wip); claimed ones left by a halt get their PR.
  function tick() {
    if (down) return;
    const items = raw.query("SELECT * FROM factory_items WHERE state IN ('queued', 'working', 'claimed', 'waiting-human') ORDER BY created_at").all() as Row[];
    for (const r of items) {
      if (r.state === "claimed") void serial(r, () => pr(r));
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

  // A restart left working chats idle (sessions marks them so): judged as they are.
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
      const items = (raw.query(`SELECT * FROM factory_items ${w[0]} ORDER BY created_at`).all(...w[1]) as Row[]).map(toItem);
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
  };
}
