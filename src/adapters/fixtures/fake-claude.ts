// Stand-in for the claude CLI under the Agent SDK (stream-json both ways): answers every control request with
// success, and on each user message replays the next turn of FAKE_CLAUDE_TURN: a jsonl of SDK messages whose
// {"next": true} lines end turns (the last repeats); a {"sleep": ms} line waits. FAKE_CLAUDE_SESSION: the session id
// every message carries. FAKE_CLAUDE_LOG: a file each stdin message is appended to, a JSON line. FAKE_CLAUDE_REFUSE:
// a control request subtype answered with an error.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const turns = (await Bun.file(join(import.meta.dir, process.env.FAKE_CLAUDE_TURN ?? "claude-turn.jsonl")).text()).trim().split(/^\{"next": ?true\}\n/m);
let n = 0;
const base = { session_id: "fake-claude-session", uuid: "00000000-0000-0000-0000-000000000000" };
const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (process.env.FAKE_CLAUDE_LOG && line.trim()) appendFileSync(process.env.FAKE_CLAUDE_LOG, line.trim() + "\n");
  if (m.type === "control_request" && m.request?.subtype === process.env.FAKE_CLAUDE_REFUSE) out({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "refused" } });
  else if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { commands: [], models: [], agents: [] } } });
  if (m.type !== "user") continue;
  for (const l of turns[Math.min(n++, turns.length - 1)]!.trim().split("\n")) {
    const x = JSON.parse(l);
    if (x.sleep) await Bun.sleep(x.sleep);
    else out({ ...base, ...x, ...(process.env.FAKE_CLAUDE_SESSION && { session_id: process.env.FAKE_CLAUDE_SESSION }) });
  }
}
