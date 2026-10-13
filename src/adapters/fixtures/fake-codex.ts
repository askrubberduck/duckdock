// Stand-in for `codex app-server` in bypass mode: answers the handshake, replays codex-turn.jsonl on turn/start.
import { join } from "node:path";

const turn = (await Bun.file(join(import.meta.dir, "codex-turn.jsonl")).text()).trim().split("\n").filter((l) => JSON.parse(l).id === undefined);
const results: Record<string, unknown> = { initialize: {}, "thread/start": { thread: { id: "th-1" } }, "turn/start": { turn: { id: "tu-1" } } };
for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (m.id === undefined) continue;
  console.log(JSON.stringify({ id: m.id, result: results[m.method] ?? {} }));
  if (m.method === "turn/start") for (const l of turn) console.log(l);
}
