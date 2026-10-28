// Client prefs shared by the TUI and serve (for the web app): the loadout (and the TUI's bell), the sidebar's groups and
// pins, in CONFIG/prefs.json on the machine running the client, and the files beside it. Mock mode keeps it under the temp dir, never in the user's config.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG } from "./hosts.ts";
import { normalize, validLoadout, type Slot } from "./models.ts";
import type { SeenStore } from "./store.ts";
import type { LastOpen, LastStore } from "./last.ts";
import { applyShelf, type Shelf, type ShelfOp } from "./sidebar.ts";
import type { Trackers } from "../tickets.ts";

export const PREFS = join(process.env.DUCKDOCK_MOCK ? join(tmpdir(), "duckdock-mock") : CONFIG, "prefs.json");

// undefined: never set (seed it). A corrupt file counts as never set, and is logged.
export function readLoadout(file = PREFS, log: (s: string) => void = console.error): Slot[] | undefined {
  let p: { loadout?: unknown };
  try {
    p = JSON.parse(readFileSync(file, "utf8"));
  } catch (e: any) {
    if (e?.code !== "ENOENT") log(`${file}: ${e?.message ?? e}; seeding the loadout again`);
    return;
  }
  if (p?.loadout === undefined) return;
  if (validLoadout(p.loadout)) return p.loadout;
  log(`${file}: invalid loadout; seeding it again`);
}

function write(file: string, text: string, mode?: number) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file); // atomic: a reader sees the old file or the new one
}
// fn, as the only one changing file: every read-merge-write of these files runs in it, in the TUI and serve alike, so
// two processes' changes to different keys both land. An O_EXCL lockfile beside the file.
// ponytail: a lock older than 2 s counts as a crashed holder's and is broken; two breaking it at once could both hold it.
export function locked<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
    try { if (Date.now() - statSync(lock).mtimeMs > 2000) unlinkSync(lock); } catch {}
    Bun.sleepSync(2);
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}
const prefs = (file: string) => {
  try {
    const p = JSON.parse(readFileSync(file, "utf8"));
    return p?.constructor === Object ? p : {};
  } catch {
    return {};
  }
};
export const writeLoadout = (loadout: Slot[], file = PREFS) => locked(file, () => write(file, JSON.stringify({ ...prefs(file), loadout: normalize(loadout) }, null, 2) + "\n"));
// The TUI rings the terminal bell unless "bell": false.
export const readBell = (file = PREFS) => prefs(file).bell !== false;
// How a link opens (a chat's, a login's page), in the app and the TUI: asked each time, the system browser, or through
// the link's host (the system browser for the local one).
export type OpenLinks = "ask" | "system" | "host";
export const OPEN_LINKS: OpenLinks[] = ["ask", "system", "host"];
export const readOpenLinks = (file = PREFS): OpenLinks => (OPEN_LINKS.includes(prefs(file).openLinks) ? prefs(file).openLinks : "ask");
// Through the host (Settings › General): which browser (hostlogin.ts BROWSERS; absent, unknown or not installed: the
// first found) and its profile: one-time (removed when it closes), per host, or one shared by every host.
export const BROWSER_IDS = ["chrome", "chromium", "edge", "brave"];
export type BrowserProfile = "once" | "host" | "shared";
export const BROWSER_PROFILES: BrowserProfile[] = ["once", "host", "shared"];
export function readHostBrowser(file = PREFS): { browser?: string; profile: BrowserProfile } {
  const p = prefs(file);
  return { browser: BROWSER_IDS.includes(p.hostBrowser) ? p.hostBrowser : undefined, profile: BROWSER_PROFILES.includes(p.browserProfile) ? p.browserProfile : "host" };
}
export type Links = { openLinks?: OpenLinks; hostBrowser?: string; browserProfile?: BrowserProfile };
// Only the keys given (undefined ones would drop the file's).
export const writeLinks = (v: Links, file = PREFS) =>
  locked(file, () => write(file, JSON.stringify({ ...prefs(file), ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) }, null, 2) + "\n"));

// The sidebar's groups and pins (sidebar.ts Shelf; the app's, rekeyed by the TUI's move), in the prefs file.
// undefined: never set.
export const readShelf = (file = PREFS): Shelf | undefined => {
  const p = prefs(file);
  return Array.isArray(p.groups) && Array.isArray(p.pins) ? { groups: p.groups, pins: p.pins } : undefined;
};
// ops applied to the file's shelf as it is now (none yet: an empty one, or seed when given), so another client's change
// meanwhile stays. Written only when it changes.
export const updateShelf = (ops: ShelfOp[], seed?: Shelf, file = PREFS) =>
  locked(file, () => {
    const was = readShelf(file), s = ops.reduce(applyShelf, was ?? seed ?? { groups: [], pins: [] });
    if (JSON.stringify(s) !== JSON.stringify(was ?? { groups: [], pins: [] })) write(file, JSON.stringify({ ...prefs(file), groups: s.groups, pins: s.pins }, null, 2) + "\n");
  });

// Beside the prefs, shared by the TUI and the app (through serve, which watches them): last writer wins per key.
export const SEEN = join(dirname(PREFS), "seen.json"), LAST = join(dirname(PREFS), "last.json"), DRAFTS = join(dirname(PREFS), "drafts.json");
export type SharedState = { seen?: Record<string, number>; drafts?: Record<string, string>; last?: LastOpen | null; shelf?: Shelf };
// What a client sends (wire.ts state.set): the shelf only as a seed (ifAbsent), changed by ops.
export type StateSet = SharedState & { ops?: ShelfOp[] };
// Seen reply seqs (store.ts SeenStore). Unreadable counts as never saved. A save keeps the higher seq of each chat.
export const seenFile = (file = SEEN): SeenStore => {
  const load = (): Record<string, number> | undefined => { try { return JSON.parse(readFileSync(file, "utf8")); } catch {} };
  return {
    load,
    save: (seen) =>
      locked(file, () => {
        const old = load() ?? {};
        write(file, JSON.stringify(Object.fromEntries(Object.entries({ ...old, ...seen }).map(([k, n]) => [k, Math.max(n, old[k] ?? 0)]))));
      }),
  };
};
// The last open chat (last.ts).
export const lastFile = (file = LAST): LastStore => ({
  load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch {} },
  save: (l) => write(file, JSON.stringify(l)),
});
// Unsent composer drafts by chat key: the user's text, so only theirs to read. load: undefined when never saved (or
// unreadable). patch: the keys given, "" removes one.
export const draftsFile = (file = DRAFTS) => {
  const load = (): Record<string, string> | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch {} };
  return {
    load,
    patch: (p: Record<string, string>) => locked(file, () => write(file, JSON.stringify(Object.fromEntries(Object.entries({ ...load(), ...p }).filter(([, v]) => v))), 0o600)),
  };
};

// Linear and Jira credentials (tickets.ts), beside the prefs: tokens, so only the user's to read. Unreadable counts as
// none set.
export const TRACKERS = join(dirname(PREFS), "trackers.json");
export const readTrackers = (file = TRACKERS): Trackers => {
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    return c?.constructor === Object ? c : {};
  } catch {
    return {};
  }
};
export const writeTrackers = (c: Trackers, file = TRACKERS) => write(file, JSON.stringify(c, null, 2) + "\n", 0o600);

// fn on every change of the file, whoever wrote it.
// ponytail: stat polling (250ms); fs.watch on the dir if that lag ever matters.
export function watchLoadout(fn: () => void, file = PREFS) {
  const cb = () => fn();
  watchFile(file, { interval: 250 }, cb);
  return () => unwatchFile(file, cb);
}
