import { expect, test } from "bun:test";
import type { PullRequest } from "../protocol.ts";
import { defaultPick, prOf, stackOf } from "./prs.ts";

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
  mergeable: "unknown",
  updatedAt: "",
  ...o,
});
const nums = (s: PullRequest[] | null) => s?.map((p) => p.number) ?? null;

test("stackOf: main <- a <- b <- c from any member; a lone PR is no stack", () => {
  const [a, b, c, lone] = [pr(1, "a", "main"), pr(2, "b", "a"), pr(3, "c", "b"), pr(4, "x", "main")];
  const prs = [c, lone, a, b];
  for (const p of [a, b, c]) expect(nums(stackOf(prs, p))).toEqual([1, 2, 3]);
  expect(stackOf(prs, lone)).toBeNull();
});

test("stackOf: siblings on one head are listed; a cycle ends; a merged middle PR breaks the chain", () => {
  const [a, b, c1, c2, d] = [pr(1, "a", "main"), pr(2, "b", "a"), pr(5, "c1", "b"), pr(3, "c2", "b"), pr(6, "d", "c2")];
  expect(nums(stackOf([d, c1, c2, b, a], b))).toEqual([1, 2, 3, 5, 6]);
  expect(nums(stackOf([pr(1, "x", "y"), pr(2, "y", "x")], pr(1, "x", "y")))).toEqual([2, 1]);
  const mid = pr(2, "b", "a", { state: "merged" });
  const prs = [pr(1, "a", "main"), mid, pr(3, "c", "b")];
  expect(stackOf(prs, prs[0]!)).toBeNull();
  expect(stackOf(prs, prs[2]!)).toBeNull();
  expect(stackOf([pr(1, "a", "main"), pr(2, "b", "a", { crossRepo: true })], pr(1, "a", "main"))).toBeNull();
});

test("prOf: open before the latest merged; fork PRs only by pr/<n>; no branch, no PR", () => {
  const prs = [
    pr(1, "feat", "main", { state: "merged", mergedAt: "2026-01-01T00:00:00Z" }),
    pr(2, "feat", "main", { state: "merged", mergedAt: "2026-03-01T00:00:00Z" }),
    pr(3, "fix", "main", { crossRepo: true }),
    pr(4, "fix", "main", { state: "merged", mergedAt: "2026-02-01T00:00:00Z" }),
  ];
  expect(prOf(prs, "feat")?.number).toBe(2);
  expect(prOf([...prs, pr(5, "feat", "main")], "feat")?.number).toBe(5);
  expect(prOf(prs, "fix")?.number).toBe(4);
  expect(prOf(prs, "pr/3")?.number).toBe(3);
  expect(prOf(prs, null)).toBeUndefined();
  expect(prOf(prs, "other")).toBeUndefined();
  // since (the workspace's creation): merged PRs before it are a reused name's; open ones always count.
  expect(prOf(prs, "feat", Date.parse("2026-02-01T00:00:00Z"))?.number).toBe(2);
  expect(prOf(prs, "feat", Date.parse("2026-04-01T00:00:00Z"))).toBeUndefined();
  expect(prOf([...prs, pr(5, "feat", "main")], "feat", Date.parse("2026-04-01T00:00:00Z"))?.number).toBe(5);
});

test("defaultPick: a merged PR's own changes, else the whole branch", () => {
  expect(defaultPick(pr(23, "a", "main", { state: "merged" }))).toBe("p:23");
  expect(defaultPick(pr(23, "a", "main"))).toBe("");
  expect(defaultPick(undefined)).toBe("");
});
