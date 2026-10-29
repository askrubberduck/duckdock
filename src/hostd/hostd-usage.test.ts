import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SessionEvent, UsageReport } from "../protocol.ts";
import { moveWorkspace } from "../client/move.ts";
import { accountProbe, resetAccounts } from "./accounts.ts";
import { caller, chat, cleanup, client, manual, repo, start, temp, twoHosts, waitStatus } from "./hostd-harness.ts";

afterEach(cleanup);
// The account resolves from the agent's env, which includes hostd's own: a key there means no `claude` run.
const savedKey = process.env.ANTHROPIC_API_KEY;
beforeAll(() => void (process.env.ANTHROPIC_API_KEY = "test"));
afterAll(() => void (savedKey === undefined ? delete process.env.ANTHROPIC_API_KEY : (process.env.ANTHROPIC_API_KEY = savedKey)));

const all = { from: 0, to: Date.now() + 86_400_000, by: "day" as const, tz: "UTC" };
const T = (i: number, o: number) => ({ in: i, out: o, cacheRead: 0, cacheWrite: 0 });

async function turn(m: ReturnType<typeof manual>, c: Awaited<ReturnType<typeof client>>, id: string, e: Parameters<typeof m.emit>[0]) {
  await c.call("session.send", { session: id, text: "hi" });
  m.emit(e);
  await waitStatus(c, id, "idle");
}

test("a turn's usage is reported, and stays after the chat, its workspace and project are removed", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const s = await chat(c, await temp(), "folder", { agent: "claude" });
  await turn(m, c, s.id, { type: "turn_complete", usage: [{ model: "claude-opus-5-5", tokens: T(10, 5) }] });
  const es = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  const end = es.find((e) => e.type === "turn_end") as Extract<SessionEvent, { type: "turn_end" }>;
  expect(end.usage).toEqual([{ model: "claude-opus-5-5", tokens: T(10, 5) }]);
  expect(end.account).toMatch(/^key:[0-9a-f]{8}$/);
  const before = await c.call<UsageReport>("usage.report", all);
  expect(before.rows.map((r) => [r.model, r.messages, r.tokens.in, r.state, r.account])).toEqual([["claude-opus-5-5", 1, 10, "live", end.account!]]);
  expect(before).toMatchObject({ accounts: [{ id: end.account!, agent: "claude", kind: "apiKey" }], missing: 0, scanning: false });
  await c.call("project.remove", { id: s.workspace.projectId, force: true });
  const after = await c.call<UsageReport>("usage.report", all);
  expect(after.rows.map((r) => [r.tokens.in, r.state, r.project.name])).toEqual([[10, "removed", before.rows[0]!.project.name]]);
});

test("archiving keeps the rows, as archived", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const w = await chat(c, await repo(), "worktree", { agent: "claude" });
  await turn(m, c, w.id, { type: "turn_complete", usage: [{ model: "claude-opus-5-5", tokens: T(1, 1) }] });
  await c.call("workspace.archive", { id: w.workspace.id });
  expect((await c.call<UsageReport>("usage.report", all)).rows.map((r) => r.state)).toEqual(["archived"]);
});

test("a turn with only a cost and model still records that cost", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const s = await chat(c, await temp(), "folder", { agent: "claude" });
  await turn(m, c, s.id, { type: "turn_complete", costUsd: 0.25, model: "some-model" });
  const r = await c.call<UsageReport>("usage.report", all);
  expect(r.rows.map((x) => [x.model, x.costUsd, x.tokens])).toEqual([["some-model", 0.25, T(0, 0)]]);
});

test("a turn without usage or cost still counts its session and message", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const s = await chat(c, await temp(), "folder", { agent: "antigravity" });
  await turn(m, c, s.id, { type: "turn_complete" });
  const r = await c.call<UsageReport>("usage.report", all);
  expect(r.rows.map((x) => [x.model, x.sessions, x.messages, x.tokens, x.unpriced])).toEqual([["unknown", 1, 1, T(0, 0), true]]);
});

test("a turn ends without waiting for its account; its row is written once the account is known", async () => {
  const key = process.env.ANTHROPIC_API_KEY, probe = accountProbe.claudeStatus;
  let login!: (j: object) => void;
  delete process.env.ANTHROPIC_API_KEY;
  resetAccounts();
  accountProbe.claudeStatus = () => new Promise((r) => (login = r)); // claude's status never answers by itself
  try {
    const m = manual();
    const c = await client((await start(await temp(), m.factory)).path);
    const s = await chat(c, await temp(), "folder", { agent: "claude" });
    await turn(m, c, s.id, { type: "turn_complete", usage: [{ model: "claude-opus-5-5", tokens: T(10, 5) }] });
    const es = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
    expect(es.find((e) => e.type === "turn_end")).not.toHaveProperty("account");
    expect((await c.call<UsageReport>("usage.report", all)).rows).toEqual([]);
    login({ loggedIn: true, authMethod: "claude.ai", email: "me@x", subscriptionType: "max" });
    let rows: UsageReport["rows"] = [];
    for (let i = 0; i < 50 && !rows.length; i++) await Bun.sleep(20), (rows = (await c.call<UsageReport>("usage.report", all)).rows);
    expect(rows.map((r) => [r.account, r.tokens.in])).toEqual([["me@x", 10]]);
  } finally {
    process.env.ANTHROPIC_API_KEY = key;
    accountProbe.claudeStatus = probe;
    resetAccounts();
  }
});

test("a moved workspace's usage stays on the source host", async () => {
  const { src, a, b, pb } = await twoHosts();
  const sa = await chat(a, src, "worktree");
  await a.call("session.send", { session: sa.id, text: "hello" });
  await waitStatus(a, sa.id, "idle"); // the fake adapter's turn reports a cost and model
  const was = (await a.call<UsageReport>("usage.report", all)).rows;
  expect(was).toHaveLength(1);
  await moveWorkspace(caller(a, b), "a", "b", { workspace: sa.workspace.id, project: pb.id });
  expect((await a.call<UsageReport>("usage.report", all)).rows).toEqual([{ ...was[0]!, state: "archived" }]);
  expect((await b.call<UsageReport>("usage.report", all)).rows).toEqual([]);
  a.close();
  b.close();
});

test("usage.byBranch sums cost and turns per branch, kept after a workspace is removed", async () => {
  const m = manual();
  const c = await client((await start(await temp(), m.factory)).path);
  const path = await repo();
  const s1 = await chat(c, path, "worktree", { agent: "claude" });
  const s2 = await chat(c, path, "worktree", { agent: "claude" });
  // manual() gives every chat the same agent session id: another model keeps s2's turn 1 its own row.
  const u = (costUsd: number, model = "x") => ({ type: "turn_complete" as const, usage: [{ model, tokens: T(1, 1), costUsd }] });
  await turn(m, c, s1.id, u(0.5));
  await turn(m, c, s1.id, u(0.25));
  await turn(m, c, s2.id, u(2, "y"));
  const want = [{ branch: s2.workspace.branch, costUsd: 2, turns: 1 }, { branch: s1.workspace.branch, costUsd: 0.75, turns: 2 }];
  expect(await c.call("usage.byBranch", {})).toEqual(want);
  await c.call("workspace.remove", { id: s1.workspace.id, force: true });
  expect(await c.call("usage.byBranch", {})).toEqual(want);
  expect(await c.call("usage.byBranch", { from: Date.now() + 1 })).toEqual([]);
});
