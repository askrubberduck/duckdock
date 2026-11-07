// History from the agents' own transcripts: duckdock's chats' turns it did not record live (from before usage was, or
// run in the agent's own TUI: backfill), and every session run outside duckdock (transcript): claude's and codex's
// JSONL, opencode's SQLite DB, agy's SQLite DB per conversation. Live rows
// key on duckdock's turn numbers and these on the transcript's, so the PK cannot dedupe across sources: a transcript
// turn inside a live row's span (its start to its end, 5 s either side) is that row's, and a chat gives none from
// before its last move here.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import { claudeAcc } from "../adapters/turn-usage.ts";
import {
  claudeLine,
  codexLine,
  opencodeRow,
  type CodexMeta,
  type CodexTokens,
  type OpencodeRow,
} from "../external-schema.ts";
import type { Account, AgentKind, SessionStatus, TokenCounts, TurnUsage } from "../protocol.ts";
import type { openDb } from "./db.ts";
import { recordUsage, type UsageInsert } from "./usage.ts";

export interface ParsedTurn {
  turn: number;
  ts: number;
  branch?: string;
  usage: TurnUsage[];
}
export interface Parsed {
  agentSession: string;
  cwd: string;
  account?: string;
  turns: ParsedTurn[];
}

// A line of its schema; undefined: not JSON, or not of its shape.
const json =
  <S extends z.ZodType>(schema: S) =>
  (l: string): z.output<S> | undefined => {
    try {
      return schema.safeParse(JSON.parse(l)).data;
    } catch {
      return undefined;
    }
  };
const time = (s: unknown) => (typeof s === "string" && Date.parse(s)) || 0;
// A prompt the user typed: text, not only tool results.
const prompt = (c: unknown) => typeof c === "string" || (Array.isArray(c) && c.some((b) => b?.type === "text"));

export function parseClaude(lines: string[], subagents: string[][] = []): Parsed | null {
  let session: string | undefined, cwd: string | undefined;
  const turns: { ts: number; branch?: string; acc: ReturnType<typeof claudeAcc> }[] = [];
  for (const j of lines.map(json(claudeLine))) {
    if (!j) continue;
    session ??= j.sessionId ?? undefined;
    cwd ??= j.cwd ?? undefined;
    if (j.type === "user" && !j.isMeta && !j.isSidechain && !j.isCompactSummary && prompt(j.message?.content))
      turns.push({ ts: time(j.timestamp), branch: j.gitBranch || undefined, acc: claudeAcc() });
    else if (j.type === "assistant") turns.at(-1)?.acc.add(j);
  }
  // A subagent's messages: to the turn running when they were written.
  for (const j of subagents.flat().map(json(claudeLine)))
    if (j?.type === "assistant") turns.findLast((t) => t.ts <= time(j.timestamp))?.acc.add(j);
  if (typeof session !== "string") return null;
  return {
    agentSession: session,
    cwd: cwd ?? "",
    turns: turns.map((t, i) => ({ turn: i + 1, ts: t.ts, ...(t.branch && { branch: t.branch }), usage: t.acc.take() })),
  };
}

const NONE: TokenCounts = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
const counts = (u: CodexTokens): TokenCounts => {
  const cached = u.cached_input_tokens ?? 0;
  return {
    in: (u.input_tokens ?? 0) - cached,
    out: u.output_tokens ?? 0,
    cacheRead: cached,
    cacheWrite: u.cache_write_input_tokens ?? 0,
  };
};
const KEYS = ["in", "out", "cacheRead", "cacheWrite"] as const;

