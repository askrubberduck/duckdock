// Task kinds (factory.ts result, accept, the gate's research): a document kind's done is its builder's factory_result,
// inspected, then accepted or rejected by the human; never a PR. Scripted agents (held: the test ends each turn), a
// fake gh, Linear's HTTP as recorded.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { AGENT_METHODS, originKey, type AdapterFactory, type FactoryItem, type FactoryMetrics, type Session, type Workspace, type WorkspaceStatus } from "../protocol.ts";
import { agent, cleanup, client, fakeGh, line, start, until } from "./hostd-harness.ts";

afterEach(cleanup);
const { ghCalls, ghReset } = fakeGh();

let calls: any[] = [];
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.includes("linear.app")) return real(url, init);
    const body = JSON.parse(String(init!.body)), q: string = body.query;
    calls.push(body);
    return Response.json({ data: q.includes("commentCreate") ? { commentCreate: { success: true } } : q.includes("issueUpdate") ? { issueUpdate: { success: true } }
      : { issue: { id: "uuid-1", team: { states: { nodes: [{ id: "st-progress", name: "In Progress", type: "started", position: 1 }, { id: "st-done", name: "Done", type: "completed", position: 2 }] } } } } });
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));
afterEach(() => void (calls = []));

const DOC = "# Findings\n\nThe session lookup runs twice per request.";
const ids = (prompt: string) => [...prompt.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!);

// ENG-1 of kind on the line, working, its builder's token in hand; envs: each agent start's MCP env.
async function doc(factory: object = {}, kind = "research") {
  const envs: Record<string, string>[] = [];
  const l = await line("held", factory, undefined, (f): AdapterFactory => async (o) => (envs.push(o.mcp?.env ?? {}), f(o)));
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1", prompt: "ENG-1: why are logins slow?", kind });
  await l.reach("ENG-1", "working");
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent");
  const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `turn ${n + 1}`);
  const end = async (n: number, costUsd = 0.5) => (await turn(n))({ type: "turn_complete", costUsd });
  const hand = (text: string, t = token) => l.c.call("factory.result", { token: t, text });
  const accept = (verdict: string, note?: string) => l.c.call<FactoryItem>("factory.accept", { project: l.p.id, key: "ENG-1", verdict, ...(note && { note }) });
  return { ...l, envs, token, turn, end, hand, accept };
}

test("1: a research item's factory_result is inspected and delivered (no PR, no wip place, kept over a restart), then accepted", async () => {
  ghReset();
  const { c, p, a, reach, hand, end, home, s } = await doc({ inspector: {} });
  expect(a.sends[0]).toContain("hand it in with the factory_result tool");
  expect(a.sends[0]).not.toContain("Commit your work");
  await hand(DOC);
  await end(0);
  const i = await until(() => (a.insp[0]?.sends.length ? a.insp[0] : null), 10_000, "the inspector's prompt");
  expect(i.sends[0]).toContain(DOC);
  expect(i.sends[0]).toContain("its conclusions rest on sources or data, not on assumptions");
  expect(i.sends[0]).not.toContain("git diff");
  await c.call("factory.verdict", { token: i.token, criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: "read it" })) });
  i.emits.at(-1)!({ type: "turn_complete" });
  const d = await reach("ENG-1", "delivered");
  expect([d.kind, d.result]).toEqual(["research", DOC]);
  expect((await c.call<WorkspaceStatus>("workspace.status", { id: d.workspace! })).ahead).toBe(0); // no commits
  // a restart keeps the document
  c.close();
  await s.stop();
  const c2 = await client((await start(home, agent("held").factory)).path);
  const after = (await c2.call<{ items: FactoryItem[] }>("factory.list", {})).items.find((x) => x.key === "ENG-1")!;
  expect([after.state, after.result]).toEqual(["delivered", DOC]);
  // the work is done: it holds no wip place (wip 1), ENG-2 starts beside it
  await c2.call("factory.enqueue", { project: p.id, key: "ENG-2", prompt: "ENG-2: other" });
  await until(async () => (await c2.call<{ items: FactoryItem[] }>("factory.list", {})).items.find((x) => x.key === "ENG-2")?.state === "working" || null, 10_000, "ENG-2 working");
  expect(await c2.call<FactoryItem>("factory.accept", { project: p.id, key: "eng-1", verdict: "accept" })).toMatchObject({ state: "accepted", result: DOC, reason: "by the user" });
  const { log } = await c2.call<{ log: { key: string; to: string }[] }>("factory.list", {});
  expect(log.filter((l) => l.key === "ENG-1").map((l) => l.to)).toEqual(["queued", "working", "claimed", "inspecting", "delivered", "accepted"]);
  expect(ghCalls().filter((l) => l.startsWith("pr "))).toEqual([]);
  const [m] = await c2.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect(m!.kinds).toEqual([{ kind: "research", accepted: 1, rejected: 0, usdPerAccepted: 0.5 }]);
  expect([m!.closed, m!.inWindow]).toEqual([{ kept: 0, escaped: 0, closed: 0, dropped: 0 }, 0]); // code's: no held window
}, 40_000);

