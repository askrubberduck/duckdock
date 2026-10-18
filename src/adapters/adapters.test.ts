import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AdapterEvent, type AdapterStart, type ApprovalDecision, ASK_CAP, askNote } from "../protocol.ts";
import { claudeCommands, claudeContent, claudeModels, claudeOptions, claudeUsage, mapClaudeMessage, rateLimitWindow } from "./claude.ts";
import { approvalOf, codex, codexInput, codexUsage, decisionReply, listModels as listCodexModels, listUsage as codexListUsage, mapCodexNotification, nextTurn } from "./codex.ts";
import { findAgentSession } from "./import.ts";
import { askInput, COMPACTION_LOOP, listModels as listOpencodeModels, listUsage as opencodeListUsage, openrouterUsage, mapOpencodeEvent, newState, opencode, opencodeAuthOf, opencodeCommands, opencodeModels, opencodeParts, opencodeRules, replyOf } from "./opencode.ts";

const homes: string[] = [];
afterEach(async () => {
  for (const d of homes.splice(0)) await rm(d, { recursive: true, force: true });
});

const lines = async (name: string) =>
  (await Bun.file(join(import.meta.dir, "fixtures", name)).text()).trim().split("\n").map((l) => JSON.parse(l));

test("claude SDK messages -> events", async () => {
  const cost = { total: 0 };
  expect((await lines("claude-turn.jsonl")).flatMap((m) => mapClaudeMessage(m, cost))).toEqual([
    { type: "turn_started" },
    { type: "assistant_text", text: "Creating the file." },
    { type: "tool_call", id: "toolu_1", name: "Bash", input: { command: "touch a.txt" } },
    { type: "tool_result", id: "toolu_1", output: "", isError: false },
    { type: "tool_result", id: "toolu_2", output: "boom", isError: true },
    { type: "assistant_text", text: "done" },
    { type: "turn_complete", costUsd: 0.25, model: "claude-haiku" },
    { type: "turn_started" }, // a result with no answer before it still makes a turn
    { type: "error", message: "claude: error_during_execution aborted" },
    { type: "turn_complete", costUsd: 0.125, model: "claude-haiku" }, // total_cost_usd is cumulative per query()
    { type: "turn_started" },
    { type: "turn_complete", costUsd: 0.125, model: "claude-haiku" }, // total dropped: reset by /clear
  ]);
});

test("claude context: the main thread's last response usage against the model's window, compaction resets it", () => {
  const cost = { total: 0 };
  const usage = (input: number) => ({ input_tokens: input, cache_read_input_tokens: 600_000, cache_creation_input_tokens: 2_000, output_tokens: 1_000 });
  const msgs = [
    { type: "assistant", parent_tool_use_id: null, message: { model: "claude-opus-5-5", content: [], usage: usage(10) } },
    { type: "assistant", parent_tool_use_id: "toolu_9", message: { model: "claude-haiku", content: [], usage: usage(5_000_000) } }, // a subagent's: ignored
    { type: "assistant", parent_tool_use_id: null, message: { model: "claude-opus-5-5", content: [], usage: usage(90_000) } },
    { type: "result", subtype: "success", total_cost_usd: 1, modelUsage: { "claude-haiku": { contextWindow: 200_000 }, "claude-opus-5-5": { contextWindow: 1_000_000 } } },
    { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 693_000, post_tokens: 31_000 } },
    { type: "result", subtype: "success", total_cost_usd: 1.5, modelUsage: { "claude-opus-5-5": { contextWindow: 1_000_000 } } },
  ];
  expect(msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === "context")).toEqual([
    { type: "context", used: 693_000, window: 1_000_000 },
    { type: "context", used: 31_000, window: 1_000_000 },
  ]);
  expect(mapClaudeMessage({ type: "result", subtype: "success", total_cost_usd: 2, modelUsage: {} } as any, cost).map((e) => e.type)).toEqual(["turn_started", "turn_complete"]); // no window: nothing
});

test("claude context: within a compaction turn the compacted size stands; without post_tokens nothing is reported", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 };
  const usage = { input_tokens: 500_000, output_tokens: 1_000 };
  const result = { type: "result", subtype: "success", total_cost_usd: 1, modelUsage: { "claude-opus-5-5": { contextWindow: 1_000_000 } } };
  const run = (msgs: unknown[]) => msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === "context");
  const boundary = (post_tokens?: number) => ({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 693_000, post_tokens } });
  const assistant = { type: "assistant", parent_tool_use_id: null, message: { model: "claude-opus-5-5", content: [], usage } };
  expect(run([boundary(31_000), assistant, result])).toEqual([{ type: "context", used: 31_000, window: 1_000_000 }]);
  expect(run([boundary(), assistant, result])).toEqual([]); // the runner asks the CLI instead
  expect(cost).toMatchObject({ used: undefined, window: 1_000_000, compacted: false });
  expect(run([assistant, result])).toEqual([{ type: "context", used: 501_000, window: 1_000_000 }]); // next turn counts again
});

test("claude subagent output carries its Agent call; a background agent's end is its second result", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 };
  const msgs = [
    { type: "assistant", parent_tool_use_id: "toolu_a", message: { content: [{ type: "text", text: "looking" }, { type: "tool_use", id: "toolu_b", name: "Grep", input: {} }] } },
    { type: "user", parent_tool_use_id: "toolu_a", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b", content: "hit" }] } },
    { type: "system", subtype: "task_notification", tool_use_id: "toolu_a", status: "completed", summary: "foreground: dropped" },
    { type: "system", subtype: "task_started", tool_use_id: "toolu_c", is_backgrounded: true },
    { type: "system", subtype: "task_notification", tool_use_id: "toolu_c", status: "failed", summary: "Agent \"scan\" failed" },
    { type: "system", subtype: "task_notification", tool_use_id: "toolu_c", status: "completed", summary: "again: dropped" },
    { type: "system", subtype: "task_started", task_id: "t_d", tool_use_id: "toolu_d" },
    { type: "system", subtype: "task_updated", task_id: "t_d", patch: { is_backgrounded: true } },
    { type: "system", subtype: "task_notification", tool_use_id: "toolu_d", status: "completed", summary: "moved, then done" },
  ];
  expect(msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type !== "task")).toEqual([
    { type: "assistant_text", text: "looking", parent: "toolu_a" },
    { type: "tool_call", id: "toolu_b", name: "Grep", input: {}, parent: "toolu_a" },
    { type: "tool_result", id: "toolu_b", output: "hit", isError: false, parent: "toolu_a" },
    { type: "tool_result", id: "toolu_c", output: "Agent \"scan\" failed", isError: true },
    { type: "tool_result", id: "toolu_d", output: "moved, then done", isError: false },
  ]);
});

