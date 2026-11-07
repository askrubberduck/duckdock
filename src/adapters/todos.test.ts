import { expect, test } from "bun:test";
import { join } from "node:path";
import type { AdapterEvent } from "../protocol.ts";
import { mapClaudeMessage } from "./claude.ts";
import { mapCodexNotification } from "./codex.ts";
import { mapOpencodeEvent, newState } from "./opencode.ts";
import { IMPORT_EVENTS, layout } from "./import.ts";

const lines = async (name: string) =>
  (await Bun.file(join(import.meta.dir, "fixtures", name)).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const todos = (es: AdapterEvent[]) => es.filter((e) => e.type === "todos");

const kinds = (es: AdapterEvent[]) =>
  es.flatMap((e) => (e.type === "tool_call" || e.type === "tool_result" || e.type === "todos" ? [e.type] : []));

test("claude TodoWrite -> todos once it succeeded, the active item in its activeForm; a subagent's or a failed one's: none", async () => {
  const cost = { total: 0 },
    es = (await lines("claude-todos.jsonl")).flatMap((m) => mapClaudeMessage(m, cost));
  expect(kinds(es)).toEqual(["tool_call", "tool_result", "todos", "tool_call", "tool_call", "tool_result"]); // the calls stay
  expect(todos(es)).toEqual([
    {
      type: "todos",
      items: [
        { text: "Add the todos event", status: "done" },
        { text: "Mapping claude TodoWrite", status: "active" },
        { text: "Store Session.todos", status: "pending" },
      ],
    },
  ]);
});

test("codex turn/plan/updated -> todos", async () => {
  const es = (await lines("codex-todos.jsonl")).flatMap((m) => mapCodexNotification(m.method, m.params));
  expect(es).toEqual([
    {
      type: "todos",
      items: [
        { text: "Read the adapter", status: "done" },
        { text: "Map turn/plan/updated", status: "active" },
        { text: "Write the test", status: "pending" },
      ],
    },
  ]);
});

test("opencode todowrite -> its call, then todos once it succeeded (cancelled counts as done); a failed one: none", async () => {
  const st = newState("ses_1");
  const es = (await lines("opencode-v2-todos.jsonl")).flatMap((m) => mapOpencodeEvent(m, st));
  expect(es[1]).toMatchObject({ type: "tool_call", name: "todowrite" });
  expect(kinds(es)).toEqual(["tool_call", "tool_result", "todos", "tool_call", "tool_result"]);
  expect(todos(es)).toEqual([
    {
      type: "todos",
      items: [
        { text: "Find the handler", status: "done" },
        { text: "Fix the guard", status: "active" },
        { text: "Old idea", status: "done" },
        { text: "Run the tests", status: "pending" },
      ],
    },
  ]);
});

test("import: the latest list, cut off by the kept window, leads what is kept", () => {
  const list = { type: "todos" as const, items: [{ text: "a", status: "active" as const }] };
  const out = layout([
    { type: "user", text: "go" },
    list,
    ...Array.from({ length: IMPORT_EVENTS }, () => ({ type: "assistant_text" as const, text: "x" })),
  ]);
  expect(out.length).toBeLessThanOrEqual(IMPORT_EVENTS + 1);
  expect(out[0]).toBe(list);
  expect(out.filter((e) => e.type === "todos").length).toBe(1);
  expect(layout([{ type: "user", text: "go" }, list]).filter((e) => e.type === "todos").length).toBe(1); // kept: not twice
});
