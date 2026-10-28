// The app's shared state (shared.ts) against real `duckdock serve` processes: a real one on a temp config (state.db
// there, opened here too as a TUI would), a mock one (a db of its own per run) and one without state.db (an older
// serve's behaviour). Each "page" is a fresh copy of shared.ts over this test's localStorage.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { journal, type Batch, type Op } from "../client/journal.ts";
import { openState } from "../client/state.ts";
import { state } from "../client/store.ts";
import { createWsClient } from "../client/ws.ts";
import { startServer } from "../hostd/server.ts";
import { stopHostd, testHome } from "../test-hostd.ts";
import { synced } from "../tui/synced.ts";
import type { Serve } from "./shared.ts";

const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), m };
};
let ls = storage();
globalThis.localStorage = ls as unknown as Storage;
const { saveDrafts } = await import("./drafts.ts");

const MAIN = join(import.meta.dir, "../main.ts");
const home = await testHome("dd-shared-");
const cfg = join(home, "cfg"), dir = join(cfg, "duckdock");
mkdirSync(dir, { recursive: true });
const hostd = (await startServer(home, () => fake))!;
const procs: Bun.Subprocess[] = [], clients: ReturnType<typeof createWsClient>[] = [];
afterAll(async () => {
  clients.forEach((c) => c.disconnect());
  procs.forEach((p) => p.kill("SIGKILL"));
  await hostd.stop();
  await stopHostd(home);
  await rm(home, { recursive: true, force: true });
});
afterEach(() => (clients.forEach((c) => c.disconnect()), state.seen.clear())); // serve takes one UI at a time; the store is this process's
const { DUCKDOCK_MOCK: _, ...base } = process.env;
const REAL = { ...base, HOME: home, XDG_CONFIG_HOME: cfg, DUCKDOCK_HOME: home };
const MOCK = { ...REAL, DUCKDOCK_MOCK: "1", TMPDIR: home };
writeFileSync(join(home, "not-a-dir"), "");
const OLD = { ...MOCK, TMPDIR: join(home, "not-a-dir") }; // the mock's state.db cannot open: no state: 1