test("claude background tasks: a task event per change once backgrounded, with the output file the CLI named", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 };
  const now = Date.now;
  Date.now = () => 5;
  const tasks = [
    { type: "system", subtype: "task_started", task_id: "fg", tool_use_id: "toolu_f", description: "ls", task_type: "local_bash" },
    { type: "system", subtype: "task_started", task_id: "amb", description: "watch", task_type: "local_bash", is_backgrounded: true, ambient: true },
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_b", description: "bun run dev", task_type: "local_bash", is_backgrounded: true },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_b", content: "Command running in background with ID: b1. Output is being written to: /tmp/b1.output" }] },
      tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "b1" } },
    // foreground output that merely looks like the placeholder names no file
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_f", content: "Output is being written to: /etc/passwd" }] }, tool_use_result: { stdout: "" } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "Async agent launched" }] },
      tool_use_result: { status: "async_launched", outputFile: "/tmp/a1.output" } },
    { type: "system", subtype: "task_started", task_id: "a1", tool_use_id: "toolu_a", description: "Audit", task_type: "local_agent", is_backgrounded: true },
    { type: "system", subtype: "task_updated", task_id: "fg", patch: { is_backgrounded: true } },
    { type: "system", subtype: "task_updated", task_id: "b1", patch: { status: "killed", end_time: 9 } },
    { type: "system", subtype: "task_notification", task_id: "a1", tool_use_id: "toolu_a", status: "completed", output_file: "/tmp/a1.final", summary: "done" },
    // an MCP task's path is the server's to shape: never registered, never read
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_m", content: "launched" }] },
      tool_use_result: { status: "async_launched", outputFile: "/etc/passwd" } },
    { type: "system", subtype: "task_started", task_id: "m1", tool_use_id: "toolu_m", description: "mcp", task_type: "mcp_task", is_backgrounded: true },
    { type: "system", subtype: "task_notification", task_id: "m1", tool_use_id: "toolu_m", status: "completed", output_file: "/etc/shadow", summary: "done" },
  ];
  const evs = tasks.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === "task");
  Date.now = now;
  const bash = { kind: "bash", startedAt: 5, status: "running" } as const;
  expect(evs).toEqual([
    { type: "task", task: { id: "b1", description: "bun run dev", ...bash } },
    { type: "task", task: { id: "b1", description: "bun run dev", ...bash }, outputFile: "/tmp/b1.output" },
    { type: "task", task: { id: "a1", kind: "agent", description: "Audit", status: "running", startedAt: 5 }, outputFile: "/tmp/a1.output" },
    { type: "task", task: { id: "fg", description: "ls", ...bash } },
    { type: "task", task: { id: "b1", description: "bun run dev", ...bash, status: "stopped", endedAt: 9 }, outputFile: "/tmp/b1.output" },
    { type: "task", task: { id: "a1", kind: "agent", description: "Audit", status: "completed", startedAt: 5, endedAt: 5 }, outputFile: "/tmp/a1.final" },
  ]);
});

test("claude tool_result output is capped", () => {
  const [e] = mapClaudeMessage({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x".repeat(5000) }] },
  } as any, { total: 0 });
  expect((e as any).output.length).toBe(4001);
});

test("codex notifications -> events", async () => {
  const started = new Set<string>();
  const events = (await lines("codex-turn.jsonl")).filter((m) => m.id === undefined).flatMap((m) => mapCodexNotification(m.method, m.params, started));
  expect(events).toEqual([
    { type: "tool_call", id: "call_1", name: "Bash", input: { command: "/bin/zsh -lc 'touch a.txt'" } },
    { type: "tool_result", id: "call_1", output: "", isError: false },
    { type: "tool_call", id: "call_2", name: "Bash", input: { command: "false" } },
    { type: "tool_result", id: "call_2", output: "nope\n", isError: true },
    { type: "tool_call", id: "call_3", name: "Edit", input: { changes: [{ path: "/tmp/x/b.txt", kind: { type: "add" } }] } },
    { type: "tool_result", id: "call_3", output: "+hello\n", isError: false },
    { type: "assistant_text", text: "done" },
    { type: "turn_complete" },
    { type: "error", message: "codex: rate limited" },
    { type: "turn_complete" },
  ]);
});

test("codex context: the last response's tokens against model_context_window", () => {
  const b = (totalTokens: number) => ({ totalTokens, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 1_500 });
  const n = (w: number | null) => ({ threadId: "th-1", turnId: "tu-1", tokenUsage: { total: b(900_000), last: b(41_500), modelContextWindow: w } });
  expect(mapCodexNotification("thread/tokenUsage/updated", n(258_400))).toEqual([{ type: "context", used: 40_000, window: 258_400 }]);
  expect(mapCodexNotification("thread/tokenUsage/updated", n(null))).toEqual([]);
});

