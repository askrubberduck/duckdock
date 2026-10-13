import { expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent } from "../protocol.ts";
import { mapClaudeMessage } from "./claude.ts";
import { approvalOf, codex, decisionReply, mapCodexNotification } from "./codex.ts";
import { findAgentSession } from "./import.ts";

const lines = async (name: string) =>
  (await Bun.file(join(import.meta.dir, "fixtures", name)).text()).trim().split("\n").map((l) => JSON.parse(l));

test("claude SDK messages -> events", async () => {
  const cost = { total: 0 };
  expect((await lines("claude-turn.jsonl")).flatMap((m) => mapClaudeMessage(m, cost))).toEqual([
    { type: "assistant_text", text: "Creating the file." },
    { type: "tool_call", id: "toolu_1", name: "Bash", input: { command: "touch a.txt" } },
    { type: "tool_result", id: "toolu_1", output: "", isError: false },
    { type: "tool_result", id: "toolu_2", output: "boom", isError: true },
    { type: "assistant_text", text: "done" },
    { type: "turn_complete", costUsd: 0.25 },
    { type: "error", message: "claude: error_during_execution aborted" },
    { type: "turn_complete", costUsd: 0.125 }, // total_cost_usd is cumulative per query()
    { type: "turn_complete", costUsd: 0.125 }, // total dropped: reset by /clear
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
  const events = (await lines("codex-turn.jsonl")).filter((m) => m.id === undefined).flatMap((m) => mapCodexNotification(m.method, m.params));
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
  expect(log.slice(0, 3)).toEqual(["checkpoint", "tool_call", "tool_result"]);
});

test("codex approvals", async () => {
  const req = (await lines("codex-turn.jsonl")).find((m) => m.id !== undefined && m.method);
  expect(approvalOf(req.method, req.params)).toEqual({
    tool: "Bash",
    input: { command: "/bin/zsh -lc 'touch a.txt'", cwd: "/tmp/x", reason: undefined },
    legacy: false,
  });
  expect(approvalOf("item/tool/call", {})).toBeNull();
  expect(decisionReply("always", false)).toEqual({ decision: "acceptForSession" });
  expect(decisionReply("deny", false)).toEqual({ decision: "decline" });
  expect(decisionReply("allow", true)).toEqual({ decision: "approved" });
});

test("findAgentSession on a fake home", async () => {
  const home = await mkdtemp(join(tmpdir(), "dd-home-"));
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