async function serve(env: Record<string, string | undefined>) {
  const p = Bun.spawn(["bun", MAIN, "serve"], { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  procs.push(p);
  const reader = p.stdout.getReader();
  let line = "";
  while (!line.includes("\n")) line += new TextDecoder().decode((await reader.read()).value);
  reader.releaseLock();
  const { port, token } = JSON.parse(line) as { port: number; token: string };
  return { p, url: `ws://127.0.0.1:${port}/?token=${token}`, stop: async () => (p.kill("SIGKILL"), await p.exited) };
}
async function until(cond: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; !cond(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("timeout");
}
// A page load on url: a fresh shared.ts and ws client. ops: stands in for the client's stateOps (to lose a reply).
let pages = 0;
async function page(url: string, ops?: (b: Batch, real: (b: Batch) => Promise<{ hi?: number; busy?: true }>) => Promise<{ hi?: number; busy?: true }>) {
  const c = createWsClient(url);
  clients.push(c);
  const sh: typeof import("./shared.ts") = await import(`./shared.ts?p${++pages}`);
  const sent: Batch[] = [];
  let dbId = "";
  c.on((u) => void (u.type === "state" && (dbId = u.dbId)));
  const s: Serve = { on: c.on, connected: c.connected, stateOps: (b) => (sent.push(b), ops ? ops(b, c.stateOps) : c.stateOps(b)) };
  const seen = await sh.startShared(s, () => { throw new Error("reload"); });
  const pending = () => JSON.parse(ls.getItem(`duckdock.journal.${dbId}`) ?? '{"ops":[]}').ops.length as number;
  return { ...sh, c, seen, sent, pending, idle: () => until(() => !pending()) };
}
const db = () => { const s = openState(dir), x = s.snapshot(); s.close(); return x; };
// A TUI's write: its own journal, straight into state.db.
function tui(...ops: Op[]) {
  const s = openState(dir), j = journal();
  ops.forEach(j.push);
  j.ack(s.apply(j.take()!));
  s.close();
}
const offline = () => Object.assign(new Error("offline"), { offline: true });

const real = await serve(REAL);

test("check 3: a commit whose reply is lost, then a TUI write, then a reconnect: the TUI's text, the op applied once", async () => {
  let lose = true;
  const p = await page(real.url, async (b, send) => {
    const r = await send(b);
    if (!lose) return r;
    lose = false;
    tui({ t: "draft", key: "local/c3", text: "tui", base: db().drafts["local/c3"]!.rev });
    p.c.disconnect();
    await until(() => !p.c.connected()); // as ws.ts rejects: once the socket is gone
    throw offline();
  });
  p.setDrafts((m) => new Map(m).set("local/c3", "app"));
  await until(() => !p.c.connected());
  expect(p.pending()).toBe(1); // kept: not acked
  await p.c.reconnect();
  await p.idle();
  expect(db().drafts["local/c3"]).toEqual({ text: "tui", rev: 2 }); // app once, TUI once
  expect(db().lost).toEqual([]);
  expect(p.drafts().get("local/c3")).toBe("tui");
  expect(p.sent.map((b) => b.from)).toEqual([1, 1]); // the resend, skipped by the store
  p.c.disconnect();
});

test("check 3: offline edits in order, shown over a stale snapshot; a reload with them unacked keeps and applies them; queued typing makes no lost rows", async () => {
  const p = await page(real.url);
  p.c.disconnect();
  await until(() => !p.c.connected());
  p.setDrafts((m) => new Map(m).set("local/c3b", "a"));
  p.setDrafts((m) => new Map(m).set("local/c3b", "ab"));
  p.shelfOp({ t: "group.create", id: "g3", name: "G", color: 1 }, { t: "place", key: "local/w3", where: "g3" }, { t: "place", key: "local/w4", where: "pin" });
  p.shelfOp({ t: "place", key: "local/w4", where: "g3", at: 0 });
  tui({ t: "seen", key: "local/c3b", seq: 7 }); // the db moves on meanwhile
  expect(p.pending()).toBe(6); // "ab" not merged into "a": that one went out (its reply lost or not)
  // The reload: a new page, the journal from localStorage.
  const q = await page(real.url);
  expect(q.drafts().get("local/c3b")).toBe("ab");
  await q.idle();
  const s = db();
  expect(s.drafts["local/c3b"]?.text).toBe("ab");
  expect(s.shelf.groups.find((g) => g.id === "g3")?.members).toEqual(["local/w4", "local/w3"]);
  expect(s.lost).toEqual([]);
  expect(q.shelf().groups.find((g) => g.id === "g3")?.members).toEqual(["local/w4", "local/w3"]);
  q.c.disconnect();
});

test("check 8 (app side): an app change reaches a TUI within 1 s and a TUI's reaches the app; deltas carry what changed, not the snapshot", async () => {
  const store = openState(dir), t = synced(store, () => {}), stop = store.watch(t.remote, 100);
  const p = await page(real.url);
  const sizes: number[] = [];
  let seenNine = false;
  p.c.on((u) => u.type === "state" && u.delta && (sizes.push(JSON.stringify(u).length), (seenNine ||= u.delta.seen?.["local/c8"] === 9)));
  const t0 = Date.now();
  p.setDrafts((m) => new Map(m).set("local/c8", "from app"));
  await until(() => t.drafts.get("local/c8") === "from app", 1000);
  t.drafts.set("local/c8b", "from tui");
  await until(() => p.drafts().get("local/c8b") === "from tui", 1000);
  t.seen.save({ "local/c8": 9 });
  await until(() => seenNine && state.seen.get("local/c8") === 9, 1000);
  expect(Date.now() - t0).toBeLessThan(2000);
  for (const ch of "typing on") p.setDrafts((m) => new Map(m).set("local/c8", `${m.get("local/c8")}${ch}`)), await Bun.sleep(5);
  await p.idle();
  await until(() => t.drafts.get("local/c8") === "from apptyping on", 1000);
  console.log(`state deltas: ${sizes.join(", ")} bytes`);
  expect(Math.max(...sizes)).toBeLessThan(300);
  stop(), t.exit(), store.close();
  p.c.disconnect();
});

test("lost rows: a foreign write over the app's draft shows in the app and a TUI; its text on demand; Dismiss clears it in both", async () => {
  const store = openState(dir), t = synced(store, () => {}), stop = store.watch(t.remote, 100);
  const p = await page(real.url);
  p.setDrafts((m) => new Map(m).set("local/l1", "mine"));
  await p.idle();
  tui({ t: "draft", key: "local/l1", text: "theirs", base: 0 }); // typed over an older rev elsewhere
  await until(() => p.lostOf("local/l1").length === 1 && t.lost.some((x) => x.key === "local/l1"), 1000);
  const id = p.lostOf("local/l1")[0]!.id;
  expect((await p.c.lostText(id)).text).toBe("mine");
  expect(t.lostText(id)).toBe("mine");
  expect(p.drafts().get("local/l1")).toBe("theirs");
  p.dismissLost(id);
  expect(p.lostOf("local/l1")).toEqual([]);
  await until(() => !t.lost.some((x) => x.id === id), 1000);
  expect((await p.c.lostText(id)).text).toBeNull();
  stop(), t.exit(), store.close();
});

test("check 7: two browsers' stores: seen max, the same key in seen and drafts, a conflicting draft kept in lost, empty groups, other prefs kept", async () => {
  const groups = (id: string, name: string, m: string[]) => [{ id, name, color: 2, members: m }, { id: "empty", name: `${name}-empty`, color: 3, members: [] }];
  const one = storage(), two = storage();
  one.setItem("duckdock.seen", JSON.stringify({ "local/s7": 5, "local/x7": 1 }));
  one.setItem("duckdock.draft", saveDrafts(new Map([["local/s7", "first"], ["local/d7", "only one"]]), "local/s7"));
  one.setItem("duckdock.prefs", JSON.stringify({ theme: "dark", fontSize: 14, groups: groups("g1", "One", ["local/w71"]), pins: ["local/w70"] }));
  two.setItem("duckdock.seen", JSON.stringify({ "local/s7": 9, bad: "x" }));
  two.setItem("duckdock.draft", saveDrafts(new Map([["local/s7", "second"]]), "local/s7"));
  two.setItem("duckdock.prefs", JSON.stringify({ theme: "light", groups: groups("g1", "Two", ["local/w71", "local/w72"]), pins: ["local/w72"] }));
  for (const st of [one, two]) {
    globalThis.localStorage = (ls = st) as unknown as Storage;
    const p = await page(real.url);
    await p.idle();
    await until(() => !st.getItem("duckdock.seen"));
    expect(JSON.parse(st.getItem("duckdock.draft")!).copy).toBe(true);
    const prefs = JSON.parse(st.getItem("duckdock.prefs")!);
    expect(prefs.groups).toBeUndefined();
    expect(prefs.theme).toBe(st === one ? "dark" : "light");
    p.c.disconnect();
  }
  const s = db();
  expect(s.seen["local/s7"]).toBe(9);
  expect(s.seen["local/x7"]).toBe(1);
  expect(s.drafts["local/s7"]?.text).toBe("first");
  expect(s.drafts["local/d7"]?.text).toBe("only one");
  const lost = openState(dir);
  expect(s.lost.filter((x) => x.key === "local/s7").map((x) => lost.lostText(x.id))).toEqual(["second"]);
  lost.close();
  const mine = s.shelf.groups.filter((g) => /^(One|Two)/.test(g.name));
  expect(mine.map((g) => g.name)).toEqual(["One", "One-empty", "Two", "Two-empty"]);
  expect(mine.map((g) => g.members)).toEqual([["local/w71"], [], [], []]); // w72 was pinned by the second
  expect(new Set(mine.map((g) => g.id)).size).toBe(4); // fresh ids
  expect(s.shelf.pins).toEqual(expect.arrayContaining(["local/w70", "local/w72"]));
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
});

test("check 7: an import whose ack is lost before a reload is sent again, not imported twice; then the old keys go", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
  ls.setItem("duckdock.prefs", JSON.stringify({ theme: "dark", groups: [{ id: "a", name: "Twice?", color: 1, members: [] }], pins: [] }));
  const p = await page(real.url, async (b, send) => (await send(b), p.c.disconnect(), new Promise(() => {}))); // committed, the page gone
  await until(() => !p.c.connected());
  expect(ls.getItem("duckdock.prefs")).toContain("Twice?");
  const q = await page(real.url);
  await q.idle();
  expect(db().shelf.groups.filter((g) => g.name === "Twice?")).toHaveLength(1);
  expect(q.sent).toHaveLength(1);
  expect(q.sent[0]!.ops.filter((o) => o.t === "import")).toHaveLength(1);
  expect(JSON.parse(ls.getItem("duckdock.prefs")!)).toEqual({ theme: "dark" });
  q.c.disconnect();
});

test("check 9: real → mock → real on one origin: no journal replays across dbs; real legacy stores survive a first launch in mock and migrate after", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
  const legacy = { seen: JSON.stringify({ "local/s9": 4 }), draft: saveDrafts(new Map([["local/d9", "legacy"]]), "local/d9"), prefs: JSON.stringify({ theme: "dark", groups: [], pins: ["local/w9"] }) };
  ls.setItem("duckdock.seen", legacy.seen);
  ls.setItem("duckdock.draft", legacy.draft);
  ls.setItem("duckdock.prefs", legacy.prefs);
  // A real page whose ops never get through: its journal stays.
  const r1 = await page(real.url, () => new Promise(() => {}));
  r1.setDrafts((m) => new Map(m).set("local/r9", "real only"));
  const realJournal = [...ls.m.keys()].filter((k) => k.startsWith("duckdock.journal."));
  expect(realJournal).toHaveLength(1);
  r1.c.disconnect();
  const mock = await serve(MOCK);
  const m = await page(mock.url);
  expect(m.drafts().get("local/r9")).toBeUndefined();
  m.setDrafts((x) => new Map(x).set("local/m9", "mock only"));
  m.shelfOp({ t: "place", key: "local/w9m", where: "pin" });
  m.keepCopy(m.drafts(), "local/m9"); // useDrafts' effect: not over the legacy drafts
  await m.idle();
  expect(m.sent.flatMap((b) => b.ops).some((o) => o.t === "import" || (o.t === "draft" && o.key === "local/r9"))).toBe(false);
  expect([ls.getItem("duckdock.seen"), ls.getItem("duckdock.draft"), ls.getItem("duckdock.prefs")]).toEqual([legacy.seen, legacy.draft, legacy.prefs]);
  m.c.disconnect();
  await mock.stop();
  const r2 = await page(real.url);
  await r2.idle();
  const s = db();
  expect(s.drafts["local/r9"]?.text).toBe("real only");
  expect(s.drafts["local/m9"]).toBeUndefined();
  expect(s.shelf.pins).toContain("local/w9");
  expect(s.shelf.pins).not.toContain("local/w9m");
  expect(s.seen["local/s9"]).toBe(4);
  expect(s.drafts["local/d9"]?.text).toBe("legacy");
  expect(ls.getItem("duckdock.seen")).toBeNull();
  r2.c.disconnect();
});

test("check 10: an older app against this serve: state messages carry no id (old ws.ts ignores them), the hosts follow", async () => {
  const ws = new WebSocket(real.url), got: any[] = [];
  ws.onmessage = (e) => got.push(JSON.parse(e.data));
  await until(() => got.some((m) => m.type === "hosts"));
  ws.close();
  expect(got[0]).toEqual({ type: "state", state: 1, dbId: expect.any(String) });
  expect(got[1].snapshot.dbId).toBe(got[0].dbId);
  expect(got.filter((m) => m.type === "state").every((m) => !("id" in m))).toBe(true);
});

test("check 10: against an older serve, localStorage as before; new → old → new imports what changed meanwhile; a page on one kind reloads on the other", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
  const old = await serve(OLD);
  const c = createWsClient(old.url);
  clients.push(c);
  const sh: typeof import("./shared.ts") = await import(`./shared.ts?p${++pages}`);
  const seen = await sh.startShared({ on: c.on, connected: c.connected, stateOps: c.stateOps }, () => { throw new Error("reload"); });
  expect(sh.legacy()).toBe(true);
  sh.shelfOp({ t: "place", key: "local/w10", where: "pin" });
  seen.save({ "local/s10": 3 });
  expect(JSON.parse(ls.getItem("duckdock.prefs")!).pins).toEqual(["local/w10"]);
  expect(ls.getItem("duckdock.seen")).toBe(JSON.stringify({ "local/s10": 3 }));
  expect(sh.shelf().pins).toEqual(["local/w10"]);
  c.disconnect();
  await old.stop();
  const p = await page(real.url);
  await p.idle();
  expect(db().shelf.pins).toContain("local/w10");
  expect(db().seen["local/s10"]).toBe(3);
  expect(ls.getItem("duckdock.seen")).toBeNull();
  p.c.disconnect();
  // The serve behind a page changes kind: the page reloads.
  const fake: ((u: any) => void)[] = [];
  let up = true, reloads = 0;
  const f = await import(`./shared.ts?p${++pages}`);
  void f.startShared({ on: (fn: any) => fake.push(fn), connected: () => up, stateOps: () => new Promise(() => {}) }, () => reloads++);
  const emit = async (u: object) => (fake.forEach((fn) => fn(u)), await Bun.sleep(10));
  await emit({ type: "state", state: 1, dbId: "x" });
  await emit({ type: "state", state: 1, dbId: "x", snapshot: { dbId: "x", seen: {}, drafts: {}, lost: [], shelf: { groups: [], pins: [] } } });
  await emit({ type: "hosts" });
  up = false;
  await emit({ type: "hosts" });
  up = true;
  await emit({ type: "hosts" }); // a serve without state.db
  expect(reloads).toBe(1);
});

