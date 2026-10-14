// Stand-in for `codex app-server` in bypass mode: answers the handshake, replays codex-turn.jsonl on turn/start,
// pages model/list through codex-models.json, answers account/read and account/rateLimits/read from their fixtures.
import { join } from "node:path";

const turn = (await Bun.file(join(import.meta.dir, "codex-turn.jsonl")).text()).trim().split("\n").filter((l) => JSON.parse(l).id === undefined);
const pages: { nextCursor: string | null }[] = await Bun.file(join(import.meta.dir, "codex-models.json")).json();
const results: Record<string, unknown> = {
  initialize: {}, "thread/start": { thread: { id: "th-1" } }, "turn/start": { turn: { id: "tu-1" } },
  "account/read": await Bun.file(join(import.meta.dir, "codex-account.json")).json(),
  "account/rateLimits/read": await Bun.file(join(import.meta.dir, "codex-rate-limits.json")).json(),
};
for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (m.id === undefined) continue;
  const page = m.method === "model/list" && pages[m.params.cursor ? pages.findIndex((p) => p.nextCursor === m.params.cursor) + 1 : 0];
  console.log(JSON.stringify({ id: m.id, result: page || (results[m.method] ?? {}) }));
  if (m.method === "turn/start") for (const l of turn) console.log(l);
}