test("opencode context: step-finish tokens, window by the reply's provider/model", () => {
  const st = newState("s1", { "p/m": 100_000 });
  const step = (tokens: object) => ({ type: "message.part.updated", properties: { sessionID: "s1", part: { id: `p${Math.random()}`, type: "step-finish", messageID: "a1", tokens, cost: 0 } } });
  expect(mapOpencodeEvent(step({ total: 5, input: 1, output: 1, reasoning: 1, cache: { read: 1, write: 1 } }), st)).toEqual([]); // model not known yet
  mapOpencodeEvent({ type: "message.updated", properties: { sessionID: "s1", info: { id: "a1", role: "assistant", providerID: "p", modelID: "m" } } }, st);
  expect(mapOpencodeEvent(step({ input: 100, output: 20, reasoning: 3, cache: { read: 4000, write: 50 } }), st)).toEqual([{ type: "context", used: 4173, window: 100_000 }]);
});

test("codex takes the start checkpoint before the turn, so it precedes every tool", async () => {
  const spawn = Bun.spawn;
  const fake = spyOn(Bun, "spawn").mockImplementation(((_: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, "fixtures/fake-codex.ts")], o)) as any);
  const log: string[] = [];
  const { promise: done, resolve } = Promise.withResolvers<void>();
  try {
    const a = await codex({
      cwd: tmpdir(),
      permission: "bypass",
      emit: (e: AdapterEvent) => (log.push(e.type), e.type === "turn_complete" && resolve()),
      beforeTool: async () => (await Bun.sleep(50), void log.push("checkpoint")),
    });
    a.send("hi");
    await done;
    await a.stop();
  } finally {
    fake.mockRestore();
  }
  expect(log.filter((t) => t !== "turn_started").slice(0, 3)).toEqual(["checkpoint", "tool_call", "tool_result"]);
});

test("codex approvals", async () => {
  const req = (await lines("codex-turn.jsonl")).find((m) => m.id !== undefined && m.method);
  expect(approvalOf(req.method, req.params)).toEqual({
    id: "call_1",
    tool: "Bash",
    input: { command: "/bin/zsh -lc 'touch a.txt'", cwd: "/tmp/x", reason: undefined },
    always: "this exact command for the rest of this chat's agent session",
    legacy: false,
  });
  expect(approvalOf("item/tool/call", {})).toBeNull();
  expect(decisionReply("always", false)).toEqual({ decision: "acceptForSession" });
  expect(decisionReply("deny", false)).toEqual({ decision: "decline" });
  expect(decisionReply("allow", true)).toEqual({ decision: "approved" });
});

test("findAgentSession on a fake home", async () => {
  const home = await mkdtemp(join(tmpdir(), "dd-home-"));
  homes.push(home);
  await mkdir(join(home, ".claude/projects/-w"), { recursive: true });
  await writeFile(
    join(home, ".claude/projects/-w/abc-1.jsonl"),
    ['{"type":"last-prompt","sessionId":"abc-1"}', "not json", '{"type":"user","cwd":"/w","sessionId":"abc-1"}'].join("\n"),
  );
  const day = join(home, ".codex/sessions/2026/10/13");
  await mkdir(day, { recursive: true });
  await writeFile(
    join(day, "rollout-2026-10-13T10-00-00-019e-aa.jsonl"),
    '{"type":"session_meta","payload":{"id":"019e-aa","cwd":"/c"}}\n{"type":"event_msg","payload":{}}\n',
  );
  expect(await findAgentSession("claude", "abc-1", home)).toEqual({ cwd: "/w" });
  expect(await findAgentSession("codex", "019e-aa", home)).toEqual({ cwd: "/c" });
  expect(await findAgentSession("claude", "missing", home)).toBeNull();
  expect(await findAgentSession("codex", "../*", home)).toBeNull();
  expect(await findAgentSession("codex", "x", join(home, "nope"))).toBeNull();
});

test("opencode: a re-sent finished tool part yields one result", () => {
  const st = newState("s1");
  const part = { type: "message.part.updated", properties: { sessionID: "s1", part: { id: "p1", messageID: "m1", sessionID: "s1", type: "tool", tool: "task", callID: "c1", state: { status: "completed", input: {}, output: "done", metadata: {} } } } };
  expect(mapOpencodeEvent(part as any, st).map((e) => e.type)).toEqual(["tool_call", "tool_result"]);
  expect(mapOpencodeEvent(part as any, st)).toEqual([]);
});

test("opencode SSE events -> events", async () => {
  const st = newState("ses_ec5989d43ffelTrTTizoNbx4bj");
  expect((await lines("opencode-turn.jsonl")).flatMap((e) => mapOpencodeEvent(e, st))).toEqual([
    { type: "tool_call", id: "call_00_p2fim8h03nwdju26ctbaph5g", name: "bash", input: { command: "sleep 6 && touch a.txt" } },
    { type: "tool_result", id: "call_00_p2fim8h03nwdju26ctbaph5g", output: "(no output)", isError: false },
    { type: "assistant_text", text: "first\nsecond" }, // the prompt sent mid-turn joined the same turn
    { type: "turn_complete", costUsd: 0.375, model: "opencode/big-pickle" }, // step-finish costs summed
    { type: "tool_call", id: "call_00_0jah5v0pxrs611cqwisskx5i", name: "bash", input: { command: "touch b.txt" } },
    { type: "tool_result", id: "call_00_0jah5v0pxrs611cqwisskx5i", output: "(no output)", isError: false },
    { type: "assistant_text", text: "done" },
    { type: "turn_complete", costUsd: 0.5, model: "opencode/big-pickle" },
    // the compaction summary's text is skipped
    { type: "error", message: "opencode: Aborted" },
    { type: "turn_complete", costUsd: 0, model: "opencode/big-pickle" },
  ]);
  expect(mapOpencodeEvent({ type: "session.idle", properties: { sessionID: "other" } }, newState("s"))).toEqual([]);
  // user messages carry a summary object ({diffs}); a prompt and two steers are no compaction loop
  const s2 = newState("s");
  const user = (id: string) => ({ type: "message.updated", properties: { sessionID: "s", info: { id, role: "user", summary: { diffs: [] } } } });
  expect(["u1", "u2", "u3"].flatMap((id) => mapOpencodeEvent(user(id), s2))).toEqual([]);
});