export function parseCodex(lines: string[]): Parsed | null {
  let meta: CodexMeta | undefined,
    model: string | undefined,
    total: TokenCounts = NONE;
  const turns: (ParsedTurn & { by: Map<string, TokenCounts> })[] = [];
  for (const j of lines.map(json(codexLine))) {
    if (j?.type === "session_meta") meta ??= j.payload;
    else if (j?.type === "turn_context") model = j.payload.model ?? model;
    if (j?.type !== "event_msg") continue;
    const p = j.payload;
    if (p.type === "task_started")
      turns.push({
        turn: turns.length + 1,
        ts: time(j.timestamp),
        ...(meta?.git?.branch && { branch: meta.git.branch }),
        usage: [],
        by: new Map(),
      });
    else if (p.type === "thread_settings_applied" && typeof p.thread_settings?.model === "string")
      model = p.thread_settings.model;
    else if (p.type === "token_count" && (p.info?.total_token_usage || p.info?.last_token_usage)) {
      // A snapshot may repeat: what the cumulative total grew by is the use (a smaller total: a reset, all of it new).
      let d: TokenCounts;
      if (p.info.total_token_usage) {
        const now = counts(p.info.total_token_usage);
        d = KEYS.some((k) => now[k] < total[k])
          ? now
          : {
              in: now.in - total.in,
              out: now.out - total.out,
              cacheRead: now.cacheRead - total.cacheRead,
              cacheWrite: now.cacheWrite - total.cacheWrite,
            };
        total = now;
      } else d = counts(p.info.last_token_usage ?? {});
      const t = turns.at(-1)?.by;
      if (!t || !model || KEYS.every((k) => !d[k])) continue;
      const s = t.get(model) ?? NONE;
      t.set(model, {
        in: s.in + d.in,
        out: s.out + d.out,
        cacheRead: s.cacheRead + d.cacheRead,
        cacheWrite: s.cacheWrite + d.cacheWrite,
      });
    }
  }
  if (typeof meta?.id !== "string") return null;
  return {
    agentSession: meta.id,
    cwd: meta.cwd ?? "",
    ...(typeof meta.creator_account_id === "string" && { account: meta.creator_account_id }),
    turns: turns.map(({ by, ...t }) => ({ ...t, usage: [...by].map(([model, tokens]) => ({ model, tokens })) })),
  };
}

// opencode: one session's session_message rows (session_v2's; the older message table is a subset), its subagents'
// sessions' beside. A turn is a user message; an assistant message bills its model, with opencode's own cost.
export interface OpencodeMsg {
  type: string;
  data: string;
}
export function parseOpencode(
  s: { id: string; directory: string },
  msgs: OpencodeMsg[],
  subagents: OpencodeMsg[][] = [],
): Parsed {
  const turns: (ParsedTurn & { by: Map<string, TurnUsage> })[] = [];
  const bill = (t: (typeof turns)[number] | undefined, d: OpencodeRow) => {
    const k = d.tokens,
      m = d.model;
    if (!t || !k || !m?.id) return;
    const model = `${m.providerID}/${m.id}`,
      u = t.by.get(model) ?? { model, tokens: NONE, costUsd: 0 };
    t.by.set(model, {
      model,
      costUsd: u.costUsd! + (d.cost ?? 0),
      tokens: {
        in: u.tokens.in + (k.input ?? 0),
        out: u.tokens.out + (k.output ?? 0) + (k.reasoning ?? 0),
        cacheRead: u.tokens.cacheRead + (k.cache?.read ?? 0),
        cacheWrite: u.tokens.cacheWrite + (k.cache?.write ?? 0),
      },
    });
  };
  for (const r of msgs) {
    const d = json(opencodeRow)(r.data);
    if (!d) continue;
    if (r.type === "user") turns.push({ turn: turns.length + 1, ts: d.time?.created ?? 0, usage: [], by: new Map() });
    else if (r.type === "assistant") bill(turns.at(-1), d);
  }
  for (const r of subagents.flat()) {
    const d = r.type === "assistant" && json(opencodeRow)(r.data);
    if (d)
      bill(
        turns.findLast((t) => t.ts <= (d.time?.created ?? 0)),
        d,
      );
  }
  return {
    agentSession: s.id,
    cwd: s.directory,
    turns: turns.map(({ by, ...t }) => ({ ...t, usage: [...by.values()] })),
  };
}

