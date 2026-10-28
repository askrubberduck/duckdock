// Client state shared by the TUI and serve (for the app) on this machine: seen marks, drafts, pins and groups, in
// CONFIG/state.db (mock: a temp dir of the run's own). Writers send their journal's batches (journal.ts); readers poll
// data_version and read a full snapshot. Rollback journal + synchronous=FULL: a committed write survives a process
// crash (power loss may cost the last one). A batch is one BEGIN IMMEDIATE transaction; SQLITE_BUSY throws and the
// caller retries the whole batch later (Bun's wrapper rolls back, also after a BUSY COMMIT).
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG } from "./hosts.ts";
import { newId, journal, type Batch, type Journal, type Op } from "./journal.ts";
import type { Shelf, UserGroup } from "./sidebar.ts";

export const SCHEMA = 1;
const DAY = 86_400_000;
export interface Snapshot {
  dbId: string;
  seen: Record<string, number>;
  drafts: Record<string, { text: string; rev: number }>; // no tombstones: absent is empty, rev 0
  lost: { id: number; key: string }[]; // texts: lostText
  shelf: Shelf;
}
export type State = ReturnType<typeof openState>;
export const busy = (e: any) => String(e?.code).startsWith("SQLITE_BUSY");
// For start-up work only: the TUI's input is not running yet.
function retry<T>(fn: () => T): T {
  for (const end = Date.now() + 2000; ; Bun.sleepSync(20)) {
    try { return fn(); } catch (e) { if (!busy(e) || Date.now() > end) throw e; }
  }
}

