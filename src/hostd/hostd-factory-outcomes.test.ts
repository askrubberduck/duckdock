// The factory line's outcomes (factory.ts prPoll's held window, escape, metrics): on scripted agents, a fake gh and
// a real origin the test pushes reverts to.
import { afterEach, expect, test } from "bun:test";
import { AGENT_METHODS, type FactoryItem, type FactoryMetrics, type Session } from "../protocol.ts";
import { wilson } from "../stats.ts";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { agent, cleanup, client, fakeGh, line, start, until } from "./hostd-harness.ts";

afterEach(cleanup);

const { prIs } = fakeGh();
const DAY = 86_400_000;

// An item through to merged, with SHA as its landed commit; pr: more of GitHub's view (its base branch, origin's main by
// default; absent: the workspace's). base: where reverts go.
async function merged(
  o: object = {},
  sha = "a".repeat(40),
  pr: { baseRefName?: string; mergedAt?: string } = { baseRefName: "main" },
) {
  const l = await line("commit", o);
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1" });
  await l.reach("ENG-1", "pr");
  prIs({ state: "MERGED", mergeCommit: { oid: sha }, ...pr });
  const it = await l.reach("ENG-1", "merged");
  prIs(null);
  const base = pr.baseRefName ?? (await l.c.call<Session[]>("session.list"))[0]!.workspace.baseBranch!;
  // A commit on origin's base branch, committed at `at`: a revert of sha unless msg says otherwise.
  const revert = async (at = new Date(), to = base, msg = `Revert "x"\n\nThis reverts commit ${sha}.`) => {
    await git(l.src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", msg], {
      GIT_COMMITTER_DATE: at.toISOString(),
    });
    await git(l.src, ["push", "-q", "origin", `HEAD:refs/heads/${to}`]);
    return (await git(l.src, ["rev-parse", "HEAD"])).trim();
  };
  const end = (ms: number) => openDb(l.home).raw.query("UPDATE factory_items SET held_until = ?").run(ms);
  return { ...l, it, sha, revert, end };
}

test("merged is held for heldDays from GitHub's merge time; once the window passes without a revert it is kept", async () => {
  const at = new Date(Date.now() - 2 * DAY).toISOString(); // merged while hostd was down
  const { it, reach, list, c, p } = await merged({ heldDays: 3 }, undefined, { baseRefName: "main", mergedAt: at });
  expect(it.heldUntil).toBe(Date.parse(at) + 3 * DAY);
  await Bun.sleep(600); // polls past it: in its window
  expect((await list()).items[0]!.state).toBe("merged");
  // heldDays changed: the window's end moves with it, longer, then shorter than its age
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { heldDays: 5 } } });
  await until(
    async () => ((await list()).items[0]!.heldUntil === Date.parse(at) + 5 * DAY ? true : null),
    5_000,
    "held 5d",
  );
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { heldDays: 1 } } });
  await reach("ENG-1", "kept");
  expect((await list()).log.map((l) => l.to).slice(-2)).toEqual(["merged", "kept"]);
}, 30_000);

