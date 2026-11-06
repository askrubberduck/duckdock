// A builder's ticket_create (factory.ts propose with items): one proposal FP-<n> holding the batch; on its go hostd
// files the whole list in the tracker (fileTicket) and the item ends filed, never run. Scripted agents, a fake gh, the
// tracker as a relaying client has it (hostd-harness tracker).
import { afterEach, expect, test } from "bun:test";
import type { FactoryMetrics, Session, TicketDraft } from "../protocol.ts";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

const ITEMS: TicketDraft[] = [
  { ref: "e", title: "Export v2", body: "The epic.", epic: true },
  { ref: "a", title: "Writer", body: "Add the v2 writer.\nBeside v1.", parent: "e", relates: ["ENG-7"] },
  { ref: "b", title: "Switch", body: "", parent: "e", blockedBy: ["a"] },
];
// ENG-1 working on the line, its builder's token in hand; the project trusted (a create is a write).
async function builder(factory: object = {}) {
  const l = await line("hang", factory);
  await l.c.call("project.setTrust", { project: l.p.id, mode: "trusted" });
  await l.enqueue("ENG-1");
  await l.reach("ENG-1", "working");
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent");
  const made: TicketDraft[][] = [];
  const propose = (items: unknown) => l.c.call<{ key: string }>("factory.propose", { token, items });
  const gate = (key: string, verdict: string, more: object = {}) => l.c.call("factory.gate", { project: l.p.id, key, verdict, ...more });
  return { ...l, token, made, propose, gate };
}

test("a batch waits in the gate as one proposal; its go files every item in order, with parent and links, and it ends filed, never run", async () => {
  const { c, tk, token, made, propose, gate, item, reach, list } = await builder();
  tk.create = (items) => (made.push(items), { created: items.map((x, i) => ({ ref: x.ref, key: `ENG-${42 + i}`, url: `https://tracker.test/ENG-${42 + i}` })) });
  const { key } = await propose(ITEMS);
  expect(key).toBe("FP-1");
  const fp = await item(key);
  expect(fp).toMatchObject({ state: "proposed", spawnedFrom: "ENG-1", source: "agent" });
  expect(fp.prompt).toBe("Tickets: Export v2 (+2)\n\n- e: Export v2 (epic)\n  The epic.\n- a: Writer (parent e; relates to ENG-7)\n  Add the v2 writer.\n  Beside v1.\n- b: Switch (parent e; blocked by a)");
  await expect(gate(key, "research")).rejects.toThrow("FP-1 is a batch of tickets, filed on go and never run: no kind, blockers or research");
  await expect(gate(key, "go", { kind: "plan" })).rejects.toThrow("is a batch of tickets");
  await expect(gate(key, "go", { blockedBy: ["ENG-1"] })).rejects.toThrow("is a batch of tickets");
  expect(made).toEqual([]);
  await gate(key, "go");
  expect(await reach(key, "filed")).toMatchObject({ reason: "filed ENG-42, ENG-43, ENG-44", workspace: null, session: null });
  expect(made).toEqual([ITEMS]);
  expect((await list()).log.filter((l) => l.key === key).map((l) => `${l.from} ${l.to}`)).toEqual(["null proposed", "proposed queued", "queued filed"]);
  expect((await c.call<Session[]>("session.list")).length).toBe(1); // ENG-1's alone
  // nothing can wait for a batch: it never lands
  const { key: next } = await c.call<{ key: string }>("factory.propose", { token, title: "after", prompt: "do after" });
  await expect(gate(next, "go", { blockedBy: [key] })).rejects.toThrow("blocker FP-1 is a batch of tickets: it never lands, so nothing can wait for it");
}, 30_000);

test("a tracker error, or fewer filed than asked, drops it with what was filed; a kill files nothing; none is a run in the metrics", async () => {
  const { c, p, tk, made, propose, gate, reach, item } = await builder();
  tk.create = (items) => (made.push(items), { created: [{ ref: "e", key: "ENG-42", url: "https://tracker.test/ENG-42" }], error: "linear: 400 nope" });
  const one = (await propose(ITEMS)).key;
  await gate(one, "go");
  expect((await reach(one, "dropped")).reason).toBe("tracker: linear: 400 nope; filed: ENG-42");
  tk.create = (items) => (made.push(items), { created: [] });
  const two = (await propose([{ ref: "x", title: "Other", body: "" }])).key;
  await gate(two, "go");
  expect((await reach(two, "dropped")).reason).toBe("tracker: filed 0 of 1; filed: none");
  const three = (await propose([{ ref: "y", title: "Third\n  one", body: "" }])).key;
  expect((await item(three)).prompt).toStartWith("Tickets: Third one\n\n"); // one line
  await gate(three, "kill");
  await Bun.sleep(2500); // a tick or two
  expect([(await reach(three, "dropped")).reason, made.length]).toEqual(["killed by the human", 2]);
  const [m] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect([m!.closed.dropped, m!.limited.n]).toEqual([0, 1]); // ENG-1's run alone
}, 30_000);

test("refused at propose: an invalid batch, and a project whose line files no tickets", async () => {
  const { propose, list } = await builder();
  await expect(propose([])).rejects.toThrow("items must be 1 to 30 tickets");
  await expect(propose([{ ref: "a", title: "A", body: "" }, { ref: "b", title: "B", body: "", parent: "c" }])).rejects.toThrow("items[1].parent must be an earlier item's ref or a ticket key");
  expect((await list()).items.map((i) => i.key)).toEqual(["ENG-1"]);
  const off = await builder({ tracker: false });
  await expect(off.propose(ITEMS)).rejects.toThrow("ticket_create: this project's line files no tickets (tracker = false)");
}, 30_000);
