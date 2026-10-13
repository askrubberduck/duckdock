import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import type { Session, SessionEvent } from "../protocol.ts";
import { checkpoint, git } from "./git.ts";
import { startServer } from "./server.ts";

const temps: string[] = [];
const servers: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
});

async function temp() {
  const d = await mkdtemp(join(tmpdir(), "dd-"));
  temps.push(d);
  return d;
}

async function repo() {
  const d = await temp();
  await git(d, ["init", "-q"]);
  writeFileSync(join(d, "README.md"), "hi\n");
  await git(d, ["add", "."]);
  await git(d, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
  return d;
}

async function start(home: string) {
  const s = (await startServer(home, () => fake))!;
  servers.push(s);
  return s;
}

// Minimal NDJSON client.
async function client(path: string) {
  let id = 0;
  let buf = "";
  const pending = new Map<number, (m: any) => void>();
  const notes: { method: string; params: any }[] = [];
  const sock = await Bun.connect({
    unix: path,
    socket: {
      data(_, chunk) {
        const lines = (buf + chunk.toString()).split("\n");
        buf = lines.pop()!;
        for (const l of lines) {
          const m = JSON.parse(l);
          if ("id" in m) pending.get(m.id)?.(m);
          else notes.push(m);
        }
      },
    },
  });
  return {
    notes,
    events: (session: string) => notes.filter((n) => n.method === "event" && n.params.session === session).map((n) => n.params as SessionEvent),
    call<T = any>(method: string, params: unknown = {}): Promise<T> {
      const n = ++id;
      sock.write(JSON.stringify({ id: n, method, params }) + "\n");
      return new Promise((res, rej) => pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))));
    },
    close: () => sock.end(),
  };
}
type Client = Awaited<ReturnType<typeof client>>;

async function waitStatus(c: Client, id: string, status: string) {
  for (let i = 0; i < 300; i++) {
    const s = (await c.call<Session[]>("session.list")).find((x) => x.id === id);
    if (s?.status === status) return s;
    await Bun.sleep(10);
  }
  throw new Error(`session ${id} never became ${status}`);
}

const types = (es: SessionEvent[]) => es.map((e) => e.type);

