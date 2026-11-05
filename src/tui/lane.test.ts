import { expect, test } from "bun:test";
import { locale } from "../i18n/index.ts";
import { laneLines, type LaneData, type Line } from "./lane.ts";
import { item, log, tk, view } from "../client/lane-fixture.ts";

const text = (l: Line) => l.map(([s]) => s).join("");
const data = (o: Partial<LaneData> = {}): LaneData => ({ v: view, c: { key: "DD-29", workspaces: [], prs: [] }, i: item(), log, kids: () => undefined, cost: 3.4, ...o });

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

test("under 100 columns the rail comes first, then the task; at 100 and over, side by side in time order", () => {
  const narrow = laneLines(data(), 99).map(text);
  expect(narrow.findIndex((l) => l.startsWith("EXECUTION"))).toBeLessThan(narrow.indexOf("TASK"));
  expect(narrow.every((l) => l.length <= 97)).toBe(true);
  const rail = narrow.filter((l) => /^[●◉◌] /.test(l));
  expect(rail.map((l) => l.slice(2, 12).trim())).toEqual(["In", "Run 1", "Run 2", "Check", "Inspector", "Check", "Inspector", "Review", "PR · CI", "Merge", "Release ·"]);
  expect(rail.slice(5).every((l) => l.startsWith("◌ "))).toBe(true); // ahead: dashed
  expect(rail[1]).toContain("✓ Check · ✗ Inspector"); // run 1, folded
  const wide = laneLines(data(), 140).map(text), row = wide.find((l) => l.startsWith("TASK"))!;
  expect(row).toContain("EXECUTION");
  expect(wide.every((l) => l.length <= 138)).toBe(true);
});

// DD-70's fixtures: a 200-char unbreakable title (the ticket's and a subtask's) and a 120-char branch, at 80 columns
test("a long title and branch at 80 columns: every line within the screen, the branch cut before its timestamp", () => {
  const title = "Unbreakable".repeat(19).slice(0, 200), branch = `dd-29_${"b".repeat(114)}`, at = Date.UTC(2026, 10, 3, 12, 0);
  const ws = { host: { name: "local" }, ws: { id: "w", name: "w", branch, createdAt: at }, sessions: [] } as never;
  const ls = laneLines(data({ v: { ...view, ticket: { ...view.ticket, title }, children: [tk("DD-41", title, "In Progress", "started")] }, c: { key: "DD-29", workspaces: [ws], prs: [] } }), 80).map(text);
  expect(ls.filter((l) => l.length > 78)).toEqual([]);
  const row = ls.find((l) => l.includes("dd-29_bbb"))!;
  expect(row).toContain("…");
  expect(row).toContain(new Date(at).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
});
