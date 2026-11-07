import { afterEach, expect, test } from "bun:test";
import type { Session, SessionEvent, TodoItem } from "../protocol.ts";
import {
  answered,
  chat,
  cleanup,
  CL1,
  claudeTranscript,
  client,
  repo,
  said,
  start,
  temp,
  until,
  waitStatus,
  withClaudeDir,
} from "./hostd-harness.ts";

afterEach(cleanup);

test("todos: logged, kept as Session.todos and broadcast; a clear drops them", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder");
  const items: TodoItem[] = [
    { text: "a", status: "done" },
    { text: "b", status: "active" },
    { text: "c", status: "pending" },
  ];
  const sent = (id: string) =>
    c.notes.filter((n) => n.method === "session" && n.params.id === id).map((n) => n.params as Session);
  await c.call("session.send", { session: s.id, text: `!todos ${JSON.stringify(items)}` });
  await waitStatus(c, s.id, "idle");
  expect(
    (await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).find((e) => e.type === "todos"),
  ).toMatchObject({ items });
  expect((await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.todos).toEqual(items);
  await until(() => sent(s.id).some((x) => x.todos?.length === 3));

  await c.call("session.send", { session: s.id, text: "/clear" });
  await waitStatus(c, s.id, "idle");
  expect((await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.todos).toBeUndefined();
  await until(() => !sent(s.id).at(-1)!.todos);
  c.close();
});

test("fork and rewind take Session.todos from the events they keep", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder");
  const items: TodoItem[] = [{ text: "a", status: "active" }];
  await c.call("session.send", { session: s.id, text: "before" });
  await waitStatus(c, s.id, "idle");
  await c.call("session.send", { session: s.id, text: `!todos ${JSON.stringify(items)}` });
  await waitStatus(c, s.id, "idle");
  const evs = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  const at = evs.find((e) => e.type === "todos")!.seq,
    first = evs.find((e) => e.type === "turn_end")!.seq;
  expect((await c.call<Session>("session.fork", { session: s.id, seq: at })).todos).toEqual(items); // after the list
  expect((await c.call<Session>("session.fork", { session: s.id, seq: first })).todos).toBeUndefined(); // before it
  expect((await c.call<Session>("session.rewind", { session: s.id, seq: first })).todos).toBeUndefined();
  c.close();
});

test("an imported claude chat keeps its TodoWrite's list; a failed one applies none", async () => {
  const dir = await repo(),
    home = await temp();
  const todo = (id: string, content: string) =>
    answered({
      type: "tool_use",
      id,
      name: "TodoWrite",
      input: { todos: [{ content, status: "pending", activeForm: content }] },
    });
  claudeTranscript(home, CL1, dir, [
    said("plan it"),
    todo("toolu_1", "kept"),
    said([{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }]),
    todo("toolu_2", "failed"),
    said([{ type: "tool_result", tool_use_id: "toolu_2", content: "InputValidationError", is_error: true }]),
  ]);
  await withClaudeDir(home, async () => {
    const c = await client((await start(await temp())).path);
    const s = await c.call<Session>("session.import", { agent: "claude", agentSessionId: CL1 });
    const evs = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
    expect(evs.filter((e) => e.type === "todos")).toMatchObject([{ items: [{ text: "kept", status: "pending" }] }]);
    expect((await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.todos).toEqual([
      { text: "kept", status: "pending" },
    ]);
    c.close();
  });
});
