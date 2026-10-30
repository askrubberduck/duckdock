// History from the agents' own transcripts: duckdock's chats' turns it did not record live (from before usage was, or
// run in the agent's own TUI: backfill), and every claude/codex session run outside duckdock (transcript). Live rows
// key on duckdock's turn numbers and these on the transcript's, so the PK cannot dedupe across sources: a transcript
// turn inside a live row's span (its start to its end, 5 s either side) is that row's, and a chat gives none from
// before its last move here.
import type { Database } from "bun:sqlite";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { claudeAcc } from "../adapters/turn-usage.ts";
import type { Account, AgentKind, TokenCounts, TurnUsage } from "../protocol.ts";
import type { openDb } from "./db.ts";
import { recordUsage, type UsageInsert } from "./usage.ts";

export interface ParsedTurn { turn: number; ts: number; branch?: string; usage: TurnUsage[] }
export interface Parsed { agentSession: string; cwd: string; account?: string; turns: ParsedTurn[] }

const json = (l: string): any => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
};
const time = (s: unknown) => (typeof s === "string" && Date.parse(s)) || 0;
// A prompt the user typed: text, not only tool results.
const prompt = (c: unknown) => typeof c === "string" || (Array.isArray(c) && c.some((b) => b?.type === "text"));

export function parseClaude(lines: string[], subagents: string[][] = []): Parsed | null {
  let session: string | undefined, cwd: string | undefined;
  const turns: { ts: number; branch?: string; acc: ReturnType<typeof claudeAcc> }[] = [];
  for (const j of lines.map(json)) {
    if (!j) continue;
    session ??= j.sessionId;
    cwd ??= j.cwd;
    if (j.type === "user" && !j.isMeta && !j.isSidechain && !j.isCompactSummary && prompt(j.message?.content)) turns.push({ ts: time(j.timestamp), branch: j.gitBranch || undefined, acc: claudeAcc() });
    else if (j.type === "assistant") turns.at(-1)?.acc.add(j);
  }
  // A subagent's messages: to the turn running when they were written.
  for (const j of subagents.flat().map(json)) if (j?.type === "assistant") turns.findLast((t) => t.ts <= time(j.timestamp))?.acc.add(j);
  if (typeof session !== "string") return null;
  return { agentSession: session, cwd: cwd ?? "", turns: turns.map((t, i) => ({ turn: i + 1, ts: t.ts, ...(t.branch && { branch: t.branch }), usage: t.acc.take() })) };
}

const NONE: TokenCounts = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
const counts = (u: any): TokenCounts => {
  const cached = u.cached_input_tokens ?? 0;
  return { in: (u.input_tokens ?? 0) - cached, out: u.output_tokens ?? 0, cacheRead: cached, cacheWrite: u.cache_write_input_tokens ?? 0 };
};
const KEYS = ["in", "out", "cacheRead", "cacheWrite"] as const;

export function parseCodex(lines: string[]): Parsed | null {
  let meta: any, model: string | undefined, total: TokenCounts = NONE;
  const turns: (ParsedTurn & { by: Map<string, TokenCounts> })[] = [];
  for (const j of lines.map(json)) {
    const p = j?.payload;
    if (!p) continue;
    if (j.type === "session_meta") meta ??= p;
    else if (j.type === "turn_context" && typeof p.model === "string") model = p.model;
    else if (j.type !== "event_msg") continue;
    else if (p.type === "task_started") turns.push({ turn: turns.length + 1, ts: time(j.timestamp), ...(meta?.git?.branch && { branch: meta.git.branch }), usage: [], by: new Map() });
    else if (p.type === "thread_settings_applied" && typeof p.thread_settings?.model === "string") model = p.thread_settings.model;
    else if (p.type === "token_count" && (p.info?.total_token_usage || p.info?.last_token_usage)) {
      // A snapshot may repeat: what the cumulative total grew by is the use (a smaller total: a reset, all of it new).
      let d: TokenCounts;
      if (p.info.total_token_usage) {
        const now = counts(p.info.total_token_usage);
        d = KEYS.some((k) => now[k] < total[k]) ? now : { in: now.in - total.in, out: now.out - total.out, cacheRead: now.cacheRead - total.cacheRead, cacheWrite: now.cacheWrite - total.cacheWrite };
        total = now;
      } else d = counts(p.info.last_token_usage);
      const t = turns.at(-1)?.by;
      if (!t || !model || KEYS.every((k) => !d[k])) continue;
      const s = t.get(model) ?? NONE;
      t.set(model, { in: s.in + d.in, out: s.out + d.out, cacheRead: s.cacheRead + d.cacheRead, cacheWrite: s.cacheWrite + d.cacheWrite });
    }
  }
  if (typeof meta?.id !== "string") return null;
  return {
    agentSession: meta.id, cwd: meta.cwd ?? "", ...(typeof meta.creator_account_id === "string" && { account: meta.creator_account_id }),
    turns: turns.map(({ by, ...t }) => ({ ...t, usage: [...by].map(([model, tokens]) => ({ model, tokens })) })),
  };
}