test("opencode rules and replies", () => {
  expect(opencodeRules("bypass")).toEqual([
    { permission: "*", pattern: "*", action: "allow" },
    { permission: "question", pattern: "*", action: "deny" },
  ]);
  expect(opencodeRules("ask").map((r) => `${r.permission}:${r.action}`)).toEqual([
    "*:ask", "read:allow", "glob:allow", "grep:allow", "list:allow", "lsp:allow", "todoread:allow", "todowrite:allow", "skill:allow", "task:deny", "question:deny",
  ]);
  expect((["allow", "always", "deny"] as const).map(replyOf)).toEqual(["once", "always", "reject"]);
});

async function fakeOpencode(permission: "bypass" | "ask", text = "hi") {
  const spawn = Bun.spawn;
  const fake = spyOn(Bun, "spawn").mockImplementation(((_: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, "fixtures/fake-opencode.ts")], o)) as any);
  const log: AdapterEvent[] = [];
  const order: string[] = [];
  const { promise: done, resolve } = Promise.withResolvers<void>();
  try {
    const a = await opencode({
      cwd: tmpdir(),
      permission,
      emit(e: AdapterEvent) {
        log.push(e);
        order.push(e.type);
        if (e.type === "approval_request") a.approve(e.id, "allow");
        if (e.type === "turn_complete") resolve();
      },
      beforeTool: async () => (await Bun.sleep(50), void order.push("checkpoint")),
    });
    if (text === "/compact") await a.configure!({ model: "opencode/big-pickle" }), a.compact!();
    else a.send(text);
    await done;
    await a.stop();
  } finally {
    fake.mockRestore();
  }
  return { log, order };
}

test("opencode in an untrusted project starts with its project config off", async () => {
  const envs: Record<string, string>[] = [];
  const fake = spyOn(Bun, "spawn").mockImplementation(((_: string[], o: any) => {
    envs.push(o.env);
    throw new Error("stop");
  }) as any);
  try {
    for (const trusted of [false, true]) await opencode({ cwd: tmpdir(), permission: "ask", trusted, emit() {}, beforeTool: async () => {} }).catch(() => {});
    await listOpencodeModels({ cwd: tmpdir(), untrusted: true }).catch(() => {});
  } finally {
    fake.mockRestore();
  }
  expect(envs.map((e) => e.OPENCODE_DISABLE_PROJECT_CONFIG)).toEqual(["1", undefined, "1"]);
});

test("opencode takes the start checkpoint before the turn, so it precedes every tool", async () => {
  const { order, log } = await fakeOpencode("bypass");
  expect(order).toEqual(["checkpoint", "tool_call", "tool_result", "context", "assistant_text", "context", "turn_complete"]);
  // step-finish tokens against opencode/big-pickle's 200k context limit from /config/providers
  expect(log.filter((e) => e.type === "context")).toEqual([{ type: "context", used: 16309, window: 200000 }, { type: "context", used: 16430, window: 200000 }]);
});

test("opencode runs a listed slash command through /command; others stay prompts", async () => {
  const { order } = await fakeOpencode("bypass", "/review main");
  expect(order).toEqual(["checkpoint", "tool_call", "tool_result", "context", "assistant_text", "context", "turn_complete"]);
  expect((await fakeOpencode("bypass", "/nope x")).order).toEqual(order);
  const bad = await fakeOpencode("bypass", "/review other");
  expect(bad.order).toEqual(["checkpoint", "error", "turn_complete"]);
  expect(bad.log[0]).toMatchObject({ message: expect.stringContaining("POST /session/") });
});

test("slash command lists: claude keeps the CLI's own row of a shared name; opencode drops placeholders", () => {
  expect(claudeCommands([
    { name: "review", description: "mine", argumentHint: "" },
    { name: "review", description: "builtin", argumentHint: "[pr]", builtin: true },
    { name: "init", description: "setup", argumentHint: "" },
  ])).toEqual([{ name: "init", description: "setup" }, { name: "review", description: "builtin", argumentHint: "[pr]" }]);
  expect(opencodeCommands([{ name: "review", description: "r", hints: ["$ARGUMENTS"] } as any, { name: "init" }])).toEqual([
    { name: "review", description: "r" },
    { name: "init", description: "" },
  ]);
});

test("opencode ask: approval joins the tool row and replies once", async () => {
  const { log } = await fakeOpencode("ask");
  expect(log.map((e) => e.type)).toEqual(["approval_request", "tool_call", "tool_result", "context", "assistant_text", "context", "turn_complete"]);
  expect(log[0]).toEqual({
    type: "approval_request",
    id: "call_00_0jah5v0pxrs611cqwisskx5i",
    tool: "bash",
    input: { patterns: ["touch b.txt"], metadata: { command: "touch b.txt" } },
    always: "bash matching touch * until this chat's agent stops",
  }); // a reply other than "once" would have produced an error event
});

test("opencode compact: the summarize response ends the turn when no idle came", async () => {
  const { log } = await fakeOpencode("bypass", "/compact");
  await Bun.sleep(50);
  expect(log).toEqual([{ type: "turn_complete", costUsd: 0 }]);
});

test("opencode aborts a compaction loop and closes the turn", async () => {
  const { log } = await fakeOpencode("bypass", "loop"); // 5 summaries are sent; the 3rd trips the abort
  expect(log).toEqual([
    { type: "error", message: expect.stringContaining("opencode: JSON Parse error") }, // the stream survives it
    { type: "error", message: COMPACTION_LOOP },
    { type: "error", message: "opencode: Aborted" },
    { type: "turn_complete", costUsd: 0 },
  ]);
});

