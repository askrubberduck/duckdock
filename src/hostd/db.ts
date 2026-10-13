import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, Session, SessionEvent, SessionStatus, Workspace } from "../protocol.ts";

export const duckdockHome = () => process.env.DUCKDOCK_HOME ?? join(homedir(), ".duckdock");

type Row = Record<string, any>;

export function openDb(home: string) {
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, "state.db"), { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(`CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY, repo_path TEXT NOT NULL, dir TEXT NOT NULL, mode TEXT NOT NULL,
    branch TEXT, base_sha TEXT)`);
  db.run(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), agent TEXT NOT NULL,
    agent_session_id TEXT, status TEXT NOT NULL, permission TEXT NOT NULL, title TEXT NOT NULL,
    created_at INTEGER NOT NULL)`);
  db.run(`CREATE TABLE IF NOT EXISTS events (
    session_id TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL,
    payload TEXT NOT NULL, PRIMARY KEY (session_id, seq))`);

  const sessionSql = `SELECT s.*, w.repo_path, w.dir, w.mode, w.branch, w.base_sha,
    (SELECT coalesce(max(seq), 0) FROM events e WHERE e.session_id = s.id) AS last_seq
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id`;
  const toSession = (r: Row): Session => ({
    id: r.id,
    agent: r.agent,
    agentSessionId: r.agent_session_id,
    status: r.status,
    permission: r.permission,
    title: r.title,
    lastSeq: r.last_seq,
    createdAt: r.created_at,
    workspace: { id: r.workspace_id, repoPath: r.repo_path, dir: r.dir, mode: r.mode, branch: r.branch, baseSha: r.base_sha },
  });
  const toEvent = (r: Row): SessionEvent => ({ ...JSON.parse(r.payload), session: r.session_id, seq: r.seq, ts: r.ts });

  const append = db.transaction((session: string, e: AgentEvent): SessionEvent => {
    const { seq } = db.query("SELECT coalesce(max(seq), 0) + 1 AS seq FROM events WHERE session_id = ?").get(session) as Row;
    const ts = Date.now();
    db.query("INSERT INTO events VALUES (?, ?, ?, ?, ?)").run(session, seq, ts, e.type, JSON.stringify(e));
    return { ...e, session, seq, ts };
  });

  return {
    close: () => db.close(),
    has: (id: string) => db.query("SELECT 1 FROM sessions WHERE id = ?").get(id) !== null,
    get: (id: string) => {
      const r = db.query(`${sessionSql} WHERE s.id = ?`).get(id) as Row | null;
      return r ? toSession(r) : null;
    },
    list: () => (db.query(`${sessionSql} ORDER BY s.created_at`).all() as Row[]).map(toSession),
    insert(s: Omit<Session, "lastSeq">) {
      const w: Workspace = s.workspace;
      db.transaction(() => {
        db.query("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?)").run(w.id, w.repoPath, w.dir, w.mode, w.branch, w.baseSha);
        db.query("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(s.id, w.id, s.agent, s.agentSessionId, s.status, s.permission, s.title, s.createdAt);
      })();
    },
    setStatus: (id: string, status: SessionStatus) => db.query("UPDATE sessions SET status = ? WHERE id = ?").run(status, id),
    setAgentSessionId: (id: string, a: string) => db.query("UPDATE sessions SET agent_session_id = ? WHERE id = ?").run(a, id),
    remove(id: string) {
      db.transaction(() => {
        const r = db.query("SELECT workspace_id FROM sessions WHERE id = ?").get(id) as Row | null;
        db.query("DELETE FROM events WHERE session_id = ?").run(id);
        db.query("DELETE FROM sessions WHERE id = ?").run(id);
        if (r) db.query("DELETE FROM workspaces WHERE id = ?").run(r.workspace_id);
      })();
    },
    appendEvent: append,
    events: (session: string, since: number) =>
      (db.query("SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq").all(session, since) as Row[]).map(toEvent),
    turns: (session: string) =>
      (db.query("SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'turn_start'").get(session) as Row).n as number,
  };
}

export type Db = ReturnType<typeof openDb>;
