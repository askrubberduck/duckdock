// History from the agents' own transcripts: duckdock's chats from before usage was recorded live (backfill), and
// every claude/codex session run outside duckdock (transcript). Live rows key on duckdock's turn numbers and these on
// the transcript's, so the PK cannot dedupe across sources: a duckdock chat, or any agent session with live rows,
// gives only turns before the cutoff (live rows all come after it), and a chat none from before its last move here.
import type { Database } from "bun:sqlite";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { basename, join } from "node:path";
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

export function parseCodex(lines: string[]): Parsed | null {
  let meta: any, model: string | undefined;
  const turns: (ParsedTurn & { by: Map<string, TokenCounts> })[] = [];
  for (const j of lines.map(json)) {
    const p = j?.payload;
    if (!p) continue;
    if (j.type === "session_meta") meta ??= p;
    else if (j.type === "turn_context" && typeof p.model === "string") model = p.model;
    else if (j.type !== "event_msg") continue;
    else if (p.type === "task_started") turns.push({ turn: turns.length + 1, ts: time(j.timestamp), ...(meta?.git?.branch && { branch: meta.git.branch }), usage: [], by: new Map() });
    else if (p.type === "thread_settings_applied" && typeof p.thread_settings?.model === "string") model = p.thread_settings.model;
    else if (p.type === "token_count" && p.info?.last_token_usage && model) {
      const u = p.info.last_token_usage, t = turns.at(-1)?.by;
      if (!t) continue;
      const s = t.get(model) ?? { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
      const cached = u.cached_input_tokens ?? 0;
      t.set(model, { in: s.in + (u.input_tokens ?? 0) - cached, out: s.out + (u.output_tokens ?? 0), cacheRead: s.cacheRead + cached, cacheWrite: s.cacheWrite + (u.cache_write_input_tokens ?? 0) });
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
}) {
  const { db, dbApi } = o;
  // The cutoff: from here on endTurn records every turn. Written once, at the first start with usage, before any
  // live row (hostd creates the scanner before its sessions).
  let at = dbApi.settings("usage-backfill").at as number | undefined;
  let first = typeof at !== "number";
  if (first) dbApi.setSettings("usage-backfill", { at: (at = Date.now()) });
  const cutoff = at!;
  let current: Promise<void> | null = null;
  let stopped = false;

  const live = db.query("SELECT 1 FROM usage WHERE agent = ? AND agent_session = ? AND source = 'live' LIMIT 1");
  const own = db.query(`SELECT s.id, s.title, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath,
      (SELECT max(ts) FROM events e WHERE e.session_id = s.id AND e.type = 'moved') AS moved
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id LEFT JOIN projects p ON p.id = w.project_id
    WHERE s.agent = ? AND s.agent_session_id = ?`);
  const getCursor = db.query("SELECT mtime, offset FROM usage_cursor WHERE path = ?");
  const setCursor = db.query("INSERT INTO usage_cursor VALUES (?, ?, ?) ON CONFLICT (path) DO UPDATE SET mtime = excluded.mtime, offset = excluded.offset");

  const ctx = (r: Row): Pick<UsageInsert, "sessionId" | "project" | "workspaceName" | "title" | "cwd"> => ({
    sessionId: r.id, project: r.pid ? { id: r.pid, name: r.pname, path: r.ppath } : { id: null, name: basename(r.repo_path), path: r.repo_path },
    workspaceName: r.ws, title: r.title, cwd: r.dir,
  });

  // A folder outside duckdock's chats: the workspace or project it is in, a worktree dir named after a project,
  // else a project of its own name.
  function projectOf(cwd: string): UsageInsert["project"] {
    const longest = <T,>(xs: T[], k: (x: T) => string) => xs.sort((a, b) => k(b).length - k(a).length)[0];
    const ws = longest((db.query("SELECT w.dir, p.id, p.name, p.path FROM workspaces w JOIN projects p ON p.id = w.project_id").all() as Row[]).filter((w) => under(cwd, w.dir)), (w) => w.dir);
    if (ws) return { id: ws.id, name: ws.name, path: ws.path };
    const ps = dbApi.projects();
    const p = longest(ps.filter((p) => under(cwd, p.path)), (p) => p.path);
    if (p) return { id: p.id, name: p.name, path: p.path };
    const wt = join(o.home, "wt");
    if (under(cwd, wt) && cwd !== wt) {
      const name = cwd.slice(wt.length + 1).split("/")[0]!;
      const dirName = (p: { path: string }) => basename(p.path).replace(/^\.+/, ""); // as sessions.ts names worktree dirs
      const q = longest(ps.filter((p) => name.startsWith(dirName(p) + "-")), dirName);
      if (q) return { id: q.id, name: q.name, path: q.path };
    }
    return { id: null, name: basename(cwd), path: cwd };
  }

  async function store(agent: AgentKind, p: Parsed, account: () => Promise<Account>) {
    const s = own.get(agent, p.agentSession) as Row | null;
    const before = !!s || !!live.get(agent, p.agentSession); // only what the cutoff says endTurn did not record
    let acc = await account(), assumed = true;
    if (agent === "codex" && p.account) {
      if (acc.id !== p.account) acc = { id: p.account, agent, kind: "subscription" };
      assumed = false;
    }
    const base = s ? { ...ctx(s), source: "backfill" as const } : { sessionId: null, project: projectOf(p.cwd), cwd: p.cwd, source: "transcript" as const };
    for (const t of p.turns) {
      if ((before && t.ts >= cutoff) || (s && t.ts < (s.moved ?? 0))) continue;
      // Negative: live rows number turns from 1 on, and transcript and duckdock counts may drift; they never collide.
      recordUsage(db, { ...base, agent, agentSession: p.agentSession, turn: -t.turn, ts: t.ts, branch: t.branch ?? null, account: acc, assumed, usage: t.usage });
    }
  }

  // opencode and antigravity keep no transcript we read: their chats' old turn_end events (cost, model), once.
  async function backfillEvents() {
    const rows = db.query(`SELECT s.id, s.agent, s.agent_session_id, s.title, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath, e.ts, e.payload
      FROM events e JOIN sessions s ON s.id = e.session_id JOIN workspaces w ON w.id = s.workspace_id LEFT JOIN projects p ON p.id = w.project_id
      WHERE s.agent IN ('opencode', 'antigravity') AND e.type = 'turn_end' AND e.ts < ?
        AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0)`).all(cutoff) as Row[];
    for (const r of rows) {
      const e = JSON.parse(r.payload);
      if (typeof e.model !== "string" || typeof e.costUsd !== "number") continue;
      // -turn: apart from live turns, as in store.
      recordUsage(db, { ...ctx(r), agent: r.agent, agentSession: r.agent_session_id ?? r.id, turn: -e.turn, ts: r.ts, account: await o.account(r.agent), assumed: true,
        source: "backfill", usage: [{ model: e.model, tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: e.costUsd }] });
    }
  }

  async function scan() {
    if (first) (first = false), await backfillEvents();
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
            // ponytail: whole-file re-parse on change; parse from the offset if big transcripts make scans slow.
            const r = readNew(path, cur && { mtime: cur.mtime, offset: 0 });
            if (!r) continue;
            let p: Parsed | null;
            if (agent === "claude") {
              const subDir = join(path.slice(0, -".jsonl".length), "subagents");
              const subs = existsSync(subDir) ? readdirSync(subDir).filter((s) => s.endsWith(".jsonl")).map((s) => lines(join(subDir, s))) : [];
              p = parseClaude(r.lines, subs);
            } else p = parseCodex(r.lines);
            if (p) await store(agent, p, account);
            if (stopped) return; // the DB may be closed
            setCursor.run(path, r.mtime, r.offset);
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
    // duckdock chats with turns from before the cutoff (and after their last move here), no usage, and no
    // transcript found for their agent session (cursor paths end in <agent session>.jsonl).
    missing: () =>
      (db.query(`SELECT count(*) AS n FROM sessions s WHERE s.agent IN ('claude', 'codex') AND s.agent_session_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND e.type = 'turn_end' AND e.ts < ?1
          AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0))
        AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.agent = s.agent AND u.agent_session = s.agent_session_id)
        AND NOT EXISTS (SELECT 1 FROM usage_cursor c WHERE c.path LIKE '%' || s.agent_session_id || '.jsonl')`).get(cutoff) as Row).n as number,
  };
}