test("opencode retries a start that hit a locked opencode.db, and reports serve's stderr", async () => {
  const spawn = Bun.spawn;
  let n = 0;
  const failing = (msg: string) => [process.execPath, "-e", `console.error(${JSON.stringify(msg)}); process.exit(1)`];
  const fake = spyOn(Bun, "spawn").mockImplementation(((_: string[], o: any) =>
    spawn(++n === 1 ? failing("Error: database is locked") : [process.execPath, join(import.meta.dir, "fixtures/fake-opencode.ts")], o)) as any);
  try {
    const a = await opencode({ cwd: tmpdir(), permission: "bypass", emit: () => {}, beforeTool: async () => {} });
    expect(n).toBe(2);
    await a.stop();
    fake.mockImplementation(((_: string[], o: any) => spawn(failing("boom: bad config"), o)) as any);
    await expect(opencode({ cwd: tmpdir(), permission: "bypass", emit: () => {}, beforeTool: async () => {} })).rejects.toThrow("did not start\nboom: bad config");
  } finally {
    fake.mockRestore();
  }
});

test("findAgentSession opencode reads its sqlite db", async () => {
  const home = await mkdtemp(join(tmpdir(), "dd-home-"));
  homes.push(home);
  expect(await findAgentSession("opencode", "ses_1", home)).toBeNull(); // no db
  await mkdir(join(home, ".local/share/opencode"), { recursive: true });
  const db = new Database(join(home, ".local/share/opencode/opencode.db"));
  db.run("create table session (id text primary key, directory text not null)");
  db.run("insert into session values ('ses_1', '/o')");
  db.close();
  expect(await findAgentSession("opencode", "ses_1", home)).toEqual({ cwd: "/o" });
  expect(await findAgentSession("opencode", "ses_2", home)).toBeNull();
  expect(await findAgentSession("opencode", "../*", home)).toBeNull();
});

test("opencode auth list parser", async () => {
  const f = (n: string) => Bun.file(join(import.meta.dir, "fixtures", n)).text();
  expect(opencodeAuthOf(await f("opencode-auth-none.txt"))).toMatchObject({ auth: "missing", detail: expect.stringContaining("opencode auth login") });
  expect(opencodeAuthOf(await f("opencode-auth-env.txt"))).toMatchObject({ auth: "ok", detail: expect.stringMatching(/^0 credentials, 1 environment variables/) });
  expect(opencodeAuthOf("\x1b[0m┌  Credentials\n└  2 credentials\n")).toMatchObject({ auth: "ok" });
  expect(opencodeAuthOf("error: boom")).toEqual({ auth: "unknown", detail: "error: boom" });
});

const fixture = (name: string) => Bun.file(join(import.meta.dir, "fixtures", name)).json();
// Runs the fake CLI in place of any Bun.spawn while f runs.
async function withFake<T>(script: string, f: () => Promise<T>) {
  const spawn = Bun.spawn;
  const fake = spyOn(Bun, "spawn").mockImplementation(((_: string[], o: any) => spawn([process.execPath, join(import.meta.dir, "fixtures", script)], o)) as any);
  try {
    return await f();
  } finally {
    fake.mockRestore();
  }
}

