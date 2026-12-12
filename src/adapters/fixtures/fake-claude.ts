// Stand-in for the claude CLI under the Agent SDK (stream-json both ways): answers every control request with
// success, and on each user message replays the next turn of FAKE_CLAUDE_TURN: a jsonl of SDK messages whose
// {"next": true} lines end turns (the last repeats); a {"sleep": ms} line waits. FAKE_CLAUDE_SESSION: the session id
// every message carries. FAKE_CLAUDE_LOG: a file each stdin message is appended to, a JSON line, after an {"argv"} line
// of the CLI's own arguments. FAKE_CLAUDE_REFUSE: a control request subtype answered with an error.
// A user text picks a turn of its own instead, which takes no turn of the file: "hang" waits for an interrupt, then
// ends as the CLI's interrupted turn does; "die" exits with 3; "bad" writes a line that is not JSON, then a short
// answer; "ask" asks can_use_tool for a Bash call and reports the call run (allow) or refused (deny); "plan" asks
// ExitPlanMode, and an allow's setMode is the CLI's next status.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const turns = (await Bun.file(join(import.meta.dir, process.env.FAKE_CLAUDE_TURN ?? "claude-turn.jsonl")).text()).trim().split(/^\{"next": ?true\}\n/m);
let n = 0;
const base = { session_id: "fake-claude-session", uuid: "00000000-0000-0000-0000-000000000000" };
const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const say = (x: object) => out({ ...base, ...x, ...(process.env.FAKE_CLAUDE_SESSION && { session_id: process.env.FAKE_CLAUDE_SESSION }) });
if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv: process.argv.slice(2) }) + "\n");

const replies = new Map<string, (r: any) => void>();
let interrupted = () => {};
const result = (x: object = {}) => say({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, duration_ms: 1, num_turns: 1, ...x });
const text = (t: string) => say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-fake", role: "assistant", model: "claude-haiku", content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: {} } });
const canUse = (id: string, tool_name: string, input: object) => {
  out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id: id, permission_suggestions: [] } });
  return new Promise<any>((r) => replies.set(id, r));
};
async function special(said: string, m: any) {
  if (said === "hang") {
    await new Promise<void>((r) => (interrupted = r));
    return result({ subtype: "error_during_execution", is_error: true, errors: ["[Request interrupted by user]"] });
  }
  if (said === "die") {
    say({ type: "user", isReplay: true, parent_tool_use_id: null, message: m.message }); // taken, then gone mid-turn
    await Bun.sleep(50);
    process.exit(3);
  }
  if (said === "bad") {
    process.stdout.write("this line is not JSON\n");
    text("hi");
    return result();
  }
  if (said === "ask") {
    const input = { command: "touch a.txt" };
    const r = (await canUse("toolu_ask", "Bash", input)).response;
    say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-ask", role: "assistant", model: "claude-haiku", content: [{ type: "tool_use", id: "toolu_ask", name: "Bash", input }], stop_reason: null, usage: {} } });
    const ok = r.behavior === "allow";
    say({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ask", content: ok ? "" : r.message, is_error: !ok }] } });
    text(ok ? "done" : "not done");
    return result();
  }
  if (said === "plan") {
    const r = (await canUse("toolu_plan", "ExitPlanMode", { plan: "1. Edit file" })).response;
    const mode = r.updatedPermissions?.find((u: { type: string }) => u.type === "setMode")?.mode;
    if (mode) say({ type: "system", subtype: "status", status: null, permissionMode: mode });
    text("ok");
    return result();
  }
}

for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (process.env.FAKE_CLAUDE_LOG && line.trim()) appendFileSync(process.env.FAKE_CLAUDE_LOG, line.trim() + "\n");
  if (m.type === "control_response") replies.get(m.response?.request_id)?.(m.response);
  if (m.type === "control_request" && m.request?.subtype === process.env.FAKE_CLAUDE_REFUSE) out({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "refused" } });
  // An initialize's mcpServers (the SDK's default delivery since 0.3.337) are confirmed, as Claude Code 2.1.326+ does:
  // without it the SDK ends the session as a CLI too old to read them.
  else if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { commands: [], models: [], agents: [], ...(m.request?.mcpServers && { mcp_servers_applied: true }) } } });
  if (m.type === "control_request" && m.request?.subtype === "interrupt") interrupted();
  if (m.type !== "user") continue;
  const c = m.message?.content;
  const said = typeof c === "string" ? c : c?.find?.((b: { type: string }) => b.type === "text")?.text;
  if (["hang", "die", "bad", "ask", "plan"].includes(said)) {
    void special(said, m);
    continue;
  }
  for (const l of turns[Math.min(n++, turns.length - 1)]!.trim().split("\n")) {
    const x = JSON.parse(l);
    if (x.sleep) await Bun.sleep(x.sleep);
    else say(x);
  }
}
