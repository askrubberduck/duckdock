import { afterEach, expect, test } from "bun:test";
import type { SessionEvent } from "../protocol.ts";
import { transcript } from "./handoff.ts";
import { cleanup, temp, start, client, waitStatus, chat, types, manual } from "./hostd-harness.ts";

afterEach(cleanup);

test("a question waits for its answer; a secret answer is stored masked but reaches the agent", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder");
  await c.call("session.send", { session: s.id, text: "?" });
  await waitStatus(c, s.id, "needs-approval");
  await expect(c.call("session.approve", { session: s.id, id: "t1", decision: "allow" })).rejects.toThrow(/no pending approval/);
  await c.call("session.answer", { session: s.id, id: "t1", answers: [["red"], ["S", "XL"], ["hunter2"]] });
  await waitStatus(c, s.id, "idle");
  const es = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  expect(types(es).filter((t) => t !== "status")).toEqual(["user", "turn_start", "question", "answered", "assistant_text", "turn_end"]);
  expect(es.find((e) => e.type === "answered")).toMatchObject({ answers: [["red"], ["S", "XL"], ["•••"]] });
  expect(es.find((e) => e.type === "assistant_text")).toMatchObject({ text: '[["red"],["S","XL"],["hunter2"]]' }); // the fake echoes what it got
  await expect(c.call("session.answer", { session: s.id, id: "t1", answers: null })).rejects.toThrow(/no pending question/);
});

test("answers not fitting the questions are refused; the question stays pending", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const s = await chat(c, await temp(), "folder");
  await c.call("session.send", { session: s.id, text: "hi" });
  m.emit({ type: "question", id: "q1", questions: [{ text: "pick", options: [{ label: "a" }, { label: "b" }] }, { text: "why", options: [], custom: true }] });
  await waitStatus(c, s.id, "needs-approval");
  for (const answers of [[["a"]], [["a", "b"], []], [["c"], []], [["a"], [1]], "x"]) {
    await expect(c.call("session.answer", { session: s.id, id: "q1", answers })).rejects.toThrow(/answers/);
  }
  await c.call("session.answer", { session: s.id, id: "q1", answers: [["b"], ["because"]] });
  expect(m.seen.answered).toEqual([["q1", [["b"], ["because"]]]]);
});

test("an interrupt declines a pending question; answering it afterwards is refused", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder");
  await c.call("session.send", { session: s.id, text: "?" });
  await waitStatus(c, s.id, "needs-approval");
  await c.call("session.interrupt", { session: s.id });
  await waitStatus(c, s.id, "idle");
  await expect(c.call("session.answer", { session: s.id, id: "t1", answers: null })).rejects.toThrow(/no pending question/);
});

test("the handoff transcript gives the question and its answers", () => {
  const t = transcript([
    { type: "question", id: "q", questions: [{ text: "Which color?\nmore", options: [] }] },
    { type: "answered", id: "q", answers: [["red"], ["S", "M"], ["•••"]] },
    { type: "question", id: "q2", questions: [{ text: "Again?", options: [] }] },
    { type: "answered", id: "q2", answers: null },
  ]);
  expect(t).toContain("[question: Which color?]");
  expect(t).toContain("[answered: red; S, M; •••]");
  expect(t).toContain("[answered: declined]");
});
