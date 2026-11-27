// Stand-in for agy: `models` prints a listing; `acp` answers ACP over stdio. session/new makes s-1; session/resume of
// "gone" fails as agy's does. A prompt's text picks its turn: "hang" waits for session/cancel unechoed; "edit" replays
// antigravity-edit.jsonl (its permission asks wait for the answer; a cancel ends it at the next); "bad" sends an update not of agy's shape;
// "die" exits mid-turn; another text gets a short answer.
// FAKE_AGY_LOG: a file each request and answer from duckdock is appended to, as a JSON line.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "models") {
  console.error("Fetching available models...");
  console.log("gemini-4-argon-high\tGemini 4 Argon (High)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)");
  process.exit(0);
}
const log = (m: unknown) => process.env.FAKE_AGY_LOG && appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(m) + "\n");
const out = (m: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const update = (update: object) => out({ method: "session/update", params: { sessionId: "s-1", update } });
const answers = new Map<number | string, (r: unknown) => void>();
let cancel = () => {},
  cancelled = false;

async function prompt(id: number, text: string) {
  if (text === "hang") {
    await new Promise<void>((r) => (cancel = r));
    return out({ id, result: { stopReason: "cancelled" } });
  }
  if (text === "die") process.exit(3);
  if (text === "edit") {
    cancelled = false;
    cancel = () => {
      cancelled = true;
      for (const r of answers.values()) r(null);
    };
    const turn = (await Bun.file(join(import.meta.dir, "antigravity-edit.jsonl")).text()).trim().split("\n");
    for (const l of turn) {
      const m = JSON.parse(l);
      if (m.result) return out({ id, result: m.result });
      out(m);
      if (m.method === "session/request_permission") await new Promise((r) => answers.set(m.id, r));
      if (cancelled) return out({ id, result: { stopReason: "cancelled" } });
    }
  }
  if (text === "bad") update({ sessionUpdate: "tool_call", title: "no id" });
  update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi " } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "there" } });
  update({ sessionUpdate: "usage_update", used: 9000, size: 1048576 });
  out({ id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 5, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 17 } } });
}

for await (const line of console) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  log(m.method ? { method: m.method, params: m.params } : { answer: m.id, result: m.result });
  if (!m.method) {
    answers.get(m.id)?.(m.result);
    continue;
  }
  if (m.method === "session/cancel") cancel();
  else if (m.method === "session/prompt")
    void prompt(m.id, m.params.prompt.find((b: { type: string; text?: string }) => b.type === "text")?.text ?? "");
  else if (m.method === "session/new") out({ id: m.id, result: { sessionId: "s-1", models: { currentModelId: "gemini-4-argon-medium" } } });
  else if (m.method === "session/resume" && m.params.sessionId === "gone")
    out({ id: m.id, error: { code: -32603, message: "Failed to read session gone" } });
  else out({ id: m.id, result: m.method === "initialize" ? { protocolVersion: 1 } : {} });
}
