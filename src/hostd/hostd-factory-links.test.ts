// Links (factory.ts blocks, blockersOf, cycleOf): an item waits for its blockers, each cleared by fact (a commit in
// origin/main, a document accepted, a ticket done), not by its state. Scripted agents, a fake gh, a real origin, and
// Linear's HTTP as recorded.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { originKey, type FactoryItem, type Project } from "../protocol.ts";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { agent, cleanup, client, fakeGh, line, moveRig, servers, temp, until, type Mode } from "./hostd-harness.ts";
import { startServer } from "./server.ts";

afterEach(cleanup);
const { prIs } = fakeGh();

// Linear: a ticket's view (its state by key; absent: no such issue), the started move, a create (ENG-42).
let tickets: Record<string, { name: string; type: string }> = {}, fail = false;
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.includes("linear.app")) return real(url, init);
    const body = JSON.parse(String(init!.body)), q: string = body.query, id = body.variables?.id;
    if (fail) return new Response("down", { status: 503 });
    return Response.json({ data: q.includes("description") ? { issue: tickets[id] ? { identifier: id, title: "t", url: "https://linear.app/x", updatedAt: "2026-01-01T00:00:00Z", state: tickets[id], comments: { nodes: [] } } : null }
      : q.includes("teams(") ? { teams: { nodes: [{ id: "team-1" }] } }
      : q.includes("issueCreate") ? { issueCreate: { success: true, issue: { id: "uuid-42", identifier: "ENG-42", url: "https://linear.app/x/issue/ENG-42" } } }
      : q.includes("issueUpdate") ? { issueUpdate: { success: true } }
      : { issue: { id: `uuid-${id}`, team: { states: { nodes: [{ id: "st-progress", name: "In Progress", type: "started", position: 1 }] } } } } });
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));
afterEach(() => void ((tickets = {}), (fail = false)));

