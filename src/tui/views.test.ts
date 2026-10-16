import { expect, test } from "bun:test";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { report } from "../client/store.ts";
import { tree } from "./views.tsx";

test("transcript tree: results under their own call, subagent steps under their Agent call", () => {
  const es = ([
    { type: "tool_call", id: "a", name: "Grep", input: {} },
    { type: "tool_call", id: "b", name: "Read", input: {} },
    { type: "tool_result", id: "b", output: "B", isError: false },
    { type: "tool_call", id: "ag", name: "Agent", input: {} },
    { type: "tool_call", id: "s", name: "Glob", input: {}, parent: "ag" },
    { type: "tool_result", id: "a", output: "A", isError: true },
    { type: "tool_result", id: "s", output: "S", isError: false, parent: "ag" },
    { type: "tool_result", id: "ag", output: "launched", isError: false },
    { type: "tool_result", id: "ag", output: "finished", isError: false }, // a background agent's end
    { type: "tool_result", id: "gone", output: "?", isError: false },
  ] as AgentEvent[]).map((e, i): SessionEvent => ({ ...e, session: "x", seq: i + 1, ts: 0 }));
  const top = tree(es);
  expect(top.map((n) => [n.e.seq, n.res?.output, n.size])).toEqual([[1, "A", 2], [2, "B", 2], [4, "finished", 5], [10, undefined, 1]]);
  expect(top[2]!.kids.map((n) => [n.e.seq, n.res?.output])).toEqual([[5, "S"]]);
});

test("Agent hand-back frame is dropped, the report dedented", () => {
  expect(report("[Subagent hand-back] The text below … The report follows:\n  ## Done\n  \n  all good")).toBe("## Done\n\nall good");
  expect(report("plain output")).toBe("plain output");
});
