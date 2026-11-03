import { expect, test } from "bun:test";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { tuiHarness } from "./tui-harness.ts";
import { tree } from "./views.tsx";

const { tmux, until, keys, fresh } = tuiHarness();

const send = async (text: string) => {
  tmux("send-keys", "-t", "tui", "-l", text);
  await keys("Enter");
};

// The mock's "todos …" turn: a TodoWrite call and two lists, the first folded, the second (1 of 3 done) a checklist.
test.skipIf(!Bun.which("tmux"))("task lists: the last a checklist, earlier ones one line, the count on the status line until all are done", async () => {
  await fresh();
  await send("todos plan");
  const s = await until("the checklist", (s) => s.includes("Tasks 1/3") && s.includes("◐ Fix the guard") && s.includes("☐ 1/3"));
  expect(s).toContain("☐ Tasks updated 0/3");
  expect(s).toContain("✓ Read the handler");
  expect(s).not.toContain("TodoWrite"); // the list stands for its call
  await send("/todos");
  await until("the popup", (s) => /Tasks 1\/3.*esc/s.test(s) && s.includes("◐ Fix the guard"));
  await keys("Escape");
  await send("todos done");
  await until("all done: the segment gone", (s) => s.includes("Tasks 3/3") && !s.includes("☐ 3/3") && !s.includes("☐ 1/3"));
}, 30_000);

test("the transcript leaves out a todo call and its result, unless it failed; earlier lists fold", () => {
  const es: AgentEvent[] = [
    { type: "tool_result", id: "z", output: "ok", isError: false }, { type: "todos", items: [] }, // its call on a page not loaded
    { type: "tool_call", id: "a", name: "TodoWrite", input: {} }, { type: "tool_result", id: "a", output: "ok", isError: false }, { type: "todos", items: [{ text: "x", status: "pending" }] },
    { type: "tool_call", id: "b", name: "TodoWrite", input: {} }, { type: "tool_result", id: "b", output: "bad", isError: true },
    { type: "todos", items: [{ text: "x", status: "done" }] },
  ];
  const nodes = tree(es.map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: i }) as SessionEvent));
  expect(nodes.map((n) => [n.e.type, "id" in n.e ? n.e.id : undefined, !!n.res?.isError, !!n.fold])).toEqual([["todos", undefined, false, true], ["todos", undefined, false, true], ["tool_call", "b", true, false], ["todos", undefined, false, false]]);
});