// Complete lines from offset on (a half-written last one waits), or null when the file's mtime is the cursor's.
export function readNew(path: string, cursor: { mtime: number; offset: number } | null): { lines: string[]; offset: number; mtime: number } | null {
  const fd = openSync(path, "r");
  try {
    const st = fstatSync(fd);
    if (cursor && st.mtimeMs === cursor.mtime) return null;
    const from = cursor && st.size >= cursor.offset ? cursor.offset : 0; // shorter: rewritten, read again
    const buf = Buffer.alloc(st.size - from);
    readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(10) + 1;
    const text = buf.subarray(0, end).toString();
    return { lines: text.split("\n").filter(Boolean), offset: from + end, mtime: st.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

const lines = (p: string) => {
  const t = readFileSync(p, "utf8");
  return t.slice(0, t.lastIndexOf("\n") + 1).split("\n").filter(Boolean);
};
const under = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith("/") ? dir : dir + "/");

type Row = Record<string, any>;
export function createScanner(o: {
  db: Database; dbApi: ReturnType<typeof openDb>; home: string;
  roots: () => { claude: string[]; codex: string[] };
  account: (agent: AgentKind, configDir?: string) => Promise<Account>;
  running?: (sessionId: string) => number | undefined; // a chat's running turn's start (sessions.turnStarted)
}) {
  const { db, dbApi } = o;
  // The opencode/antigravity event backfill, until it once ran to its end (a crash midway runs it again; it is
  // idempotent). The older "usage-backfill" cutoff setting is no longer read.
  let eventsDone = !!dbApi.settings("usage-backfill-events").done;
  let current: Promise<void> | null = null;
  let stopped = false;

  const covered = db.query(`SELECT 1 FROM usage WHERE agent = ?1 AND agent_session = ?2 AND source = 'live'
    AND ?3 BETWEEN started - 5000 AND ts + 5000 LIMIT 1`);
  const own = db.query(`SELECT s.id, s.title, s.status, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath,
      (SELECT max(ts) FROM events e WHERE e.session_id = s.id AND e.type = 'moved') AS moved
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id LEFT JOIN projects p ON p.id = w.project_id
    WHERE s.agent = ? AND s.agent_session_id = ?`);
  const getCursor = db.query("SELECT mtime, offset FROM usage_cursor WHERE path = ?");
  const setCursor = db.query("INSERT INTO usage_cursor VALUES (?, ?, ?) ON CONFLICT (path) DO UPDATE SET mtime = excluded.mtime, offset = excluded.offset");

  const ctx = (r: Row): Pick<UsageInsert, "sessionId" | "project" | "workspaceName" | "title" | "cwd"> => ({
    sessionId: r.id, project: r.pid ? { id: r.pid, name: r.pname, path: r.ppath } : { id: null, name: basename(r.repo_path), path: r.repo_path },
    workspaceName: r.ws, title: r.title, cwd: r.dir,
  });

  // A folder outside duckdock's chats: the workspace or project it is in, a claude scratchpad of a project's session,
  // a dir in hostd's wt or beside a project named after it (<project dir>-<suffix>), else a project of its own name.
  function projectOf(cwd: string): UsageInsert["project"] {
    const longest = <T,>(xs: T[], k: (x: T) => string) => xs.sort((a, b) => k(b).length - k(a).length)[0];
    const ws = longest((db.query("SELECT w.dir, p.id, p.name, p.path FROM workspaces w JOIN projects p ON p.id = w.project_id").all() as Row[]).filter((w) => under(cwd, w.dir)), (w) => w.dir);
    if (ws) return { id: ws.id, name: ws.name, path: ws.path };
    const ps = dbApi.projects();
    const p = longest(ps.filter((p) => under(cwd, p.path)), (p) => p.path);
    if (p) return { id: p.id, name: p.name, path: p.path };
    // /tmp/claude-<uid>/<the session's cwd, as claude names its project dirs>/<session>/scratchpad/...
    const scratch = /^(?:\/private)?\/tmp\/claude-\d+\/([^/]+)\//.exec(cwd)?.[1];
    const enc = (p: { path: string }) => p.path.replace(/[^a-zA-Z0-9]/g, "-");
    const s = scratch && longest(ps.filter((p) => scratch === enc(p) || scratch.startsWith(enc(p) + "-")), enc);
    if (s) return { id: s.id, name: s.name, path: s.path };
    const top = (dir: string) => (under(cwd, dir) && cwd !== dir ? cwd.slice(dir.length + 1).split("/")[0] : undefined);
    const wt = join(o.home, "wt");
    const dirName = (p: { path: string }) => basename(p.path).replace(/^\.+/, ""); // as sessions.ts names worktree dirs
    const q = longest(ps.filter((p) => [top(wt), top(dirname(p.path))].some((n) => n?.startsWith(dirName(p) + "-"))), dirName);
    if (q) return { id: q.id, name: q.name, path: q.path };
    return { id: null, name: basename(cwd), path: cwd };
  }
  const unowned = db.query("SELECT DISTINCT cwd FROM usage WHERE project_id IS NULL AND source = 'transcript' AND cwd IS NOT NULL");
  const adoptRows = db.query("UPDATE usage SET project_id = ?, project_name = ?, project_path = ? WHERE project_id IS NULL AND source = 'transcript' AND cwd = ?");
  // Rows taken under no project, again: a project added, or a rule above, since may own their folder.
  function adopt() {
    for (const { cwd } of unowned.all() as Row[]) {
      const p = projectOf(cwd);
      if (p.id) adoptRows.run(p.id, p.name, p.path, cwd);
    }
  }

  // false: a turn was left to a running chat turn's live row to come, so the file is read again next scan.
  async function store(agent: AgentKind, p: Parsed, account: () => Promise<Account>): Promise<boolean> {
    const s = own.get(agent, p.agentSession) as Row | null;
    // A chat's turn running now has no live row yet: from its start on, the transcript is that turn's. Only this hostd's
    // own turn: one a crash cut short gets none, and its turns are taken once nothing runs.
    const started = s && ["working", "needs-approval"].includes(s.status) ? o.running?.(s.id) : undefined;
    const open = started ? started - 5000 : Infinity;
    let all = true;
    let acc = await account(), assumed = true;
    if (agent === "codex" && p.account) {
      if (acc.id !== p.account) acc = { id: p.account, agent, kind: "subscription" };
      assumed = false;
    }
    const base = s ? { ...ctx(s), source: "backfill" as const } : { sessionId: null, project: projectOf(p.cwd), cwd: p.cwd, source: "transcript" as const };
    for (const t of p.turns) {
      if (t.ts >= open) all = false;
      if ((s && t.ts < (s.moved ?? 0)) || t.ts >= open || covered.get(agent, p.agentSession, t.ts)) continue;
      // Negative: live rows number turns from 1 on, and transcript and duckdock counts may drift; they never collide.
      recordUsage(db, { ...base, agent, agentSession: p.agentSession, turn: -t.turn, ts: t.ts, branch: t.branch ?? null, account: acc, assumed, usage: t.usage });
    }
    return all;
  }

  // opencode and antigravity keep no transcript we read: their chats' turn_end events no live row has (from before
  // usage was recorded), once. A turn without usage is a row without tokens, as endTurn's.
  async function backfillEvents() {
    const rows = db.query(`SELECT s.id, s.agent, s.agent_session_id, s.title, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath, e.ts, e.payload
      FROM events e JOIN sessions s ON s.id = e.session_id JOIN workspaces w ON w.id = s.workspace_id LEFT JOIN projects p ON p.id = w.project_id
      WHERE s.agent IN ('opencode', 'antigravity') AND e.type = 'turn_end'
        AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0)`).all() as Row[];
    for (const r of rows) {
      const e = JSON.parse(r.payload), agentSession = r.agent_session_id ?? r.id;
      if (stopped) return;
      if (covered.get(r.agent, agentSession, r.ts)) continue;
      const usage: TurnUsage[] = e.usage?.length ? e.usage
        : [{ model: typeof e.model === "string" ? e.model : "unknown", tokens: NONE, ...(typeof e.costUsd === "number" && { costUsd: e.costUsd }) }];
      // -turn: apart from live turns, as in store.
      recordUsage(db, { ...ctx(r), agent: r.agent, agentSession, turn: -e.turn, ts: r.ts, account: await o.account(r.agent), assumed: true, source: "backfill", usage });
    }
    if (!stopped) dbApi.setSettings("usage-backfill-events", { done: true });
  }

  async function scan() {
    if (!eventsDone) await backfillEvents(), (eventsDone = !stopped);
    adopt();
    const roots = o.roots();
    let n = 0;
    for (const agent of ["claude", "codex"] as const) {
      for (const dir of new Set(roots[agent])) {
        let names: string[];
        try {
          names = readdirSync(dir, { recursive: true, encoding: "utf8" });
        } catch {
          continue; // no such dir
        }
        // claude: <dir>/<project>/<session>.jsonl (its subagents beside, in <session>/subagents); codex: YYYY/MM/DD/rollout-*.jsonl.
        const files = names.filter((f) => f.endsWith(".jsonl") && (agent === "claude" ? f.split("/").length === 2 : basename(f).startsWith("rollout-")));
        let acc: Promise<Account> | undefined; // the config dir's account, resolved once it is needed
        const account = () => (acc ??= o.account(agent, join(dir, "..")));
        for (const f of files) {
          if (stopped) return;
          if (++n % 50 === 0) await Bun.sleep(0);
          const path = join(dir, f);
          try {
            const cur = getCursor.get(path) as { mtime: number; offset: number } | null;
            // A claude session's subagents write their own files: one changed is a change of the session.
            const subDir = join(path.slice(0, -".jsonl".length), "subagents");
            const subs = agent === "claude" && existsSync(subDir)
              ? readdirSync(subDir).filter((s) => s.endsWith(".jsonl")).map((s) => ({ path: join(subDir, s), mtime: statSync(join(subDir, s)).mtimeMs })) : [];
            const subChanged = subs.some((x) => (getCursor.get(x.path) as { mtime: number } | null)?.mtime !== x.mtime);
            // ponytail: whole-file re-parse on change; parse from the offset if big transcripts make scans slow.
            const r = readNew(path, cur && { mtime: subChanged ? -1 : cur.mtime, offset: 0 });
            if (!r) continue;
            const p = agent === "claude" ? parseClaude(r.lines, subs.map((x) => lines(x.path))) : parseCodex(r.lines);
            const done = !p || (await store(agent, p, account));
            if (stopped) return; // the DB may be closed
            if (!done) continue; // its cursor stays: read again
            setCursor.run(path, r.mtime, r.offset);
            for (const x of subs) setCursor.run(x.path, x.mtime, 0);
            await Bun.sleep(0); // a parsed file is the heavy part: the hostd answers between them
          } catch (e) {
            console.warn(`duckdock hostd: usage scan of ${path}: ${(e as Error)?.message ?? e}`);
          }
        }
      }
    }
  }

  return {
    // One scan at a time: a call during one gets that one.
    run: (): Promise<void> =>
      (current ??= scan()
        .catch((e) => console.warn(`duckdock hostd: usage scan: ${(e as Error)?.message ?? e}`))
        .finally(() => (current = null))),
    running: () => current !== null,
    stop: () => ((stopped = true), current ?? Promise.resolve()),
    // duckdock chats with turns (after their last move here), no usage (every turn now records some), and no
    // transcript found for their agent session (cursor paths end in <agent session>.jsonl).
    missing: () =>
      (db.query(`SELECT count(*) AS n FROM sessions s WHERE s.agent IN ('claude', 'codex') AND s.agent_session_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND e.type = 'turn_end'
          AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0))
        AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.agent = s.agent AND u.agent_session = s.agent_session_id)
        AND NOT EXISTS (SELECT 1 FROM usage_cursor c WHERE c.path LIKE '%' || s.agent_session_id || '.jsonl')`).get() as Row).n as number,
  };
}
