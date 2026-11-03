import { afterEach, expect, test } from "bun:test";
import type { Session, SessionEvent, TodoItem } from "../protocol.ts";
import { chat, cleanup, client, start, temp, until, waitStatus } from "./hostd-harness.ts";

afterEach(cleanup);

test("todos: logged, kept as Session.todos and broadcast; a clear drops them", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder");
  const items: TodoItem[] = [{ text: "a", status: "done" }, { text: "b", status: "active" }, { text: "c", status: "pending" }];
  const sent = (id: string) => c.notes.filter((n) => n.method === "session" && n.params.id === id).map((n) => n.params as Session);
  await c.call("session.send", { session: s.id, text: `!todos ${JSON.stringify(items)}` });
  await waitStatus(c, s.id, "idle");
  expect((await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).find((e) => e.type === "todos")).toMatchObject({ items });
  expect((await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.todos).toEqual(items);
  await until(() => sent(s.id).some((x) => x.todos?.length === 3));

  await c.call("session.send", { session: s.id, text: "/clear" });
  await waitStatus(c, s.id, "idle");
  expect((await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.todos).toBeUndefined();
  await until(() => !sent(s.id).at(-1)!.todos);
  c.close();
});
