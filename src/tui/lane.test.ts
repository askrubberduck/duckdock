import { expect, test } from "bun:test";
import { laneLines, roundsFor, writesDoc, type LaneData, type Line } from "./lane.ts";
import type { FactoryWrite } from "../protocol.ts";
import { item, log, view } from "../client/lane-fixture.ts";

const text = (l: Line) => l.map(([s]) => s).join("");
const data = (o: Partial<LaneData> = {}): LaneData => ({
  v: view,
  c: { key: "DD-29", workspaces: [], prs: [] },
  i: item(),
  log,
  kids: () => undefined,
  cost: 3.4,
  ...o,
});

test("the blockers line: the open one red with its status and title, the done one dim with ✓, and what it holds", () => {
  const b = laneLines(data(), 140).find((l) => text(l).includes("DD-27"))!;
  expect(b.find(([s]) => s.includes("DD-27"))).toEqual(["⛔ DD-27 In Progress", "err"]);
  expect(text(b)).toContain("pr.test.ts over 5 s per test");
  expect(b.find(([s]) => s.includes("DD-28"))).toEqual(["✓ DD-28 Done   ", "dim"]);
  expect(text(b)).toContain("the merge waits until DD-27 is done");
});

test("criteria carry the latest verdict: ✓, ✗ with its reason, ○", () => {
  const ls = laneLines(data(), 80).map(text);
  expect(ls).toContain(" ✓ Two consecutive full runs green");
  expect(ls).toContain(" ✗ A regression test reproduces the leak");
  expect(ls).toContain("   no test fails on the old code");
  expect(ls).toContain(" ○ CI green on the inspected sha");
  expect(ls).toContain(" checklist 2/3");
});

test("the needs-you bar only while the item needs the human", () => {
  const bar = laneLines(data(), 140).find((l) => text(l).startsWith("▌"))!;
  expect(text(bar)).toStartWith("▌needs you  The builder asks you: Fork the harness");
  expect(text(bar)).toContain("a Answer");
  expect(laneLines(data({ i: item({ asking: null }) }), 140).some((l) => text(l).startsWith("▌"))).toBe(false);
});

test("the builder's options under the needs-you bar, numbered with their descriptions", () => {
  const asking = {
    to: "human",
    question: "Keep the v1 columns?",
    options: [{ label: "Keep them", description: "v1 readers go on" }, { label: "Drop legacy_id" }],
    ts: 1,
  };
  const ls = laneLines(data({ i: item({ asking }) }), 140).map(text);
  expect(ls.slice(ls.findIndex((l) => l.startsWith("▌")) + 1, ls.findIndex((l) => l.startsWith("▌")) + 3)).toEqual([
    "  1. Keep them — v1 readers go on",
    "  2. Drop legacy_id",
  ]);
});

test("under 100 columns the rail comes first, then the task; at 100 and over, side by side in time order", () => {
  const narrow = laneLines(data(), 99).map(text);
  expect(narrow.findIndex((l) => l.startsWith("EXECUTION"))).toBeLessThan(narrow.indexOf("TASK"));
  expect(narrow.every((l) => l.length <= 97)).toBe(true);
  const rail = narrow.filter((l) => /^[●◉◌] /.test(l));
  expect(rail.map((l) => l.slice(2, 12).trim())).toEqual([
    "In",
    "Run 1",
    "Run 2",
    "Check",
    "Inspector",
    "Check",
    "Inspector",
    "Review",
    "PR · CI",
    "Merge",
    "Release ·",
  ]);
  expect(rail.slice(5).every((l) => l.startsWith("◌ "))).toBe(true); // ahead: dashed
  expect(rail[1]).toContain("✓ Check · ✗ Inspector"); // run 1, folded
  const wide = laneLines(data(), 140).map(text),
    row = wide.find((l) => l.startsWith("TASK"))!;
  expect(row).toContain("EXECUTION");
  expect(wide.every((l) => l.length <= 138)).toBe(true);
});

test("DD-70's long title, subtask and branch: every line within its panel, the workspace's time kept", () => {
  const long = "Flakes_under_load".padEnd(200, "x"),
    branch = "dd-29-flakes".padEnd(120, "x"),
    at = Date.UTC(2026, 10, 3, 12, 0);
  const ws = { host: { name: "local" }, ws: { id: "w1", name: "w1", branch, createdAt: at }, sessions: [] } as never;
  const d = data({
    v: { ...view, ticket: { ...view.ticket, title: long }, children: [{ ...view.children![0]!, title: long }] },
    c: { key: "DD-29", workspaces: [ws], prs: [] },
  });
  for (const cols of [80, 140]) {
    const ls = laneLines(d, cols).map(text);
    expect([cols, ls.filter((l) => l.length > cols - 2)]).toEqual([cols, []]);
    expect(ls.find((l) => l.includes("dd-29-flakes"))).toMatch(/xxx… .*\d\d:\d\d( [AP]M)?$/); // the branch cut, its time at the end
  }
  // side by side: the task column cut to its width, the rail's column starting at the same place on every row
  const wide = laneLines(d, 140).map(text),
    at3 = wide.find((l) => l.startsWith("TASK"))!.indexOf("EXECUTION");
  for (const l of wide.slice(wide.findIndex((x) => x.startsWith("TASK"))))
    expect(l.length <= at3 || l.slice(at3 - 3, at3) === "   ").toBe(true);
});

