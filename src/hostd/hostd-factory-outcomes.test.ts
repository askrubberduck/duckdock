// The factory line's outcomes (factory.ts prPoll's held window, escape, metrics): on scripted agents, a fake gh and
// a real origin the test pushes reverts to.
import { afterEach, expect, test } from "bun:test";
import { AGENT_METHODS, type FactoryItem, type FactoryMetrics, type Session } from "../protocol.ts";
import { wilson } from "../stats.ts";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);

const { prIs } = fakeGh();
const DAY = 86_400_000;

// An item through to merged, with SHA as its landed commit; base: its workspace's base branch.
async function merged(o: object = {}, sha = "a".repeat(40)) {
  const l = await line("commit", o);
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1", prompt: "x" });
  await l.reach("ENG-1", "pr");
  prIs({ state: "MERGED", mergeCommit: { oid: sha } });
  const it = await l.reach("ENG-1", "merged");
  prIs(null);
  const base = (await l.c.call<Session[]>("session.list"))[0]!.workspace.baseBranch!;
  // A revert of sha on origin's base branch, committed at `at`.
  const revert = async (at = new Date(), to = base) => {
    await git(l.src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", `Revert "x"\n\nThis reverts commit ${sha}.`], { GIT_COMMITTER_DATE: at.toISOString() });
    await git(l.src, ["push", "-q", "origin", `HEAD:refs/heads/${to}`]);
    return (await git(l.src, ["rev-parse", "HEAD"])).trim();
  };
  const end = (ms: number) => openDb(l.home).raw.query("UPDATE factory_items SET held_until = ?").run(ms);
  return { ...l, it, sha, revert, end };
}

test("merged is held for heldDays; once the window passes without a revert it is kept", async () => {
  const { it, reach, end, list } = await merged({ heldDays: 3 });
  expect(Math.abs(it.heldUntil! - (Date.now() + 3 * DAY))).toBeLessThan(60_000);
  await Bun.sleep(600); // polls past it: in its window
  expect((await list()).items[0]!.state).toBe("merged");
  end(1);
  await reach("ENG-1", "kept");
  expect((await list()).log.map((l) => l.to).slice(-2)).toEqual(["merged", "kept"]);
}, 30_000);

test("a revert of the landed SHA on the base branch within the window escapes it, with the revert named", async () => {
  const { reach, revert } = await merged();
  const sha = await revert();
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("its workspace gone, a revert on origin's default branch still escapes it", async () => {
  const { reach, revert, home, src } = await merged();
  // a clone with no origin/HEAD, and a fetch that makes none (git before 2.48)
  await git(src, ["config", "remote.origin.followRemoteHEAD", "never"]);
  await git(src, ["remote", "set-head", "origin", "-d"]).catch(() => {});
  openDb(home).raw.run("UPDATE factory_items SET workspace = 'gone'");
  const sha = await revert(new Date(), "main"); // origin's HEAD
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("a revert committed after the window changes nothing: the item is kept", async () => {
  const { reach, revert, end, item } = await merged();
  await revert(new Date(Date.now() + 8 * DAY)); // past the 7-day window
  await Bun.sleep(1000); // polls past it
  expect((await item("ENG-1")).state).toBe("merged");
  end(Date.now() + 1000);
  await reach("ENG-1", "kept");
  await Bun.sleep(600);
  expect((await item("ENG-1")).state).toBe("kept");
}, 30_000);

test("factory.escape: the user's, merged to escaped with a reason; refused otherwise", async () => {
  expect(AGENT_METHODS).not.toContain("factory.escape");
  const { c, p, end, reach } = await merged({}, "");
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: " " })).rejects.toThrow("reason must be a non-empty string");
  const it = await c.call<FactoryItem>("factory.escape", { project: p.id, key: "eng-1", reason: "broke the login" });
  expect([it.state, it.reason]).toEqual(["escaped", "broke the login"]);
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: "again" })).rejects.toThrow("ENG-1 is escaped; only a merged item");
  end(1);
  await Bun.sleep(600);
  expect((await reach("ENG-1", "escaped")).state).toBe("escaped"); // off the window: never kept after
}, 30_000);

test("an item's spend keeps what a resolve's fresh limits reset", async () => {
  const { c, p, reach, home, list } = await line("noop", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "x" });
  expect((await reach("ENG-1", "waiting-human")).costUsd).toBe(0.5);
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" }); // judged again at once: no new turn
  await until(async () => ((await list()).log.length === 6 ? true : null), 10_000, "parked again");
  expect([(await list()).items[0]!.costUsd, openDb(home).raw.query("SELECT spent FROM factory_items").get()]).toEqual([0, { spent: 0.5 }]);
}, 30_000);

test("metrics from the line's tables: held rate with its interval, $/kept, first pass, limits, human minutes, in window", async () => {
  const { c, p, home } = await line("hang");
  const db = openDb(home).raw, now = Date.now(), m = 60_000;
  const item = (key: string, state: string, cost: number) =>
    db.query("INSERT INTO factory_items (project, key, state, prompt, spent, held_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)").run(p.id, key, state, key, cost, state === "merged" ? now + DAY : null);
  const log = (key: string, moves: [string | null, string, string | null, number][]) => {
    for (const [from, to, reason, ago] of moves) db.query("INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, ?, ?, ?, 1)").run(p.id, key, now - ago, from, to, reason);
  };
  const path = (end: string, at: number, extra: [string | null, string, string | null, number][] = []): [string | null, string, string | null, number][] =>
    [[null, "queued", null, at + 9 * m], ["queued", "working", null, at + 8 * m], ...extra, ["working", "claimed", "s", at + 5 * m], ["claimed", "inspecting", null, at + 4 * m], ["inspecting", "pr", "u", at + 3 * m], ["pr", "merged", "s", at + 2 * m], ["merged", end, null, at]];
  item("A-1", "kept", 2), log("A-1", [...path("kept", m), ["working", "working", "question answered after 5m", 7 * m]]);
  item("B-1", "kept", 3), log("B-1", path("kept", m, [["working", "claimed", "s", 7.5 * m], ["claimed", "inspecting", null, 7 * m], ["inspecting", "working", "inspection failed: c1", 6 * m]]));
  item("C-1", "escaped", 1), log("C-1", path("escaped", m));
  item("D-1", "dropped", 4), log("D-1", [[null, "queued", null, 60 * m], ["queued", "working", null, 50 * m], ["working", "waiting-human", "30 turns", 40 * m], ["waiting-human", "dropped", "by the user", 30 * m]]);
  item("E-1", "merged", 1), log("E-1", path("merged", m).slice(0, -1));
  item("F-1", "kept", 9), log("F-1", path("kept", 30 * DAY)); // before the period
  const [x] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  const [lo, hi] = wilson(2, 3);
  expect(x).toEqual({ project: p.id, days: 7, closed: { kept: 2, escaped: 1, closed: 0, dropped: 1 }, held: { k: 2, n: 3, lo, hi }, usdPerKept: 5,
    fpy: { k: 1, n: 3 }, limited: { k: 1, n: 4 }, humanMin: 15, inWindow: 1 });
  expect((await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id, days: 60 }))[0]!.closed.kept).toBe(3);
  await expect(c.call("factory.metrics", { days: 0 })).rejects.toThrow("days must be a number over 0");
});