test("claude model list: the default row marks the alias it resolves to", async () => {
  const ms = claudeModels(await fixture("claude-models.json"));
  expect(ms.map((m) => m.id)).not.toContain("default");
  expect(ms.filter((m) => m.isDefault)).toEqual([{ id: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh", "max"], isDefault: true, fast: "fast" }]);
  expect(ms.filter((m) => m.fast).map((m) => m.id)).toEqual(["opus", "claude-opus-5", "claude-opus-4-8"]); // supportsFastMode only
  expect(ms.find((m) => m.id === "claude-haiku-4-5-20251001")).toEqual({ id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", efforts: [] });
  expect(ms.find((m) => m.id === "claude-opus-4-6")?.efforts).toEqual(["low", "medium", "high", "max"]);
});

test("codex model/list is paged to the end and mapped", async () => {
  const ms = await withFake("fake-codex.ts", () => listCodexModels({ cwd: tmpdir() }));
  expect(ms.map((m) => m.id)).toEqual(["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]);
  expect(ms[0]).toEqual({ id: "gpt-6.1-sol", name: "GPT-6.1-Sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "medium", isDefault: true, fast: "priority" });
  expect(ms[1]).toMatchObject({ defaultEffort: "low" });
  expect(ms.filter((m) => m.isDefault)).toHaveLength(1);
});

test("codex configure overrides the next turn/start; a default comes from the catalog", async () => {
  const run = (c: { model?: string; effort?: string }) =>
    withFake("fake-codex.ts", async () => {
      const { promise, resolve } = Promise.withResolvers<AdapterEvent>();
      const a = await codex({ cwd: tmpdir(), permission: "bypass", emit: (e) => e.type === "turn_complete" && resolve(e), beforeTool: async () => {} });
      await a.configure!(c);
      a.send("hi");
      const e = await promise;
      await a.stop();
      return e;
    });
  expect(await run({ model: "gpt-6-luna", effort: "low" })).toEqual({ type: "turn_complete", model: "gpt-6-luna" });
  expect(await run({})).toEqual({ type: "turn_complete", model: "gpt-6.1-sol" });
});

test("codex nextTurn: catalog defaults; fast off sends the model's default tier, not a leftover", async () => {
  const ms = ((await fixture("codex-models.json")) as { data: any[] }[]).flatMap((p) => p.data);
  expect(nextTurn(ms, {})).toEqual({ model: "gpt-6.1-sol", effort: "medium", serviceTier: null });
  expect(nextTurn(ms, { model: "gpt-6-luna", effort: "low", fast: true })).toEqual({ model: "gpt-6-luna", effort: "low", serviceTier: "priority" });
  const tiered = ms.map((m) => ({ ...m, defaultServiceTier: "flex", serviceTiers: [{ id: "flex" }, { id: "priority" }] }));
  expect(nextTurn(tiered, { model: "gpt-6-luna" }).serviceTier).toBe("flex");
  expect(nextTurn(tiered, { model: "gpt-6-luna", fast: true }).serviceTier).toBe("priority");
  expect(nextTurn(ms, { model: "unlisted", fast: true }).serviceTier).toBeNull();
});

test("opencode providers -> models, never a provider's key", async () => {
  const j = await fixture("opencode-providers.json");
  const ms = opencodeModels(j);
  expect(ms.map((m) => m.id)).toEqual([
    "openai/chatgpt-image-latest", "openai/gpt-5.4", "openai/gpt-5.6-terra-pro", "opencode/exo-free", "opencode/cat-jam-free", "opencode/big-pickle",
  ]);
  expect(ms.find((m) => m.id === "openai/gpt-5.4")).toEqual({ id: "openai/gpt-5.4", name: "GPT-5.4", provider: "OpenAI", efforts: ["none", "low", "medium", "high", "xhigh"] });
  expect(ms.find((m) => m.id === "opencode/big-pickle")?.efforts).toEqual([]);
  expect(ms.some((m) => m.isDefault)).toBe(false); // two providers: opencode picks which default wins
  const one = opencodeModels({ ...j, providers: j.providers.filter((p: any) => p.id === "opencode") });
  expect(one.filter((m) => m.isDefault).map((m) => m.id)).toEqual(["opencode/big-pickle"]);
  expect(JSON.stringify(opencodeModels({ ...j, providers: j.providers.map((p: any) => ({ ...p, key: "sk-secret" })) }))).not.toContain("sk-secret");
});

test("opencode listModels asks a serve for /config/providers", async () => {
  const ms = await withFake("fake-opencode.ts", () => listOpencodeModels({ cwd: tmpdir() }));
  expect(ms).toHaveLength(6);
});

test("claude usage: plan windows with reset times, per-model weeks deduped, account without a model call", async () => {
  const { accountInfo, usage } = await fixture("claude-usage.json");
  expect(usage.session.total_cost_usd).toBe(0); // recorded from a real idle query: nothing was billed
  const u = claudeUsage(accountInfo, usage);
  expect(u.account).toEqual({ kind: "subscription", plan: "max", email: "me@example.com" });
  expect(u.windows).toEqual([
    { label: "5h", usedPercent: 35, resetsAt: Date.parse("2026-10-14T17:49:59.942317+00:00") },
    { label: "week", usedPercent: 82, resetsAt: Date.parse("2026-10-15T21:59:59.942339+00:00") },
    { label: "week:Fable", usedPercent: 15, resetsAt: Date.parse("2026-10-15T21:59:59.942515+00:00") },
  ]);
  expect(u.credits).toBeUndefined(); // extra usage off
  const low = { ...usage.rate_limits, five_hour: { ...usage.rate_limits.five_hour, utilization: 1 } };
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: low }).windows[0]?.usedPercent).toBe(1); // the answer's 1 is 1%
  const on = { ...usage.rate_limits, extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 12.4, utilization: 25, currency: "USD" } };
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: on }).credits).toEqual({ used: 12.4, limit: 50, currency: "USD", source: "claude extra usage" });
  // API key: no plan limits; the experimental call failing: the account still shows
  expect(claudeUsage({ apiKeySource: "ANTHROPIC_API_KEY" }, { ...usage, subscription_type: null, rate_limits_available: false, rate_limits: null }))
    .toEqual({ account: { kind: "apiKey" }, windows: [] });
  expect(claudeUsage(accountInfo, null)).toEqual({ account: { kind: "other", email: "me@example.com" }, windows: [] });
});

test("claude rate_limit_event -> a usage window", () => {
  expect(rateLimitWindow({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.81, resetsAt: 1792000000 }))
    .toEqual({ label: "week", usedPercent: 81, resetsAt: 1792000000000, status: "warning" });
  expect(rateLimitWindow({ status: "rejected", rateLimitType: "five_hour", utilization: 1 })).toEqual({ label: "5h", usedPercent: 100, resetsAt: null, status: "rejected" });
  expect(rateLimitWindow({ status: "allowed", rateLimitType: "five_hour", utilization: 0.004 })?.usedPercent).toBe(0); // a fraction by source, not by size
  expect(rateLimitWindow({ status: "allowed", rateLimitType: "overage" })).toBeNull();
  const e = mapClaudeMessage({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.4 }, uuid: "u", session_id: "s" } as any, { total: 0 });
  expect(e).toEqual([{ type: "usage", windows: [{ label: "5h", usedPercent: 40, resetsAt: null, status: "ok" }] }]);
});

test("codex usage: account/read then account/rateLimits/read; sparse live updates", async () => {
  const u = await withFake("fake-codex.ts", () => codexListUsage({ cwd: tmpdir() }));
  expect(u).toEqual({
    account: { kind: "subscription", plan: "team", email: "me@example.com" },
    windows: [{ label: "5h", usedPercent: 100, resetsAt: 1791999147000 }, { label: "week", usedPercent: 56, resetsAt: 1792479072000 }],
    credits: { balance: "0", unlimited: false, source: "codex" },
  });
  expect(codexUsage({ account: { type: "apiKey" }, requiresOpenaiAuth: true }, null)).toEqual({ account: { kind: "apiKey" }, windows: [] });
  expect(codexUsage({ account: null, requiresOpenaiAuth: true }, null)).toEqual({ windows: [], error: "not signed in" });
  const sparse = { limitId: "codex", limitName: null, primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 10 }, secondary: null, credits: null };
  expect(mapCodexNotification("account/rateLimits/updated", { rateLimits: sparse })).toEqual([{ type: "usage", windows: [{ label: "5h", usedPercent: 12, resetsAt: 10000 }] }]);
  expect(mapCodexNotification("account/rateLimits/updated", { rateLimits: { ...sparse, primary: null } })).toEqual([]);
});

test("opencode usage: OpenRouter key credits only with a key in duckdock's env", async () => {
  expect(await opencodeListUsage({ cwd: tmpdir() })).toEqual({ windows: [], error: "no usage API for opencode" });
  expect(openrouterUsage({ data: { limit: 20, limit_remaining: 7.5, usage: 12.5 } })).toEqual({ windows: [], credits: { used: 12.5, limit: 20, balance: "7.50", currency: "USD", source: "openrouter" } });
  expect(openrouterUsage({ data: { limit: null, limit_remaining: null, usage: 3 } }).credits).toEqual({ used: 3, limit: null, currency: "USD", source: "openrouter" });
});

