// The factory line (factory.ts): the invariants of its design, on scripted agents and a fake gh.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterFactory, FactoryItem, FactoryLog, Project, Session, SettingsView } from "../protocol.ts";
import { openDb } from "./db.ts";
import { canMove } from "./factory.ts";
import { git } from "./git.ts";
import { limits } from "./limits.ts";
import { cleanup, client, commit, moveRig, start, temp, until } from "./hostd-harness.ts";

afterEach(cleanup);

// gh on PATH records its arguments and prints a PR URL; pr view prints the file view (the PR's state), else open.
let bin = "", oldPath = "";
const ghCalls = () => (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8").trim().split("\n").filter((l) => !l.startsWith("pr view")) : []);
const prIs = (v: object | null) => (v ? writeFileSync(join(bin, "view"), JSON.stringify(v)) : rmSync(join(bin, "view"), { force: true }));
afterEach(() => prIs(null));
beforeAll(() => {
  Object.assign(limits, { prPollMs: 200 });
  bin = mkdtempSync(join(tmpdir(), "duckdock-gh-"));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${bin}/calls"\nif [ "$2" = view ]; then cat "${bin}/view" 2>/dev/null || echo '{"state":"OPEN"}'; exit 0; fi\necho https://github.com/o/r/pull/7\n`);
  chmodSync(join(bin, "gh"), 0o755);
  oldPath = process.env.PATH!;
  process.env.PATH = `${bin}:${oldPath}`;
});
afterAll(() => {
  process.env.PATH = oldPath;
  rmSync(bin, { recursive: true, force: true });
});

// Each send is one turn: commit writes and commits a file, dirty only writes it, noop changes nothing, hang never ends.
type Mode = "commit" | "dirty" | "noop" | "hang";
function agent(mode: Mode) {
  const sends: string[] = [], tokens: string[] = [];
  const factory: AdapterFactory = async ({ cwd, emit, mcp }) => (mcp && tokens.push(mcp.env.DUCKDOCK_MCP_TOKEN!), {
    agentSessionId: "a1",
    send(text) {
      sends.push(text);
      if (mode === "hang") return;
      void (async () => {
        if (mode !== "noop") writeFileSync(join(cwd, `f${sends.length}.txt`), "x\n");
        if (mode === "commit") {
          await git(cwd, ["add", "."]);
          await commit(cwd, `work ${sends.length}`);
        }
        emit({ type: "turn_complete", costUsd: 0.5 });
      })();
    },
    interrupt: async () => {},
    approve: () => {},
    stop: async () => {},
  });
  return { factory, sends, tokens };
}

async function line(mode: Mode, factory: object = {}, home?: string) {
  home ??= await temp();
  const a = agent(mode);
  const s = await start(home, a.factory);
  const c = await client(s.path);
  const { src } = await moveRig();
  const p = await c.call<Project>("project.add", { path: src });
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { stallTurns: 10, ...factory } } });
  const list = () => c.call<{ items: FactoryItem[]; log: FactoryLog[]; halted: string[] }>("factory.list", { project: p.id });
  const item = async (key: string) => (await list()).items.find((x) => x.key === key)!;
  const reach = (key: string, state: string) => until(async () => ((await item(key))?.state === state ? item(key) : null), 10_000, `${key} ${state}`);
  return { home, c, p, s, a, list, item, reach, src };
}

test("a chat that commits gets a draft PR; the log has the whole path", async () => {
  rmSync(join(bin, "calls"), { force: true });
  const { c, p, reach, list, a } = await line("commit");
  await c.call("factory.enqueue", { project: p.id, key: "eng-1", prompt: "ENG-1: fix it\n\nthe body" });
  const it = await reach("ENG-1", "pr");
  expect(it.reason).toBe("https://github.com/o/r/pull/7");
  expect(a.sends[0]).toStartWith("ENG-1: fix it");
  expect(ghCalls()).toEqual(["pr create --draft --fill --head duckdock/eng-1"]);
  expect((await list()).log.map((l) => l.to)).toEqual(["queued", "working", "claimed", "pr"]);
  const ws = (await c.call<Session[]>("session.list"))[0]!.workspace;
  expect([ws.name, ws.label]).toEqual(["eng-1", "fix it"]); // the ticket's title, without its key
  expect((await list()).log.find((l) => l.to === "claimed")!.reason).toBe((await git(ws.dir, ["rev-parse", "HEAD"])).trim()); // the candidate SHA
  expect(await c.call<Session[]>("session.list").then((ss) => ss[0]!.plan)).toBeUndefined(); // no plan mode: it must commit
  await c.call("session.remove", { session: it.session }); // past its chat, it still lets go of the ref
  await until(async () => ((await list()).items[0]!.session === null ? true : null), 10_000, "ref dropped");
});

