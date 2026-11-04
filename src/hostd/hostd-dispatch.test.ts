// The dispatcher's tools (protocol.ts session.start, session.read, factory.submit): a user's chat starts a chat on a
// ticket, reads what one did, and puts a ticket at the factory gate; a line's chat gets none of them. Scripted agents
// and Linear's HTTP as recorded.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeOptions } from "../adapters/claude.ts";
import { AGENT_METHODS, originKey, type AdapterEvent, type ApprovalDecision, type FactoryItem, type Result, type Session, type Workspace } from "../protocol.ts";
import { cleanup, line, until, waitStatus } from "./hostd-harness.ts";

afterEach(cleanup);

// Linear: ENG-1 and ENG-5 exist, nothing else does; moves succeed.
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.includes("linear.app")) return real(url, init);
    const body = JSON.parse(String(init!.body)), q: string = body.query, id = body.variables?.id;
    const known = id === "ENG-1" || id === "ENG-5";
    return Response.json({ data: q.includes("description") ? { issue: known ? { identifier: id, title: "Fix login", description: "the login form drops the password", url: "https://linear.app/x", updatedAt: "2026-01-01T00:00:00Z", state: { name: "Todo", type: "unstarted" }, comments: { nodes: [] } } : null }
      : q.includes("issueUpdate") ? { issueUpdate: { success: true } }
      : { issue: { id: `uuid-${id}`, team: { states: { nodes: [{ id: "st-progress", name: "In Progress", type: "started", position: 1 }] } } } } });
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));

// A user's chat (its agent ran a turn: it holds a token), a line's builder on ENG-5 (working, held), the tracker mapped.
async function rig(factory: object = {}) {
  const l = await line("held", factory);
  await l.c.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
  await l.c.call("tracker.sync", { trackers: { linear: {}, repos: { [originKey(l.p.origin!)!]: { tracker: "linear", team: "ENG" } } } });
  const ws = await l.c.call<Workspace>("workspace.create", { project: l.p.id, mode: "worktree" });
  const me = await l.c.call<Session>("session.create", { workspace: ws.id, agent: "claude", permission: "ask", plan: false });
  await l.c.call("session.send", { session: me.id, text: "hi" });
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the user chat's token");
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-5", prompt: "ENG-5: do it" });
  await l.reach("ENG-5", "working");
  const lineToken = await until(() => l.a.tokens[1] ?? null, 10_000, "the builder's token");
  return { ...l, me, token, lineToken };
}

test("session_start: a worktree on the ticket and a chat there, the caller's permission, the approved prompt alone; again: the same workspace", async () => {
  const { c, a, token, lineToken } = await rig();
  const s = await c.call<Session>("session.start", { token, ticket: "ENG-1", agent: "claude", prompt: "fix it, then open a PR" });
  expect([s.agent, s.permission, s.workspace.mode, s.workspace.branch, s.workspace.label]).toEqual(["claude", "ask", "worktree", "duckdock/eng-1-fix-login", "Fix login"]);
  await until(() => (a.sends.includes("fix it, then open a PR\n\n(Your ticket is ENG-1: ticket_get reads it.)") ? true : null), 10_000, "the first message");
  expect(a.sends.some((x) => x.includes("drops the password"))).toBe(false); // the ticket's text is never sent as the user's
  const again = await c.call<Session>("session.start", { token, ticket: "eng-1", agent: "claude", prompt: "and the tests" });
  expect([again.workspace.id, again.id === s.id]).toEqual([s.workspace.id, false]);
  await expect(c.call("session.start", { token, ticket: "ENG-9", agent: "claude", prompt: "x" })).rejects.toThrow("no issue ENG-9");
  await expect(c.call("session.start", { token, ticket: "ENG-1", agent: "nope", prompt: "x" })).rejects.toThrow("agent must be one of");
  await expect(c.call("session.start", { token, ticket: "ENG-1", agent: "claude", prompt: " " })).rejects.toThrow("prompt must be");
  await expect(c.call("session.start", { token: lineToken, ticket: "ENG-1", agent: "claude", prompt: "x" })).rejects.toThrow("a factory line's chat has no chat tools");
  await expect(c.call("session.start", { token: "nope", ticket: "ENG-1", agent: "claude", prompt: "x" })).rejects.toThrow("invalid token");
}, 30_000);

