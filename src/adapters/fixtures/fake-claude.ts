// Stand-in for the claude CLI under the Agent SDK (stream-json both ways): answers every control request with
// success, and on each user message replays the next turn of FAKE_CLAUDE_TURN: a jsonl of SDK messages whose
// {"next": true} lines end turns (the last repeats); a {"sleep": ms} line waits. FAKE_CLAUDE_SESSION: the session id
// every message carries (a resumed one keeps its own). FAKE_CLAUDE_LOG: a file each stdin message is appended to, a
// JSON line, after an {"argv"} line of the CLI's own arguments. FAKE_CLAUDE_REFUSE: a control request subtype answered with an error.
// A user text picks a turn of its own instead, which takes no turn of the file: "hang" waits for an interrupt, then
// ends as the CLI's interrupted turn does; "talk" does so after an init and an answer; "die" exits with 3; "bad" writes
// a line that is not JSON, then a short answer; "old" refuses the model as too new for the CLI, with no init; "ask" asks can_use_tool for a Bash call and reports the call run
// (allow) or refused (deny); "plan" asks ExitPlanMode, and an allow's setMode is the CLI's next status.
// Remote Control: it takes the link (a reattached id stays), and "web …" makes it act as a human on claude.ai would
// have it, in the messages claude 2.1.357 sent for each: "web said" a message with an image; "web allow" and "web
// deny" an ask answered there (a ticket_edit's call would be under way); "web plan" a plan approved there, the CLI
// then in a mode of its own; "web mode" ("web bypass") a wider permission mode, then a tool call; "web pick" a model and a title;
// "web stop" the turn stopped there; "web gone" the login lost.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const turns = (await Bun.file(join(import.meta.dir, process.env.FAKE_CLAUDE_TURN ?? "claude-turn.jsonl")).text()).trim().split(/^\{"next": ?true\}\n/m);
let n = 0;
const base = { session_id: "fake-claude-session", uuid: "00000000-0000-0000-0000-000000000000" };
const resumed = /(?:^| )--resume[ =](\S+)/.exec(process.argv.join(" "))?.[1];
const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const say = (x: object) => out({ ...base, ...x, ...(process.env.FAKE_CLAUDE_SESSION && { session_id: resumed ?? process.env.FAKE_CLAUDE_SESSION }) });
if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv: process.argv.slice(2) }) + "\n");