// agy's blobs are protobuf without a published schema. Field numbers as agy 1.5.2 writes them: a step's metadata
// {1: created {1: s, 2: ns}, …}; a generation {1: {4: usage {2: in, 3: out, 4: cache write, 5: cache read}, 19: model,
// 20: [{1: key, 2: value}] (last_step_index: the step it followed)}}; the trajectory {1: {1: workspace file URI}}.
type Pb = Map<number, (number | Uint8Array)[]>;
export function pb(b: Uint8Array): Pb {
  const m: Pb = new Map();
  let i = 0;
  const varint = () => {
    let v = 0,
      s = 1,
      x: number;
    do ((x = b[i++] ?? 0), (v += (x & 127) * s), (s *= 128));
    while (x & 128 && i < b.length);
    return v;
  };
  while (i < b.length) {
    const key = varint(),
      w = key % 8;
    let v: number | Uint8Array;
    if (w === 0) v = varint();
    else if (w === 2) {
      const n = varint();
      v = b.subarray(i, (i += n));
    } else if (w === 1 || w === 5) {
      i += w === 1 ? 8 : 4;
      continue;
    } else break; // groups: none in agy's
    const f = Math.floor(key / 8);
    (m.get(f) ?? m.set(f, []).get(f)!).push(v);
  }
  return m;
}
const pbAll = (m: Pb, f: number) => (m.get(f) ?? []).flatMap((v) => (v instanceof Uint8Array ? [pb(v)] : []));
const pbMsg = (m: Pb, f: number): Pb => pbAll(m, f)[0] ?? new Map();
const pbNum = (m: Pb, f: number) => (typeof m.get(f)?.[0] === "number" ? (m.get(f)![0] as number) : 0);
const pbStr = (m: Pb, f: number) => {
  const v = m.get(f)?.[0];
  return v instanceof Uint8Array ? new TextDecoder().decode(v) : "";
};

export interface AgyRows {
  trajectory?: Uint8Array;
  steps: { idx: number; step_type: number; metadata: Uint8Array | null }[];
  gens: Uint8Array[];
}
const USER_INPUT = 14; // step_type
export function parseAgy(id: string, r: AgyRows): Parsed {
  const uri = pbStr(pbMsg(pb(r.trajectory ?? new Uint8Array()), 1), 1);
  const turns = r.steps
    .filter((s) => s.step_type === USER_INPUT)
    .sort((a, b) => a.idx - b.idx)
    .map((s, i) => {
      const at = pbMsg(pb(s.metadata ?? new Uint8Array()), 1);
      return {
        idx: s.idx,
        turn: i + 1,
        ts: pbNum(at, 1) * 1000 + Math.floor(pbNum(at, 2) / 1e6),
        by: new Map<string, TokenCounts>(),
      };
    });
  for (const g of r.gens) {
    const m = pbMsg(pb(g), 1),
      u = pbMsg(m, 4),
      model = pbStr(m, 19) || "unknown";
    const kv = pbAll(m, 20).find((x) => pbStr(x, 1) === "last_step_index"),
      last = kv ? parseInt(pbStr(kv, 2)) : NaN;
    const t = Number.isNaN(last) ? turns.at(-1) : turns.findLast((t) => t.idx <= last);
    const d = { in: pbNum(u, 2), out: pbNum(u, 3), cacheRead: pbNum(u, 5), cacheWrite: pbNum(u, 4) };
    if (!t || KEYS.every((k) => !d[k])) continue;
    const s = t.by.get(model) ?? NONE;
    t.by.set(model, {
      in: s.in + d.in,
      out: s.out + d.out,
      cacheRead: s.cacheRead + d.cacheRead,
      cacheWrite: s.cacheWrite + d.cacheWrite,
    });
  }
  return {
    agentSession: id,
    cwd: uri.startsWith("file:") ? fileURLToPath(uri) : uri,
    turns: turns.map(({ idx, by, ...t }) => ({ ...t, usage: [...by].map(([model, tokens]) => ({ model, tokens })) })),
  };
}

// Where opencode and agy keep their history: hostd's env decides, as for the scan's other roots. Tests point them away.
export const vendorData = {
  // xdg-basedir's data dir, ~/.local/share on macOS too. OPENCODE_CONFIG_DIR (AGENT_HOME) is its config, not this.
  opencode: () =>
    join(process.env.XDG_DATA_HOME || join(process.env.HOME || homedir(), ".local/share"), "opencode/opencode.db"),
  // agy 1.5.2 writes here whatever ANTIGRAVITY_APP_DATA_DIR or ANTIGRAVITY_GEMINI_DIR say (tried), and no doc names one.
  antigravity: () => join(process.env.HOME || homedir(), ".gemini/antigravity-cli/conversations"),
};