export function openState(dir = process.env.DUCKDOCK_MOCK ? mkdtempSync(join(tmpdir(), "duckdock-state-")) : CONFIG) {
  if (process.env.DUCKDOCK_MOCK && dir.startsWith(tmpdir())) process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = join(dir, "state.db"), was = process.umask(0o077);
  let db: Database;
  try { db = new Database(file, { create: true, strict: true }); } finally { process.umask(was); }
  chmodSync(file, 0o600); // the journal file takes the db's mode
  db.run("PRAGMA busy_timeout = 250");
  retry(() => db.run("PRAGMA journal_mode = DELETE"));
  db.run("PRAGMA synchronous = FULL");
  const meta = (k: string) => db.query<{ v: string }, [string]>("SELECT v FROM meta WHERE k = ?").get(k)?.v;
  const setMeta = (k: string, v: string) => db.run("INSERT OR REPLACE INTO meta VALUES (?, ?)", [k, v]);
  // Newer than this duckdock knows: read what it can, write nothing (no hi, no markers); journals stay pending.
  let readonly = retry(() => db.transaction(() => {
    db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    const v = Number(meta("schema") ?? 0);
    if (v > SCHEMA) return true;
    db.run("CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, hi INTEGER NOT NULL, at INTEGER NOT NULL)");
    db.run("CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, seq INTEGER NOT NULL)");
    // Never deleted but by prune: "" is a tombstone keeping rev. by: the client that wrote it.
    db.run("CREATE TABLE IF NOT EXISTS drafts (key TEXT PRIMARY KEY, text TEXT NOT NULL, rev INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL)");
    // Texts a draft write replaced unseen by its writer, until dismissed. Ids never reused.
    db.run("CREATE TABLE IF NOT EXISTS lost (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)");
    db.run("CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, color INTEGER NOT NULL, ord INTEGER NOT NULL, collapsed INTEGER NOT NULL DEFAULT 0)");
    // One place per workspace by its key.
    db.run(`CREATE TABLE IF NOT EXISTS placement (key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('pin', 'group')),
      group_id TEXT REFERENCES groups (id), ord INTEGER NOT NULL, CHECK ((kind = 'pin') = (group_id IS NULL)))`);
    if (!v) (setMeta("schema", String(SCHEMA)), setMeta("db_id", newId()));
    return false;
  }).immediate());
  const dbId = meta("db_id") ?? "";

  const draftRow = db.query<{ text: string; rev: number; by: string }, [string]>("SELECT text, rev, by FROM drafts WHERE key = ?");
  const putDraft = (key: string, text: string, rev: number, by: string, now: number) =>
    db.run("INSERT OR REPLACE INTO drafts VALUES (?, ?, ?, ?, ?)", [key, text, rev, by, now]);
  const toLost = (key: string, text: string, now: number) => db.run("INSERT INTO lost (key, text, at) VALUES (?, ?, ?)", [key, text, now]);
  const seen = (key: string, seq: number) => db.run("INSERT INTO seen VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET seq = max(seq, excluded.seq)", [key, seq]);
  const placeOf = db.query<{ kind: string; group_id: string | null }, [string]>("SELECT kind, group_id FROM placement WHERE key = ?");
  const hasGroup = (id: string) => !!db.query("SELECT 1 FROM groups WHERE id = ?").get(id);
  // The ord for the at-th place among rows (in order; the end when at is absent or past them), the ones from there
  // moved down one.
  function slot(table: "placement" | "groups", where: string, args: (string | null)[], at = Infinity) {
    const ords = db.query<{ ord: number }, (string | null)[]>(`SELECT ord FROM ${table} WHERE ${where} ORDER BY ord`).all(...args).map((r) => r.ord);
    if (at >= ords.length) return (ords.at(-1) ?? 0) + 1;
    db.run(`UPDATE ${table} SET ord = ord + 1 WHERE ${where} AND ord >= ?`, [...args, ords[at]!]);
    return ords[at]!;
  }
  function place(key: string, where: string | null, at?: number) {
    const now = placeOf.get(key);
    if (where === "pin" ? now?.kind === "pin" : where !== null && now?.group_id === where) return;
    if (where === null || (where !== "pin" && !hasGroup(where))) return void db.run("DELETE FROM placement WHERE key = ?", [key]); // a deleted group: unplaced
    const group = where === "pin" ? null : where;
    db.run("DELETE FROM placement WHERE key = ?", [key]);
    db.run("INSERT INTO placement VALUES (?, ?, ?, ?)", [key, group ? "group" : "pin", group, slot("placement", "group_id IS ?", [group], at)]);
  }
  function createGroup(id: string, name: string, color: number, collapsed = false, at?: number) {
    if (!hasGroup(id)) db.run("INSERT INTO groups VALUES (?, ?, ?, ?, ?)", [id, name, color, slot("groups", "1", [], at), collapsed ? 1 : 0]);
  }
  // Legacy stores and the app's own: seen max; a draft only where none is, a different text kept in lost; groups
  // appended under new ids, then workspaces placed where not placed yet.
  function imp(x: Extract<Op, { t: "import" }>, by: string, now: number) {
    for (const [k, n] of Object.entries(x.seen ?? {})) if (typeof n === "number") seen(k, n);
    for (const [k, text] of Object.entries(x.drafts ?? {})) {
      if (typeof text !== "string" || !text) continue;
      const r = draftRow.get(k);
      if (!r?.text) putDraft(k, text, (r?.rev ?? 0) + 1, by, now);
      else if (r.text !== text && !db.query("SELECT 1 FROM lost WHERE key = ? AND text = ?").get(k, text)) toLost(k, text, now); // twice: once
    }
    if (!x.shelf) return;
    const ids = new Map(x.shelf.groups.map((g) => [g.id, newId()]));
    for (const g of x.shelf.groups) createGroup(ids.get(g.id)!, g.name, g.color, g.collapsed);
    const unplaced = (k: string) => !placeOf.get(k);
    for (const k of x.shelf.pins) if (unplaced(k)) place(k, "pin");
    for (const g of x.shelf.groups) for (const k of g.members) if (unplaced(k)) place(k, ids.get(g.id)!);
  }
  function one(by: string, op: Op, now: number) {
    switch (op.t) {
      case "seen": return seen(op.key, op.seq);
      case "draft": {
        const r = draftRow.get(op.key);
        // Stale base: someone else's text since, unless this client's own (queued typing) or the same text.
        if (r && op.base !== r.rev && r.by !== by && r.text && r.text !== op.text) toLost(op.key, r.text, now);
        return putDraft(op.key, op.text, (r?.rev ?? 0) + 1, by, now);
      }
      case "place": return place(op.key, op.where, op.at);
      case "rekey": {
        if (op.from === op.to || !placeOf.get(op.from)) return;
        return placeOf.get(op.to) ? db.run("DELETE FROM placement WHERE key = ?", [op.from]) : db.run("UPDATE placement SET key = ? WHERE key = ?", [op.to, op.from]);
      }
      case "group.create": return createGroup(op.id, op.name, op.color, op.collapsed, op.at);
      case "group.edit": {
        const r = db.query<{ name: string; color: number; collapsed: number }, [string]>("SELECT name, color, collapsed FROM groups WHERE id = ?").get(op.id);
        if (r) db.run("UPDATE groups SET name = ?, color = ?, collapsed = ? WHERE id = ?",
          [op.name ?? r.name, op.color ?? r.color, op.collapsed === undefined ? r.collapsed : op.collapsed ? 1 : 0, op.id]);
        return;
      }
      case "group.delete": return void (db.run("DELETE FROM placement WHERE group_id = ?", [op.id]), db.run("DELETE FROM groups WHERE id = ?", [op.id]));
      case "lost.dismiss": return db.run("DELETE FROM lost WHERE id = ?", [op.id]);
      case "import": return imp(op, by, now);
    }
  }

  let dirty = true; // a snapshot is due: data_version does not move for this connection's own commits
  const writable = () => { if (readonly) throw new Error("state.db is from a newer duckdock: read-only"); };
  // The batch's ops past the client's hi, if it starts at most at hi + 1 (a gap is refused, nothing touched); returns
  // the hi reached, committed with the ops.
  function apply(b: Batch): number {
    writable();
    const hi = db.transaction(() => {
      const hi = db.query<{ hi: number }, [string]>("SELECT hi FROM clients WHERE id = ?").get(b.client)?.hi ?? 0;
      if (b.from > hi + 1) return hi;
      const now = Date.now();
      b.ops.forEach((op, i) => b.from + i > hi && one(b.client, op, now));
      const top = Math.max(hi, b.from + b.ops.length - 1);
      db.run("INSERT OR REPLACE INTO clients VALUES (?, ?, ?)", [b.client, top, now]);
      return top;
    }).immediate();
    dirty = true;
    return hi;
  }
  const snapshot = (): Snapshot => db.transaction(() => {
    if (Number(meta("schema")) > SCHEMA) readonly = true; // upgraded by a newer duckdock meanwhile
    const groups = db.query<{ id: string; name: string; color: number; ord: number; collapsed: number }, []>("SELECT * FROM groups ORDER BY ord, id").all()
      .map(({ ord: _, collapsed, ...g }): UserGroup => ({ ...g, members: [], ...(collapsed && { collapsed: true }) }));
    const pins: string[] = [];
    for (const p of db.query<{ key: string; group_id: string | null }, []>("SELECT key, group_id FROM placement ORDER BY ord, key").all())
      (p.group_id === null ? pins : groups.find((g) => g.id === p.group_id)?.members)?.push(p.key);
    return {
      dbId,
      seen: Object.fromEntries(db.query<[string, number], []>("SELECT key, seq FROM seen").values()),
      drafts: Object.fromEntries(db.query<{ key: string; text: string; rev: number }, []>("SELECT key, text, rev FROM drafts WHERE text != ''").all()
        .map((r) => [r.key, { text: r.text, rev: r.rev }])),
      lost: db.query<{ id: number; key: string }, []>("SELECT id, key FROM lost ORDER BY id").all(),
      shelf: { groups, pins },
    };
  }).deferred();
  // fn(snapshot) on every change, whoever made it, polling every ms; a failed read (BUSY) is tried again next tick.
  function watch(fn: (s: Snapshot) => void, ms = 250) {
    let last = -1;
    const ver = db.query<{ data_version: number }, []>("PRAGMA data_version");
    const timer = setInterval(() => {
      try {
        const v = ver.get()!.data_version;
        if (v === last && !dirty) return;
        const s = snapshot();
        (last = v), (dirty = false);
        fn(s);
      } catch {}
    }, ms);
    timer.unref();
    return () => clearInterval(timer);
  }
  // A journal that could not be committed (exit under BUSY, read-only): taken in under its id at the next start.
  function keep(j: Journal) {
    if (!j.ops.length) return;
    const f = join(dir, `pending-${j.id}.json`);
    writeFileSync(`${f}.tmp`, JSON.stringify(j), { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
  }

  if (!readonly) {
    const now = Date.now();
    // Legacy TUI files, once each (marker in the same transaction); never in mock mode.
    if (!process.env.DUCKDOCK_MOCK) for (const [src, name] of [["seen", "seen.json"], ["drafts", "drafts.json"]] as const) {
      if (meta(`import:file:${src}`)) continue;
      let x: any;
      try { x = JSON.parse(readFileSync(join(dir, name), "utf8")); } catch { continue; }
      if (x?.constructor !== Object) continue;
      retry(() => db.transaction(() => meta(`import:file:${src}`) || (imp({ t: "import", [src]: x }, `file:${src}`, now), setMeta(`import:file:${src}`, String(now)))).immediate());
    }
    for (const f of readdirSync(dir).filter((f) => /^pending-[0-9a-f]+\.json$/.test(f))) {
      try {
        const b = journal(JSON.parse(readFileSync(join(dir, f), "utf8"))).take();
        if (b) retry(() => apply(b));
        unlinkSync(join(dir, f));
      } catch {} // next start
    }
    // ponytail: pruned at start only; a TUI left running for months prunes on its next start.
    retry(() => db.transaction(() => {
      db.run("DELETE FROM clients WHERE at < ?", [now - 90 * DAY]);
      db.run("DELETE FROM drafts WHERE text = '' AND at < ?", [now - 30 * DAY]);
    }).immediate());
  }

  return {
    dir, dbId, db, apply, snapshot, watch, keep,
    get readonly() { return readonly; },
    lostText: (id: number) => db.query<{ text: string }, [number]>("SELECT text FROM lost WHERE id = ?").get(id)?.text,
    close: () => db.close(),
  };
}

// `duckdock state selftest` (hidden; the release matrix): two processes writing at once through this build's SQLite.
export async function main([sub, ...rest]: string[]) {
  if (sub === "writer") {
    const [dir, tag, n] = rest as [string, string, string], s = openState(dir), j = journal();
    for (let i = 1; i <= Number(n); i++) {
      j.push({ t: "seen", key: `${tag}/${i}`, seq: i });
      j.push({ t: "seen", key: "race", seq: tag === "a" ? 2 * i : 2 * i - 1 });
      for (let b; (b = j.take()); ) try { j.ack(s.apply(b)); } catch (e) { if (!busy(e)) throw e; j.fail(); }
    }
    return;
  }
  if (sub !== "selftest") return void (console.error("usage: duckdock state selftest"), process.exit(2));
  const dir = mkdtempSync(join(tmpdir(), "duckdock-selftest-")), n = 250;
  try {
    const s = openState(dir), q = (sql: string) => Object.values(s.db.query(sql).get() as object)[0];
    console.log(`bun ${Bun.version} ${process.platform}-${process.arch} sqlite ${q("SELECT sqlite_version()")}`);
    console.log(`journal_mode=${q("PRAGMA journal_mode")} synchronous=${q("PRAGMA synchronous")} busy_timeout=${q("PRAGMA busy_timeout")}`);
    const { self } = await import("../hostd/bridge.ts");
    const t0 = performance.now();
    const codes = await Promise.all(["a", "b"].map((tag) => Bun.spawn([...self(), "state", "writer", dir, tag, String(n)], { stdout: "inherit", stderr: "inherit" }).exited));
    const snap = s.snapshot(), keys = Object.keys(snap.seen).filter((k) => k !== "race").length;
    const ok = codes.every((c) => c === 0) && keys === 2 * n && snap.seen.race === 2 * n;
    console.log(`two writers, ${4 * n} ops in ${Math.round(performance.now() - t0)} ms: ${keys} keys, race=${snap.seen.race} (want ${2 * n} and ${2 * n}) ${ok ? "ok" : "FAIL"}`);
    s.close();
    if (!ok) process.exitCode = 1;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