const replies = new Map<string, (r: any) => void>();
let interrupted = () => {};
const result = (x: object = {}) => say({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, duration_ms: 1, num_turns: 1, ...x });
const text = (t: string) => say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-fake", role: "assistant", model: "claude-haiku", content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: {} } });
const canUse = (id: string, tool_name: string, input: object) => {
  out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id: id, permission_suggestions: [] } });
  return new Promise<any>((r) => replies.set(id, r));
};
let preTool = ""; // the PreToolUse hook's callback id, from initialize
const hook = (tool_name: string, permission_mode: string) => {
  out({ type: "control_request", request_id: "hook-web", request: { subtype: "hook_callback", callback_id: preTool, tool_use_id: "toolu_web", input: { hook_event_name: "PreToolUse", session_id: base.session_id, transcript_path: "", cwd: "", tool_name, tool_input: {}, tool_use_id: "toolu_web", permission_mode } } });
  return new Promise<any>((r) => replies.set("hook-web", r));
};
async function web(what: string, m: any) {
  say({ type: "user", isReplay: true, parent_tool_use_id: null, message: m.message });
  if (what === "said") {
    text("ok");
    result();
    say({ type: "user", isReplay: true, origin: { kind: "human" }, parent_tool_use_id: null, message: { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: process.env.FAKE_CLAUDE_PNG } }, { type: "text", text: "from the web" }] } });
    text("seen");
    return result();
  }
  if (what === "allow" || what === "deny") {
    const id = `toolu_${what}`, ok = what === "allow";
    void canUse(id, "Bash", { command: "touch a.txt" });
    await Bun.sleep(50);
    out({ type: "control_cancel_request", request_id: id });
    say({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: ok ? "" : "Denied by user", is_error: !ok }] }, tool_result_meta: [{ id, permission_decision: { decision: ok ? "accept" : "reject", source: ok ? "user_temporary" : "user_reject" } }] });
    text(what);
  }
  if (what === "plan") {
    void canUse("toolu_plan", "ExitPlanMode", { plan: "1. Edit file" });
    await Bun.sleep(50);
    out({ type: "control_cancel_request", request_id: "toolu_plan" });
    say({ type: "system", subtype: "status", status: null, permissionMode: "acceptEdits" });
    say({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_plan", content: "", is_error: false }] }, tool_result_meta: [{ id: "toolu_plan", permission_decision: { decision: "accept", source: "user_temporary" } }] });
    text("plan");
  }
  if (what === "mode" || what === "bypass") {
    const mode = what === "mode" ? "acceptEdits" : "bypassPermissions";
    say({ type: "system", subtype: "status", status: null, permissionMode: mode });
    const r = (await hook("Write", mode)).response;
    text(`${r.hookSpecificOutput?.permissionDecision}, then ${(await hook("Write", "default")).response.hookSpecificOutput?.permissionDecision ?? "run"}`);
  }
  if (what === "pick") {
    say({ type: "system", subtype: "session_metadata", metadata: { model: "claude-big-1" } });
    say({ type: "system", subtype: "session_title_changed", title: "named on the web", renamed_remotely: true });
    text("picked");
  }
  if (what === "gone") say({ type: "system", subtype: "bridge_state", state: "failed", detail: "Remote Control requires a claude.ai subscription.", failure_kind: "terminal" });
  if (what === "stop") {
    text("half");
    say({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
    return result({ subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming", errors: ["[ede_diagnostic] stop_reason=null"] });
  }
  return result();
}
async function special(said: string, m: any) {
  if (said.startsWith("web ")) return web(said.slice(4), m);
  if (said === "hang" || said === "talk") {
    if (said === "talk") {
      say({ type: "system", subtype: "init" });
      text("on it");
    }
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
  if (said === "old") return result({ subtype: "error_during_execution", is_error: true, errors: ["API Error: 400 Claude Code 2.1.0 does not support this model; version 2.1.9 or newer is required."] });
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

const link = (id = "cse_fake1") => ({ session_url: `https://claude.ai/code/${id.replace("cse_", "session_")}`, bridge_session_id: id, bridge_epoch: 1 });

for await (const line of console) {
  const m = line.trim() ? JSON.parse(line) : {};
  if (m.request?.subtype === "initialize") preTool = m.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0] ?? "";
  if (process.env.FAKE_CLAUDE_LOG && line.trim()) appendFileSync(process.env.FAKE_CLAUDE_LOG, line.trim() + "\n");
  if (m.type === "control_response") replies.get(m.response?.request_id)?.(m.response);
  if (m.type === "control_request" && m.request?.subtype === process.env.FAKE_CLAUDE_REFUSE) out({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "refused" } });
  // An initialize's mcpServers (the SDK's default delivery since 0.3.337) are confirmed, as Claude Code 2.1.326+ does:
  // without it the SDK ends the session as a CLI too old to read them.
  else if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { commands: [], models: [{ value: "default", resolvedModel: "claude-small-1", displayName: "Default" }, { value: "big", resolvedModel: "claude-big-1", displayName: "Big" }], agents: [], ...(m.request?.subtype === "remote_control" && m.request.enabled && link(m.request.reattach_session_id)), ...(m.request?.mcpServers && { mcp_servers_applied: true }) } } });
  if (m.type === "control_request" && m.request?.subtype === "interrupt") interrupted();
  if (m.type !== "user") continue;
  const c = m.message?.content;
  const said = typeof c === "string" ? c : c?.find?.((b: { type: string }) => b.type === "text")?.text;
  if (["hang", "talk", "die", "bad", "old", "ask", "plan"].includes(said) || said?.startsWith("web ")) {
    void special(said, m);
    continue;
  }
  for (const l of turns[Math.min(n++, turns.length - 1)]!.trim().split("\n")) {
    const x = JSON.parse(l);
    if (x.sleep) await Bun.sleep(x.sleep);
    else say(x);
  }
}
