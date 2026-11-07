// `duckdock usage`: the report of every host as a table (or JSON). Apart from usage.ts, which the app bundles:
// its host connections are no browser code.
import { fetchReport, table, type By } from "./usage.ts";

const day = (s: string, flag: string, plus = 0) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) (console.error(`${flag}: want YYYY-MM-DD`), process.exit(2));
  return new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8) + plus).getTime(); // local midnight
};

export async function main(argv: string[]) {
  const a: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (k === "--json") a.json = "1";
    else if (k.startsWith("--") && argv[i + 1] !== undefined) a[k.slice(2)] = argv[++i]!;
    else
      (console.error(
        `usage: duckdock usage [--from D] [--to D] [--by day|week] [--group project|account|model|provider] [--project N] [--account A] [--host H] [--json]`,
      ),
        process.exit(2));
  }
  const by = a.by ?? "day",
    group = a.group ?? "project";
  if ((by !== "day" && by !== "week") || !["project", "account", "model", "provider"].includes(group))
    (console.error("bad --by or --group"), process.exit(2));
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const from = a.from ? day(a.from, "--from") : new Date(start).setDate(start.getDate() - 30);
  const to = a.to ? day(a.to, "--to", 1) : new Date(start).setDate(start.getDate() + 1); // the last day included, as in the app

  const names = ["local", ...(await import("./hosts.ts")).readHosts()].filter((h) => !a.host || h === a.host);
  const c = (await import("./conn.ts")).createClient(names);
  const until = Date.now() + 15_000;
  while (Date.now() < until && !c.hosts().every((h) => h.connected)) await Bun.sleep(100);

  const m = await fetchReport(c, { from, to, by, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const ids = new Set(
    m.accounts.filter((x) => a.account && [x.id, x.name, x.email].includes(a.account)).map((x) => x.id),
  );
  m.rows = m.rows.filter(
    (r) =>
      (!a.project || r.project.name === a.project) && (!a.account || r.account === a.account || ids.has(r.account)),
  );
  console.log(a.json ? JSON.stringify(m) : table(m, { by: group as By }));
  if (m.offline.length) console.error(`offline: ${m.offline.join(", ")}`);
  if (m.outdated.length) console.error(`needs a newer hostd: ${m.outdated.join(", ")}`);
  if (m.scanning.length) console.error(`still scanning transcripts: ${m.scanning.join(", ")}`);
  if (m.missing) console.error(`${m.missing} transcript(s) missing`);
  process.exit(0);
}