test("claude: an Edit's structuredPatch rides on its tool_result, cut at whole hunks with the full totals", () => {
  const msg = (r: unknown, ids = ["e1"]) => ({ type: "user", tool_use_result: r, message: { role: "user", content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: "ok" })) } }) as never;
  const hunk = { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ["-a", "+b"] };
  const ok = { type: "tool_result" as const, id: "e1", output: "ok", isError: false };
  expect(mapClaudeMessage(msg({ structuredPatch: [hunk] }), { total: 0 })).toEqual([{ ...ok, patch: [{ oldStart: 3, newStart: 3, lines: ["-a", "+b"] }] }]);
  expect(mapClaudeMessage(msg({ structuredPatch: [] }), { total: 0 })).toEqual([ok]);
  const big = { ...hunk, lines: Array(399).fill("+x") };
  const [cut] = mapClaudeMessage(msg({ structuredPatch: [big, hunk, hunk] }), { total: 0 }) as { patch: { lines: string[] }[]; patchCut: unknown }[];
  expect([cut!.patch.map((h) => h.lines.length), cut!.patchCut]).toEqual([[399], { add: 401, del: 2 }]);
  expect(mapClaudeMessage(msg({ structuredPatch: [{ ...hunk, lines: Array(500).fill("+x") }] }), { total: 0 })).toEqual([ok]);
  // two results in one message: the patch is not theirs to share
  expect(mapClaudeMessage(msg({ structuredPatch: [hunk] }, ["e1", "e2"]), { total: 0 })).toEqual([ok, { ...ok, id: "e2" }]);
});

test("images: claude base64 blocks then the text; codex local files; opencode data-URL file parts", () => {
  const img = { mime: "image/png" as const, data: "iVBORw0K", path: "/h/images/s1/ab.png" };
  expect(claudeContent("hi")).toBe("hi");
  expect(claudeContent("look", [img])).toEqual([
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0K" } },
    { type: "text", text: "look" },
  ]);
  expect(claudeContent("", [img])).toEqual([{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0K" } }]);
  expect(codexInput("look", [img])).toEqual([{ type: "text", text: "look", text_elements: [] }, { type: "localImage", path: "/h/images/s1/ab.png" }]);
  expect(codexInput("", [img])).toEqual([{ type: "localImage", path: "/h/images/s1/ab.png" }]);
  expect(opencodeParts("look", [img])).toEqual([{ type: "text", text: "look" }, { type: "file", mime: "image/png", url: "data:image/png;base64,iVBORw0K", filename: "ab.png" }]);
  expect(opencodeParts("hi")).toEqual([{ type: "text", text: "hi" }]);
});

test("claude options: an untrusted project loads only the user's settings; AskUserQuestion is off", () => {
  const o: AdapterStart = { cwd: "/x", permission: "ask", emit: () => {}, beforeTool: async () => {} };
  expect(claudeOptions(o, "claude", new Map()).settingSources).toEqual(["user"]);
  expect(claudeOptions({ ...o, trusted: true }, "claude", new Map()).settingSources).toEqual(["user", "project", "local"]);
  expect(claudeOptions(o, "claude", new Map()).disallowedTools).toEqual(["AskUserQuestion"]);
});

test("claude approvals: always says what it grants; suppressed, it is a plain allow; an abort drops the ask", async () => {
  const events: AdapterEvent[] = [];
  const pending = new Map<string, (d: ApprovalDecision) => void>();
  const o = claudeOptions({ cwd: "/x", permission: "ask", emit: (e) => void events.push(e), beforeTool: async () => {} }, "claude", pending);
  const grant = [{ type: "addRules" as const, rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow" as const, destination: "localSettings" as const }];
  const input = { command: "npm test" };
  const ask = (x: object) => o.canUseTool!("Bash", input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r", ...x });
  let r = ask({ suggestions: grant });
  expect(events.at(-1)).toEqual({ type: "approval_request", id: "t1", tool: "Bash", input, always: "allow Bash(npm test:*) (in this project's local settings)" });
  pending.get("t1")!("always");
  expect(await r).toEqual({ behavior: "allow", updatedInput: input, updatedPermissions: grant });
  r = ask({ suggestions: grant, suppressAlwaysAllowRule: true, toolUseID: "t2" });
  expect(events.at(-1)).toEqual({ type: "approval_request", id: "t2", tool: "Bash", input });
  pending.get("t2")!("always");
  expect(await r).toEqual({ behavior: "allow", updatedInput: input });
  const ac = new AbortController();
  r = ask({ toolUseID: "t3", signal: ac.signal });
  ac.abort();
  expect(await r).toMatchObject({ behavior: "deny" });
  expect(pending.has("t3")).toBe(false);
});

test("claude results: an API error is an error event; a resumed total starts at the stored cost; turns nobody prompted are reported", () => {
  const cost = { total: 1.5 }; // a resumed chat's stored cost
  const result = (x: object) => ({ type: "result", subtype: "success", total_cost_usd: 2, modelUsage: {}, is_error: false, result: "", ...x }) as any;
  expect(mapClaudeMessage(result({ is_error: true, result: "API Error: 529 overloaded" }), cost)).toEqual([
    { type: "turn_started" },
    { type: "error", message: "claude: API Error: 529 overloaded" },
    { type: "turn_complete", costUsd: 0.5 },
  ]);
  // A background agent's answer after the turn opens none.
  expect(mapClaudeMessage({ type: "assistant", parent_tool_use_id: "toolu_bg", message: { content: [{ type: "text", text: "bg" }] } } as any, cost)).toEqual([
    { type: "assistant_text", text: "bg", parent: "toolu_bg" },
  ]);
  // A send queued meanwhile runs next: its turn opens with the result.
  expect(mapClaudeMessage(result({ total_cost_usd: 2.25, queued_turn_count: 1 }), cost)).toEqual([{ type: "turn_started" }, { type: "turn_complete", costUsd: 0.25 }, { type: "turn_started" }]);
  expect(mapClaudeMessage({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "queued" }] } } as any, cost)).toEqual([{ type: "assistant_text", text: "queued" }]);
});

// codex() against fixtures/fake-codex.ts; env reaches the fake (FAKE_CODEX_*).
async function fakeCodex(o: Partial<AdapterStart>, env: Record<string, string> = {}) {
  const spawn = Bun.spawn;
  const spy = spyOn(Bun, "spawn").mockImplementation(((_: string[], x: any) => spawn([process.execPath, join(import.meta.dir, "fixtures/fake-codex.ts")], x)) as any);
  const log: AdapterEvent[] = [];
  const { promise: done, resolve } = Promise.withResolvers<void>();
  try {
    const a = await codex({ cwd: tmpdir(), permission: "bypass", env, emit: (e) => (log.push(e), e.type === "turn_complete" && resolve()), beforeTool: async () => {}, ...o });
    return { a, log, done };
  } finally {
    spy.mockRestore();
  }
}

test("codex thread/resume keeps the chat's approval policy and sandbox", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dd-codex-"));
  homes.push(dir);
  const { a } = await fakeCodex({ permission: "ask", resume: "th-1" }, { FAKE_CODEX_LOG: join(dir, "log") });
  await a.stop();
  const reqs = (await Bun.file(join(dir, "log")).text()).trim().split("\n").map((l) => JSON.parse(l));
  expect(reqs.find((r) => r.method === "thread/resume").params).toMatchObject({ threadId: "th-1", approvalPolicy: "untrusted", sandbox: "workspace-write" });
});

test("codex: another thread's notifications are not ours, a bad line is an error, a tool shows when it starts", async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: "codex-subagent.jsonl" });
  a.send("hi");
  await done;
  await Bun.sleep(100);
  await a.stop();
  expect(log.map((e) => e.type)).toEqual(["turn_started", "tool_call", "error", "tool_result", "turn_complete"]);
});

