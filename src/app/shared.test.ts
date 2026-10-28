// The app's shared state (shared.ts) against real `duckdock serve` processes: a real one on a temp config (state.db
// there, opened here too as a TUI would) and a mock one (a db of its own per run), or a fake serve. Each "page" is a
// fresh copy of shared.ts over this test's localStorage.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import { journal, type Batch, type Op } from "../client/journal.ts";
import { openState } from "../client/state.ts";
import { dismiss, state } from "../client/store.ts";
import { createWsClient } from "../client/ws.ts";
import { t } from "../i18n/index.ts";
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
  expect(p.pending()).toBe(5); // "ab" merged into "a": nothing goes out while disconnected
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

test("check 9: real → mock → real on one origin: no journal replays across dbs", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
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
  m.keepCopy(m.drafts(), "local/m9"); // useDrafts' effect: main.rs's error page reads the text
  expect(JSON.parse(ls.getItem("duckdock.draft")!).text).toBe("mock only");
  await m.idle();
  expect(m.sent.flatMap((b) => b.ops).some((o) => o.t === "draft" && o.key === "local/r9")).toBe(false);
  m.c.disconnect();
  await mock.stop();
  const r2 = await page(real.url);
  await r2.idle();
  const s = db();
  expect(s.drafts["local/r9"]?.text).toBe("real only");
  expect(s.drafts["local/m9"]).toBeUndefined();
  expect(s.shelf.pins).not.toContain("local/w9m");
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

test("F2: 3k keystrokes offline: one op kept, none sent; back online it goes; storage full is told, the text kept and sent", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
  const p = await page(real.url);
  p.c.disconnect();
  await until(() => !p.c.connected());
  for (let i = 0; i < 3000; i++) p.setDrafts((m) => new Map(m).set("local/f2", `${m.get("local/f2") ?? ""}x`));
  expect(p.pending()).toBe(1);
  expect([...ls.m.values()].join("").length).toBeLessThan(4000);
  expect(p.sent).toEqual([]);
  await p.c.reconnect();
  await p.idle();
  expect(db().drafts["local/f2"]?.text).toBe("x".repeat(3000));
  const set = ls.setItem;
  ls.setItem = () => { throw new Error("QuotaExceededError"); };
  p.setDrafts((m) => new Map(m).set("local/f2", "kept"));
  expect(state.notices.at(-1)?.text).toBe(t("shared.unsaved"));
  dismiss(state.notices.at(-1)!.id); // the store is shared with the other test files
  expect(p.drafts().get("local/f2")).toBe("kept");
  await until(() => db().drafts["local/f2"]?.text === "kept");
  ls.setItem = set;
  p.c.disconnect();
});

// A page on a serve of the test's own: emit(u) is serve's message.
async function fakePage(ops: (b: Batch) => Promise<{ hi?: number; late?: true }>, connected = () => true) {
  const fns: ((u: any) => void)[] = [], out = { reloads: 0 };
  const sh: typeof import("./shared.ts") = await import(`./shared.ts?p${++pages}`);
  void sh.startShared({ on: (fn) => fns.push(fn), connected, stateOps: ops }, () => out.reloads++);
  const emit = async (u: object) => (fns.forEach((fn) => fn(u)), await Bun.sleep(10));
  return Object.assign(out, { sh, emit });
}
const snapshot = (dbId: string, drafts: Record<string, { text: string; rev: number }> = {}) => ({ dbId, seen: {}, drafts, lost: [], shelf: { groups: [], pins: [] } });

test("F3: an ack whose state comes later (serve's snapshot BUSY): the acked text stays shown and is typed on; the state then wins", async () => {
  const sent: Batch[] = [];
  const f = await fakePage(async (b) => (sent.push(b), { hi: b.from + b.ops.length - 1, late: true }));
  await f.emit({ type: "state", state: 1, dbId: "f3" });
  await f.emit({ type: "state", state: 1, dbId: "f3", snapshot: snapshot("f3", { "h/f3": { text: "old", rev: 1 } }) });
  f.sh.setDrafts((m) => new Map(m).set("h/f3", "new committed text"));
  await Bun.sleep(10);
  expect(sent).toHaveLength(1);
  expect(f.sh.drafts().get("h/f3")).toBe("new committed text");
  f.sh.setDrafts((m) => new Map(m).set("h/f3", `${m.get("h/f3")}!`));
  await Bun.sleep(10);
  expect(sent[1]!.ops).toEqual([{ t: "draft", key: "h/f3", text: "new committed text!", base: 1 }]);
  await f.emit({ type: "state", state: 1, dbId: "f3", delta: { drafts: { "h/f3": { text: "from a TUI", rev: 4 } } } });
  expect(f.sh.drafts().get("h/f3")).toBe("from a TUI");
  await f.emit({ type: "state", state: 1, dbId: "another db" });
  expect(f.reloads).toBe(1);
});