test("2: a turn's end without a document is the defect no result document, not no commits", async () => {
  const { a, reach, list, end } = await doc({ retries: 1 });
  await end(0);
  await until(() => (a.sends.length > 1 ? true : null), 10_000, "the retry");
  expect(a.sends[1]).toContain("not done yet: no result document");
  expect((await list()).log.map((l) => l.reason)).toContain("retry: no result document");
  await end(1);
  expect((await reach("ENG-1", "waiting-human")).reason).toBe("defect: no result document");
}, 20_000);

test("3: factory_result is refused to a chat off the line, the inspector, an item not working and a code item; its size is capped", async () => {
  const { c, p, a, reach, item, hand, end, envs, token } = await doc({ inspector: {}, wip: 2 });
  await expect(hand("x".repeat(100_001))).rejects.toThrow("text must be 1 to 100000 characters");
  await expect(hand("  ")).rejects.toThrow("text must be 1 to 100000 characters");
  await until(() => a.emits[0] ?? null, 10_000, "ENG-1's turn");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2", prompt: "ENG-2: code it" });
  const code = await until(() => a.tokens[1] ?? null, 10_000, "ENG-2's builder");
  await expect(hand(DOC, code)).rejects.toThrow("ENG-2 is a code task");
  const w = await c.call<Workspace>("workspace.create", { project: p.id, mode: "worktree", name: "side" });
  const side = await c.call<Session>("session.create", { workspace: w.id, agent: "claude", permission: "bypass" });
  await c.call("session.send", { session: side.id, text: "hi" });
  await expect(hand(DOC, await until(() => a.tokens[2] ?? null, 10_000, "the side chat"))).rejects.toThrow("this chat builds no item now");
  await hand(DOC);
  await end(0);
  await reach("ENG-1", "inspecting");
  const i = await until(() => a.insp[0]?.token ?? null, 10_000, "the inspector");
  await expect(hand(DOC, i)).rejects.toThrow("this chat builds no item now");
  await expect(hand(DOC)).rejects.toThrow("this chat builds no item now"); // its own builder, the item inspecting
  expect((await item("ENG-1")).result).toBe(DOC);
  // the tool: listed in a document kind's builder chat alone
  const env = (t: string) => envs.find((e) => e.DUCKDOCK_MCP_TOKEN === t)!;
  expect([env(token).DUCKDOCK_MCP_DOC, env(code).DUCKDOCK_MCP_DOC, env(i).DUCKDOCK_MCP_DOC]).toEqual(["1", undefined, undefined]);
  const { listed } = await import("../mcp.ts");
  const names = (...f: boolean[]) => listed(true, true, ...f).filter((t) => t.name.startsWith("factory")).map((t) => t.name);
  expect([names(false, true, true), names(false, true), names(true, false, true)]).toEqual([["factory_propose", "factory_result"], ["factory_propose"], ["factory_verdict"]]);
  expect(AGENT_METHODS).toContain("factory.result");
}, 30_000);

test("4: reject sends it back to the same chat with the note, as an attempt; past retries it waits for the human", async () => {
  const { a, reach, item, hand, end, accept, c, p } = await doc({ retries: 2 });
  await hand(DOC);
  await end(0);
  const d = await reach("ENG-1", "delivered");
  await expect(c.call("factory.accept", { project: p.id, key: "ENG-1", verdict: "maybe" })).rejects.toThrow('verdict must be "accept" or "reject"');
  const r = await accept("reject", "cite the profile");
  expect(r).toMatchObject({ state: "working", attempts: 1, turns: d.turns, costUsd: d.costUsd, session: d.session, reason: "rejected: cite the profile" });
  await until(() => (a.sends.length > 1 ? true : null), 10_000, "the note");
  expect(a.sends[1]).toContain("your document was not accepted: cite the profile");
  expect(await c.call<Session[]>("session.list")).toHaveLength(1); // the same chat
  await end(1); // no new document: the stint's old one is not judged again
  await until(async () => ((await item("ENG-1")).reason === "retry: no result document" ? true : null), 10_000, "the defect");
  await hand(`${DOC}\n\nProfile: p95 840 ms.`);
  await end(2);
  await reach("ENG-1", "delivered");
  expect(await accept("reject")).toMatchObject({ state: "waiting-human", reason: "rejected by the user", attempts: 2 });
  expect(a.sends).toHaveLength(3);
  const [m] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect(m!.kinds).toEqual([{ kind: "research", accepted: 0, rejected: 2, usdPerAccepted: null }]);
}, 30_000);