test("a write batch's popup text: each row's box, op, ticket and why; an edit's diff, other text fenced", () => {
  const ws: FactoryWrite[] = [
    {
      op: "edit",
      args: { key: "DD-74", body: "Kind: code\n\nWhen" },
      was: { at: "t", title: "T", body: "When" },
      parts: ["kind"],
      why: "no rule covers edit of kind on DD-74",
    },
    { op: "comment", args: { key: "DD-70", text: "Moved on." }, why: "no [[factory.writes]] rule" },
    { op: "move", args: { key: "DD-70", state: "done" }, why: "a move is never auto", changed: true },
  ];
  expect(writesDoc(ws, [1]).split("\n\n")).toEqual([
    "[x] 1 edit     DD-74 · kind\nno rule covers edit of kind on DD-74\n```\n+ Kind: code\n+ \n  When\n```",
    "[ ] 2 comment  DD-70\nno [[factory.writes]] rule\n```\nMoved on.\n```",
    "[-] 3 move     DD-70\nIts ticket changed in the tracker since the proposal: it can't be applied.\n```\n→ done\n```",
  ]);
});

test("DD-68: the run's review rounds on the rail, each with its sha, its findings at file:line and the reviewer chat; the release's version", () => {
  const at = log.at(-1)!.ts,
    pr = {
      ...log[0]!,
      run: 2,
      ts: at + 60_000,
      from: "inspecting" as const,
      to: "pr" as const,
      reason: "https://github.com/me/x/pull/7",
    };
  const reviews = [
    {
      round: 1,
      reviewer: "codex-reviewer",
      sha: "9c41d02aa1b2c3d4e5f60718293a4b5c6d7e8f90",
      verdict: "changes" as const,
      ts: at + 120_000,
      changed: null,
      url: "https://github.com/me/x/pull/7#pullrequestreview-1",
      findings: [
        { path: "src/export.test.ts", line: 12, text: "no test covers 10k rows", status: "open" as const, url: null },
        { path: "src/export.ts", line: 41, text: "done", status: "fixed" as const, url: null },
      ],
    },
  ];
  const ls = laneLines(data({ i: item({ state: "pr", asking: null }), log: [...log, pr], reviews }), 99).map(text);
  expect(ls.find((l) => l.includes("Review r1"))).toContain("CHANGES · codex-reviewer · 9c41d02 · 1 fixed · 1 open");
  expect(ls).toContain("   └ open src/export.test.ts:12 no test covers 10k rows");
  expect(ls).toContain("   └ fixed src/export.ts:41 done");
  expect(ls).toContain("   reviewer chat https://github.com/me/x/pull/7#pullrequestreview-1");
  const rel = laneLines(
    data({
      i: item({ state: "merged", asking: null, release: "v0.2.95" }),
      log: [...log, pr, { ...pr, ts: at + 180_000, from: "pr", to: "merged", reason: "a".repeat(40) }],
    }),
    99,
  ).map(text);
  expect(rel.find((l) => l.startsWith("● Release"))).toContain("v0.2.95");
  expect(rel.some((l) => l.startsWith("◌ Release"))).toBe(false);
});

test("DD-68: the page's rounds read again with each list: new ones show, a new run without a PR has none of the last run's", async () => {
  const pr = {
    ...log[0]!,
    run: 2,
    ts: log.at(-1)!.ts + 60_000,
    from: "inspecting" as const,
    to: "pr" as const,
    reason: "https://github.com/me/x/pull/7",
  };
  let served = 1;
  const asked: string[] = [];
  const get = async (h: string, p: { project: string; key: string }) => (
    asked.push(`${h}/${p.project}/${p.key}`),
    Array.from({ length: served }, (_, n) => ({ round: n + 1 }) as never)
  );
  const lists = (i = item({ state: "pr", asking: null }), l = [...log, pr]) => [
    { h: "local", r: { items: [i], log: l } },
  ];
  expect((await roundsFor(lists(), "DD-29", get)).length).toBe(1);
  served = 2; // a new round on GitHub: the next poll's read has it
  expect((await roundsFor(lists(), "DD-29", get)).length).toBe(2);
  expect(asked).toEqual(["local/p1/DD-29", "local/p1/DD-29"]);
  // run 3 started, no PR yet: none, and no read
  expect(
    await roundsFor(
      lists(item({ run: 3, asking: null }), [...log, pr, { ...pr, run: 3, from: null, to: "queued", reason: null }]),
      "DD-29",
      get,
    ),
  ).toEqual([]);
  expect(asked.length).toBe(2);
  expect(await roundsFor(lists(), "DD-29", async () => Promise.reject(new Error("gh down")))).toEqual([]);
});
