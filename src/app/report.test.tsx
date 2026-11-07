import { expect, test } from "bun:test";
import { days, periods, planSummary, series } from "./report.tsx";

test("periods cover the range, empty ones included", () => {
  expect(periods(Date.parse("2026-10-26T00:00:00Z"), Date.parse("2026-11-03T00:00:00Z"), "week", "UTC")).toEqual([
    "2026-10-26",
    "2026-11-02",
  ]);
  expect(periods(Date.parse("2026-10-27T00:00:00Z"), Date.parse("2026-10-30T00:00:00Z"), "day", "UTC")).toEqual([
    "2026-10-27",
    "2026-10-28",
    "2026-10-29",
  ]);
});

test("series stacks by project per period; an unpriced row adds its priced part", () => {
  const r = (period: string, name: string, cost: number | null) =>
    ({
      host: "local",
      period,
      project: { id: name, name, path: null },
      agent: "claude",
      account: "a",
      model: "m",
      state: "live",
      sessions: 1,
      sessionIds: ["s"],
      messages: 1,
      tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 },
      costUsd: cost ?? 0,
      unpriced: cost === null,
      estimated: true,
      assumed: false,
    }) as any;
  const s = series(
    [r("2026-10-26", "duck", 1), r("2026-10-26", "goose", 2), r("2026-10-26", "duck", null)],
    "project",
    "cost",
  );
  expect(s).toEqual([
    {
      period: "2026-10-26",
      parts: [
        { key: "goose", value: 2 },
        { key: "duck", value: 1 },
      ],
    },
  ]);
  const rs = [
    { ...r("2026-10-26", "duck", 1), model: "opus", messages: 3 },
    { ...r("2026-10-26", "goose", 1), model: "opus", messages: 2 },
    { ...r("2026-10-26", "duck", 1), model: "haiku", messages: 7 },
  ];
  expect(series(rs, "model", "messages")).toEqual([
    {
      period: "2026-10-26",
      parts: [
        { key: "haiku", value: 7 },
        { key: "opus", value: 5 },
      ],
    },
  ]);
  expect(series(rs, "account", "tokens")).toEqual([{ period: "2026-10-26", parts: [{ key: "claude:a", value: 6 }] }]);
  expect(series([...rs, { ...rs[0], agent: "codex", messages: 9 }], "provider", "messages")).toEqual([
    {
      period: "2026-10-26",
      parts: [
        { key: "codex", value: 9 },
        { key: "claude", value: 12 },
      ].sort((a, b) => b.value - a.value),
    },
  ]);
});

test("plan summary: each window's fullest reading over hosts and agents", () => {
  const u = (...ws: [string, number | null][]) => ({
    windows: ws.map(([label, usedPercent]) => ({ label, usedPercent, resetsAt: null })),
    fetchedAt: 0,
  });
  expect(planSummary([u(["5h", 78], ["week", 40]), null, u(["week", 92], ["5h", null])])).toBe("5-hour 78% · Week 92%");
  expect(planSummary([null])).toBe("");
});

test("a range's days are calendar days across DST", () => {
  const tz = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const nov1 = new Date(2026, 10, 1).getTime(); // a 25-hour day
    expect(new Date(days(nov1, 1)).toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(new Date(days(new Date(2026, 2, 8).getTime(), 1)).toISOString()).toBe("2026-03-09T04:00:00.000Z"); // a 23-hour one
    expect(new Date(days(nov1, -29)).toISOString()).toBe("2026-10-03T04:00:00.000Z");
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
