// Stand-in for agy: `models` prints a listing; `acp` answers ACP over stdio. session/new makes s-1; session/resume of
// "gone" fails as agy's does. A prompt's text picks its turn: "hang" waits for session/cancel unechoed; "edit" replays
// antigravity-edit.jsonl (its permission asks wait for the answer; a cancel ends it at the next); "bad" sends an update not of agy's shape;
// "die" exits mid-turn; "stale model" answers agy's unknown-model-key text; another text gets a short answer.
// FAKE_AGY_LOG: a file each request and answer from duckdock is appended to, as a JSON line.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
// agy's listing: a model once for each thinking level, and one without a level.
const MODELS = [
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"],
  ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)"],
];
if (args[0] === "models") {
  console.error("Fetching available models...");
  console.log(MODELS.map((m) => m.join("\t")).join("\n"));
  process.exit(0);
}
const log = (m: unknown) => process.env.FAKE_AGY_LOG && appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(m) + "\n");
const out = (m: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const update = (update: object) => out({ method: "session/update", params: { sessionId: "s-1", update } });
const answers = new Map<number | string, (r: unknown) => void>();
let cancel = () => {},
  cancelled = false;

async function askPerm(id: string, toolCall: object) {
  out({
    id,
    method: "session/request_permission",
    params: {
      sessionId: "s-1",
      toolCall,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  await new Promise((r) => answers.set(id, r));
}

if (process.argv.includes("/usage")) {
  const reset = process.env.FAKE_AGY_RESET;
  out({ status: "SUCCESS", command: { data: { groups: [
    ...(reset ? [{ name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0, reset_time: reset }] }] : []),
    { name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 0, reset_time: "2099-01-01T00:00:00Z" }] },
  ] } } });
  process.exit(0);
}

async function prompt(id: number, text: string) {
  if (text === "limit") return out({ id, error: { code: 429, message: "Too many requests" } });
  if (text === "quota") {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 18m4s." } });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  if (text === "stale model") {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M533: model not found" } });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  if (text === "hang") {
    await new Promise<void>((r) => (cancel = r));
    return out({ id, result: { stopReason: "cancelled" } });
  }
  if (text === "die") {
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } }); // taken, then gone mid-turn
    await Bun.sleep(50);
    process.exit(3);
  }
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
  if (text === "plan" || text === "plan-cancel") {
    const callId = text === "plan" ? "c-plan-1" : "c-plan-cancel";
    const rawInput = {
      Path: "/brain/plan.md",
      Content: "fallback",
      ArtifactMetadata: { RequestFeedback: true, UserFacing: true, Summary: "Plan" },
    };
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    update({ sessionUpdate: "tool_call", toolCallId: callId, name: "write_file", kind: "edit", status: "in_progress", rawInput });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: callId,
      name: "write_file",
      kind: "edit",
      status: "completed",
      rawInput,
      content: [{ type: "diff", path: "/brain/plan.md", newText: "# Plan\n1. Edit file" }],
    });
    return out({ id, result: { stopReason: text === "plan" ? "end_turn" : "cancelled" } });
  }
  if (text === "plan-revise") {
    const rawInput = { Path: "/brain/plan.md", Target: "Edit", Replacement: "Update" };
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    update({ sessionUpdate: "tool_call", toolCallId: "c-plan-2", name: "edit_file", kind: "edit", status: "in_progress", rawInput });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "c-plan-2",
      name: "edit_file",
      kind: "edit",
      status: "completed",
      rawInput,
      content: [{ type: "diff", path: "/brain/plan.md", oldText: "# Plan\n1. Edit file", newText: "# Plan\n1. Update file" }],
    });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  if (text === "plan-walkthrough") {
    const rawInput = {
      Path: "/brain/plan.md",
      Content: "Walkthrough",
      ArtifactMetadata: { RequestFeedback: false, UserFacing: true },
    };
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    update({ sessionUpdate: "tool_call", toolCallId: "c-walk", name: "write_file", kind: "edit", status: "completed", rawInput, content: [{ type: "diff", path: "/brain/plan.md", newText: "Walkthrough" }] });
    return out({ id, result: { stopReason: "end_turn" } });
  }
  if (text === "plan-perms") {
    cancelled = false;
    cancel = () => {
      cancelled = true;
      for (const r of answers.values()) r(null);
    };
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    const reqs: [string, object][] = [
      ["p-read", { toolCallId: "t-read", name: "read_file", kind: "read", status: "pending", rawInput: { Path: "/home/me/.agents/skills/x/SKILL.md" } }],
      ["p-mcp", { toolCallId: "t-mcp", name: "mcp_duckdock_ticket_get", kind: "other", status: "pending", rawInput: { key: "DD-1" } }],
      ["p-edit", { toolCallId: "t-edit", name: "edit_file", kind: "edit", status: "pending", rawInput: { Path: "/repo/a.ts", Target: "a", Replacement: "b" } }],
      ["p-cmd", { toolCallId: "t-cmd", name: "run_command", kind: "execute", status: "pending", rawInput: { CommandLine: process.env.FAKE_AGY_CMD ?? "ls -la" } }],
    ];
    for (const [reqId, tc] of reqs) {
      await askPerm(reqId, tc);
      if (cancelled) return out({ id, result: { stopReason: "cancelled" } });
    }
    return out({ id, result: { stopReason: "end_turn" } });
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
  else if (m.method === "session/resume" && m.params.sessionId === "gone")
    out({ id: m.id, error: { code: -32603, message: "Failed to read session gone" } });
  // as agy 1.5.30, both list the models; FAKE_AGY_NO_MODELS: none
  else if (m.method === "session/new" || m.method === "session/resume") out({
      id: m.id,
      result: {
        sessionId: m.params.sessionId ?? "s-1",
        ...(!process.env.FAKE_AGY_NO_MODELS && {
          models: { currentModelId: "gemini-4-argon-high", availableModels: MODELS.map(([modelId, name]) => ({ modelId, name })) },
        }),
      },
    });
  else if (m.method === "session/set_mode" && process.env.FAKE_AGY_FAIL_MODE === m.params.modeId)
    out({ id: m.id, error: { code: -32603, message: "mode switch refused" } });
  else if (m.method === "initialize") {
    const delay = Number(process.env.FAKE_AGY_DELAY_INIT_MS || 0);
    if (delay > 0) await Bun.sleep(delay);
    out({ id: m.id, result: { protocolVersion: 1 } });
  } else out({ id: m.id, result: {} });
}
