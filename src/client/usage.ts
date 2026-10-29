import type { Account, AgentKind, Params, TokenCounts, UsageRow } from "../protocol.ts";
import type { Client } from "./types.ts";

export type HostRow = UsageRow & { host: string };
export interface Merged { rows: HostRow[]; accounts: Account[]; offline: string[]; missing: number; scanning: string[] }
type By = "project" | "account" | "model";

export const accountKey = (agent: AgentKind, id: string) => `${agent}:${id}`;

export async function fetchReport(c: Pick<Client, "call" | "hosts">, q: Params<"usage.report">): Promise<Merged> {
  const m: Merged = { rows: [], accounts: [], offline: [], missing: 0, scanning: [] };
  const seen = new Set<string>();
  // A disconnected host or an older hostd without the method both land in offline; the rest still report.
  const answers = await Promise.all(c.hosts().map(async (h) => {
    try {
      if (!h.connected) throw new Error("offline");
      return { h: h.name, r: await c.call(h.name, "usage.report", q) };
    } catch {
      m.offline.push(h.name);
      return null;
    }
  }));
  for (const a of answers) {
    if (!a) continue;
    // Sessions add across hosts: one session lives on one host, and a moved chat's rows stay on the source.
    m.rows.push(...a.r.rows.map((r) => ({ ...r, host: a.h })));
    for (const x of a.r.accounts) if (!seen.has(accountKey(x.agent, x.id))) (seen.add(accountKey(x.agent, x.id)), m.accounts.push(x));
    m.missing += a.r.missing;
    if (a.r.scanning) m.scanning.push(a.h);
  }
  return m;
}

export function totals(rows: UsageRow[]) {
  const tokens: TokenCounts = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  let sessions = 0, messages = 0, costUsd = 0, unpriced = false;
  for (const r of rows) {
    sessions += r.sessions; messages += r.messages;
    for (const k of Object.keys(tokens) as (keyof TokenCounts)[]) tokens[k] += r.tokens[k];
    if (r.costUsd === null) unpriced = true; else costUsd += r.costUsd;
  }
  return { sessions, messages, tokens, costUsd, unpriced };
}

const keyOf = (r: HostRow, by: By) => (by === "project" ? r.project.name : by === "account" ? r.account : r.model);

export function pivot(rows: HostRow[], by: By): { key: string; rows: HostRow[] }[] {
  const g = new Map<string, HostRow[]>();
  for (const r of rows) (g.get(keyOf(r, by)) ?? g.set(keyOf(r, by), []).get(keyOf(r, by))!).push(r);
  return [...g].map(([key, rows]) => ({ key, rows }));
}

const n = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(x));
function cost(rs: UsageRow[]) {
  const t = totals(rs);
  return `${rs.some((r) => r.estimated) ? "≈" : ""}${t.unpriced && !t.costUsd ? "—" : `$${t.costUsd.toFixed(2)}`}${t.unpriced && t.costUsd ? "+" : ""}`;
}

export function table(m: Merged, o: { by: By }): string {
  const line = (c: string[]) => c.map((v, i) => (i < 2 ? v.padEnd(i ? 24 : 10) : v.padStart(i === 7 ? 9 : 8))).join("  ");
  const cells = (rs: UsageRow[]) => {
    const t = totals(rs);
    return [String(t.sessions), String(t.messages), n(t.tokens.in), n(t.tokens.out), n(t.tokens.cacheRead + t.tokens.cacheWrite), cost(rs)];
  };
  const groups = new Map<string, { period: string; key: string; rows: HostRow[] }>();
  for (const r of m.rows) {
    const id = `${r.period}\0${keyOf(r, o.by)}`;
    (groups.get(id) ?? groups.set(id, { period: r.period, key: keyOf(r, o.by), rows: [] }).get(id)!).rows.push(r);
  }
  const spend = (rs: UsageRow[]) => totals(rs).costUsd;
  const sorted = [...groups.values()].sort((a, b) => a.period.localeCompare(b.period) || spend(b.rows) - spend(a.rows));
  return [
    line(["period", o.by, "sessions", "messages", "in", "out", "cache", "cost"]),
    ...sorted.map((g) => line([g.period, g.key, ...cells(g.rows)])),
    line(["total", "", ...cells(m.rows)]),
  ].join("\n");
}

const day = (s: string, flag: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) (console.error(`${flag}: want YYYY-MM-DD`), process.exit(2));
  return new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8)).getTime(); // local midnight
};

export async function main(argv: string[]) {
  const a: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === "--json") a.json = "1";
    else if (k.startsWith("--") && argv[i + 1] !== undefined) a[k.slice(2)] = argv[++i]!;
    else (console.error(`usage: duckdock usage [--from D] [--to D] [--by day|week] [--group project|account|model] [--project N] [--account A] [--host H] [--json]`), process.exit(2));
  }
  const by = a.by ?? "day", group = a.group ?? "project";
  if ((by !== "day" && by !== "week") || !["project", "account", "model"].includes(group)) (console.error("bad --by or --group"), process.exit(2));
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const from = a.from ? day(a.from, "--from") : new Date(start).setDate(start.getDate() - 30);
  const to = a.to ? day(a.to, "--to") : new Date(start).setDate(start.getDate() + 1);

  const names = ["local", ...(await import("./hosts.ts")).readHosts()].filter((h) => !a.host || h === a.host);
  const c = (await import("./conn.ts")).createClient(names);
  const until = Date.now() + 15_000;
  while (Date.now() < until && !c.hosts().every((h) => h.connected)) await Bun.sleep(100);

  const m = await fetchReport(c, { from, to, by, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const ids = new Set(m.accounts.filter((x) => a.account && [x.id, x.label, x.email].includes(a.account)).map((x) => x.id));
  m.rows = m.rows.filter((r) => (!a.project || r.project.name === a.project) && (!a.account || r.account === a.account || ids.has(r.account)));
  console.log(a.json ? JSON.stringify(m) : table(m, { by: group as By }));
  if (m.offline.length) console.error(`offline: ${m.offline.join(", ")}`);
  if (m.scanning.length) console.error(`still scanning transcripts: ${m.scanning.join(", ")}`);
  if (m.missing) console.error(`${m.missing} transcript(s) missing`);
  process.exit(0);
}
