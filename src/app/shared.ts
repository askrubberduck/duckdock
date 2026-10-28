// What the app shares with the TUI, in serve's files beside the prefs (client/prefs.ts): the seen replies, the drafts,
// the last open chat, the sidebar's groups and pins. serve sends them on connect and after every change of a file, the
// app's own writes too. The app sends only what it changed: seen seqs (the higher kept), draft patches, shelf ops
// (applied to the file's shelf as it is then). What serve has not taken yet stays the app's: a state does not undo it,
// and the next state (a reconnect) sends it again. What this browser kept before (localStorage) is merged in.
import { seenElsewhere, state, type SeenStore } from "../client/store.ts";
import type { LastOpen, LastStore } from "../client/last.ts";
import type { SharedState, StateSet } from "../client/prefs.ts";
import { applyShelf, type Shelf, type ShelfOp } from "../client/sidebar.ts";
import type { Client } from "../client/types.ts";
import { notify } from "../client/store.ts";
import { msg, prefs, setPrefs } from "./settings.tsx";

let file: SharedState | undefined; // as last heard; undefined until serve's first state
let put = (_: StateSet, _ifAbsent?: boolean) => Promise.resolve(false); // true once serve took it
const local = (k: string) => { try { return JSON.parse(localStorage.getItem(k)!) ?? undefined; } catch {} };
const unset = (k: string) => { try { localStorage.removeItem(k); } catch {} };
const SEEN_KEY = "duckdock.seen", LAST_KEY = "duckdock.last"; // before 0.2.51

// The store's seen seqs (connect() once the first state is in).
export const seenStore: SeenStore = { load: () => file?.seen, save: (seen) => void put({ seen }) };
// last.ts's store: read when the hosts are in, which serve sends after the state.
export const lastPref: LastStore = { load: () => file?.last, save: (last) => file && ((file.last = last), void put({ last })) };

// Groups and pins: changed here at once, sent as ops in order, one batch at a time.
const shelfNow = (): Shelf => ({ groups: prefs().groups, pins: prefs().pins });
let ops: ShelfOp[] = [], sending = 0; // not yet taken by serve; the first `sending` of them on their way
function sendOps() {
  if (sending || !ops.length) return;
  const n = (sending = ops.length);
  void put({ ops: ops.slice(0, n) }).then((ok) => {
    sending = 0;
    if (ok) (ops = ops.slice(n)), sendOps();
  });
}
export function shelfOp(o: ShelfOp) {
  setPrefs(applyShelf(shelfNow(), o));
  ops.push(o);
  sendOps();
}

// The drafts' changes in the file, prev → next; prev undefined: the first state.
type Drafted = (prev: Record<string, string> | undefined, next: Record<string, string>) => void;
const drafted = new Set<Drafted>();
export const onDrafts = (fn: Drafted) => (drafted.add(fn), () => void drafted.delete(fn));
// The file's drafts: null until serve's first state.
export const fileDrafts = () => (file ? file.drafts ?? {} : null);
// m with each draft another client changed (prev → next), except one that differs here from prev: changed here and
// not in the file yet, it stays. m itself when nothing changes.
export function rebase(m: Map<string, string>, prev: Record<string, string>, next: Record<string, string>) {
  const ks = [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter((k) => (m.get(k) ?? "") === (prev[k] ?? "") && (prev[k] ?? "") !== (next[k] ?? ""));
  if (!ks.length) return m;
  const n = new Map(m);
  for (const k of ks) next[k] ? n.set(k, next[k]) : n.delete(k);
  return n;
}
// The composer's drafts as last shared; each that differs from the file's is sent shortly, and again after each state
// until the file has it.
let mine: Map<string, string> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
export function shareDrafts(m: Map<string, string>) {
  mine = m;
  timer ??= setTimeout(flushDrafts, 500);
}
export function flushDrafts() {
  clearTimeout(timer);
  timer = undefined;
  const was = fileDrafts();
  if (!was || !mine) return;
  const now = Object.fromEntries(mine);
  const patch = Object.fromEntries([...Object.keys(was), ...Object.keys(now)].filter((k) => was[k] !== now[k]).map((k) => [k, now[k] ?? ""]));
  if (Object.keys(patch).length) void put({ drafts: patch });
}

// first: once serve's first state is in (the store connects then).
export function syncShared(client: Pick<Client, "on"> & { setState(s: StateSet, ifAbsent?: boolean): Promise<unknown> }, first: () => void) {
  put = (s, ifAbsent) => client.setState(s, ifAbsent).then(() => true, (e) => (notify(msg(e), "error"), false));
  return client.on((u) => {
    if (u.type !== "state") return;
    const { type: _, ...next } = u, prev = file;
    file = next;
    if (!next.shelf && (prefs().groups.length || prefs().pins.length)) void put({ shelf: shelfNow() }, true);
    if (!prev) {
      // Merged with what this browser kept before; the old keys go once serve has it.
      const seen = local(SEEN_KEY), last = local(LAST_KEY) as LastOpen | undefined;
      if (seen) next.seen = Object.fromEntries(Object.entries({ ...seen, ...next.seen }).map(([k, n]) => [k, Math.max(Number(n), seen[k] ?? 0)]));
      if (seen) void put({ seen }).then((ok) => ok && unset(SEEN_KEY));
      if (last) void put({ last }, true).then((ok) => ok && unset(LAST_KEY));
      if (last && next.last === undefined) next.last = last;
      mine = undefined; // useDrafts shares its drafts with the file's taken in
      first();
    } else {
      if (next.seen) seenElsewhere(next.seen);
      const ahead = Object.fromEntries([...state.seen].filter(([k, n]) => n > (next.seen?.[k] ?? 0)));
      if (Object.keys(ahead).length) void put({ seen: ahead });
      if (mine) (mine = rebase(mine, prev.drafts ?? {}, next.drafts ?? {})), (timer ??= setTimeout(flushDrafts, 500));
      sendOps();
    }
    const shelf = next.shelf && ops.reduce(applyShelf, next.shelf);
    if (shelf && JSON.stringify(shelf) !== JSON.stringify(shelfNow())) setPrefs(shelf);
    if (!prev || JSON.stringify(next.drafts) !== JSON.stringify(prev.drafts)) drafted.forEach((fn) => fn(prev && (prev.drafts ?? {}), next.drafts ?? {}));
  });
}
