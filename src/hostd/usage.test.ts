import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { periodOf, recordUsage, usageReport, usageTables } from "./usage.ts";

const db = () => {
  const d = new Database(":memory:");
  d.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace_id TEXT)");
  d.run("CREATE TABLE workspaces (id TEXT PRIMARY KEY, archived_at INTEGER)");
  usageTables(d);
  return d;
};
const acc = { id: "a@x", agent: "claude" as const, kind: "subscription" as const };
const proj = { id: "p1", name: "duck", path: "/r/duck" };
const T = (i: number, o: number) => ({ in: i, out: o, cacheRead: 0, cacheWrite: 0 });
const at = (iso: string) => Date.parse(iso);

test("periods: local day, Monday weeks, DST week", () => {
  expect(periodOf(at("2026-10-28T22:30:00Z"), "day", "Europe/Moscow")).toBe("2026-10-29"); // 01:30 MSK
  expect(periodOf(at("2026-10-28T22:30:00Z"), "day", "UTC")).toBe("2026-10-28");
  expect(periodOf(at("2026-11-01T12:00:00Z"), "week", "Europe/Berlin")).toBe("2026-10-26"); // Sunday → Monday before
  expect(periodOf(at("2026-10-25T23:30:00Z"), "week", "Europe/Berlin")).toBe("2026-10-26"); // Mon 00:30 CET, after DST end
});

test("rows group by period, project, account and model; messages count turns, not models", () => {
  const d = db();
  d.run("INSERT INTO workspaces VALUES ('w1', NULL)"); d.run("INSERT INTO sessions VALUES ('s1', 'w1')");
  const base = { agent: "claude" as const, agentSession: "A", ts: at("2026-10-27T10:00:00Z"), sessionId: "s1", project: proj, account: acc, assumed: false, source: "live" as const };
  recordUsage(d, { ...base, turn: 1, usage: [{ model: "claude-opus-5-5", tokens: T(10, 1) }, { model: "claude-haiku-5-5", tokens: T(5, 1) }] });
  recordUsage(d, { ...base, turn: 2, usage: [{ model: "claude-opus-5-5", tokens: T(20, 2) }] });
  recordUsage(d, { ...base, turn: 2, usage: [{ model: "claude-opus-5-5", tokens: T(999, 9) }] }); // repeat: ignored
  const r = usageReport(d, { from: 0, to: at("2027-01-01T00:00:00Z"), by: "week", tz: "UTC" });
  const opus = r.rows.find((x) => x.model === "claude-opus-5-5")!;
  expect([opus.period, opus.sessions, opus.messages, opus.tokens.in, opus.state]).toEqual(["2026-10-26", 1, 2, 30, "live"]);
  expect(r.accounts).toEqual([acc]);
  // A name from host settings sits beside the plan, never over it.
  const named = usageReport(d, { from: 0, to: at("2027-01-01T00:00:00Z"), by: "week", tz: "UTC" }, { [`claude:${acc.id}`]: { name: "Work" } }).accounts[0];
  expect(named).toEqual({ ...acc, name: "Work" });
});

test("removed, archived and external rows stay and are told apart; model without a price is unpriced", () => {
  const d = db();
  d.run("INSERT INTO workspaces VALUES ('w2', 123)"); d.run("INSERT INTO sessions VALUES ('s2', 'w2')");
  const base = { agent: "claude" as const, turn: 1, ts: 1000, project: proj, account: acc, assumed: true, usage: [{ model: "mystery", tokens: T(1, 1) }] };
  recordUsage(d, { ...base, agentSession: "R", sessionId: "gone", source: "live" });
  recordUsage(d, { ...base, agentSession: "S", sessionId: "s2", source: "live" });
  recordUsage(d, { ...base, agentSession: "X", sessionId: null, source: "transcript" });
  const states = usageReport(d, { from: 0, to: 2000, by: "day", tz: "UTC" }).rows.map((x) => x.state).sort();
  expect(states).toEqual(["archived", "external", "removed"]);
  expect(usageReport(d, { from: 0, to: 2000, by: "day", tz: "UTC" }).rows[0]).toMatchObject({ costUsd: 0, unpriced: true });
});

test("a group mixing priced and unpriced rows keeps the priced sum; days and weeks of a range add up the same", () => {
  const d = db();
  const base = { agent: "claude" as const, agentSession: "M", sessionId: null, project: proj, account: acc, assumed: false, source: "live" as const };
  recordUsage(d, { ...base, turn: 1, ts: at("2026-10-27T10:00:00Z"), usage: [{ model: "m", tokens: T(1, 1), costUsd: 2 }] });
  recordUsage(d, { ...base, turn: 2, ts: at("2026-10-28T10:00:00Z"), usage: [{ model: "m", tokens: T(1, 1) }] }); // no price
  recordUsage(d, { ...base, turn: 3, ts: at("2026-10-29T10:00:00Z"), usage: [{ model: "m", tokens: T(1, 1), costUsd: 0.5 }] });
  const q = { from: at("2026-10-26T00:00:00Z"), to: at("2026-11-02T00:00:00Z"), tz: "UTC" };
  const week = usageReport(d, { ...q, by: "week" }).rows, days = usageReport(d, { ...q, by: "day" }).rows;
  expect(week).toEqual([expect.objectContaining({ costUsd: 2.5, unpriced: true })]);
  const sum = (rs: typeof days) => rs.reduce((a, r) => a + r.costUsd, 0);
  expect(sum(days)).toBe(sum(week));
});

test("branch is stored with the row", () => {
  const d = db();
  const base = { agent: "claude" as const, agentSession: "B", ts: 1000, sessionId: null, project: proj, account: acc, assumed: false, source: "live" as const, usage: [{ model: "claude-opus-5-5", tokens: T(1, 1) }] };
  recordUsage(d, { ...base, turn: 1, branch: "duck/ABC-12-fix" });
  recordUsage(d, { ...base, turn: 2 });
  const rows = d.query("SELECT turn, branch FROM usage ORDER BY turn").all();
  expect(rows).toEqual([{ turn: 1, branch: "duck/ABC-12-fix" }, { turn: 2, branch: null }]);
});