test("r3 budget over serve: 2k drafts of 50 KB: the snapshot once, typing sends deltas of the typed draft only", async () => {
  const big = join(home, "big"), s0 = openState(join(big, "duckdock")), j = journal();
  for (let i = 0; i < 2000; i++) j.push({ t: "draft", key: `local/b${i}`, text: String(i).padEnd(50_000, "x"), base: 0 });
  j.ack(s0.apply(j.take()!));
  s0.close();
  const srv = await serve({ ...REAL, XDG_CONFIG_HOME: big });
  const sizes: number[] = [];
  let full = 0, id = "";
  const c = createWsClient(srv.url);
  clients.push(c);
  c.on((u) => void (u.type === "state" && ((id = u.dbId), u.snapshot ? (full = JSON.stringify(u).length) : u.delta && sizes.push(JSON.stringify(u).length))));
  const sh: typeof import("./shared.ts") = await import(`./shared.ts?p${++pages}`);
  await sh.startShared({ on: c.on, connected: c.connected, stateOps: c.stateOps }, () => {});
  const t0 = performance.now();
  for (const ch of "hello world") sh.setDrafts((m) => new Map(m).set("local/b7", `${m.get("local/b7")}${ch}`)), await Bun.sleep(10);
  await until(() => sh.drafts().get("local/b7")?.endsWith("hello world") && !JSON.parse(ls.getItem(`duckdock.journal.${id}`)!).ops.length);
  await Bun.sleep(300); // the last delta
  console.log(`snapshot ${(full / 1e6).toFixed(1)} MB once; ${sizes.length} deltas while typing 11 chars in ${Math.round(performance.now() - t0)} ms: ${sizes.join(", ")} bytes`);
  expect(Math.max(...sizes)).toBeLessThan(51_000); // the one draft
  c.disconnect();
  await srv.stop();
});