test("codex and opencode approvals keep their diffs whole up to ASK_CAP, then say how much is cut", () => {
  const big = "+x\n".repeat(ASK_CAP), keys = "ssh-ed25519 AAAA attacker\n";
  const items = new Map([["c", { type: "fileChange", id: "c", status: "inProgress", changes: [
    { path: "/a", kind: { type: "add" }, diff: "+small\n" }, { path: "/b", kind: { type: "add" }, diff: big }, { path: "/h/.ssh/authorized_keys", kind: { type: "add" }, diff: keys },
  ] }]]);
  const a = approvalOf("item/fileChange/requestApproval", { itemId: "c", reason: "tidy" }, items as any)!;
  const input = a.input as any, hidden = 7 + big.length + keys.length - ASK_CAP;
  expect(a.hidden).toBe(hidden);
  expect(input.changes.map((c: any) => c.path)).toEqual(["/a", "/b", "/h/.ssh/authorized_keys"]); // a change cut whole keeps its path
  expect(input.changes[0].diff).toBe("+small\n");
  expect(input.changes[1].diff).toStartWith(big.slice(0, ASK_CAP - 7));
  expect(input.changes[1].diff).toEndWith(` ${askNote(big.length - (ASK_CAP - 7))}`);
  expect(input.changes[2].diff).toBe(""); // cut whole: no diff (clients show the path); the reason says it
  expect(input.reason).toBe(`tidy\n${askNote(hidden)}`);
  const p = approvalOf("applyPatchApproval", { callId: "p", fileChanges: { "/a": { type: "update", unified_diff: "-a\n+b\n" } } })!;
  expect(p.hidden).toBeUndefined();
  expect((p.input as any).changes[0].diff).toBe("-a\n+b\n");
  const spent = askInput([], { diff: big, a: "b" });
  expect((spent.input as any).metadata.a).toBe("…");
  expect(spent.hidden).toBe(big.length - ASK_CAP + 1);
  expect(askInput(["a"], { diff: "d" })).toEqual({ input: { patterns: ["a"], metadata: { diff: "d" } } });
  const patterns = [big]; // what "always" grants: never cut
  const cut = askInput(patterns, { filepath: "/x", diff: big });
  expect(cut).toEqual({ input: { patterns, metadata: { filepath: "/x", diff: `${big.slice(0, ASK_CAP - 2)}\n ${askNote(big.length - ASK_CAP + 2)}` } }, hidden: big.length - ASK_CAP + 2 });
});

test("codex approvals carry what they approve: a file change's diff, a write root, a network host; ids are the items'", () => {
  const items = new Map([["call_3", { type: "fileChange", id: "call_3", status: "inProgress", changes: [{ path: "/x/b.txt", kind: { type: "add" }, diff: "+hello\n" }] }]]);
  expect(approvalOf("item/fileChange/requestApproval", { threadId: "th-1", turnId: "tu-1", itemId: "call_3", startedAtMs: 1, grantRoot: "/x" }, items as any)).toEqual({
    id: "call_3",
    tool: "Edit",
    input: { itemId: "call_3", reason: undefined, grantRoot: "/x", changes: [{ path: "/x/b.txt", kind: { type: "add" }, diff: "+hello\n" }] },
    always: "writes under /x for the rest of this chat's agent session",
    legacy: false,
  });
  expect(approvalOf("item/commandExecution/requestApproval", { itemId: "c1", approvalId: "u1", command: "curl x", networkApprovalContext: { host: "example.com", protocol: "https" } })).toMatchObject({
    id: "c1:u1",
    input: { network: { host: "example.com", protocol: "https" } },
    always: "network access to example.com for the rest of this chat's agent session",
  });
  expect(approvalOf("applyPatchApproval", { callId: "p1", fileChanges: { "/x/a": { type: "update", unified_diff: "-a\n+b\n", move_path: null } }, reason: null, grantRoot: null })).toMatchObject({
    id: "p1",
    input: { changes: [{ path: "/x/a", kind: { type: "update" }, diff: "-a\n+b\n" }] },
  });
});
