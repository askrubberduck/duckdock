// The client's side of agent ticket access (conn.ts): the agents mode applied to a host on connect and on change,
// and tracker.ask answered. Against a fake hostd that records what it is told.
import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Socket } from "bun";
import { merge } from "../hostd/settings.ts";
import { VERSION, type HostSettings } from "../protocol.ts";
import type { Trackers } from "../tickets.ts";
import { testHome } from "../test-hostd.ts";
import { createClient } from "./conn.ts";

const home = await testHome("dd-ctrk-");
const was = process.env.DUCKDOCK_HOME;
process.env.DUCKDOCK_HOME = home;

const secrets = new Map<string, string>();
let host: HostSettings = {};
const offers: boolean[] = [], answers: any[] = [];
let sock: Socket<{ buf: string }> | undefined;
let lag = 0; // ms before each answer: a slow host
const handlers: Record<string, (p: any) => unknown> = {
  "host.info": () => ({ version: VERSION, platform: "test", tools: {} }),
  "project.list": () => [],
  "workspace.list": () => [],
  "session.list": () => [],
  "secret.list": () => [...secrets.keys()].map((name) => ({ name, updatedAt: 1 })),
  "secret.set": (p) => (secrets.set(p.name, p.value), {}),
  "secret.delete": (p) => (secrets.delete(p.name), {}),
  "settings.get": () => ({ host, effective: host, source: null }),
  "settings.setHost": (p) => (host = merge(host, p.patch)),
  "tracker.offer": (p) => (offers.push(p.on), {}),
  "tracker.answer": (p) => (answers.push(p), {}),
};
const server = Bun.listen<{ buf: string }>({
  unix: join(home, "hostd.sock"),
  socket: {
    open: (s) => void ((s.data = { buf: "" }), (sock = s)),
    data(s, chunk) {
      const lines = (s.data.buf + chunk.toString()).split("\n");
      s.data.buf = lines.pop()!;
      for (const l of lines) {
        const m = JSON.parse(l);
        const out = JSON.stringify({ id: m.id, result: handlers[m.method]?.(m.params) ?? {} }) + "\n";
        if (lag) setTimeout(() => s.write(out), lag);
        else s.write(out);
      }
    },
  },
});

const JIRA = { site: "https://acme.atlassian.net", email: "me@acme.com", token: "jira-tok" };
let cfg: Trackers = { agents: "sync", linear: { apiKey: "lin-tok" }, jira: JIRA }; // as the client connects
const fetched: string[] = [];
const fakeFetch = (async (url: string) => {
  fetched.push(url);
  return new Response(JSON.stringify({ data: { viewer: { assignedIssues: { nodes: [{ identifier: "ENG-1", title: "Fix", url: "https://l/ENG-1", updatedAt: "2026-10-01", state: { name: "Todo", type: "unstarted" } }] } } } }));
}) as unknown as typeof fetch;
const client = createClient(["local"], { read: () => cfg, fetch: fakeFetch });
afterAll(async () => {
  await client.removeHost("local");
  server.stop(true);
  process.env.DUCKDOCK_HOME = was;
  await rm(home, { recursive: true, force: true });
});

async function until(cond: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !cond(); await Bun.sleep(10)) if (Date.now() > end) throw new Error("timeout");
}
const ask = (p: object) => sock!.write(JSON.stringify({ method: "tracker.ask", params: p }) + "\n");

test("sync on connect: tokens as secrets, which trackers in host settings, no offer", async () => {
  await until(() => offers.length === 1);
  expect(Object.fromEntries(secrets)).toEqual({ DUCKDOCK_LINEAR_KEY: "lin-tok", DUCKDOCK_JIRA_TOKEN: "jira-tok" });
  expect(host.trackers).toEqual({ linear: {}, jira: { site: JIRA.site, email: JIRA.email } });
  expect(offers).toEqual([false]);

  cfg = { agents: "sync", linear: { apiKey: "lin-tok2" } }; // Jira cleared, Linear rotated
  client.trackersChanged!();
  await until(() => offers.length === 2);
  expect(Object.fromEntries(secrets)).toEqual({ DUCKDOCK_LINEAR_KEY: "lin-tok2" });
  expect(host.trackers).toEqual({ linear: {} });
});

test("relay: what sync left is removed, the client offers and answers asks with its own trackers", async () => {
  cfg = { agents: "relay", linear: { apiKey: "lin-tok" } };
  client.trackersChanged!();
  await until(() => offers.length === 3);
  expect(offers.at(-1)).toBe(true);
  expect(secrets.size).toBe(0);
  expect(host.trackers).toBeUndefined();

  ask({ id: "a1", op: "search", args: { query: "fix" }, trusted: false });
  await until(() => answers.length === 1);
  expect(answers[0]).toMatchObject({ id: "a1", result: { tickets: [{ key: "ENG-1", title: "Fix" }] } });
  expect(fetched).toEqual(["https://api.linear.app/graphql"]);

  ask({ id: "a2", op: "delete", args: {}, trusted: true });
  ask({ id: "a3", op: "comment", args: { key: "ENG-1", text: "x" }, trusted: false });
  await until(() => answers.length === 3);
  expect(answers.slice(1)).toEqual([{ id: "a2", error: "tracker op delete refused" }, { id: "a3", error: "ticket comment refused: the project is not trusted" }]);
  expect(fetched.length).toBe(1);
});

test("off: no offer, nothing synced, asks refused", async () => {
  secrets.set("DUCKDOCK_JIRA_TOKEN", "old");
  cfg = { agents: "off", jira: JIRA };
  client.trackersChanged!();
  await until(() => offers.length === 4);
  expect(offers.at(-1)).toBe(false);
  expect(secrets.size).toBe(0);
  ask({ id: "a4", op: "get", args: { key: "ENG-1" }, trusted: true });
  await until(() => answers.length === 4);
  expect(answers[3]).toEqual({ id: "a4", error: "this duckdock client does not relay tickets" });
});

test("runs on one host never overlap: sync then relay on a slow host ends with nothing synced", async () => {
  lag = 30;
  try {
    const n = offers.length;
    cfg = { agents: "sync", linear: { apiKey: "lin-tok" }, jira: JIRA };
    client.trackersChanged!();
    cfg = { agents: "relay", linear: { apiKey: "lin-tok" } }; // while the sync is on its way
    client.trackersChanged!();
    await until(() => offers.length === n + 2);
    expect(secrets.size).toBe(0);
    expect(host.trackers).toBeUndefined();
    expect(offers.at(-1)).toBe(true);
  } finally {
    lag = 0;
  }
});