// A vendor's DB, read only. Without its -shm (no writer open) SQLite cannot open a WAL DB read-only: immutable then.
function openVendor(path: string) {
  return existsSync(`${path}-shm`)
    ? new Database(path, { readonly: true })
    : new Database(`file:${path.split("/").map(encodeURIComponent).join("/")}?immutable=1`, { readonly: true });
}

// Complete lines from offset on (a half-written last one waits), or null when the file's mtime is the cursor's.
export function readNew(
  path: string,
  cursor: { mtime: number; offset: number } | null,
): { lines: string[]; offset: number; mtime: number } | null {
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
  return t
    .slice(0, t.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean);
};
const under = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith("/") ? dir : dir + "/");

type Bind = SQLQueryBindings[];
// A transcript's chat here (own): its session, workspace and project.
type OwnRow = {
  id: string;
  title: string;
  status: SessionStatus;
  ws: string;
  dir: string;
  repo_path: string;
  pid: string | null;
  pname: string | null;
  ppath: string | null;
  moved: number | null;
};
export function createScanner(o: {
  db: Database;
  dbApi: ReturnType<typeof openDb>;
  home: string;
  roots: () => { claude: string[]; codex: string[] };
  account: (agent: AgentKind, configDir?: string) => Promise<Account>;
  running?: (sessionId: string) => number | undefined; // a chat's running turn's start (sessions.turnStarted)
}) {
  const { db, dbApi } = o;
  let current: Promise<void> | null = null;
  let stopped = false;

  const covered = db.query(`SELECT 1 FROM usage WHERE agent = ?1 AND agent_session = ?2 AND source = 'live'
    AND ?3 BETWEEN started - 5000 AND ts + 5000 LIMIT 1`);
  const own = db.query<
    OwnRow,
    Bind
  >(`SELECT s.id, s.title, s.status, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath,
      (SELECT max(ts) FROM events e WHERE e.session_id = s.id AND e.type = 'moved') AS moved
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id LEFT JOIN projects p ON p.id = w.project_id
    WHERE s.agent = ? AND s.agent_session_id = ?`);
  const getCursor = db.query("SELECT mtime, offset FROM usage_cursor WHERE path = ?");
  const setCursor = db.query(
    "INSERT INTO usage_cursor VALUES (?, ?, ?) ON CONFLICT (path) DO UPDATE SET mtime = excluded.mtime, offset = excluded.offset",
  );

  const ctx = (r: OwnRow): Pick<UsageInsert, "sessionId" | "project" | "workspaceName" | "title" | "cwd"> => ({
    sessionId: r.id,
    project: r.pid
      ? { id: r.pid, name: r.pname!, path: r.ppath }
      : { id: null, name: basename(r.repo_path), path: r.repo_path },
    workspaceName: r.ws,
    title: r.title,
    cwd: r.dir,
  });

  // A folder outside duckdock's chats: the workspace or project it is in, a claude scratchpad of a project's session,
  // a dir in hostd's wt or beside a project named after it (<project dir>-<suffix>), else a project of its own name.
  function projectOf(cwd: string): UsageInsert["project"] {
    const longest = <T>(xs: T[], k: (x: T) => string) => xs.sort((a, b) => k(b).length - k(a).length)[0];
    const ws = longest(
      db
        .query<{ dir: string; id: string; name: string; path: string }, Bind>(
          "SELECT w.dir, p.id, p.name, p.path FROM workspaces w JOIN projects p ON p.id = w.project_id",
        )
        .all()
        .filter((w) => under(cwd, w.dir)),
      (w) => w.dir,
    );
    if (ws) return { id: ws.id, name: ws.name, path: ws.path };
    const ps = dbApi.projects();
    const p = longest(
      ps.filter((p) => under(cwd, p.path)),
      (p) => p.path,
    );
    if (p) return { id: p.id, name: p.name, path: p.path };
    // /tmp/claude-<uid>/<the session's cwd, as claude names its project dirs>/<session>/scratchpad/...
    const scratch = /^(?:\/private)?\/tmp\/claude-\d+\/([^/]+)\//.exec(cwd)?.[1];
    const enc = (p: { path: string }) => p.path.replace(/[^a-zA-Z0-9]/g, "-");
    const s =
      scratch &&
      longest(
        ps.filter((p) => scratch === enc(p) || scratch.startsWith(enc(p) + "-")),
        enc,
      );
    if (s) return { id: s.id, name: s.name, path: s.path };
    const top = (dir: string) => (under(cwd, dir) && cwd !== dir ? cwd.slice(dir.length + 1).split("/")[0] : undefined);
    const wt = join(o.home, "wt");
    const dirName = (p: { path: string }) => basename(p.path).replace(/^\.+/, ""); // as sessions.ts names worktree dirs
    const q = longest(
      ps.filter((p) => [top(wt), top(dirname(p.path))].some((n) => n?.startsWith(dirName(p) + "-"))),
      dirName,
    );
    if (q) return { id: q.id, name: q.name, path: q.path };
    return { id: null, name: basename(cwd), path: cwd };
  }
  const unowned = db.query<{ cwd: string }, Bind>(
    "SELECT DISTINCT cwd FROM usage WHERE project_id IS NULL AND source = 'transcript' AND cwd IS NOT NULL",
  );
  const adoptRows = db.query(
    "UPDATE usage SET project_id = ?, project_name = ?, project_path = ? WHERE project_id IS NULL AND source = 'transcript' AND cwd = ?",
  );
  // Rows taken under no project, again: a project added, or a rule above, since may own their folder.
  function adopt() {
    for (const { cwd } of unowned.all()) {
      const p = projectOf(cwd);
      if (p.id) adoptRows.run(p.id, p.name, p.path, cwd);
    }
  }

  // false: a turn was left to a running chat turn's live row to come, so the file is read again next scan.
  async function store(agent: AgentKind, p: Parsed, account: () => Promise<Account>): Promise<boolean> {
    const s = own.get(agent, p.agentSession);
    // A chat's turn running now has no live row yet: from its start on, the transcript is that turn's. Only this hostd's
    // own turn: one a crash cut short gets none, and its turns are taken once nothing runs.
    const started = s && ["working", "needs-approval"].includes(s.status) ? o.running?.(s.id) : undefined;
    const open = started ? started - 5000 : Infinity;
    let all = true;
    let acc = await account(),
      assumed = true;
    if (agent === "codex" && p.account) {
      if (acc.id !== p.account) acc = { id: p.account, agent, kind: "subscription" };
      assumed = false;
    }
    const base = s
      ? { ...ctx(s), source: "backfill" as const }
      : { sessionId: null, project: projectOf(p.cwd), cwd: p.cwd, source: "transcript" as const };
    for (const t of p.turns) {
      if (t.ts >= open) all = false;
      if ((s && t.ts < (s.moved ?? 0)) || t.ts >= open || covered.get(agent, p.agentSession, t.ts)) continue;
      // Negative: live rows number turns from 1 on, and transcript and duckdock counts may drift; they never collide.
      recordUsage(db, {
        ...base,
        agent,
        agentSession: p.agentSession,
        turn: -t.turn,
        ts: t.ts,
        branch: t.branch ?? null,
        account: acc,
        assumed,
        usage: t.usage,
      });
    }
    return all;
  }

  // One parsed session: stored, then its cursor set (key: a path, or a DB's path#session), unless left to a running turn.
  async function take(agent: AgentKind, p: Parsed, key: string, mtime: number) {
    if (!(await store(agent, p, () => o.account(agent)))) return;
    if (!stopped) setCursor.run(key, mtime, 0);
  }
  const changed = (key: string, mtime: number) => (getCursor.get(key) as { mtime: number } | null)?.mtime !== mtime;

  // opencode: one DB; a session with its subagents' (parent_id) is changed when any of theirs was updated.
  async function scanOpencode() {
    const path = vendorData.opencode();
    if (!existsSync(path)) return;
    const odb = openVendor(path);
    try {
      const all = odb.query("SELECT id, parent_id, directory, time_updated FROM session_v2").all() as {
        id: string;
        parent_id: string | null;
        directory: string;
        time_updated: number;
      }[];
      const byId = new Map(all.map((s) => [s.id, s]));
      const rootOf = (s: (typeof all)[number]) => {
        for (let i = 0; s.parent_id && byId.has(s.parent_id) && i < 10; i++) s = byId.get(s.parent_id)!;
        return s;
      };
      const groups = new Map<string, typeof all>();
      for (const s of all) (groups.get(rootOf(s).id) ?? groups.set(rootOf(s).id, []).get(rootOf(s).id)!).push(s);
      const msgs = odb.query("SELECT type, data FROM session_message WHERE session_id = ? ORDER BY time_created, seq");
      for (const [id, g] of groups) {
        if (stopped) return;
        const key = `${path}#${id}`,
          mtime = Math.max(...g.map((s) => s.time_updated));
        if (!changed(key, mtime)) continue;
        const root = byId.get(id)!;
        await take(
          "opencode",
          parseOpencode(
            root,
            msgs.all(id) as OpencodeMsg[],
            g.filter((s) => s !== root).map((s) => msgs.all(s.id) as OpencodeMsg[]),
          ),
          key,
          mtime,
        );
        await Bun.sleep(0);
      }
    } finally {
      odb.close();
    }
  }

  // agy: <conversation id>.db each, written through its -wal.
  async function scanAntigravity() {
    const dir = vendorData.antigravity();
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith(".db"));
    } catch {
      return;
    }
    for (const f of names) {
      if (stopped) return;
      const path = join(dir, f),
        mtime = Math.max(...[path, `${path}-wal`].map((x) => (existsSync(x) ? statSync(x).mtimeMs : 0)));
      if (!changed(path, mtime)) continue;
      try {
        const adb = openVendor(path);
        let rows: AgyRows;
        try {
          rows = {
            trajectory: (
              adb.query("SELECT data FROM trajectory_metadata_blob LIMIT 1").get() as { data: Uint8Array } | null
            )?.data,
            steps: adb.query("SELECT idx, step_type, metadata FROM steps").all() as AgyRows["steps"],
            gens: (adb.query("SELECT data FROM gen_metadata ORDER BY idx").all() as { data: Uint8Array }[]).map(
              (r) => r.data,
            ),
          };
        } finally {
          adb.close();
        }
        await take("antigravity", parseAgy(f.slice(0, -".db".length), rows), path, mtime);
      } catch (e) {
        console.warn(`duckdock hostd: usage scan of ${path}: ${(e as Error)?.message ?? e}`);
      }
      await Bun.sleep(0);
    }
  }

  async function scan() {
    adopt();
    try {
      await scanOpencode();
    } catch (e) {
      console.warn(`duckdock hostd: usage scan of opencode: ${(e as Error)?.message ?? e}`);
    }
    if (stopped) return;
    await scanAntigravity();
    if (stopped) return;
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
        const files = names.filter(
          (f) =>
            f.endsWith(".jsonl") &&
            (agent === "claude" ? f.split("/").length === 2 : basename(f).startsWith("rollout-")),
        );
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
            const subs =
              agent === "claude" && existsSync(subDir)
                ? readdirSync(subDir)
                    .filter((s) => s.endsWith(".jsonl"))
                    .map((s) => ({ path: join(subDir, s), mtime: statSync(join(subDir, s)).mtimeMs }))
                : [];
            const subChanged = subs.some((x) => (getCursor.get(x.path) as { mtime: number } | null)?.mtime !== x.mtime);
            // ponytail: whole-file re-parse on change; parse from the offset if big transcripts make scans slow.
            const r = readNew(path, cur && { mtime: subChanged ? -1 : cur.mtime, offset: 0 });
            if (!r) continue;
            const p =
              agent === "claude"
                ? parseClaude(
                    r.lines,
                    subs.map((x) => lines(x.path)),
                  )
                : parseCodex(r.lines);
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
      db
        .query<
          { n: number },
          Bind
        >(`SELECT count(*) AS n FROM sessions s WHERE s.agent IN ('claude', 'codex') AND s.agent_session_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND e.type = 'turn_end'
          AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0))
        AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.agent = s.agent AND u.agent_session = s.agent_session_id)
        AND NOT EXISTS (SELECT 1 FROM usage_cursor c WHERE c.path LIKE '%' || s.agent_session_id || '.jsonl')`)
        .get()!.n,
  };
}
