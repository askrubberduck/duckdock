import { Database } from "bun:sqlite";
import { createReadStream } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AgentKind } from "../protocol.ts";

// Transcripts can be large; stream lines until one yields a cwd.
async function scan(file: string, pick: (j: any) => unknown): Promise<string | null> {
  const rl = createInterface({ input: createReadStream(file) });
  try {
    for await (const line of rl) {
      try {
        const cwd = pick(JSON.parse(line));
        if (typeof cwd === "string") return cwd;
      } catch {}
    }
  } finally {
    rl.close();
  }
  return null;
}

export async function findAgentSession(agent: AgentKind, id: string, home = os.homedir()): Promise<{ cwd: string } | null> {
  if (!/^[\w-]+$/.test(id)) return null; // id goes into a glob
  if (agent === "opencode") {
    const data = (home === os.homedir() && process.env.XDG_DATA_HOME) || join(home, ".local/share");
    try {
      const db = new Database(join(data, "opencode/opencode.db"), { readonly: true });
      try {
        // v2 keeps its sessions in session_v2; a v1 db (or v1's rows, which v2 leaves in place) has session.
        for (const table of ["session_v2", "session"]) {
          try {
            const r = db.query<{ directory: string }, [string]>(`select directory from ${table} where id = ?`).get(id);
            if (r) return { cwd: r.directory };
          } catch {} // no such table
        }
        return null;
      } finally {
        db.close();
      }
    } catch {
      return null; // no db, or its schema changed
    }
  }
  const [root, pattern, pick] =
    agent === "claude"
      ? [join(home, ".claude/projects"), `*/${id}.jsonl`, (j: any) => j.cwd]
      : [join(home, ".codex/sessions"), `**/rollout-*-${id}.jsonl`, (j: any) => (j.type === "session_meta" ? j.payload?.cwd : undefined)];
  try {
    for await (const f of new Bun.Glob(pattern).scan({ cwd: root, absolute: true })) {
      const cwd = await scan(f, pick);
      if (cwd) return { cwd };
    }
  } catch {} // root missing
  return null;
}
