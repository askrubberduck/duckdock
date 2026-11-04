// The ticket is the spec (protocol.ts factory.enqueue): hostd reads it by key, again at each run's first start, and a
// run keeps what it read. Scripted agents, a fake gh, the tracker as a relaying client has it (hostd-harness tracker),
// strict: a key never put is no ticket.
import { afterEach, expect, test } from "bun:test";
import type { Result } from "../protocol.ts";
import { openDb } from "./db.ts";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

const rig = async (factory: object = {}) => {
  const l = await line("hang", factory);
  l.tk.strict = true;
  const notes = async (key: string) => (await l.list()).log.filter((x) => x.key === key && x.from === x.to).map((x) => x.reason);
  const why = (key: string, reason: string) => until(async () => ((await l.item(key))?.reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`);
  return { ...l, notes, why };
};

test("each run's first start reads the ticket again: its text and criteria; an edit since enqueue is logged; a resume keeps them", async () => {
  const { c, p, a, enqueue, tk, item, reach, home, notes } = await rig();
  await c.call("factory.halt", { project: p.id, on: true });
  expect((await enqueue("ENG-1", "old text")).prompt).toContain("old text");
  tk.put("ENG-1", "new text\n\n## Acceptance criteria\n- the new one", { title: "fresh" });
  await c.call("factory.halt", { project: p.id, on: false });
  const i = await reach("ENG-1", "working");
  expect([i.prompt.startsWith("ENG-1: fresh\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nnew text"), i.url]).toEqual([true, "https://tracker.test/ENG-1"]);
  expect(await notes("ENG-1")).toContain("ticket edited since it was put on the line: the run reads it as it is now");
  await until(() => a.sends[0] ?? null, 10_000, "the builder's prompt");
  expect(a.sends[0]).toContain("new text");
  const row = openDb(home).raw.query("SELECT ticket_at, spec, desc, acceptance FROM factory_items WHERE key = 'ENG-1'").get() as any;
  expect([row.ticket_at, row.spec.length, row.desc.length, JSON.parse(row.acceptance)]).toEqual([tk.views.get("ENG-1")!.ticket.updatedAt, 16, 16, ["the new one"]]);
  tk.put("ENG-1", "edited again");
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await reach("ENG-1", "working");
  expect((await item("ENG-1")).prompt).toContain("new text"); // the run's own
}, 30_000);

test("its kind changed since it was put on the line: to the human, with why; the second item starts", async () => {
  const { c, p, enqueue, tk, reach } = await rig({ wip: 1 });
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1");
  await enqueue("ENG-2");
  tk.put("ENG-1", "x", { kind: "research" });
  await c.call("factory.halt", { project: p.id, on: false });
  expect((await reach("ENG-1", "waiting-human")).reason).toBe("ticket not ready: the ticket changed its kind from code to research since it was put on the line: enqueue it again");
  await reach("ENG-2", "working");
}, 30_000);

test("unfit at its start (no criteria left): to the human with what to add, holding no place; the second item starts", async () => {
  const { c, p, enqueue, tk, reach, item } = await rig({ wip: 1 });
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1");
  await enqueue("ENG-2");
  tk.put("ENG-1", "x", { criteria: null });
  await c.call("factory.halt", { project: p.id, on: false });
  expect((await reach("ENG-1", "waiting-human")).reason).toBe('ticket not ready: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria');
  await reach("ENG-2", "working");
  expect(await item("ENG-1")).toMatchObject({ attempts: 0, workspace: null, session: null });
}, 30_000);

test("unreadable at its start: queued with why and a wait (1 min, then 2), no attempt, no place held; relay with no client too; then it starts", async () => {
  const { c, p, enqueue, tk, item, reach, home, why } = await rig({ wip: 1 });
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1");
  await enqueue("ENG-2");
  const body = tk.views.get("ENG-1")!;
  tk.views.delete("ENG-1"); // gone from the tracker
  await c.call("factory.halt", { project: p.id, on: false });
  const one = await why("ENG-1", "ticket unreadable: not in the repo's mapped tracker here");
  expect(one).toMatchObject({ state: "queued", attempts: 0, workspace: null });
  expect(one.waitUntil! - Date.now()).toBeGreaterThan(50_000);
  await reach("ENG-2", "working"); // the first one holds no place while it waits
  await c.call("factory.stop", { project: p.id, key: "ENG-2" }); // its place free
  tk.views.set("ENG-1", body);
  tk.fail = "jira: 503";
  const db = openDb(home).raw, waited = () => db.run("UPDATE factory_items SET wait_until = 0 WHERE key = 'ENG-1'");
  waited();
  const two = await why("ENG-1", "ticket unreadable: jira: 503");
  expect(two.waitUntil! - Date.now()).toBeGreaterThan(110_000); // doubled
  tk.fail = null;
  await c.call("tracker.offer", { on: false });
  waited();
  await why("ENG-1", "ticket unreadable: not in the repo's mapped tracker here");
  await c.call("tracker.offer", { on: true });
  waited();
  expect(await reach("ENG-1", "working")).toMatchObject({ reason: null, waitUntil: null, attempts: 0 });
}, 30_000);

test("a blocker reopened before the start holds it: every link is checked again", async () => {
  const { c, p, enqueue, tk, item, why, notes } = await rig();
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-2", "x", { blockedBy: [{ key: "ENG-9", category: "done", state: "Done" }] });
  await until(async () => (!(await item("ENG-2")).blocked) || null, 10_000, "cleared by the poll");
  tk.put("ENG-2", "x", { blockedBy: [{ key: "ENG-9", category: "todo", state: "Todo" }] }); // reopened
  await c.call("factory.halt", { project: p.id, on: false });
  expect(await why("ENG-2", "waits for ENG-9 (Todo in the tracker)")).toMatchObject({ state: "queued", blocked: true, workspace: null });
  expect(await notes("ENG-2")).toContain("blockers at start: ENG-9");
}, 30_000);

test("an edit after the run started leaves it as it is; the status says so, a shortened body too; its own comments are no edit", async () => {
  const { c, p, enqueue, tk, item, reach } = await rig();
  await c.call("project.setTrust", { project: p.id, mode: "trusted" });
  await enqueue("ENG-1", "the task, with more words");
  await reach("ENG-1", "working");
  const status = () => tk.asks.filter((x) => x.op === "comment").at(-1)?.args.text ?? "";
  tk.put("ENG-1", "the task, with more words"); // a comment of its own moved updatedAt: the description is as read
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await until(() => status().includes("State: waiting-human") || null, 10_000, "the status at waiting-human");
  expect(status()).not.toContain("Ticket edited");
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await reach("ENG-1", "working");
  tk.put("ENG-1", "the task"); // shortened
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await until(() => (status().includes("State: waiting-human") && status().includes("Ticket edited after run 1 started")) || null, 10_000, "the edited status");
  expect((await item("ENG-1")).prompt).toContain("with more words");
  tk.fail = "linear: 503"; // a failed read keeps what the last one found
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await until(() => (status().includes("State: working") && status().includes("Ticket edited after run 1 started")) || null, 10_000, "the edit kept");
}, 30_000);

test("an epic's key puts each open child on; one refused (no kind, absent, an epic itself) is skipped with why; the epic is no item", async () => {
  const { c, p, tk, item } = await rig();
  tk.put("ENG-11", "first part");
  tk.put("ENG-13", "Kind: nonsense\n\nthird part");
  tk.put("ENG-15", "a sub-epic", { children: ["ENG-16"] });
  tk.put("ENG-10", "the epic", { children: ["ENG-11", { key: "ENG-12", category: "done" }, "ENG-13", "ENG-14", "ENG-15"] });
  const r = await c.call<Result<"factory.enqueue">>("factory.enqueue", { project: p.id, key: "ENG-10" });
  expect(r.items.map((x) => x.key)).toEqual(["ENG-11"]);
  expect(r.skipped.map((x) => x.key)).toEqual(["ENG-13", "ENG-14", "ENG-15"]);
  expect(r.skipped[0]!.reason).toStartWith("ENG-13's Kind must be one of code, research");
  expect(r.skipped[1]!.reason).toStartWith("ENG-14 is no ticket of this repo's mapped tracker");
  expect(r.skipped[2]!.reason).toBe("ENG-15 is an epic itself: enqueue it on its own");
  expect([await item("ENG-10"), await item("ENG-12")]).toEqual([undefined as never, undefined as never]);
  tk.put("ENG-20", "all done", { children: [{ key: "ENG-21", category: "done" }] });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-20" })).rejects.toThrow("ENG-20 is an epic with no open tickets");
}, 30_000);

test("refused at enqueue, each with why: the same key on the line, no Kind line, no criteria, not open, not in the tracker; the same text under another key goes on", async () => {
  const { c, p, enqueue, tk } = await rig();
  await enqueue("ENG-1", "same text");
  await expect(enqueue("ENG-1", "same text")).rejects.toThrow("ENG-1 is already on the line");
  expect((await enqueue("ENG-2", "same text")).state).toBe("queued");
  await expect(enqueue("ENG-3", "x", { kind: null })).rejects.toThrow('ENG-3 has no "Kind: <name>" line in its description: add one');
  await expect(enqueue("ENG-4", "x", { criteria: null })).rejects.toThrow('ENG-4 has no list under an "Acceptance criteria" heading in its description: add its criteria');
  await expect(enqueue("ENG-5", "x", { category: "done", state: "Done" })).rejects.toThrow("ENG-5 is Done in the tracker: only an open ticket goes on the line");
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-9" })).rejects.toThrow("ENG-9 is no ticket of this repo's mapped tracker");
  void tk;
}, 30_000);
