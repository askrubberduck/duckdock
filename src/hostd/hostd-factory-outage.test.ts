// The factory line's provider outages (factory.ts outage, resume): a wait instead of a judgment, on scripted agents.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryItem, Session } from "../protocol.ts";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { agent, cleanup, client, commit, fakeGh, line, start, until } from "./hostd-harness.ts";

afterEach(cleanup);

fakeGh();
const OVERLOADED = "claude: API Error: 529 overloaded";
const CARRY_ON = `duckdock factory: your last turn failed at the provider (${OVERLOADED}). Carry on with the task.`;

const held = async (o: object = {}) => {
  const l = await line("held", o);
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1" });
  await until(() => (l.a.emits.length ? true : null), 10_000, "its prompt");
  return l;
};
const waiting = (item: (k: string) => Promise<FactoryItem>) =>
  until(async () => ((x) => (x.waitUntil ? x : null))(await item("ENG-1")), 10_000, "the wait");

test("a wait that ran out while hostd was down is carried on at its start, never judged", async () => {
  const one = await held({ retries: 0 });
  one.a.emits[0]!({ type: "error", message: OVERLOADED });
  one.a.emits[0]!({ type: "turn_complete" });
  await waiting(one.item);
  one.c.close();
  await one.s.stop();
  openDb(one.home).raw.run("UPDATE factory_items SET wait_until = 1"); // over while down
  const a = agent("held");
  const c = await client((await start(one.home, a.factory)).path);
  await until(() => (a.sends.length ? true : null), 10_000, "the carry-on");
  expect(a.sends).toEqual([CARRY_ON]);
  expect((await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]).toMatchObject({
    state: "working",
    waitUntil: null,
    attempts: 0,
  });
}, 30_000);

test("a chat that fails at the provider (error status, no turn end) waits, then is told to carry on in the same chat", async () => {
  const { a, c, item, home } = await held({ retries: 0 });
  a.emits[0]!({ type: "exit", message: OVERLOADED });
  const w = await waiting(item);
  expect([w.state, w.turns, w.costUsd, w.reason]).toEqual(["working", 0, 0, `provider: ${OVERLOADED}; waiting`]);
  openDb(home).raw.run("UPDATE factory_items SET wait_until = 1");
  await until(() => (a.sends.length > 1 ? true : null), 10_000, "the carry-on");
  expect(a.sends[1]).toBe(CARRY_ON);
  expect((await c.call<Session[]>("session.list")).map((s) => s.id)).toEqual([w.session!]);
  expect((await item("ENG-1")).state).toBe("working");
}, 20_000);

test("a carry-on whose agent fails to start at the provider waits again, not parked", async () => {
  const one = await held({ retries: 0 });
  one.a.emits[0]!({ type: "exit", message: OVERLOADED });
  await waiting(one.item);
  one.c.close();
  await one.s.stop();
  openDb(one.home).raw.run("UPDATE factory_items SET wait_until = 1");
  const c = await client(
    (
      await start(one.home, async () => {
        throw new Error(OVERLOADED);
      })
    ).path,
  );
  const item = async () => (await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]!;
  const w = await until(
    async () => ((x) => (x.waitUntil! > Date.now() ? x : null))(await item()),
    10_000,
    "the second wait",
  );
  await Bun.sleep(500); // the rejected send's catch has run
  expect(await item()).toMatchObject({
    state: "working",
    waitUntil: w.waitUntil,
    reason: `provider: agent start failed: ${OVERLOADED}; waiting`,
  });
  expect(openDb(one.home).raw.query("SELECT waits FROM factory_items").get()).toEqual({ waits: 2 });
}, 30_000);

test("a carry-on whose agent fails to resume its session at the provider (resume: true) waits again, not parked", async () => {
  const one = await held({ retries: 0 });
  one.a.emits[0]!({ type: "exit", message: OVERLOADED });
  await waiting(one.item);
  one.c.close();
  await one.s.stop();
  openDb(one.home).raw.run("UPDATE factory_items SET wait_until = 1");
  const c = await client(
    (
      await start(one.home, async (o) => {
        throw Object.assign(new Error(`${o.resume}: 503 overloaded`), { resume: true });
      })
    ).path,
  );
  const item = async () => (await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]!;
  await until(async () => ((x) => (x.waitUntil! > Date.now() ? x : null))(await item()), 10_000, "the second wait");
  await Bun.sleep(500); // the rejected send's catch has run
  expect(await item()).toMatchObject({ state: "working" });
  expect((await item()).reason).toContain("a1: 503 overloaded");
}, 30_000);

test("an inspector chat that fails at the provider (error status, no turn end) waits, then its round's prompt goes again to it", async () => {
  const { c, p, a, item, home } = await line("commit", { inspector: {} });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  const i = await until(() => (a.insp[0]?.sends.length ? a.insp[0] : null), 10_000, "the inspector's prompt");
  const id = (await item("ENG-1")).inspector;
  i.emits[0]!({ type: "exit", message: "codex: 503 overloaded" });
  const w = await waiting(item);
  expect([w.state, w.inspector, w.reason]).toEqual(["inspecting", id, "provider: codex: 503 overloaded; waiting"]);
  await Bun.sleep(2500);
  expect([a.insp.length, (await item("ENG-1")).state]).toEqual([1, "inspecting"]);
  openDb(home).raw.run("UPDATE factory_items SET wait_until = 1");
  const j = await until(() => (a.insp[1]?.sends.length ? a.insp[1] : null), 10_000, "the prompt again");
  expect(j.sends[0]).toBe(i.sends[0]!);
  expect(await item("ENG-1")).toMatchObject({ state: "inspecting", inspector: id, waitUntil: null });
}, 20_000);

test("a provider error the agent went on past is no outage: the turn is judged", async () => {
  const { a, c, reach } = await held();
  a.emits[0]!({ type: "error", message: OVERLOADED });
  a.emits[0]!({ type: "assistant_text", text: "retried, done" });
  const ws = (await c.call<Session[]>("session.list"))[0]!.workspace;
  writeFileSync(join(ws.dir, "f.txt"), "x\n");
  await git(ws.dir, ["add", "."]);
  await commit(ws.dir, "work");
  a.emits[0]!({ type: "turn_complete" });
  expect((await reach("ENG-1", "pr")).waitUntil).toBeNull();
}, 20_000);

test("a chat whose prompt never went (hostd stopped between its making and the send) is prompted at the next start, not judged", async () => {
  const one = await line("hang", { retries: 0 });
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-1" });
  const id = await until(async () => (await one.item("ENG-1"))?.session ?? null, 10_000, "its chat");
  await until(() => (one.a.sends.length ? true : null), 10_000, "its prompt");
  one.c.close();
  await one.s.stop();
  openDb(one.home).raw.query("DELETE FROM events WHERE session_id = ? AND type IN ('user', 'turn_start')").run(id); // as if never sent
  const a = agent("hang");
  const c = await client((await start(one.home, a.factory)).path);
  await until(() => (a.sends.length ? true : null), 10_000, "the prompt");
  expect(a.sends[0]).toEndWith(
    "---\nENG-1: do it\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nx\n\n## Acceptance criteria\n- ok",
  ); // the task after the instruction (P10)
  expect((await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]).toMatchObject({
    state: "working",
    session: id,
    attempts: 0,
  });
}, 30_000);
