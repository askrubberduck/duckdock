import { expect, test } from "bun:test";
import { reviewRounds } from "./gh.ts";

const A = "a".repeat(40),
  B = "b".repeat(40);
test("reviewRounds: GitHub reviews oldest first as rounds, each with its own threads at path:line and their status", () => {
  const thread = (
    review: string,
    path: string,
    line: number | null,
    o: { isResolved?: boolean; isOutdated?: boolean; originalLine?: number } = {},
  ) => ({
    isResolved: false,
    isOutdated: false,
    path,
    line,
    originalLine: o.originalLine ?? null,
    ...o,
    comments: {
      nodes: [{ body: ` ${path} note `, url: "https://github.com/o/r/pull/1#c", pullRequestReview: { id: review } }],
    },
  });
  const j = {
    data: {
      repository: {
        pullRequest: {
          reviews: {
            nodes: [
              {
                id: "R2",
                url: "https://github.com/o/r/pull/1#r2",
                state: "APPROVED",
                submittedAt: "2026-11-04T11:00:00Z",
                author: { login: "codex" },
                commit: { oid: B },
              },
              {
                id: "R1",
                url: "https://github.com/o/r/pull/1#r1",
                state: "CHANGES_REQUESTED",
                submittedAt: "2026-11-04T10:00:00Z",
                author: { login: "codex" },
                commit: { oid: A },
              },
              { id: "R0", state: "PENDING", submittedAt: "2026-11-04T09:00:00Z", author: { login: "me" } }, // a draft: no round
            ],
          },
          reviewThreads: {
            nodes: [
              thread("R1", "src/a.ts", 88, { isOutdated: true, isResolved: true }),
              thread("R1", "src/b.ts", null, { originalLine: 12, isResolved: true }),
              thread("R1", "src/c.ts", 120),
            ],
          },
        },
      },
    },
  };
  const rs = reviewRounds(j);
  expect(rs.map((r) => [r.round, r.reviewer, r.sha, r.verdict])).toEqual([
    [1, "codex", A, "changes"],
    [2, "codex", B, "approve"],
  ]);
  expect(rs[0]!.findings.map((f) => [f.path, f.line, f.status, f.text])).toEqual([
    ["src/a.ts", 88, "fixed", "src/a.ts note"],
    ["src/b.ts", 12, "declined", "src/b.ts note"],
    ["src/c.ts", 120, "open", "src/c.ts note"],
  ]);
  expect(rs[1]!.findings).toEqual([]);
  expect(rs[0]!.url).toBe("https://github.com/o/r/pull/1#r1");
  expect(reviewRounds({})).toEqual([]);
});