test("a revert of the landed SHA on the base branch within the window escapes it, with the revert named", async () => {
  const { reach, revert } = await merged();
  const sha = await revert();
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("its workspace gone, a revert on origin's default branch still escapes it", async () => {
  const { reach, revert, home, src } = await merged({}, undefined, {}); // a PR base not known (merged before it was kept)
  // a clone with no origin/HEAD, and a fetch that makes none (git before 2.48)
  await git(src, ["config", "remote.origin.followRemoteHEAD", "never"]);
  await git(src, ["remote", "set-head", "origin", "-d"]).catch(() => {});
  openDb(home).raw.run("UPDATE factory_items SET workspace = 'gone'");
  const sha = await revert(new Date(), "main"); // origin's HEAD
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("the PR's own base is searched, not its workspace's", async () => {
  const { reach, revert } = await merged({}, undefined, { baseRefName: "develop" });
  const sha = await revert(new Date(), "develop");
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("a commit only quoting the revert line in its subject is no revert: the trailer must name the landed SHA", async () => {
  const { revert, end, reach, item, sha } = await merged();
  await revert(new Date(), "main", `Revert "This reverts commit ${sha}."\n\nThis reverts commit ${"b".repeat(40)}.`);
  await Bun.sleep(1000); // polls past it
  expect((await item("ENG-1")).state).toBe("merged");
  end(Date.now() - 1000);
  await reach("ENG-1", "kept");
}, 30_000);

test("an origin it cannot fetch decides nothing: merged past its window, noted once; escape refused past it", async () => {
  const { c, p, src, end, item, list, reach } = await merged();
  const url = (await git(src, ["remote", "get-url", "origin"])).trim();
  await git(src, ["remote", "set-url", "origin", "/nonexistent/origin"]);
  end(Date.now() - 1000);
  await Bun.sleep(1500); // several polls
  expect((await item("ENG-1")).state).toBe("merged");
  expect((await list()).log.filter((l) => l.reason?.startsWith("held check: git fetch")).length).toBe(1);
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: "late" })).rejects.toThrow(
    "ENG-1 is past its held window",
  );
  await git(src, ["remote", "set-url", "origin", url]);
  await reach("ENG-1", "kept");
}, 30_000);

test("a kept key enqueued again keeps its run's outcome and dollars in the metrics", async () => {
  const { c, p, end, reach } = await merged();
  end(Date.now() - 1000);
  await reach("ENG-1", "kept");
  await c.call("factory.halt", { project: p.id, on: true }); // the new run waits
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  const [x] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect([x!.closed.kept, x!.usdPerKept]).toEqual([1, 0.5]);
}, 30_000);

test("a merged key enqueued again: its held run is still watched, and a revert escapes that run, not the new one", async () => {
  const { c, p, revert, list } = await merged();
  await c.call("factory.halt", { project: p.id, on: true }); // the new run waits
  expect(
    (await c.call<{ items: FactoryItem[] }>("factory.enqueue", { project: p.id, key: "ENG-1" })).items[0]!.run,
  ).toBe(2);
  const sha = await revert();
  await until(async () => (await list()).log.find((l) => l.to === "escaped") ?? null, 10_000, "run 1 escaped");
  expect((await list()).log.find((l) => l.to === "escaped")).toMatchObject({
    run: 1,
    from: "merged",
    reason: `revert ${sha}`,
  });
  expect((await list()).items[0]).toMatchObject({ run: 2, state: "queued" });
  expect((await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id }))[0]).toMatchObject({
    closed: { escaped: 1 },
    inWindow: 0,
  });
}, 30_000);

test("factory.escape on a key enqueued again over its held run escapes that run; the new one goes on", async () => {
  const { c, p, list } = await merged({}, "");
  await c.call("factory.halt", { project: p.id, on: true });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  const it = await c.call<FactoryItem>("factory.escape", { project: p.id, key: "ENG-1", reason: "broke the login" });
  expect([it.run, it.state]).toEqual([2, "queued"]);
  expect((await list()).log.at(-1)).toMatchObject({ run: 1, from: "merged", to: "escaped", reason: "broke the login" });
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: "again" })).rejects.toThrow(
    "ENG-1 is queued; only a merged run",
  );
}, 30_000);