test("worktree session: send, events, diff, second client, restart", async () => {
  const src = await repo();
  const home = await temp();
  const srcHead = (await git(src, ["rev-parse", "HEAD"])).trim();
  let server = await start(home);
  const c1 = await client(server.path);

  const s = await c1.call<Session>("session.create", { agent: "claude", path: src, mode: "worktree" });
  expect(s.workspace.dir).toBe(join(home, "wt", `${src.split("/").pop()}-${s.id}`));
  expect(s.workspace.branch).toBe(`duckdock/${s.id}`);
  expect(s.workspace.baseSha).toBe(srcHead);
  expect(await c1.call("session.events", { session: s.id, since: 0 })).toEqual([]);

  await c1.call("session.send", { session: s.id, text: "hello" });
  await waitStatus(c1, s.id, "idle");
  const all = await c1.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  expect(types(all)).toEqual(["user", "turn_start", "assistant_text", "tool_call", "tool_result", "turn_end"]);
  expect(all.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(all.at(-1)).toMatchObject({ type: "turn_end", turn: 1, costUsd: 0.01, diffstat: [{ path: "fake.txt", added: 1, removed: 0 }] });
  expect(c1.events(s.id)).toEqual(all); // live notifications match the log

  const diff = await c1.call("session.diff", { session: s.id });
  expect(diff.patch).toContain("+hello");
  expect(diff.stat).toEqual([{ path: "fake.txt", added: 1, removed: 0 }]);
  expect((await c1.call("session.diff", { session: s.id, turn: 1 })).stat).toEqual(diff.stat);

  const c2 = await client(server.path);
  expect(await c2.call("session.events", { session: s.id, since: 6 })).toEqual([]);
  await c2.call("session.send", { session: s.id, text: "again" });
  await waitStatus(c2, s.id, "idle");
  const fresh = await c2.call<SessionEvent[]>("session.events", { session: s.id, since: 6 });
  expect(fresh[0]!.seq).toBe(7);
  expect(types(fresh)).toEqual(["user", "turn_start", "assistant_text", "tool_call", "tool_result", "turn_end"]);
  expect(c2.events(s.id)).toEqual(fresh);
  expect(c2.notes.some((n) => n.method === "session" && n.params.status === "working")).toBe(true);
  expect((await c1.call("session.diff", { session: s.id, turn: 2 })).patch).toContain("+again");
  expect((await git(src, ["rev-parse", "HEAD"])).trim()).toBe(srcHead);

  c1.close();
  c2.close();
  await server.stop();
  server = await start(home);
  const c3 = await client(server.path);
  const after = (await c3.call<Session[]>("session.list"))[0]!;
  expect(after).toMatchObject({ id: s.id, status: "idle", lastSeq: 12, agentSessionId: expect.stringMatching(/^fake-/) });
  expect(await c3.call("session.events", { session: s.id, since: 0 })).toEqual([...all, ...fresh]);
  c3.close();
});

test("second hostd on the same home refuses to start", async () => {
  const home = await temp();
  await start(home);
  expect(await startServer(home, () => fake)).toBeNull();
});

test("folder outside git: works, checkpoints skipped", async () => {
  const dir = await temp();
  const server = await start(await temp());
  const c = await client(server.path);
  const s = await c.call<Session>("session.create", { agent: "codex", path: dir, mode: "folder", prompt: "plain" });
  expect(s.workspace).toMatchObject({ mode: "folder", dir, baseSha: null, branch: null });
  await waitStatus(c, s.id, "idle");
  const es = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  expect(types(es)).toEqual(["user", "turn_start", "assistant_text", "tool_call", "tool_result", "turn_end"]);
  expect(es.at(-1)).not.toHaveProperty("diffstat");
  expect(readFileSync(join(dir, "fake.txt"), "utf8")).toBe("plain\n");
  expect(await c.call("session.diff", { session: s.id })).toEqual({ patch: "", stat: [] });
  c.close();
});

test("approval flow; restart while waiting marks idle", async () => {
  const dir = await repo();
  const home = await temp();
  let server = await start(home);
  const c = await client(server.path);
  const s = await c.call<Session>("session.create", { agent: "claude", path: dir, mode: "folder", permission: "ask" });
  await c.call("session.events", { session: s.id, since: 0 });

  await c.call("session.send", { session: s.id, text: "one" });
  await waitStatus(c, s.id, "needs-approval");
  const req = c.events(s.id).find((e) => e.type === "approval_request")!;
  expect(existsSync(join(dir, "fake.txt"))).toBe(false);
  await c.call("session.approve", { session: s.id, id: (req as any).id, decision: "allow" });
  await waitStatus(c, s.id, "idle");
  expect(types(c.events(s.id))).toEqual([
    "user", "turn_start", "assistant_text", "tool_call", "approval_request", "approval_resolved", "tool_result", "turn_end",
  ]);
  expect((await c.call("session.diff", { session: s.id })).stat).toEqual([{ path: "fake.txt", added: 1, removed: 0 }]);

  await expect(c.call("session.approve", { session: s.id, id: (req as any).id, decision: "allow" })).rejects.toThrow(/no pending approval/);
  await c.call("session.send", { session: s.id, text: "two" });
  await waitStatus(c, s.id, "needs-approval");
  const req2 = c.events(s.id).findLast((e) => e.type === "approval_request")!;
  c.close();
  await server.stop();
  server = await start(home);
  const c2 = await client(server.path);
  expect((await c2.call<Session[]>("session.list"))[0]!.status).toBe("idle");
  const last = (await c2.call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).at(-1);
  expect(last).toMatchObject({ type: "error", message: "hostd restarted" });
  await expect(c2.call("session.approve", { session: s.id, id: (req2 as any).id, decision: "allow" })).rejects.toThrow(/no pending approval/);
  expect((await c2.call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).at(-1)).toEqual(last);
  expect((await c2.call<Session[]>("session.list"))[0]!.status).toBe("idle");
  c2.close();
});

test("release, reclaim, remove", async () => {
  const src = await repo();
  const server = await start(await temp());
  const c = await client(server.path);
  const s = await c.call<Session>("session.create", { agent: "claude", path: src, mode: "worktree", prompt: "x" });
  await waitStatus(c, s.id, "idle");
  const r = await c.call("session.release", { session: s.id });
  expect(r).toEqual({ agentSessionId: expect.stringMatching(/^fake-/), dir: s.workspace.dir });
  await expect(c.call("session.send", { session: s.id, text: "no" })).rejects.toThrow(/released/);
  await c.call("session.reclaim", { session: s.id });
  expect((await c.call<Session[]>("session.list"))[0]!.agentSessionId).toBe(r.agentSessionId);
  const refs = () => git(src, ["for-each-ref", "--format=%(refname)", "refs/duckdock-checkpoints/", `refs/heads/duckdock/`]);
  expect(await refs()).toContain(`refs/heads/duckdock/${s.id}`);
  expect(await refs()).toContain(`refs/duckdock-checkpoints/${s.id}-1-end`);
  await c.call("session.remove", { session: s.id });
  expect(await c.call("session.list")).toEqual([]);
  expect(existsSync(s.workspace.dir)).toBe(false);
  expect(await refs()).toBe("");
  c.close();
});

test("remove folder session drops its checkpoints only", async () => {
  const dir = await repo();
  const server = await start(await temp());
  const c = await client(server.path);
  const s = await c.call<Session>("session.create", { agent: "claude", path: dir, mode: "folder", prompt: "x" });
  await waitStatus(c, s.id, "idle");
  await checkpoint(dir, "other-1-end");
  const branch = (await git(dir, ["branch", "--show-current"])).trim();
  expect(await git(dir, ["for-each-ref", "--format=%(refname)", "refs/duckdock-checkpoints/"])).toContain(`${s.id}-1-end`);
  await c.call("session.remove", { session: s.id });
  expect(await git(dir, ["for-each-ref", "--format=%(refname)", "refs/duckdock-checkpoints/"])).toBe("refs/duckdock-checkpoints/other-1-end\n");
  expect((await git(dir, ["branch", "--show-current"])).trim()).toBe(branch);
  expect(readFileSync(join(dir, "fake.txt"), "utf8")).toBe("x\n");
  c.close();
});

test("checkpoint leaves HEAD, index and files alone; captures untracked; skips busy repo", async () => {
  const d = await repo();
  writeFileSync(join(d, "README.md"), "changed\n");
  writeFileSync(join(d, "staged.txt"), "s\n");
  await git(d, ["add", "staged.txt"]);
  writeFileSync(join(d, "new.txt"), "untracked\n");
  writeFileSync(join(d, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(d, "ignored.txt"), "no\n");
  const state = () => Promise.all([git(d, ["status", "--porcelain"]), git(d, ["rev-parse", "HEAD"]), git(d, ["diff", "--cached"])]);
  const before = await state();

  const commit = await checkpoint(d, "abcd-1-start");
  expect(commit).toMatch(/^[0-9a-f]{40}$/);
  expect(await state()).toEqual(before);
  expect(readFileSync(join(d, "README.md"), "utf8")).toBe("changed\n");
  const ref = "refs/duckdock-checkpoints/abcd-1-start";
  expect(await git(d, ["show", `${ref}:new.txt`])).toBe("untracked\n");
  expect(await git(d, ["show", `${ref}:README.md`])).toBe("changed\n");
  await expect(git(d, ["show", `${ref}:ignored.txt`])).rejects.toThrow();

  writeFileSync(join(d, ".git", "MERGE_HEAD"), before[1]);
  expect(await checkpoint(d, "abcd-1-end")).toBeNull();
});

test("error is logged and turn continues; exit marks error and next send resumes; remove notifies", async () => {
  const home = await temp();
  const dir = await temp();
  await start(home);
  const c = await client(join(home, "hostd.sock"));
  const s = await c.call<Session>("session.create", { agent: "claude", path: dir, mode: "folder" });

  await c.call("session.send", { session: s.id, text: "!error" });
  await waitStatus(c, s.id, "idle");
  expect(readFileSync(join(dir, "fake.txt"), "utf8")).toBe("!error\n");

  await c.call("session.send", { session: s.id, text: "!exit" });
  await waitStatus(c, s.id, "error");
  await c.call("session.send", { session: s.id, text: "after" });
  await waitStatus(c, s.id, "idle");
  expect(readFileSync(join(dir, "fake.txt"), "utf8")).toBe("!error\nafter\n");

  await c.call("session.remove", { session: s.id });
  await Bun.sleep(20);
  expect(c.notes.some((n) => n.method === "removed" && n.params.session === s.id)).toBe(true);
  c.close();
});
