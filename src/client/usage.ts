import type { Account, AgentKind, Params, TokenCounts, UsageRow } from "../protocol.ts";
import type { Client } from "./types.ts";

export type HostRow = UsageRow & { host: string };
export interface Merged { rows: HostRow[]; accounts: Account[]; offline: string[]; outdated: string[]; missing: number; scanning: string[] }
type By = "project" | "account" | "model";

export const accountKey = (agent: AgentKind, id: string) => `${agent}:${id}`;

export async function fetchReport(c: Pick<Client, "call" | "hosts">, q: Params<"usage.report">): Promise<Merged> {
  const m: Merged = { rows: [], accounts: [], offline: [], outdated: [], missing: 0, scanning: [] };
  const seen = new Set<string>();
  // Disconnected or silent hosts land in offline, an older hostd without the method in outdated; the rest still report.
  const answers = await Promise.all(c.hosts().map(async (h) => {
    try {
      if (!h.connected) throw new Error("offline");
      // Client.call has no timeout: a connected host that never answers must not hang the report.
      let timer: Timer | undefined;
      const stall = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), 30_000)));
      return { h: h.name, r: await Promise.race([c.call(h.name, "usage.report", q), stall]).finally(() => clearTimeout(timer)) };
    } catch (e) {
      (/unknown method/.test(String((e as Error)?.message ?? e)) ? m.outdated : m.offline).push(h.name);
      return null;
    }
  }));
  for (const a of answers) {
    if (!a) continue;
    // Sessions add across hosts: one session lives on one host, and a moved chat's rows stay on the source.
    m.rows.push(...a.r.rows.map((r) => ({ ...r, host: a.h })));
    for (const x of a.r.accounts) {
      if (seen.has(accountKey(x.agent, x.id))) continue;
      seen.add(accountKey(x.agent, x.id));
      m.accounts.push(x);
    }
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

// accounts: only to show an account's label instead of its raw id.
export function pivot(rows: HostRow[], by: By, accounts: Account[] = []): { key: string; rows: HostRow[] }[] {
  const g = new Map<string, HostRow[]>();
  for (const r of rows) {
    const a = accounts.find((x) => x.id === r.account && x.agent === r.agent);
    const key = by === "project" ? r.project.name : by === "account" ? (a?.label ?? a?.email ?? r.account) : r.model;
    g.set(key, [...(g.get(key) ?? []), r]);
  }
  return [...g].map(([key, rows]) => ({ key, rows }));
}

export const n = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(x));
export function cost(rs: UsageRow[]) {
  const t = totals(rs);
  return `${rs.some((r) => r.estimated) ? "≈" : ""}${t.unpriced && !t.costUsd ? "—" : `$${t.costUsd.toFixed(2)}`}${t.unpriced && t.costUsd ? "+" : ""}`;
}

export function table(m: Merged, o: { by: By }): string {
  const line = (c: string[]) => c.map((v, i) => (i < 2 ? v.padEnd(i ? 24 : 10) : v.padStart(i === 7 ? 9 : 8))).join("  ");
  const cells = (rs: UsageRow[]) => {
    const t = totals(rs);
    return [String(t.sessions), String(t.messages), n(t.tokens.in), n(t.tokens.out), n(t.tokens.cacheRead + t.tokens.cacheWrite), cost(rs)];
  };
  const periods = new Map<string, HostRow[]>();
  for (const r of m.rows) periods.set(r.period, [...(periods.get(r.period) ?? []), r]);
  const spend = (rs: UsageRow[]) => totals(rs).costUsd;
  const body = [...periods].sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([period, rs]) => pivot(rs, o.by, m.accounts).sort((a, b) => spend(b.rows) - spend(a.rows)).map((g) => line([period, g.key, ...cells(g.rows)])));
  return [
    line(["period", o.by, "sessions", "messages", "in", "out", "cache", "cost"]),
    ...body,
    line(["total", "", ...cells(m.rows)]),
  ].join("\n");
}
