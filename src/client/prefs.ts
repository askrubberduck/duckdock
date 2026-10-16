// Client prefs shared by the TUI and serve (for the web app): the loadout, in CONFIG/prefs.json on the
// machine running the client. Mock mode keeps it under the temp dir, never in the user's config.
import { renameSync, mkdirSync, readFileSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGENTS } from "../protocol.ts";
import { CONFIG } from "./hosts.ts";
import { MAX_SLOTS, type Slot } from "./models.ts";

export const PREFS = join(process.env.DUCKDOCK_MOCK ? join(tmpdir(), "duckdock-mock") : CONFIG, "prefs.json");

const isSlot = (s: any): s is Slot =>
  !!s && AGENTS.includes(s.agent) && typeof s.model === "string" && !!s.model &&
  (s.effort === undefined || typeof s.effort === "string") && (s.fast === undefined || typeof s.fast === "boolean");
export const validLoadout = (l: unknown): l is Slot[] => Array.isArray(l) && l.length <= MAX_SLOTS && l.every(isSlot);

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

export function writeLoadout(loadout: Slot[], file = PREFS) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ loadout }, null, 2) + "\n");
  renameSync(tmp, file); // atomic: a reader sees the old file or the new one
}

// fn on every change of the file, whoever wrote it.
// ponytail: stat polling (250ms); fs.watch on the dir if that lag ever matters.
export function watchLoadout(fn: () => void, file = PREFS) {
  const cb = () => fn();
  watchFile(file, { interval: 250 }, cb);
  return () => unwatchFile(file, cb);
}
