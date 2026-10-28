// What the app shares with the TUI, in serve's files beside the prefs (client/prefs.ts): the seen replies, the drafts,
// the last open chat, the sidebar's groups and pins. serve sends them on connect and on every change of a file; the app
// writes what it changed and takes each key another client changed: last writer wins per key. What this browser kept
// before (localStorage) seeds a file that is absent, once.
import { seenElsewhere, type SeenStore } from "../client/store.ts";
import type { LastOpen, LastStore } from "../client/last.ts";
import type { SharedState } from "../client/prefs.ts";
import type { Shelf } from "../client/sidebar.ts";
import type { Client } from "../client/types.ts";
import { notify } from "../client/store.ts";
import { msg, prefs, setPrefs } from "./settings.tsx";

let file: SharedState | undefined; // as last heard or written; undefined until serve's first state
let put = (_: SharedState, _ifAbsent?: boolean) => {};
const local = (k: string) => { try { return JSON.parse(localStorage.getItem(k)!) ?? undefined; } catch {} };
const SEEN_KEY = "duckdock.seen", LAST_KEY = "duckdock.last"; // before 0.2.51

// The store's seen seqs (connect() once the first state is in).
export const seenStore: SeenStore = { load: () => file?.seen, save: (seen) => put({ seen }) };
// last.ts's store: read when the hosts are in, which serve sends after the state.
export const lastPref: LastStore = { load: () => file?.last, save: (last) => file && ((file.last = last), put({ last })) };
// setPrefs' groups and pins, unless they are what the file has.
export function shareShelf() {
  const shelf: Shelf = { groups: prefs().groups, pins: prefs().pins };
  if (!file || JSON.stringify(shelf) === JSON.stringify(file.shelf)) return;
  file.shelf = shelf;
  put({ shelf });
}
// The drafts' changes in the file, prev → next. prev undefined: the first state, the file's drafts are all of them;
// next undefined: no file, seedDrafts.
type Drafted = (prev: Record<string, string> | undefined, next: Record<string, string> | undefined) => void;
const drafted = new Set<Drafted>();
export const onDrafts = (fn: Drafted) => (drafted.add(fn), () => void drafted.delete(fn));
// The file's drafts: null until serve's first state, undefined while there is no file.
export const fileDrafts = () => (file ? file.drafts : null);
export function seedDrafts(m: Map<string, string>) {
  if (!file || file.drafts) return;
  file.drafts = Object.fromEntries(m);
  put({ drafts: file.drafts }, true);
}
// The drafts as they are now, written shortly: only the ones that differ from the file's.
let pending: Map<string, string> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
export function shareDrafts(m: Map<string, string>) {
  pending = m;
  timer ??= setTimeout(flushDrafts, 500);
}
export function flushDrafts() {
  clearTimeout(timer);
  timer = undefined;
  if (!file?.drafts || !pending) return;
  const was = file.drafts, now = Object.fromEntries(pending);
  const patch = Object.fromEntries([...Object.keys(was), ...Object.keys(now)].filter((k) => was[k] !== now[k]).map((k) => [k, now[k] ?? ""]));
  pending = undefined;
  file.drafts = now;
  if (Object.keys(patch).length) put({ drafts: patch });
}

// first: once serve's first state is in (the store connects then).
export function syncShared(client: Pick<Client, "on"> & { setState(s: SharedState, ifAbsent?: boolean): Promise<unknown> }, first: () => void) {
  put = (s, ifAbsent) => void client.setState(s, ifAbsent).catch((e) => notify(msg(e), "error"));
  return client.on((u) => {
    if (u.type !== "state") return;
    const { type: _, ...next } = u, prev = file;
    file = next;
    if (!prev) {
      const seed: SharedState = {};
      if (!next.seen && local(SEEN_KEY)) seed.seen = next.seen = local(SEEN_KEY);
      if (next.last === undefined && local(LAST_KEY)) seed.last = next.last = local(LAST_KEY) as LastOpen;
      if (!next.shelf && (prefs().groups.length || prefs().pins.length)) seed.shelf = next.shelf = { groups: prefs().groups, pins: prefs().pins };
      if (Object.keys(seed).length) put(seed, true);
      try { localStorage.removeItem(SEEN_KEY); localStorage.removeItem(LAST_KEY); } catch {}
      // drafts: useDrafts seeds an absent file from its own (still in localStorage, for the desktop's error page)
      first();
    } else if (next.seen && JSON.stringify(next.seen) !== JSON.stringify(prev.seen)) seenElsewhere(next.seen);
    if (next.shelf && JSON.stringify(next.shelf) !== JSON.stringify(prev?.shelf ?? { groups: prefs().groups, pins: prefs().pins })) setPrefs(next.shelf);
    if (!prev || JSON.stringify(next.drafts) !== JSON.stringify(prev.drafts)) drafted.forEach((fn) => fn(prev && (prev.drafts ?? {}), next.drafts));
  });
}