async function rig(mode: Mode = "commit", factory: object = {}) {
  const l = await line(mode, factory);
  const enqueue = (key: string, blockedBy?: string[], o: object = {}) => l.c.call<FactoryItem>("factory.enqueue", { project: l.p.id, key, prompt: `${key}: do it`, ...(blockedBy && { blockedBy }), ...o });
  const why = (key: string, reason: string) => until(async () => ((await l.item(key)).reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`);
  const left = (key: string) => until(async () => ((await l.item(key)).state !== "queued" ? l.item(key) : null), 10_000, `${key} started`);
  const cleared = async (key: string, what: string) => expect((await l.list()).log.some((x) => x.key === key && x.reason === `blockers cleared: ${what}`)).toBe(true);
  const mapped = async () => {
    await l.c.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
    await l.c.call("tracker.sync", { trackers: { linear: {}, repos: { [originKey(l.p.origin!)!]: { tracker: "linear", team: "ENG" } } } });
  };
  return { ...l, enqueue, why, left, cleared, mapped };
}

test("1: a code blocker merged but its commit not in origin/main holds its dependent; the commit in main starts it", async () => {
  const { enqueue, reach, list, why, left, cleared, src, item } = await rig();
  expect(await enqueue("ENG-1")).toMatchObject({ parent: null });
  expect(await enqueue("ENG-2", ["ENG-1"], { parent: "eng-9" })).toMatchObject({ state: "queued", blockedBy: ["ENG-1"], blocked: true, parent: "ENG-9" }); // its epic, as the form loaded it
  await reach("ENG-1", "pr");
  await why("ENG-2", "waits for ENG-1 (pr)");
  const sha = (await list()).log.find((x) => x.key === "ENG-1" && x.to === "claimed")!.reason!; // its candidate, pushed to its branch only
  prIs({ state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main" });
  await reach("ENG-1", "merged");
  const base = (await git(src, ["symbolic-ref", "--short", "HEAD"])).trim();
  await git(src, ["push", "-q", "origin", `HEAD:refs/heads/${base}`]); // the project's branch on origin, without the commit
  await why("ENG-2", `waits for ENG-1 (merged, not in origin/${base})`);
  await Bun.sleep(600); // polls past it
  expect((await item("ENG-2")).state).toBe("queued");
  await git(src, ["push", "-q", "origin", `${sha}:refs/heads/${base}`]);
  expect((await left("ENG-2")).blocked).toBe(false);
  await cleared("ENG-2", "ENG-1");
}, 30_000);

test("2: a document blocker delivered holds its dependent; accepted, it starts", async () => {
  const { c, p, enqueue, home, why, left, cleared, reach } = await rig("hang");
  await enqueue("ENG-1", undefined, { kind: "research" });
  await reach("ENG-1", "working");
  openDb(home).raw.run("UPDATE factory_items SET state = 'delivered' WHERE key = 'ENG-1'"); // its inspection passed
  await enqueue("ENG-2", ["ENG-1"]);
  await why("ENG-2", "waits for ENG-1 (delivered)");
  await c.call("factory.accept", { project: p.id, key: "ENG-1", verdict: "accept" });
  await left("ENG-2");
  await cleared("ENG-2", "ENG-1");
}, 30_000);

test("3: a blocker closed or dropped sends its dependent to the human, with why", async () => {
  const { c, p, enqueue, reach } = await rig();
  await enqueue("ENG-1");
  await enqueue("ENG-2", ["ENG-1"]);
  await reach("ENG-1", "pr");
  prIs({ state: "CLOSED", mergeCommit: null });
  await reach("ENG-1", "closed");
  expect((await reach("ENG-2", "waiting-human")).reason).toBe("blocker ENG-1 closed");
  await c.call("factory.resolve", { project: p.id, key: "ENG-2", to: "dropped" });
  await enqueue("ENG-3", ["ENG-2"]);
  expect((await reach("ENG-3", "waiting-human")).reason).toBe("blocker ENG-2 dropped");
}, 30_000);

test("4: a ticket off the line: open, it waits; the tracker down, it waits; done, it starts", async () => {
  const { enqueue, why, left, cleared, mapped, item } = await rig("hang");
  await mapped();
  tickets["ENG-9"] = { name: "In Progress", type: "started" };
  await enqueue("ENG-2", ["ENG-9"]);
  await why("ENG-2", "waits for ENG-9 (In Progress in the tracker)");
  fail = true;
  await until(async () => (await item("ENG-2")).reason?.startsWith("waits for ENG-9 (tracker: ") || null, 10_000, "the tracker's failure");
  await Bun.sleep(600);
  expect((await item("ENG-2")).state).toBe("queued");
  fail = false;
  tickets["ENG-9"] = { name: "Done", type: "completed" };
  await left("ENG-2");
  await cleared("ENG-2", "ENG-9");
}, 30_000);

test("5: a cycle at any depth, through a proposal too, is refused; so is a key neither on the line nor in the tracker", async () => {
  const { c, p, a, enqueue, reach, mapped, item } = await rig("hang");
  await enqueue("ENG-1");
  await reach("ENG-1", "working");
  const token = await until(() => a.tokens[0] ?? null, 10_000, "the builder's agent");
  const { key } = await c.call<{ key: string }>("factory.propose", { token, title: "split", prompt: "split it" });
  await enqueue("ENG-2", [key]);
  await enqueue("ENG-3", ["ENG-2"]);
  await expect(c.call("factory.gate", { project: p.id, key, verdict: "go", blockedBy: ["ENG-3"] })).rejects.toThrow(`blockedBy makes a cycle: ${key} → ENG-3 → ENG-2 → ${key}`);
  expect((await item(key)).state).toBe("proposed");
  await expect(enqueue("ENG-4", ["ENG-4"])).rejects.toThrow("ENG-4 cannot wait for itself");
  await expect(enqueue("ENG-5", ["ENG-99"])).rejects.toThrow("blocker ENG-99 is neither on the line nor in the tracker"); // no tracker here
  await mapped();
  await expect(enqueue("ENG-5", ["ENG-99"])).rejects.toThrow("blocker ENG-99: linear: no issue ENG-99");
  expect((await item("ENG-5"))).toBeUndefined();
  // its key renamed by its ticket (ENG-42): who waits for it still does
  await c.call("project.setTrust", { project: p.id, mode: "trusted" });
  await c.call("factory.gate", { project: p.id, key, verdict: "go" });
  await reach("ENG-42", "queued");
  expect((await item("ENG-2")).blockedBy).toEqual(["ENG-42"]);
}, 30_000);

test("6: a waiting item holds no wip place: the project's next item starts", async () => {
  const { enqueue, reach, item, why } = await rig("hang", { wip: 2 });
  await enqueue("ENG-1");
  await reach("ENG-1", "working");
  await enqueue("ENG-2", ["ENG-1"]);
  await enqueue("ENG-3");
  await reach("ENG-3", "working");
  await why("ENG-2", "waits for ENG-1 (working)");
  expect((await item("ENG-2")).state).toBe("queued");
}, 30_000);

test("7: duckdock factory enqueue --after sends the blockers", async () => {
  const home = await temp();
  servers.push((await startServer(home, () => agent("hang").factory, undefined, undefined, undefined, undefined, () => false))!); // the CLI is this process's child
  const c = await client(join(home, "hostd.sock"));
  const p = await c.call<Project>("project.add", { path: (await moveRig()).src });
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { inspector: false } } });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "ENG-1: do it" });
  const cli = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "factory", "enqueue", "--after", "eng-1", p.id, "ENG-2", "do", "it"], { env: { ...process.env, DUCKDOCK_HOME: home }, stdout: "pipe", stderr: "pipe" });
  expect([await cli.exited, await new Response(cli.stderr).text()]).toEqual([0, 'note: no "Acceptance criteria" list; the inspector judges the task as a whole\n']);
  expect((await c.call<{ items: FactoryItem[] }>("factory.list", { project: p.id })).items.find((i) => i.key === "ENG-2")).toMatchObject({ blockedBy: ["ENG-1"], blocked: true });
}, 30_000);