test("an empty diff never becomes a PR: sent back, then waiting-human", async () => {
  rmSync(join(bin, "calls"), { force: true });
  const { c, p, reach, a } = await line("noop", { retries: 1 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2", prompt: "fix it" });
  const it = await reach("ENG-2", "waiting-human");
  expect(it.reason).toBe("defect: no commits on the branch");
  expect(it.attempts).toBe(1);
  expect(a.sends).toHaveLength(2);
  expect(a.sends[1]).toContain("no commits on the branch");
  expect(ghCalls()).toEqual([]);
});

test("files written but not committed are no claim", async () => {
  const { c, p, reach } = await line("dirty", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-3", prompt: "fix it" });
  expect((await reach("ENG-3", "waiting-human")).reason).toBe("defect: no commits on the branch");
});

test("limit: turns in a row without a file change", async () => {
  const { c, p, reach } = await line("noop", { retries: 9, stallTurns: 2 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-4", prompt: "x" });
  expect((await reach("ENG-4", "waiting-human")).reason).toBe("2 turns without a file change");
});

test("limit: turns", async () => {
  const { c, p, reach } = await line("dirty", { retries: 9, maxTurns: 2 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-5", prompt: "x" });
  const t = await reach("ENG-5", "waiting-human");
  expect([t.reason, t.turns]).toEqual(["2 turns", 2]);
});

test("limit: dollars", async () => {
  const { c, p, reach } = await line("dirty", { retries: 9, maxUsd: 0.9 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-6", prompt: "x" });
  expect((await reach("ENG-6", "waiting-human")).reason).toBe("over $0.9");
});

test("wip: one chat at a time; halt holds the queue", async () => {
  const { c, p, list, reach } = await line("hang", { wip: 1 });
  for (const k of ["ENG-7", "ENG-8", "ENG-9"]) await c.call("factory.enqueue", { project: p.id, key: k, prompt: `do ${k}` });
  await reach("ENG-7", "working");
  await Bun.sleep(2500); // a tick past it
  expect((await list()).items.map((x) => x.state)).toEqual(["working", "queued", "queued"]);
  expect(await c.call<Session[]>("session.list")).toHaveLength(1);

  await c.call("factory.halt", { project: p.id, on: true });
  expect((await list()).halted).toEqual([p.id]);
});

test("an item waiting for the human holds its wip place", async () => {
  const { c, p, reach, list } = await line("noop", { wip: 1, retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-16", prompt: "x" });
  await reach("ENG-16", "waiting-human");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-17", prompt: "y" });
  await Bun.sleep(2500); // a tick past it
  expect((await list()).items.map((x) => x.state)).toEqual(["waiting-human", "queued"]);
  await c.call("factory.resolve", { project: p.id, key: "ENG-16", to: "dropped" });
  await reach("ENG-17", "waiting-human"); // its place freed: it ran
});

test("only hostd moves an item: no agent tool, resolve only from waiting-human", async () => {
  expect(canMove("waiting-human", "pr")).toBe(false);
  expect(canMove("working", "pr")).toBe(false);
  expect(canMove("queued", "claimed")).toBe(false);
  const { MCP_READ_TOOLS } = await import("../protocol.ts");
  expect(MCP_READ_TOOLS.some((t) => t.startsWith("factory"))).toBe(false);
  expect(readFileSync(join(import.meta.dir, "../mcp.ts"), "utf8")).not.toContain("factory");

  const { c, p, reach, a, home } = await line("hang");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-10", prompt: "x" });
  await reach("ENG-10", "working");
  await expect(c.call("factory.resolve", { project: p.id, key: "ENG-10", to: "queued" })).rejects.toThrow("only a waiting-human item is resolved");
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-10", prompt: "x" })).rejects.toThrow("already on the line");
  await until(async () => a.tokens.at(-1) ?? null, 10_000, "the agent started");
  // its bypass chat writes to no tracker: no one approves those calls
  await expect(c.call("tracker.call", { token: a.tokens.at(-1), op: "comment", args: { text: "done" } })).rejects.toThrow("ticket comment is off in a factory chat");
  // nor once its item lets go of it (a replaced chat, a dropped item put on again)
  openDb(home).raw.run("UPDATE factory_items SET session = NULL");
  await expect(c.call("tracker.call", { token: a.tokens.at(-1), op: "comment", args: { text: "done" } })).rejects.toThrow("ticket comment is off in a factory chat");
});

test("an item's stale session id never takes the chat that reuses it: not marked, not sent to; the item waits for the human", async () => {
  const { s, p, c, item, home, a } = await line("hang");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-11", prompt: "x" });
  const id = await until(async () => (await item("ENG-11"))?.session ?? null, 10_000, "its chat");
  expect(openDb(home).sessionOpts(id).factory).toBe(true);
  await s.stop();
  openDb(home).setSessionOpts(id, {}); // a user's chat that drew the removed factory chat's id
  const sent = a.sends.length;
  const c2 = await client((await start(home, a.factory)).path);
  const it = await until(async () => {
    const x = (await c2.call<{ items: FactoryItem[] }>("factory.list", { project: p.id })).items.find((y) => y.key === "ENG-11");
    return x?.state === "waiting-human" ? x : null;
  }, 10_000, "ENG-11 parked");
  expect(it.reason).toBe("its chat was removed");
  expect([openDb(home).sessionOpts(id).factory, a.sends.length]).toEqual([undefined, sent]);
  // put back on: a new chat in its worktree, never the user's
  await c2.call("factory.resolve", { project: p.id, key: "ENG-11", to: "queued" });
  await until(() => a.sends.length > sent, 10_000, "its new chat");
  const now = (await c2.call<{ items: FactoryItem[] }>("factory.list", { project: p.id })).items[0]!;
  expect([now.state, now.workspace, now.session === id]).toEqual(["working", it.workspace, false]);
  expect(openDb(home).sessionOpts(id).factory).toBeUndefined();
});

test("a chat removed while its item waits: put back on, the item gets a new chat in its worktree", async () => {
  const { c, p, reach, a } = await line("noop", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-20", prompt: "x" });
  const it = await reach("ENG-20", "waiting-human");
  await c.call("session.remove", { session: it.session });
  await c.call("factory.resolve", { project: p.id, key: "ENG-20", to: "queued" });
  const again = await reach("ENG-20", "waiting-human");
  expect(again.reason).toBe("defect: no commits on the branch"); // judged in a new chat, not parked on the old one
  expect([again.workspace, again.session === it.session, a.sends.length]).toEqual([it.workspace, false, 2]);
});

test("a chat removed while its item works: the item waits for the human and frees its wip place", async () => {
  const { c, p, reach, item } = await line("hang", { wip: 1 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-21", prompt: "x" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-22", prompt: "y" });
  const id = await until(async () => (await item("ENG-21"))?.session ?? null, 10_000, "its chat");
  await c.call("session.remove", { session: id });
  const it = await reach("ENG-21", "waiting-human");
  expect([it.reason, it.session]).toEqual(["its chat was removed", null]);
  await reach("ENG-22", "working");
});

test("enqueue needs the project's factory settings", async () => {
  const c = await client((await start(await temp())).path);
  const p = await c.call<Project>("project.add", { path: (await moveRig()).src });
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-11", prompt: "x" })).rejects.toThrow("no factory settings");
});

test("local [factory] runs the line beside an untrusted project file, which raises nothing; null takes it away", async () => {
  const c = await client((await start(await temp())).path);
  const { src } = await moveRig();
  mkdirSync(join(src, ".duckdock"));
  writeFileSync(join(src, ".duckdock/settings.toml"), "[factory]\nwip = 9\nmaxUsd = 500\n"); // never trusted
  const p = await c.call<Project>("project.add", { path: src });
  const configured = async () => (await c.call<{ configured: Record<string, object> }>("factory.list", {})).configured;
  expect(await configured()).toEqual({});
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3 } } });
  expect(await configured()).toEqual({ [p.id]: { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3 } });
  expect((await c.call<SettingsView>("settings.get", { project: p.id })).fileFactory).toBeUndefined(); // the app's switch stays free
  await c.call("factory.halt", { project: p.id, on: true }); // enqueued, not started
  await c.call("factory.enqueue", { project: p.id, key: "ENG-16", prompt: "x" });
  await c.call("settings.setLocal", { project: p.id, patch: { factory: null } });
  expect(await configured()).toEqual({});
});

test("a hostd restart mid-turn keeps the item's chat: no second one", async () => {
  const one = await line("hang", { retries: 5 });
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-12", prompt: "x" });
  const before = await until(async () => ((await one.item("ENG-12"))?.session ? one.item("ENG-12") : null), 10_000, "its chat");
  await until(() => one.a.sends.length > 0, 10_000, "its prompt"); // mid-turn: the agent never ends it
  one.c.close();
  await one.s.stop();

  const a = agent("hang");
  const c = await client((await start(one.home, a.factory)).path);
  await until(() => a.sends.length > 0, 10_000, "the retry"); // judged on start: no commits yet, sent back to its chat
  const { items } = await c.call<{ items: FactoryItem[] }>("factory.list", {});
  expect([items[0]!.session, items[0]!.workspace, items[0]!.attempts]).toEqual([before.session, before.workspace, 1]);
  expect(await c.call<Session[]>("session.list")).toHaveLength(1);
}, 30_000);

test("a waiting-human item resolved to queued is judged again in its own chat", async () => {
  const { c, p, reach, a } = await line("noop", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-13", prompt: "x" });
  const it = await reach("ENG-13", "waiting-human");
  const ws = (await c.call<Session[]>("session.list"))[0]!.workspace;
  writeFileSync(join(ws.dir, "human.txt"), "fixed by hand\n"); // the human finishes it
  await git(ws.dir, ["add", "."]);
  await commit(ws.dir, "by hand");
  await c.call("factory.resolve", { project: p.id, key: "ENG-13", to: "queued" });
  const done = await reach("ENG-13", "pr");
  expect(done.session).toBe(it.session);
  expect(a.sends).toHaveLength(1);
});

test("the project file's [factory] holds only while trusted: an edit stops the line", async () => {
  const c = await client((await start(await temp())).path);
  const { src } = await moveRig();
  mkdirSync(join(src, ".duckdock"));
  writeFileSync(join(src, ".duckdock/settings.toml"), "[factory]\nwip = 1\nmaxUsd = 5\n");
  const p = await c.call<Project>("project.add", { path: src });
  const v = await c.call<SettingsView>("settings.get", { project: p.id });
  await c.call("settings.trust", { project: p.id, hash: v.trust!.hash });
  await c.call("factory.halt", { project: p.id, on: true }); // enqueued, not started
  await c.call("factory.enqueue", { project: p.id, key: "ENG-14", prompt: "x" });
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3 } } });
  expect((await c.call<SettingsView>("settings.get", { project: p.id })).fileFactory).toBe(true); // local values don't hide the file's table
  await c.call("settings.setLocal", { project: p.id, patch: { factory: null } });
  writeFileSync(join(src, ".duckdock/settings.toml"), "[factory]\nwip = 1\nmaxUsd = 500\n"); // an agent raising its limit
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-15", prompt: "x" })).rejects.toThrow("no factory settings");
  await expect(c.call("settings.setLocal", { project: p.id, patch: { factory: { wip: -1 } } })).rejects.toThrow("local.factory.wip must be a whole number");
});

test("the same task twice under another key is refused while the first is on the line", async () => {
  const { c, p, reach } = await line("noop", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-16", prompt: "fix the  thing\n" });
  await reach("ENG-16", "waiting-human");
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-17", prompt: " fix the thing" })).rejects.toThrow("the same task is ENG-16 (waiting-human)");
  await c.call("factory.resolve", { project: p.id, key: "ENG-16", to: "dropped" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-17", prompt: "fix the thing" }); // dropped: off the line
});

test("a worktree a killed hostd added but never saved is taken over: the item still gets its PR", async () => {
  const { c, p, reach, src, home } = await line("commit");
  const orphan = join(home, "wt", "orphan");
  await git(src, ["worktree", "add", "-q", "-b", "duckdock/eng-19", orphan]); // hostd died before its row
  await c.call("factory.enqueue", { project: p.id, key: "ENG-19", prompt: "x" });
  await reach("ENG-19", "pr");
  expect(realpathSync((await c.call<Session[]>("session.list"))[0]!.workspace.dir)).toBe(realpathSync(orphan));
});

const SHA = "a".repeat(40);

test("a merged PR takes its item to merged, with the landed SHA; the key then starts a new run", async () => {
  const { c, p, reach, list } = await line("commit");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-20", prompt: "x" });
  await reach("ENG-20", "pr");
  await expect(c.call("factory.enqueue", { project: p.id, key: "ENG-20", prompt: "x" })).rejects.toThrow("already on the line (pr)");
  prIs({ state: "MERGED", mergeCommit: { oid: SHA } });
  expect((await reach("ENG-20", "merged")).reason).toBe(SHA);
  expect((await list()).log.at(-1)).toMatchObject({ from: "pr", to: "merged", reason: SHA, run: 1 });
  prIs(null);

  const again = await c.call<FactoryItem>("factory.enqueue", { project: p.id, key: "ENG-20", prompt: "x" });
  expect([again.state, again.run]).toEqual(["queued", 2]);
  const it = await reach("ENG-20", "pr");
  const ws = (await c.call<Session[]>("session.list")).find((s) => s.id === it.session)!.workspace;
  expect(ws.branch).toBe("duckdock/eng-20-2"); // its own branch, not the merged run's
  expect((await list()).log.map((l) => `${l.run}:${l.to}`)).toEqual(["1:queued", "1:working", "1:claimed", "1:pr", "1:merged", "2:queued", "2:working", "2:claimed", "2:pr"]);
}, 30_000);

test("a PR closed unmerged takes its item to closed; the key is free", async () => {
  const { c, p, reach } = await line("commit");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-21", prompt: "x" });
  await reach("ENG-21", "pr");
  prIs({ state: "CLOSED", mergeCommit: null });
  expect((await reach("ENG-21", "closed")).reason).toBe("https://github.com/o/r/pull/7");
  prIs(null);
  expect((await c.call<FactoryItem>("factory.enqueue", { project: p.id, key: "ENG-21", prompt: "x" })).run).toBe(2);
});

test("the user drops a pr item by hand; only GitHub's state merges or closes it", async () => {
  expect(canMove("working", "merged") || canMove("claimed", "merged") || canMove("waiting-human", "closed") || canMove("merged", "pr")).toBe(false);
  const { c, p, reach, item } = await line("commit");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-22", prompt: "x" });
  await reach("ENG-22", "pr");
  await expect(c.call("factory.resolve", { project: p.id, key: "ENG-22", to: "queued" })).rejects.toThrow("only a waiting-human item is resolved, or a pr one dropped");
  await expect(c.call("factory.resolve", { project: p.id, key: "ENG-22", to: "merged" })).rejects.toThrow('to must be "queued" or "dropped"');
  expect((await c.call<FactoryItem>("factory.resolve", { project: p.id, key: "ENG-22", to: "dropped" })).state).toBe("dropped");
  prIs({ state: "MERGED", mergeCommit: { oid: SHA } });
  await Bun.sleep(600); // polls past it
  expect((await item("ENG-22")).state).toBe("dropped");
  expect((await c.call<FactoryItem>("factory.enqueue", { project: p.id, key: "ENG-22", prompt: "x" })).run).toBe(2);
});
