import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import type { AdapterStart, Project, Session, Workspace } from "../protocol.ts";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { startServer } from "./server.ts";
import { createSettings } from "./settings.ts";
import { createTrackers, NO_CLIENT, trackerLimits } from "./trackers.ts";
import { stopHostd, testHome } from "../test-hostd.ts";

const temps: string[] = [];
afterAll(async () => {
  for (const d of temps) await stopHostd(d), await rm(d, { recursive: true, force: true });
});
const temp = async () => (temps.push(await testHome("dd-trk-")), temps.at(-1)!);

// One NDJSON connection to hostd; notes: the notifications it got.
async function conn(path: string) {
  let id = 0, buf = "";
  const pending = new Map<number, (m: any) => void>(), notes: any[] = [];
  const s = await Bun.connect({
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
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((res, rej) => {
      pending.set(++id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
      s.write(JSON.stringify({ id, method, params }) + "\n");
    });
  return { call, notes, close: () => s.end() };
}

const session = (branch: string | null, projectId = "p1") => ({ id: "s1", workspace: { projectId, branch } }) as Session;
// createTrackers with fake connections (strings) and settings; asks recorded by connection.
function unit(o: { synced?: object; trusted?: boolean; branch?: string | null; fetch?: any } = {}) {
  const asked: { to: string; p: any }[] = [];
  const t = createTrackers<string>({
    home: "/h",
    settings: { trackers: () => (o.synced ?? {}) as any, trusted: () => o.trusted ?? true },
    session: (id) => (id === "s1" ? session(o.branch === undefined ? "duckdock/eng-7-fix" : o.branch) : null),
    origin: () => "git@github.com:acme/web.git",
    ask: (to, p) => asked.push({ to, p }),
    fetch: o.fetch,
  });
  return { t, asked };
}

test("spec: none while nothing can serve a call; then a per-chat token, dropped with the agent", async () => {
  const { t } = unit();
  expect(t.spec("s1", true)).toBeUndefined();
  t.offer({ on: true }, "app");
  const m = t.spec("s1", true)!;
  expect(m.args.at(-1)).toBe("mcp");
  expect(m.env).toMatchObject({ DUCKDOCK_HOME: "/h", DUCKDOCK_MCP_WRITE: "1", DUCKDOCK_MCP_TOKEN: expect.stringMatching(/^[0-9a-f]{48}$/) });
  expect(t.spec("s1", false)!.env.DUCKDOCK_MCP_WRITE).toBeUndefined(); // untrusted: read tools only
  const token = t.spec("s1", true)!.env.DUCKDOCK_MCP_TOKEN!;
  await expect(t.call({ token: m.env.DUCKDOCK_MCP_TOKEN!, op: "get" })).rejects.toThrow("tracker.call: invalid token"); // replaced by the restart's
  t.drop("s1");
  await expect(t.call({ token, op: "get" })).rejects.toThrow("tracker.call: invalid token");
});

test("relay: the ask goes only to the last connection that offered; answer, timeout, no client, a closed client", async () => {
  const { t, asked } = unit();
  t.offer({ on: true }, "a");
  t.offer({ on: true }, "b");
  t.offer({ on: false }, "b");
  const token = t.spec("s1", true)!.env.DUCKDOCK_MCP_TOKEN!;
  const r = t.call({ token, op: "comment", args: { text: "hi" } });
  expect(asked).toEqual([{ to: "a", p: { id: expect.any(String), op: "comment", args: { key: "ENG-7", origin: "git@github.com:acme/web.git", text: "hi" }, trusted: true } }]);
  expect(() => t.answer({ id: asked[0]!.p.id, result: 1 }, "b")).toThrow("no tracker ask"); // only from the one asked
  t.answer({ id: asked[0]!.p.id, result: { ok: 1 } }, "a");
  expect(await r).toEqual({ ok: 1 });

  const failing = t.call({ token, op: "get" });
  t.answer({ id: asked[1]!.p.id, error: "linear: 404" }, "a");
  await expect(failing).rejects.toThrow("linear: 404");

  const was = trackerLimits.askMs;
  trackerLimits.askMs = 50;
  try {
    await expect(t.call({ token, op: "get" })).rejects.toThrow("no answer from the duckdock client in 0.05 s");
  } finally {
    trackerLimits.askMs = was;
  }
  const pending = t.call({ token, op: "search" });
  t.closed("a");
  await expect(pending).rejects.toThrow("the duckdock client disconnected");
  await expect(t.call({ token, op: "search" })).rejects.toThrow(NO_CLIENT);
});

test("checks: unknown op, untrusted writes, no key", async () => {
  const u = unit({ trusted: false, branch: "main" });
  u.t.offer({ on: true }, "a");
  const token = u.t.spec("s1", false)!.env.DUCKDOCK_MCP_TOKEN!;
  await expect(u.t.call({ token, op: "delete" as never })).rejects.toThrow("unknown tracker op delete");
  await expect(u.t.call({ token, op: "move", args: { key: "ENG-1", state: "done" } })).rejects.toThrow("ticket move is off: this project's settings file is not trusted");
  await expect(u.t.call({ token, op: "get" })).rejects.toThrow("no ticket key given, and the workspace branch names none");
  const searched = u.t.call({ token, op: "search" }).catch((e: Error) => e.message);
  expect(u.asked.map((a) => a.p)).toEqual([{ id: expect.any(String), op: "search", args: { origin: "git@github.com:acme/web.git" }, trusted: false }]);
  u.t.closed("a");
  expect(await searched).toBe("the duckdock client disconnected");
});

test("sync: synced trackers are served here, no client asked; the token is not in an error", async () => {
  const TOKEN = "lin_api_SYNCEDSECRET";
  const seen: string[] = [];
  const f = async (_url: string, init?: RequestInit) => {
    seen.push((init!.headers as Record<string, string>).Authorization!);
    const q = JSON.parse(String(init!.body)).query as string;
    if (q.includes("commentCreate")) return new Response(JSON.stringify({ errors: [{ message: `bad key ${TOKEN}` }] }));
    return new Response(JSON.stringify({ data: { issue: { id: "u1", identifier: "ENG-7", title: "Fix", url: "https://l/ENG-7", updatedAt: "2026-10-01", state: { name: "Todo", type: "unstarted" }, description: "d", comments: { nodes: [] } } } }));
  };
  const { t, asked } = unit({ synced: { linear: { apiKey: TOKEN } }, fetch: f });
  const token = t.spec("s1", true)!.env.DUCKDOCK_MCP_TOKEN!; // served here: a spec with no client offering
  expect(await t.call({ token, op: "get" })).toMatchObject({ ticket: { key: "ENG-7", category: "todo" }, body: "d" });
  const e = await (t.call({ token, op: "comment", args: { text: "x" } }) as Promise<unknown>).catch((x: Error) => x.message);
  expect(e).toContain("linear: 200 bad key");
  expect(e).not.toContain(TOKEN);
  expect(seen.every((a) => a === TOKEN)).toBe(true);
  expect(asked).toEqual([]);
});

test("sync: the synced repos route as the client would: a key both trackers have, the repo mapped to Jira, goes to Jira", async () => {
  const home = await temp(), settings = createSettings(openDb(home), home, () => {});
  settings.syncTrackers({ trackers: { linear: {}, jira: { site: "https://acme.atlassian.net", email: "me@acme.com" }, repos: { "github.com/acme/web": { tracker: "jira", project: "ENG" } } } });
  settings.secretSet({ name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
  settings.secretSet({ name: "DUCKDOCK_JIRA_TOKEN", value: "jira_x" });
  const urls: string[] = [];
  const f = async (url: string) => (urls.push(url), new Response(JSON.stringify({ data: { issue: { id: "u1" }, commentCreate: { success: true } } })));
  const { t } = unit({ synced: settings.trackers(), fetch: f });
  const token = t.spec("s1", true)!.env.DUCKDOCK_MCP_TOKEN!;
  await t.call({ token, op: "comment", args: { text: "x" } });
  expect(urls).toEqual(["https://acme.atlassian.net/rest/api/3/issue/ENG-7/comment"]);
});

// The whole path: hostd gives the agent the server once a client offered; the shim (as the agent runs it) calls with
// the chat's token; hostd asks the offering client, which answers; the token dies with the agent.
test("hostd: a chat's agent gets the duckdock server; its calls reach the offering client", async () => {
  const home = await temp(), src = await temp();
  await git(src, ["init", "-q", "-b", "main"]);
  await git(src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const starts: AdapterStart[] = [];
  const server = (await startServer(home, () => async (o) => (starts.push(o), fake(o))))!;
  try {
    const app = await conn(server.path), other = await conn(server.path);
    const p = await app.call("project.add", { path: src });
    const ws: Workspace = await app.call("workspace.create", { project: p.id, mode: "worktree", branch: "eng-42-login" });
    const s1: Session = await app.call("session.create", { workspace: ws.id, agent: "claude", permission: "bypass" });
    await app.call("session.send", { session: s1.id, text: "hi" });
    for (let i = 0; i < 300 && !starts.length; i++) await Bun.sleep(10);
    expect(starts[0]!.mcp).toBeUndefined(); // nothing could serve it

    await app.call("tracker.offer", { on: true });
    const s2: Session = await app.call("session.create", { workspace: ws.id, agent: "claude", permission: "bypass" });
    await app.call("session.send", { session: s2.id, text: "hi" });
    for (let i = 0; i < 300 && starts.length < 2; i++) await Bun.sleep(10);
    const mcp = starts[1]!.mcp!;
    expect(mcp.env.DUCKDOCK_MCP_WRITE).toBeUndefined(); // the project file is not trusted

    // The shim, as the agent would run it.
    const sh = Bun.spawn([mcp.command, ...mcp.args], { env: { ...process.env, ...mcp.env }, stdin: "pipe", stdout: "pipe" });
    sh.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ticket_search", arguments: { query: "login" } } }) + "\n");
    sh.stdin.flush();
    for (let i = 0; i < 500 && !app.notes.some((n) => n.method === "tracker.ask"); i++) await Bun.sleep(10);
    const ask = app.notes.find((n) => n.method === "tracker.ask")!.params;
    expect(ask).toEqual({ id: expect.any(String), op: "search", args: { key: "ENG-42", query: "login" }, trusted: false });
    expect(other.notes.some((n) => n.method === "tracker.ask")).toBe(false); // it never offered
    await app.call("tracker.answer", { id: ask.id, result: { tickets: [{ key: "ENG-42", title: "Login", url: "https://l/ENG-42", state: "Todo" }], fetchedAt: 1 } });
    sh.stdin.end();
    const out = JSON.parse((await new Response(sh.stdout).text()).split("\n")[0]!);
    expect(out).toMatchObject({ id: 1, result: { content: [{ type: "text", text: "ENG-42 [Todo] Login https://l/ENG-42" }] } });

    await expect(app.call("tracker.call", { token: mcp.env.DUCKDOCK_MCP_TOKEN, op: "move", args: { state: "done" } })).rejects.toThrow("not trusted");
    await app.call("session.remove", { session: s2.id });
    await expect(app.call("tracker.call", { token: mcp.env.DUCKDOCK_MCP_TOKEN, op: "search" })).rejects.toThrow("invalid token");
    app.close();
    other.close();
  } finally {
    await server.stop();
  }
});

test("hostd: synced trackers (tracker.sync + their secret) give agents the server with no client; host settings hold neither", async () => {
  const home = await temp(), src = await temp();
  const starts: AdapterStart[] = [];
  const server = (await startServer(home, () => async (o) => (starts.push(o), fake(o))))!;
  const ws = await conn(server.path);
  try {
    await expect(ws.call("tracker.sync", { trackers: { jira: { site: "https://a.atlassian.net", email: "e", token: "x" } } })).rejects.toThrow("unknown setting trackers.jira.token");
    expect(await ws.call("tracker.sync", { trackers: { linear: {} } })).toEqual({});
    expect(await ws.call("settings.setHost", { patch: { shell: "/bin/sh" } })).toEqual({ shell: "/bin/sh" }); // what a rolled-back hostd reads
    const p: Project = await ws.call("project.add", { path: src });
    const w: Workspace = await ws.call("workspace.create", { project: p.id, mode: "folder" });
    const chat = async () => {
      const x: Session = await ws.call("session.create", { workspace: w.id, agent: "claude", permission: "bypass" });
      const n = starts.length;
      await ws.call("session.send", { session: x.id, text: "hi" });
      for (let i = 0; i < 300 && starts.length === n; i++) await Bun.sleep(10);
      return starts.at(-1)!;
    };
    expect((await chat()).mcp).toBeUndefined(); // the setting alone: no token stored
    await ws.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
    expect((await chat()).mcp?.env.DUCKDOCK_MCP_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(JSON.stringify(await ws.call("settings.get", {}))).not.toContain("lin_api_x");
  } finally {
    ws.close();
    await server.stop();
  }
});

test("a trackers key an unreleased build left in host settings is dropped at start", async () => {
  const home = await temp();
  openDb(home).setSettings("host", { shell: "/bin/sh", trackers: { linear: {} } });
  expect(openDb(home).settings("host")).toEqual({ shell: "/bin/sh" });
});
