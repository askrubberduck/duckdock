import { expect, test } from "bun:test";
import { periods, series } from "./report.tsx";

test("periods cover the range, empty ones included", () => {
  expect(periods(Date.parse("2026-10-26T00:00:00Z"), Date.parse("2026-11-03T00:00:00Z"), "week", "UTC")).toEqual(["2026-10-26", "2026-11-02"]);
  expect(periods(Date.parse("2026-10-27T00:00:00Z"), Date.parse("2026-10-30T00:00:00Z"), "day", "UTC")).toEqual(["2026-10-27", "2026-10-28", "2026-10-29"]);
});

test("series stacks by project per period; an unpriced row adds its priced part", () => {
  const r = (period: string, name: string, cost: number | null) => ({ host: "local", period, project: { id: name, name, path: null }, agent: "claude", account: "a", model: "m", state: "live",
    sessions: 1, sessionIds: ["s"], messages: 1, tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: cost ?? 0, unpriced: cost === null, estimated: true, assumed: false }) as any;
  const s = series([r("2026-10-26", "duck", 1), r("2026-10-26", "goose", 2), r("2026-10-26", "duck", null)], "project", "cost");
  expect(s).toEqual([{ period: "2026-10-26", parts: [{ key: "goose", value: 2 }, { key: "duck", value: 1 }] }]);
});
