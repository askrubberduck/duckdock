// Stand-in for `codex app-server` in bypass mode: answers the handshake, replays codex-turn.jsonl on turn/start,
// pages model/list through codex-models.json, answers account/read and account/rateLimits/read from their fixtures.
// FAKE_CODEX_TURN: another fixture to replay (its lines verbatim, a broken one too); FAKE_CODEX_LOG: a file each
// request is appended to. FAKE_CODEX_THREADS: a json file of threads by id, which thread/read answers (turns only when
// asked for); any other id is not found. thread/name/set echoes thread/name/updated.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const all = (await Bun.file(join(import.meta.dir, process.env.FAKE_CODEX_TURN ?? "codex-turn.jsonl")).text()).trim().split("\n");
const turn = process.env.FAKE_CODEX_TURN ? all : all.filter((l) => JSON.parse(l).id === undefined);
const pages: { nextCursor: string | null }[] = await Bun.file(join(import.meta.dir, "codex-models.json")).json();
const results: Record<string, unknown> = {
  initialize: {}, "thread/start": { thread: { id: "th-1" } }, "thread/resume": { thread: { id: "th-1" } }, "turn/start": { turn: { id: "tu-1" } },
  "account/read": await Bun.file(join(import.meta.dir, "codex-account.json")).json(),
  "account/rateLimits/read": await Bun.file(join(import.meta.dir, "codex-rate-limits.json")).json(),
};
const threads: Record<string, { turns: unknown[] }> = process.env.FAKE_CODEX_THREADS ? await Bun.file(process.env.FAKE_CODEX_THREADS).json() : {};
for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (m.id === undefined) continue;
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, line + "\n");
  if (m.method === "thread/read") {
    const t = threads[m.params.threadId];
    console.log(JSON.stringify(t ? { id: m.id, result: { thread: { ...t, turns: m.params.includeTurns ? t.turns : [] } } } : { id: m.id, error: { code: -32600, message: `no rollout found for thread id ${m.params.threadId}` } }));
    continue;
  }
  const page = m.method === "model/list" && pages[m.params.cursor ? pages.findIndex((p) => p.nextCursor === m.params.cursor) + 1 : 0];
  console.log(JSON.stringify({ id: m.id, result: page || (results[m.method] ?? {}) }));
  if (m.method === "turn/start") for (const l of turn) console.log(l);
  if (m.method === "thread/name/set") console.log(JSON.stringify({ method: "thread/name/updated", params: { threadId: m.params.threadId, threadName: m.params.name } }));
}