test("session_read: status, the last result, the diffstat, turns and $; an unknown chat and a line's chat refused", async () => {
  const { c, a, me, token, lineToken } = await rig();
  const ws = await c.call<Workspace>("workspace.create", { project: me.workspace.projectId, mode: "worktree" });
  const other = await c.call<Session>("session.create", { workspace: ws.id, agent: "claude", permission: "ask", plan: false });
  await c.call("session.send", { session: other.id, text: "work" });
  const emit = await until(() => a.emits[2] ?? null, 10_000, "the other chat's agent"); // the user chat's, the builder's, this one's
  writeFileSync(join(ws.dir, "a.txt"), "x\ny\n");
  emit({ type: "assistant_text", text: "Added a.txt." } as AdapterEvent);
  emit({ type: "turn_complete", costUsd: 0.25 });
  await waitStatus(c, other.id, "idle");
  expect(await c.call<Result<"session.read">>("session.read", { token, session: other.id })).toEqual({ id: other.id, title: "work", status: "idle", result: "Added a.txt.", stat: [{ path: "a.txt", added: 2, removed: 0 }], turns: 1, costUsd: 0.25 });
  await expect(c.call("session.read", { token, session: "nope" })).rejects.toThrow("no session nope");
  await expect(c.call("session.read", { token: lineToken, session: other.id })).rejects.toThrow("a factory line's chat has no chat tools");
}, 30_000);

test("factory_enqueue: the ticket arrives proposed with its text, waits for the human's go; refused to a line's chat, for an unknown ticket, a key on the line", async () => {
  const { c, p, token, lineToken, item } = await rig();
  expect(await c.call("factory.submit", { token, key: "eng-1", after: ["ENG-5"] })).toEqual({ key: "ENG-1", state: "proposed" });
  expect(await item("ENG-1")).toMatchObject({ state: "proposed", source: "agent", kind: "code", blockedBy: ["ENG-5"], reason: "no auto rule matches" });
  expect((await item("ENG-1")).prompt).toContain("the login form drops the password");
  await Bun.sleep(2500); // a tick past it: still at the gate
  expect((await item("ENG-1")).state).toBe("proposed");
  expect(await c.call<FactoryItem>("factory.gate", { project: p.id, key: "ENG-1", verdict: "go" })).toMatchObject({ state: "queued", blocked: true });
  await expect(c.call("factory.submit", { token, key: "ENG-5" })).rejects.toThrow("ENG-5 has been on the line (working)");
  await expect(c.call("factory.submit", { token, key: "ENG-9" })).rejects.toThrow("no issue ENG-9");
  await expect(c.call("factory.submit", { token: lineToken, key: "ENG-9" })).rejects.toThrow("a factory line's chat has no dispatcher tools");
  expect(AGENT_METHODS).not.toContain("factory.enqueue"); // the user's own, never an agent's
}, 30_000);

test("factory_enqueue: an owner's auto rule for agents lets it go", async () => {
  const { c, token, item } = await rig({ auto: [{ from: "agent" }] });
  expect(await c.call("factory.submit", { token, key: "ENG-1" })).toEqual({ key: "ENG-1", state: "queued" });
  expect((await item("ENG-1")).reason).toBe("go by rule 1"); // it waits for ENG-5's place on the line
}, 30_000);

test("the user approves session_start and factory_enqueue in the chat, or declines them; session_read is not asked", async () => {
  const events: AdapterEvent[] = [], pending = new Map<string, (d: ApprovalDecision, message?: string) => void>();
  const o = claudeOptions({ cwd: "/x", permission: "ask", emit: (e) => void events.push(e), beforeTool: async () => {}, mcp: { command: "d", args: [], env: {} } }, "claude", pending);
  const signal = new AbortController().signal;
  expect(await o.canUseTool!("mcp__duckdock__session_read", { session: "s1" }, { signal, toolUseID: "u0" } as any)).toEqual({ behavior: "allow", updatedInput: { session: "s1" } });
  const start = o.canUseTool!("mcp__duckdock__session_start", { ticket: "ENG-1" }, { signal, toolUseID: "u1" } as any);
  const enqueue = o.canUseTool!("mcp__duckdock__factory_enqueue", { key: "ENG-1" }, { signal, toolUseID: "u2" } as any);
  expect(events.map((e) => e.type === "approval_request" && e.tool)).toEqual(["mcp__duckdock__session_start", "mcp__duckdock__factory_enqueue"]);
  pending.get("u1")!("deny");
  pending.get("u2")!("deny");
  expect((await start)!.behavior).toBe("deny");
  expect((await enqueue)!.behavior).toBe("deny");
});