test("5: the gate's research verdict queues a research item from the proposal and defers it after that", async () => {
  const l = await line("hang");
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1", prompt: "ENG-1: fix it" });
  await l.reach("ENG-1", "working");
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent");
  await expect(l.c.call("factory.propose", { token, title: "x", prompt: "y", kind: "essay" })).rejects.toThrow("factory_propose: kind must be one of code, research");
  await l.c.call("factory.propose", { token, title: "Split the store", prompt: "do it", kind: "plan" });
  const gate = (key: string, verdict: string, o: object = {}) => l.c.call<FactoryItem>("factory.gate", { project: l.p.id, key, verdict, ...o });
  await expect(gate("FP-1", "research", { kind: "code" })).rejects.toThrow("kind goes with go, clarify or defer, not research");
  expect(await gate("FP-1", "research")).toMatchObject({ state: "deferred", reason: "after FP-2", kind: "plan" });
  const r = await l.item("FP-2");
  expect(r).toMatchObject({ state: "queued", kind: "research", spawnedFrom: "FP-1", source: "human" });
  expect(r.prompt).toStartWith("Research: Split the store\n\n");
  expect(r.prompt).toContain("Split the store\n\ndo it");
  expect((await l.list()).log.filter((x) => x.key === "FP-2").map((x) => `${x.from} ${x.to} ${x.reason}`)).toEqual(["null queued research for FP-1"]);
  expect(await gate("FP-1", "go", { kind: "code" })).toMatchObject({ state: "queued", kind: "code" }); // the human sets the kind
}, 30_000);

test("6: a code item is as before: kind code, no document, a PR; accept is the human's and only for a delivered item", async () => {
  ghReset();
  const { c, p, a, reach } = await line("commit");
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "x", kind: "essay" })).rejects.toThrow("kind must be one of");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "ENG-1: fix it" });
  expect(await reach("ENG-1", "pr")).toMatchObject({ kind: "code", result: null });
  expect(a.sends[0]).toContain("Commit your work");
  await expect(c.call("factory.accept", { project: p.id, key: "ENG-1", verdict: "accept" })).rejects.toThrow("ENG-1 is pr; only a delivered item is accepted or rejected");
  expect(AGENT_METHODS).not.toContain("factory.accept");
}, 20_000);

test("accept with the repo's tracker: the document as a comment, then done; tracker = false: neither; a halt refuses both verdicts", async () => {
  for (const tracker of [true, false]) {
    const { c, p, hand, end, reach, accept } = await doc({ tracker });
    await c.call("project.setTrust", { project: p.id, mode: "trusted" });
    await c.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
    await c.call("tracker.sync", { trackers: { linear: {}, repos: { [originKey(p.origin!)!]: { tracker: "linear", team: "ENG" } } } });
    await hand(DOC);
    await end(0);
    await reach("ENG-1", "delivered");
    await c.call("factory.halt", { project: p.id, on: true });
    await expect(accept("accept")).rejects.toThrow("the line is halted");
    await expect(accept("reject", "x")).rejects.toThrow("the line is halted");
    await c.call("factory.halt", { project: p.id, on: false });
    calls = [];
    await accept("accept", "good");
    if (!tracker) {
      await Bun.sleep(500);
      expect(calls).toEqual([]);
      continue;
    }
    await until(() => (calls.some((x) => x.variables?.input?.stateId === "st-done") ? true : null), 10_000, "the done move");
    const i = calls.findIndex((x) => x.query.includes("commentCreate")), done = calls.findIndex((x) => x.variables?.input?.stateId === "st-done");
    expect(calls[i].variables.input.body).toBe(`duckdock factory: ENG-1's result, accepted (good)\n\n${DOC}`);
    expect(i).toBeLessThan(done);
    await cleanup();
  }
}, 40_000);
