// The ticket is the spec (protocol.ts factory.enqueue): hostd reads it by key, again at each run's first start, and a
// run keeps what it read. Scripted agents, a fake gh, the tracker as a relaying client has it (hostd-harness tracker).
import { afterEach, expect, test } from "bun:test";
import type { Result } from "../protocol.ts";
import { openDb } from "./db.ts";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

test("each run's first start reads the ticket again: its text, kind and criteria; a resume keeps them", async () => {
  const { c, p, a, enqueue, tk, item, reach, home } = await line("hang");
  await c.call("factory.halt", { project: p.id, on: true });
  expect((await enqueue("ENG-1", "old text")).prompt).toContain("old text");
  tk.put("ENG-1", "Kind: research\n\nnew text\n\n## Acceptance criteria\n- the new one", { title: "fresh" });
  await c.call("factory.halt", { project: p.id, on: false });
  const i = await reach("ENG-1", "working");
  expect([i.kind, i.prompt.startsWith("ENG-1: fresh\n\nhttps://tracker.test/ENG-1\n\nKind: research\n\nnew text"), i.url]).toEqual(["research", true, "https://tracker.test/ENG-1"]);
  await until(() => a.sends[0] ?? null, 10_000, "the builder's prompt");
  expect(a.sends[0]).toContain("new text");
  const row = openDb(home).raw.query("SELECT ticket_at, spec, acceptance FROM factory_items WHERE key = 'ENG-1'").get() as any;
  expect([row.ticket_at, row.spec.length, JSON.parse(row.acceptance)]).toEqual([tk.views.get("ENG-1")!.ticket.updatedAt, 16, ["the new one"]]);
  tk.put("ENG-1", "Kind: code\n\nedited again");
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await reach("ENG-1", "working");
  expect([(await item("ENG-1")).kind, (await item("ENG-1")).prompt.includes("new text")]).toEqual(["research", true]); // the run's own
}, 30_000);

test("an edit after the run started leaves it as it is; the status comment says so, its own comments are no edit", async () => {
  const { c, p, enqueue, tk, item, reach } = await line("hang");
  await c.call("project.setTrust", { project: p.id, mode: "trusted" });
  await enqueue("ENG-1", "the task");
  await reach("ENG-1", "working");
  const status = () => tk.asks.filter((x) => x.op === "comment").at(-1)?.args.text ?? "";
  tk.put("ENG-1", "the task"); // a comment of its own moved updatedAt: the description is as read
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await until(() => status().includes("State: waiting-human") || null, 10_000, "the status at waiting-human");
  expect(status()).not.toContain("Ticket edited");
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" });
  await reach("ENG-1", "working");
  tk.put("ENG-1", "the task, rewritten");
  await c.call("factory.stop", { project: p.id, key: "ENG-1" });
  await until(() => (status().includes("State: waiting-human") && status().includes("Ticket edited after run 1 started")) || null, 10_000, "the edited status");
  expect((await item("ENG-1")).prompt).not.toContain("rewritten");
}, 30_000);

test("a tracker failure at start, or relay with no client: queued with why, no attempt, then it starts", async () => {
  const { c, p, enqueue, tk, item, reach, list } = await line("hang");
  await c.call("factory.halt", { project: p.id, on: true });
  await enqueue("ENG-1");
  tk.fail = "jira: 503";
  await c.call("factory.halt", { project: p.id, on: false });
  await until(async () => (await item("ENG-1")).reason === "ticket unreadable: jira: 503" || null, 10_000, "the failure");
  await Bun.sleep(300);
  expect(await item("ENG-1")).toMatchObject({ state: "queued", attempts: 0, workspace: null, session: null });
  tk.fail = null;
  await c.call("tracker.offer", { on: false });
  await until(async () => (await item("ENG-1")).reason === "ticket unreadable: not in the repo's mapped tracker here" || null, 10_000, "no client");
  await c.call("tracker.offer", { on: true });
  expect((await reach("ENG-1", "working")).reason).toBeNull();
  expect((await list()).log.filter((l) => l.key === "ENG-1" && l.from !== l.to).map((l) => l.to)).toEqual(["queued", "working"]);
}, 30_000);

test("an epic's key puts each open child on; one refused is skipped with why; the epic is no item", async () => {
  const { c, p, tk, item } = await line("hang");
  tk.strict = true; // ENG-14: no such ticket
  tk.put("ENG-11", "first part");
  tk.put("ENG-13", "Kind: nonsense\n\nthird part");
  tk.put("ENG-10", "the epic", { children: ["ENG-11", { key: "ENG-12", category: "done" }, "ENG-13", "ENG-14"] });
  const r = await c.call<Result<"factory.enqueue">>("factory.enqueue", { project: p.id, key: "ENG-10" });
  expect(r.items.map((x) => x.key)).toEqual(["ENG-11"]);
  expect(r.skipped.map((x) => x.key)).toEqual(["ENG-13", "ENG-14"]);
  expect(r.skipped[0]!.reason).toStartWith("ENG-13's Kind must be one of code, research");
  expect(r.skipped[1]!.reason).toStartWith("ENG-14 is no ticket of this repo's mapped tracker");
  expect([await item("ENG-10"), await item("ENG-12")]).toEqual([undefined as never, undefined as never]);
  tk.put("ENG-20", "all done", { children: [{ key: "ENG-21", category: "done" }] });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-20" })).rejects.toThrow("ENG-20 is an epic with no open tickets");
}, 30_000);

test("duplicates are by key: the same key on the line is refused, the same text under another key is not", async () => {
  const { c, p, enqueue, tk } = await line("hang");
  tk.strict = true;
  await enqueue("ENG-1", "same text");
  await expect(enqueue("ENG-1", "same text")).rejects.toThrow("ENG-1 is already on the line");
  expect((await enqueue("ENG-2", "same text")).state).toBe("queued");
  tk.put("ENG-3", "no kind here", { kind: null });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-3" })).rejects.toThrow('ENG-3 has no "Kind: <name>" line in its description');
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-9" })).rejects.toThrow("ENG-9 is no ticket of this repo's mapped tracker");
}, 30_000);
