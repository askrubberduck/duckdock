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
  const notes = async (key: string) =>
    (await l.list()).log.filter((x) => x.key === key && x.from === x.to).map((x) => x.reason);
  const why = (key: string, reason: string) =>
    until(async () => ((await l.item(key))?.reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`);
  return { ...l, notes, why };
};

test("each run's first start reads the ticket again: its text and criteria; an edit since enqueue is logged; a resume keeps them", async () => {
  const { c, p, a, enqueue, tk, item, reach, home, notes } = await rig();
  await c.call("factory.halt", { project: p.id, on: true });
  expect((await enqueue("ENG-1", "old text")).prompt).toContain("old text");
  tk.put("ENG-1", "new text\n\n## Acceptance criteria\n- the new one", { title: "fresh" });
  await c.call("factory.halt", { project: p.id, on: false });
  const i = await reach("ENG-1", "working");
  expect([i.prompt.startsWith("ENG-1: fresh\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nnew text"), i.url]).toEqual([
    true,
    "https://tracker.test/ENG-1",
  ]);
  expect(await notes("ENG-1")).toContain("ticket edited since it was put on the line: the run reads it as it is now");
  await until(() => a.sends[0] ?? null, 10_000, "the builder's prompt");
  expect(a.sends[0]).toContain("new text");
  const row = openDb(home)
    .raw.query("SELECT ticket_at, spec, desc, acceptance FROM factory_items WHERE key = 'ENG-1'")
    .get() as any;
  expect([row.ticket_at, row.spec.length, row.desc.length, JSON.parse(row.acceptance)]).toEqual([
    tk.views.get("ENG-1")!.ticket.updatedAt,
    16,
    16,
    ["the new one"],
  ]);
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
  expect((await reach("ENG-1", "waiting-human")).reason).toBe(
    "ticket not ready: the ticket changed its kind from code to research since it was put on the line: drop it and enqueue again, or put the Kind line back and resolve it to queued",
  );
  await reach("ENG-2", "working");
}, 30_000);

test("unfit at its start (no criteria left): to the human with what to add, holding no place; the second item starts", async () => {
  const { c, p, enqueue, tk, reach, item } = await rig({ wip: 1 });
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1");
  await enqueue("ENG-2");
  tk.put("ENG-1", "x", { criteria: null });
  await c.call("factory.halt", { project: p.id, on: false });
  expect((await reach("ENG-1", "waiting-human")).reason).toBe(
    'ticket not ready: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
  );
  await reach("ENG-2", "working");
  expect(await item("ENG-1")).toMatchObject({ attempts: 0, workspace: null, session: null });
}, 30_000);

test("unreadable at its start: queued with why and a wait (1 min, then 2), no attempt, no place held; relay with no client too; then it starts", async () => {
  const { c, p, enqueue, tk, reach, home, why } = await rig({ wip: 1 });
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
  const db = openDb(home).raw,
    waited = () => db.run("UPDATE factory_items SET wait_until = 0 WHERE key = 'ENG-1'");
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
  await until(async () => !(await item("ENG-2")).blocked || null, 10_000, "cleared by the poll");
  tk.put("ENG-2", "x", { blockedBy: [{ key: "ENG-9", category: "todo", state: "Todo" }] }); // reopened
  await c.call("factory.halt", { project: p.id, on: false });
  expect(await why("ENG-2", "waits for ENG-9 (Todo in the tracker)")).toMatchObject({
    state: "queued",
    blocked: true,
    workspace: null,
  });
  expect(await notes("ENG-2")).toContain("blockers at start: ENG-9");
}, 30_000);

test("a cycle made later through the tickets' links: to the human with its path, at the start and at a blocker check", async () => {
  const { c, p, enqueue, tk, reach } = await rig();
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1", "x", { blockedBy: ["ENG-2"] }); // ENG-2 not on the line yet: open
  await enqueue("ENG-2");
  tk.put("ENG-2", "x", { blockedBy: ["ENG-1"] }); // linked back after both went on
  await c.call("factory.halt", { project: p.id, on: false });
  expect((await reach("ENG-2", "waiting-human")).reason).toBe("blockedBy makes a cycle: ENG-2 → ENG-1 → ENG-2");
  // both waiting: the poll's check finds it
  await enqueue("ENG-3", "x", { blockedBy: ["ENG-4"] });
  await enqueue("ENG-4", "x", { blockedBy: ["ENG-5"] });
  tk.put("ENG-4", "x", { blockedBy: ["ENG-3"] });
  const parked = await until(
    async () => {
      const xs = await Promise.all(
        ["ENG-3", "ENG-4"].map((k) =>
          c
            .call<Result<"factory.list">>("factory.list", { project: p.id })
            .then((r) => r.items.find((i) => i.key === k)!),
        ),
      );
      return xs.find((x) => x.state === "waiting-human") ?? null;
    },
    10_000,
    "a cycle parked",
  );
  expect(parked.reason).toMatch(/^blockedBy makes a cycle: ENG-[34] → ENG-[34] → ENG-[34]$/);
}, 30_000);

test("at the start, a blocker blocks cleared stays cleared (a gate's off its ticket's links); one new on the line is left to blocks", async () => {
  const { c, p, a, enqueue, tk, reach, item, home, notes, why } = await rig({ wip: 2 });
  // a gate blocker off the line and off the filed ticket's links: blocks reads its own ticket, done; the start keeps that
  await enqueue("ENG-1");
  await reach("ENG-1", "working");
  const token = await until(() => a.tokens[0] ?? null, 10_000, "the builder's agent");
  const { key } = await c.call<{ key: string }>("factory.propose", {
    token,
    title: "split",
    prompt: "do split\n\n## Acceptance criteria\n- ok",
  });
  tk.put("ENG-9", "x", { category: "done", state: "Done" });
  await c.call("project.setTrust", { project: p.id, mode: "trusted" });
  tk.create = (items) => (
    tk.put("ENG-42", items[0]!.body, { title: items[0]!.title }),
    { created: [{ ref: "p", key: "ENG-42", url: "https://tracker.test/ENG-42" }] }
  );
  await c.call("factory.gate", { project: p.id, key, verdict: "go", blockedBy: ["ENG-9"] });
  expect(await reach("ENG-42", "working")).toMatchObject({ blocked: false, blockedBy: ["ENG-9"] });
  expect(await notes("ENG-42")).not.toContain("blockers at start: ENG-9");
  // a line blocker merged, linked after enqueue: not cleared by the start, blocks checks its landed SHA
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-2");
  openDb(home).raw.run("UPDATE factory_items SET state = 'merged' WHERE key = 'ENG-1'");
  tk.put("ENG-2", "x", { blockedBy: ["ENG-1"] });
  await c.call("factory.halt", { project: p.id, on: false });
  expect(await why("ENG-2", "waits for ENG-1 (merged, no landed SHA)")).toMatchObject({
    state: "queued",
    blocked: true,
  });
  expect(await notes("ENG-2")).toContain("blockers at start: ENG-1");
  void item;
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
  await until(
    () => (status().includes("State: waiting-human") && status().includes("Ticket edited after run 1 started")) || null,
    10_000,
    "the edited status",
  );
  expect((await item("ENG-1")).prompt).toContain("with more words");
  tk.fail = "linear: 503"; // a failed read keeps what the last one found
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await until(
    () => (status().includes("State: working") && status().includes("Ticket edited after run 1 started")) || null,
    10_000,
    "the edit kept",
  );
}, 30_000);

test("an epic's key puts each open child on; one not ready waits proposed; one refused (absent, an epic itself) is skipped with why; the epic is no item", async () => {
  const { c, p, tk, item } = await rig();
  tk.put("ENG-11", "first part");
  tk.put("ENG-13", "Kind: nonsense\n\nthird part");
  tk.put("ENG-15", "a sub-epic", { children: ["ENG-16"] });
  tk.put("ENG-10", "the epic", {
    children: ["ENG-11", { key: "ENG-12", category: "done" }, "ENG-13", "ENG-14", "ENG-15"],
  });
  const r = await c.call<Result<"factory.enqueue">>("factory.enqueue", { project: p.id, key: "ENG-10" });
  expect(r.items.map((x) => [x.key, x.state])).toEqual([
    ["ENG-11", "queued"],
    ["ENG-13", "proposed"],
  ]);
  expect(r.items[1]!.reason).toStartWith("not ready: kind: ENG-13's Kind must be one of code, research");
  expect(r.skipped.map((x) => x.key)).toEqual(["ENG-14", "ENG-15"]);
  expect(r.skipped[0]!.reason).toStartWith("ENG-14 is no ticket of this repo's mapped tracker");
  expect(r.skipped[1]!.reason).toBe("ENG-15 is an epic itself: enqueue it on its own");
  expect([await item("ENG-10"), await item("ENG-12")]).toEqual([undefined as never, undefined as never]);
  tk.put("ENG-20", "all done", { children: [{ key: "ENG-21", category: "done" }] });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-20" })).rejects.toThrow(
    "ENG-20 is an epic with no open tickets",
  );
}, 30_000);

test("at enqueue: the same key on the line, not in the tracker refused; no Kind line, no criteria, not open: proposed, not ready, with why; the same text under another key goes on", async () => {
  const { c, p, enqueue } = await rig();
  await enqueue("ENG-1", "same text");
  await expect(enqueue("ENG-1", "same text")).rejects.toThrow("ENG-1 is already on the line");
  expect((await enqueue("ENG-2", "same text")).state).toBe("queued");
  expect(await enqueue("ENG-3", "x", { kind: null })).toMatchObject({
    state: "proposed",
    source: "human",
    reason: 'not ready: kind: ENG-3 has no "Kind: <name>" line in its description: add one',
  });
  expect(await enqueue("ENG-4", "x", { criteria: null })).toMatchObject({
    state: "proposed",
    reason:
      'not ready: criteria: ENG-4 has no list under an "Acceptance criteria" heading in its description: add its criteria',
  });
  expect(await enqueue("ENG-5", "x", { category: "done", state: "Done" })).toMatchObject({
    state: "proposed",
    reason: "not ready: open: ENG-5 is Done in the tracker: only an open ticket goes on the line",
  });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-9" })).rejects.toThrow(
    "ENG-9 is no ticket of this repo's mapped tracker",
  );
}, 30_000);
