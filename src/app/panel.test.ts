import { expect, test } from "bun:test";
import type { PullRequest } from "../protocol.ts";
import { canSquash, diffBases as withHints, duration } from "../client/prs.ts";
import { checkMsg } from "./panel.tsx";

const diffBases = (...a: Parameters<typeof withHints>) => withHints(...a).map(({ hint: _, ...b }) => b);

const pr = (number: number, head: string, base: string, o: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: "",
  url: "",
  author: "",
  head,
  base,
  state: "open",
  draft: false,
  crossRepo: false,
  review: null,
  checks: null,
  mergeable: "clean",
  updatedAt: "",
  ...o,
});

test("Changes bases: this PR's branch, the PRs below nearest first (the nearest is the default), then the trunk", () => {
  const stack = [pr(41, "a", "main"), pr(42, "b", "a"), pr(43, "c", "b"), pr(44, "d", "c")];
  expect(diffBases(stack[2], stack)).toEqual([
    { value: "c", label: "#43" },
    { label: "#42" },
    { value: "a", label: "#41" },
    { value: "main", label: "main" },
  ]);
  expect(diffBases(stack[0], stack)).toEqual([{ value: "a", label: "#41" }, { label: "main" }]); // bottom: its base is the trunk
  expect(diffBases(pr(7, "x", "main"), null)).toEqual([{ value: "x", label: "#7" }, { label: "main" }]);
  expect(diffBases(pr(8, "pr/8", "main", { crossRepo: true }), null)).toEqual([{ label: "main" }]); // a fork's head is not on origin
  expect(diffBases(pr(9, "y", "main", { state: "merged" }), null)).toEqual([]);
  expect(diffBases(undefined, null)).toEqual([]);
});

test("check durations: seconds, minutes, hours; a running one counts to now; never started: none", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 9, 1) + s * 1000).toISOString();
  expect(duration({ name: "t", state: "pass", startedAt: at(0), completedAt: at(6) })).toBe("6s");
  expect(duration({ name: "t", state: "pass", startedAt: at(0), completedAt: at(125) })).toBe("2m");
  expect(duration({ name: "t", state: "fail", startedAt: at(0), completedAt: at(3900) })).toBe("1h 5m");
  expect(duration({ name: "t", state: "pending", startedAt: at(0) }, Date.parse(at(30)))).toBe("30s");
  expect(duration({ name: "t", state: "skipped" })).toBe("");
});

test("squash and merge only on a hostd that has pr.merge (0.2.51 on)", () => {
  expect([
    canSquash("0.2.51+abc"),
    canSquash("0.3.0+x"),
    canSquash("0.2.50+abc"),
    canSquash("0.2.9+x"),
    canSquash(undefined),
  ]).toEqual([true, true, false, false, false]);
});

test("Send to agent under a failed check: the message says the log tail is attached and fences it; no log, no fence", () => {
  const m = checkMsg("test (macos-14)", 7, "a\nb");
  expect(m).toStartWith('Check "test (macos-14)" fails on PR #7. The tail of its failed log');
  expect(m).toEndWith("\n\n```\na\nb\n```");
  expect(checkMsg("lint", 7, "")).toBe('Check "lint" fails on PR #7; fix the cause.');
});