test("F4: a second window without the journal's lock is read-only with a notice, its edits refused, until the lock is its", async () => {
  globalThis.localStorage = (ls = storage()) as unknown as Storage;
  const waiting: (() => unknown)[] = [];
  let held = false;
  const nav = globalThis.navigator as { locks?: unknown };
  nav.locks = { request: (_: string, f: () => unknown) => void (held ? waiting.push(f) : ((held = true), setTimeout(f))) };
  const one = await fakePage(() => new Promise(() => {}), () => false), two = await fakePage(() => new Promise(() => {}), () => false);
  delete nav.locks;
  const elsewhere = () => state.notices.some((n) => n.text === t("shared.elsewhere"));
  await Promise.all([one, two].map((f) => f.emit({ type: "state", state: 1, dbId: "f4" })));
  await Bun.sleep(1100); // the wait for the lock
  await Promise.all([one, two].map((f) => f.emit({ type: "state", state: 1, dbId: "f4", snapshot: snapshot("f4") })));
  expect([one.sh.ownsJournal(), two.sh.ownsJournal(), elsewhere()]).toEqual([true, false, true]);
  one.sh.setDrafts((m) => new Map(m).set("h/f4", "first window"));
  two.sh.setDrafts((m) => new Map(m).set("h/f4", "second window"));
  expect(two.sh.drafts().get("h/f4")).toBeUndefined();
  expect(JSON.parse(ls.getItem("duckdock.journal.f4")!).ops).toEqual([{ t: "draft", key: "h/f4", text: "first window", base: 0 }]);
  waiting.shift()!(); // the first window closed
  await Bun.sleep(10);
  expect([two.sh.ownsJournal(), elsewhere(), two.sh.drafts().get("h/f4")]).toEqual([true, false, "first window"]);
  two.sh.setDrafts((m) => new Map(m).set("h/f4", "second window"));
  expect(JSON.parse(ls.getItem("duckdock.journal.f4")!).ops.at(-1).text).toBe("second window");
});

test("F8: the sidebar's pin button reads and toggles the shared shelf, not the prefs", async () => {
  const { createElement, isValidElement } = await import("react");
  const { testRender } = await import("@opentui/react/test-utils");
  const { Sidebar } = await import("./side.tsx");
  const sh = await import("./shared.ts");
  const fns: ((u: any) => void)[] = [];
  void sh.startShared({ on: (fn) => fns.push(fn), connected: () => false, stateOps: () => new Promise(() => {}) }, () => {});
  const shelf = { groups: [{ id: "g", name: "G", color: 1, members: ["local/w8"] }], pins: ["local/w8"] };
  for (const u of [{ type: "state", state: 1, dbId: "f8" }, { type: "state", state: 1, dbId: "f8", snapshot: { ...snapshot("f8"), shelf } }]) fns.forEach((fn) => fn(u));
  await until(() => sh.on());
  // The sidebar's tree (as strip.test reads the strip's): the group's workspace row and its pin button.
  const h = { name: "local", connected: true, sessions: [], workspaces: [{ id: "w8", label: "w8", branch: "b", mode: "worktree" }] } as any, put: unknown[] = [];
  const a = new Proxy({ wsAt: () => [{ h, p: { id: "p", name: "p" }, w: h.workspaces[0] }], putWs: (...x: unknown[]) => put.push(x) } as any, { get: (o, k) => o[k] ?? (() => undefined) });
  let el: any;
  const Host = () => ((el = Sidebar({ behind: false, curHost: "local", otherN: 0, needs: [], others: [], connecting: false, pinned: [], ugs: shelf.groups, isLive: () => true,
    side: [], wsKey: null, projSel: null, flash: null, renaming: null, card: null, a } as any)), createElement("text", null, "side"));
  const s = await testRender(createElement(Host), { width: 10, height: 1 });
  const all = (n: any, out: any[] = []): any[] => (Array.isArray(n) ? n.forEach((x) => all(x, out)) : isValidElement(n) && (out.push(n), all((n.props as any).children, out)), out);
  const pin = all(el).find((x) => x.props.icon === "pin")!.props;
  s.renderer.destroy();
  expect([pin["aria-pressed"], pin.label.startsWith(t("menu.unpin"))]).toEqual([true, true]);
  pin.onClick({ stopPropagation() {} });
  expect(put).toEqual([["local/w8", null]]);
});