test('a merge\'s revert (git revert -m: "…, reversing") escapes too', async () => {
  const { reach, revert, sha } = await merged();
  const at = await revert(
    new Date(),
    "main",
    `Revert "Merge x"\n\nThis reverts commit ${sha}, reversing\nchanges made to ${"c".repeat(40)}.`,
  );
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${at}`);
}, 30_000);

test("a revert committed before the merge is not this merge's revert", async () => {
  const { revert, end, reach, item } = await merged({}, undefined, {
    baseRefName: "main",
    mergedAt: new Date().toISOString(),
  });
  await revert(new Date(Date.now() - DAY));
  await Bun.sleep(1000); // polls past it
  expect((await item("ENG-1")).state).toBe("merged");
  end(Date.now() - 1000);
  await reach("ENG-1", "kept");
}, 30_000);

test("rows from before the window and spend columns: a merged one gets its window from its update, its dollars count", async () => {
  const one = await line("hang");
  one.c.close();
  await one.s.stop();
  const t = Date.now() - DAY;
  openDb(one.home).raw.run(`ALTER TABLE factory_items DROP COLUMN held_until`);
  openDb(one.home).raw.run(`ALTER TABLE factory_items DROP COLUMN spent`);
  openDb(one.home)
    .raw.query(
      "INSERT INTO factory_items (project, key, state, prompt, cost_usd, reason, created_at, updated_at) VALUES (?, 'OLD-1', 'merged', 'x', 4, NULL, 0, ?)",
    )
    .run(one.p.id, t);
  const c = await client((await start(one.home, agent("hang").factory)).path);
  await Bun.sleep(600); // polls past it
  const it = (await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]!;
  expect([it.state, it.heldUntil]).toEqual(["merged", t + 7 * DAY]);
  expect(openDb(one.home).raw.query("SELECT spent FROM factory_items").get()).toEqual({ spent: 4 });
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
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: " " })).rejects.toThrow(
    "reason must be a non-empty string",
  );
  const it = await c.call<FactoryItem>("factory.escape", { project: p.id, key: "eng-1", reason: "broke the login" });
  expect([it.state, it.reason]).toEqual(["escaped", "broke the login"]);
  await expect(c.call("factory.escape", { project: p.id, key: "ENG-1", reason: "again" })).rejects.toThrow(
    "ENG-1 is escaped; only a merged run",
  );
  end(1);
  await Bun.sleep(600);
  expect((await reach("ENG-1", "escaped")).state).toBe("escaped"); // off the window: never kept after
}, 30_000);

test("an item's spend keeps what a resolve's fresh limits reset", async () => {
  const { c, p, reach, home, list } = await line("noop", { retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  expect((await reach("ENG-1", "waiting-human")).costUsd).toBe(0.5);
  await c.call("factory.resolve", { project: p.id, key: "ENG-1", to: "queued" }); // judged again at once: no new turn
  await until(async () => ((await list()).log.length === 6 ? true : null), 10_000, "parked again");
  expect([(await list()).items[0]!.costUsd, openDb(home).raw.query("SELECT spent FROM factory_items").get()]).toEqual([
    0,
    { spent: 0.5 },
  ]);
}, 30_000);

test("metrics from the line's tables: held rate with its interval, $/kept, first pass, limits, human minutes, in window", async () => {
  const { c, p, home } = await line("hang");
  const db = openDb(home).raw,
    now = Date.now(),
    m = 60_000;
  const item = (key: string, state: string, cost: number, ask: string | null = null) =>
    db
      .query(
        "INSERT INTO factory_items (project, key, state, prompt, spent, held_until, ask, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
      )
      .run(p.id, key, state, key, cost, state === "merged" ? now + DAY : null, ask);
  const log = (key: string, moves: [string | null, string, string | null, number][]) => {
    for (const [from, to, reason, ago] of moves)
      db.query(
        "INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, ?, ?, ?, 1)",
      ).run(p.id, key, now - ago, from, to, reason);
  };
  const path = (
    end: string,
    at: number,
    extra: [string | null, string, string | null, number][] = [],
  ): [string | null, string, string | null, number][] => [
    [null, "queued", null, at + 9 * m],
    ["queued", "working", null, at + 8 * m],
    ...extra,
    ["working", "claimed", "s", at + 5 * m],
    ["claimed", "inspecting", null, at + 4 * m],
    ["inspecting", "pr", "u", at + 3 * m],
    ["pr", "merged", "s", at + 2 * m],
    ["merged", end, null, at],
  ];
  (item("A-1", "kept", 2),
    log("A-1", [
      ...path("kept", m),
      ["working", "working", "question asked", 12 * m],
      ["working", "working", "question answered after 5m", 7 * m],
    ]));
  (item("B-1", "kept", 3),
    log(
      "B-1",
      path("kept", m, [
        ["working", "claimed", "s", 7.5 * m],
        ["claimed", "inspecting", null, 7 * m],
        ["inspecting", "working", "inspection failed: c1", 6 * m],
      ]),
    ));
  (item("C-1", "escaped", 1), log("C-1", path("escaped", m)));
  (item("D-1", "dropped", 4),
    log("D-1", [
      [null, "queued", null, 60 * m],
      ["queued", "working", null, 50 * m],
      ["working", "waiting-human", "30 turns", 40 * m],
      ["waiting-human", "dropped", "by the human", 30 * m],
    ]));
  (item("E-1", "merged", 1), log("E-1", path("merged", m).slice(0, -1)));
  (item("F-1", "kept", 9), log("F-1", path("kept", 30 * DAY))); // before the period
  (item("G-1", "waiting-human", 2),
    log("G-1", [
      [null, "queued", null, 30 * m],
      ["queued", "working", null, 25 * m],
      ["working", "waiting-human", "over $10", 20 * m],
    ])); // parked now
  const [x] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  const [lo, hi] = wilson(2, 3);
  // fpy: of A, B, C, E merged then, A kept clean (B sent back by its inspection, C escaped, E still held); limited: D and G of the six that moved
  expect(x).toEqual({
    project: p.id,
    days: 7,
    closed: { kept: 2, escaped: 1, closed: 0, dropped: 1 },
    held: { k: 2, n: 3, lo, hi },
    usdPerKept: 5,
    fpy: { k: 1, n: 4 },
    limited: { k: 2, n: 6 },
    humanMin: 5 + 10 + 20,
    inWindow: 1,
  });
  expect((await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id, days: 60 }))[0]!.closed.kept).toBe(3);
  await expect(c.call("factory.metrics", { days: 0 })).rejects.toThrow("days must be a number over 0");
});

test("human minutes are those within the period: a long wait clipped, a question still pending counted up to now", async () => {
  const { c, p, home } = await line("hang");
  const db = openDb(home).raw,
    now = Date.now(),
    m = 60_000;
  const log = (key: string, moves: [string, number][]) => {
    for (const [reason, ago] of moves)
      db.query(
        "INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, 'working', 'working', ?, 1)",
      ).run(p.id, key, now - ago, reason);
  };
  db.query(
    "INSERT INTO factory_items (project, key, state, prompt, created_at, updated_at) VALUES (?, 'A-1', 'kept', 'a', 0, 0)",
  ).run(p.id);
  log("A-1", [
    ["question asked", 10 * DAY],
    ["question answered after 14400m", 0],
  ]); // 3 of its 10 days before the period
  db.query(
    "INSERT INTO factory_items (project, key, state, prompt, ask, created_at, updated_at) VALUES (?, 'B-1', 'working', 'b', '{}', 0, 0)",
  ).run(p.id);
  log("B-1", [["question asked", 30 * m]]);
  const [x] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect(x!.humanMin).toBe(7 * 24 * 60 + 30);
});

test("the history is walked whole: a revert in the window is found under later commits dated before the merge", async () => {
  const {
    reach,
    src,
    sha: landed,
  } = await merged({}, undefined, { baseRefName: "main", mergedAt: new Date(Date.now() - 60 * 60_000).toISOString() });
  const at = async (msg: string, date: Date) => {
    await git(src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", msg], {
      GIT_COMMITTER_DATE: date.toISOString(),
    });
    return (await git(src, ["rev-parse", "HEAD"])).trim();
  };
  const sha = await at(`Revert "x"\n\nThis reverts commit ${landed}.`, new Date());
  for (let i = 0; i < 8; i++) await at(`rebased in ${i}`, new Date(Date.now() - 2 * DAY)); // past the slop git's --since walks
  await git(src, ["push", "-q", "origin", "HEAD:refs/heads/main"]); // at once: no poll sees the revert alone on top
  expect((await reach("ENG-1", "escaped")).reason).toBe(`revert ${sha}`);
}, 30_000);

test("metrics count moves, not notes: a provider wait in inspection is no second round, a held check no merge", async () => {
  const { c, p, home } = await line("hang");
  const db = openDb(home).raw,
    now = Date.now(),
    m = 60_000;
  const run = (key: string, moves: [string | null, string, string | null, number][]) => {
    db.query(
      "INSERT INTO factory_items (project, key, state, prompt, created_at, updated_at) VALUES (?, ?, 'kept', ?, 0, 0)",
    ).run(p.id, key, key);
    for (const [from, to, reason, ago] of moves)
      db.query(
        "INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, ?, ?, ?, 1)",
      ).run(p.id, key, now - ago, from, to, reason);
  };
  run("A-1", [
    [null, "queued", null, 9 * m],
    ["queued", "working", null, 8 * m],
    ["working", "claimed", "s", 7 * m],
    ["claimed", "inspecting", null, 6 * m],
    ["inspecting", "inspecting", "provider: overloaded; waiting", 5 * m],
    ["inspecting", "pr", "u", 4 * m],
    ["pr", "merged", "s", 3 * m],
    ["merged", "merged", "held check: git fetch: offline", 2 * m],
    ["merged", "kept", null, m],
  ]);
  run("B-1", [
    [null, "queued", null, 20 * DAY],
    ["queued", "working", null, 20 * DAY],
    ["working", "claimed", "s", 20 * DAY],
    ["claimed", "pr", "u", 20 * DAY],
    ["pr", "merged", "s", 10 * DAY],
    ["merged", "merged", "held check: git fetch: offline", DAY],
    ["merged", "kept", null, m],
  ]); // merged before the period
  const [x] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect([x!.fpy, x!.closed.kept]).toEqual([{ k: 1, n: 1 }, 2]);
});
