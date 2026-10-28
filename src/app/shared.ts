// The app's seen marks, drafts and shelf (groups and pins) in serve's state.db (client/state.ts), shared with the
// TUIs. Shown: serve's snapshot with the ops acked before their state came (serve's snapshot BUSY) and this browser's
// pending journal (client/journal.ts) applied over it. The journal is kept in localStorage under the db's id
// before a batch goes out, one batch at a time while connected, sent again after a reconnect or reload until a reply
// says the store has it.
import { applyDelta, applyShelf, journal, type Op, type StateMsg } from "../client/journal.ts";
import type { Snapshot } from "../client/state.ts";
import type { Shelf } from "../client/sidebar.ts";
import { changed, dismiss, notify, state, type SeenStore } from "../client/store.ts";
import type { ClientUpdate } from "../client/types.ts";
import { t } from "../i18n/index.ts";

export interface Serve {
  on(fn: (u: ClientUpdate) => void): unknown;
  connected(): boolean;
  stateOps(batch: { client: string; from: number; ops: Op[] }): Promise<{ hi?: number; busy?: true; late?: true }>;
}
const DRAFTS = "duckdock.draft", JOURNAL = "duckdock.journal.";
const parse = (k: string) => { try { return JSON.parse(localStorage.getItem(k) ?? "null"); } catch { return null; } };

// One window owns the journal: another on this origin would overwrite it (serve refuses a second window only within
// one serve process). Without the lock a window is read-only, waiting for it.
const locks = (globalThis.navigator as { locks?: { request(n: string, f: () => Promise<void>): void } } | undefined)?.locks;
const owned = Promise.withResolvers<void>();
let own = !locks, elsewhere = 0; // elsewhere: the read-only notice
if (!locks) owned.resolve();
locks?.request("duckdock.journal", () => {
  (own = true), owned.resolve();
  if (elsewhere) (dismiss(elsewhere), (elsewhere = 0), adopt(), snap && (show(), void flush()));
  return new Promise(() => {});
});

let db: string | undefined; // the state.db's id; per page, as serve with another db reloads it
let mock = false, snap: Snapshot | undefined, jr = journal(), held: Op[] = []; // held: acked late, shown until a state comes
let shown = { drafts: new Map<string, string>(), shelf: { groups: [], pins: [] } as Shelf, lost: [] as Snapshot["lost"] };
const known = new Map<string, number>(); // seen seqs the store has or was sent

export const on = () => !!snap; // the store's, from its first snapshot on
export const ownsJournal = () => own;
export const drafts = () => shown.drafts;
export const shelf = (): Shelf => shown.shelf;
export const lostOf = (k: string | undefined) => shown.lost.filter((x) => x.key === k);

function adopt() {
  const j = parse(JOURNAL + db);
  if (j && typeof j.id === "string" && Number.isSafeInteger(j.next) && Array.isArray(j.ops)) jr = journal(j);
}
// A failed write (storage full) is told; the journal is still in memory and sent.
function save() {
  try { mock && !jr.j.ops.length ? localStorage.removeItem(JOURNAL + db) : localStorage.setItem(JOURNAL + db, JSON.stringify(jr.j)); }
  catch { notify(t("shared.unsaved"), "error"); }
}
function push(...ops: Op[]) {
  if (!ops.length || !snap) return;
  if (!own) return void notify(t("shared.elsewhere"), "error");
  ops.forEach(jr.push);
  save();
  show();
  void flush();
}
function show() {
  const d = new Map(Object.entries(snap!.drafts).map(([k, x]) => [k, x.text]));
  let sh = snap!.shelf;
  for (const op of [...held, ...jr.j.ops]) {
    if (op.t === "draft") op.text ? d.set(op.key, op.text) : d.delete(op.key);
    sh = applyShelf(sh, op);
  }
  const gone = new Set([...held, ...jr.j.ops].flatMap((op) => (op.t === "lost.dismiss" ? [op.id] : [])));
  shown = { drafts: d, shelf: sh, lost: snap!.lost.filter((x) => !gone.has(x.id)) };
  changed();
}
let client: Serve;
async function flush() {
  if (!client.connected()) return; // the next connection's snapshot sends it
  const b = jr.take();
  if (!b) return;
  let r: Awaited<ReturnType<Serve["stateOps"]>>;
  try { r = await client.stateOps(b); } catch (e: any) {
    jr.fail();
    if (!e?.offline) return void notify(String(e?.message ?? e), "error"); // tried again on the next connection
    return void (client.connected() && flush()); // dropped and back already: its snapshot found this batch in flight
  }
  if (r.hi === undefined) return void (jr.fail(), setTimeout(flush, 250)); // BUSY
  const acked = jr.ack(r.hi);
  if (r.late) held.push(...acked);
  save();
  show();
  if (acked.length) void flush(); // none: a gap the store refused, not sent again
}

export function setDrafts(fn: (m: Map<string, string>) => Map<string, string>) {
  const was = shown.drafts, now = fn(was);
  push(...[...new Set([...was.keys(), ...now.keys()])].filter((k) => (was.get(k) ?? "") !== (now.get(k) ?? ""))
    .map((k): Op => ({ t: "draft", key: k, text: now.get(k) ?? "", base: snap?.drafts[k]?.rev ?? 0 })));
}
export const shelfOp = (...ops: Op[]) => push(...ops);
export const dismissLost = (id: number) => push({ t: "lost.dismiss", id });
// For main.rs's error page: the open draft's text.
export function keepCopy(m: Map<string, string>, open: string | undefined) {
  try { localStorage.setItem(DRAFTS, JSON.stringify({ k: open, text: (open && m.get(open)) || "" })); } catch {}
}

function mergeSeen(seen: Record<string, number> = {}) {
  for (const [k, n] of Object.entries(seen)) {
    if (n > (known.get(k) ?? 0)) known.set(k, n);
    if (n > (state.seen.get(k) ?? 0)) state.seen.set(k, n);
  }
}
const seen: SeenStore = {
  load: () => (Object.keys(snap!.seen).length ? { ...snap!.seen } : undefined),
  save: (all) => void (own && push(...Object.entries(all).filter(([k, n]) => n > (known.get(k) ?? 0)).map(([k, n]): Op => (known.set(k, n), { t: "seen", key: k, seq: n })))),
};

// Resolves with the seen store for connect() once serve's first snapshot is in.
export function startShared(c: Serve, reload = () => location.reload()): Promise<SeenStore> {
  client = c;
  const ready = Promise.withResolvers<SeenStore>();
  async function take(u: StateMsg) {
    if (db === undefined) {
      (db = u.dbId), (mock = !!u.mock);
      await Promise.race([owned.promise, new Promise((r) => setTimeout(r, 1000))]);
      if (own) adopt();
      else elsewhere = notify(t("shared.elsewhere"), "error");
    } else if (db !== u.dbId) return reload();
    held = [];
    if (u.snapshot) {
      const first = !snap;
      snap = u.snapshot;
      mergeSeen(snap.seen);
      if (first) ready.resolve(seen);
      show();
      void flush();
    } else if (u.delta && snap) {
      snap = applyDelta(snap, u.delta);
      mergeSeen(u.delta.seen);
      show();
    }
  }
  let chain = Promise.resolve();
  c.on((u) => void (u.type === "state" && (chain = chain.then(() => take(u)))));
  return ready.promise;
}
