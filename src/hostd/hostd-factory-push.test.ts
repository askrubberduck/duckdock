// factory notifications: hostd says a project's factory.list changed, on a factory call and on its own moves; a still
// line says nothing.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

test("a factory call and the line's own moves each say factory {project}; a still line says nothing", async () => {
  const { c, p, a, reach } = await line("held");
  const said = () => c.notes.filter((n) => n.method === "factory");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  expect(said().at(-1)?.params).toEqual({ project: p.id }); // with the call, not a tick later
  await reach("ENG-1", "working");
  await until(() => (a.emits.length ? true : null), 10_000, "its prompt");
  const n = said().length;
  a.emits[0]!({ type: "question", id: "q1", questions: [{ text: "?", options: [{ label: "y" }] }] }); // no call: the line moves on its own
  await until(() => (said().length > n ? true : null), 5_000, "the ask said");
  await Bun.sleep(300);
  const m = said().length;
  await Bun.sleep(2500);
  expect(said().length).toBe(m);
});
