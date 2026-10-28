// The app's seen marks, drafts and shelf (groups and pins) in serve's state.db (client/state.ts), shared with the
// TUIs. Shown: serve's snapshot with this page's ops not yet answered over it. They wait in memory, in order, one
// request in flight while connected; each is idempotent at the store, so one whose reply was lost is sent again. A
// reload drops them (serve is local: the last keystrokes at most).
import { applyDelta, applyShelf, fits, MAX_TEXT, newId, type Op, type StateMsg } from "../client/journal.ts";
import type { Snapshot } from "../client/state.ts";
import type { Shelf } from "../client/sidebar.ts";
import { changed, notify, state, type SeenStore } from "../client/store.ts";
import type { ClientUpdate } from "../client/types.ts";
import { t } from "../i18n/index.ts";

export interface Serve {
  on(fn: (u: ClientUpdate) => void): unknown;
  connected(): boolean;
  stateApply(by: string, ops: Op[]): Promise<{ revs?: Record<string, number>; busy?: true }>;
}
const DRAFTS = "duckdock.draft", by = newId(); // by: this page, as the writer of its drafts (state.ts's conflict rule)

let db: string | undefined; // the state.db's id; per page, as serve with another db reloads it
let snap: Snapshot | undefined, queue: Op[] = [], flying: Op[] = [];
// Drafts shown from this page's edits until the store has them: the text and the rev it is typed over (the rev of the
// text shown before, then of this page's last write of it), never a snapshot's rev whose text was not shown.
const mine = new Map<string, { text: string; rev: number }>();
let shown = { drafts: new Map<string, string>(), shelf: { groups: [], pins: [] } as Shelf, lost: [] as Snapshot["lost"] };
const known = new Map<string, number>(); // seen seqs the store has or was sent

export const on = () => !!snap; // the store's, from its first snapshot on
export const drafts = () => shown.drafts;
export const shelf = (): Shelf => shown.shelf;
export const lostOf = (k: string | undefined) => shown.lost.filter((x) => x.key === k);

// A draft merges into its key's last queued one (not into one in flight). Before the first snapshot ops wait for it.
function push(...ops: Op[]) {
  if (!ops.length) return;
  for (const op of ops) {
    const same = op.t === "draft" && queue.findLast((o): o is typeof op => o.t === "draft" && o.key === op.key);
    same ? (same.text = op.text) : queue.push(op);
  }
  show();
  void flush();
}
function show() {
  const at = snap ?? { drafts: {}, shelf: { groups: [], pins: [] }, lost: [] };
  const d = new Map(Object.entries(at.drafts).map(([k, x]) => [k, x.text]));
  for (const [k, m] of mine) m.text ? d.set(k, m.text) : d.delete(k);
  const ops = [...flying, ...queue];
  shown = { drafts: d, shelf: ops.reduce(applyShelf, at.shelf), lost: at.lost.filter((x) => !ops.some((op) => op.t === "lost.dismiss" && op.id === x.id)) };
  changed();
}
let client: Serve;
async function flush() {
  if (!snap || flying.length || !queue.length || !client.connected()) return; // the next connection's snapshot sends it
  flying = queue.splice(0, fits(queue));
  const ops = flying.map((op) => (op.t === "draft" ? { ...op, base: mine.get(op.key)!.rev } : op));
  const back = () => void (queue.unshift(...flying), (flying = []));
  let r: Awaited<ReturnType<Serve["stateApply"]>>;
  try { r = await client.stateApply(by, ops); } catch (e: any) {
    back();
    if (!e?.offline) return void notify(String(e?.message ?? e), "error"); // tried again on the next connection
    return void flush(); // dropped and back already: its snapshot found this request in flight
  }
  if (!r.revs) return void (back(), setTimeout(flush, 250)); // BUSY
  for (const op of ops) {
    if (op.t !== "draft") continue;
    const m = mine.get(op.key)!, rev = r.revs[op.key]!;
    m.rev = rev;
    if (m.text !== op.text || queue.some((o) => o.t === "draft" && o.key === op.key)) continue;
    mine.delete(op.key);
    if (rev > (snap.drafts[op.key]?.rev ?? 0)) snap = applyDelta(snap, { drafts: { [op.key]: op.text ? { text: op.text, rev } : null } });
  }
  flying = [];
  show();
  void flush();
}

// A text over serve's limit is shown, not sent, and told.
export function setDrafts(fn: (m: Map<string, string>) => Map<string, string>) {
  const was = shown.drafts, now = fn(was), ops: Op[] = [];
  for (const k of new Set([...was.keys(), ...now.keys()])) {
    const text = now.get(k) ?? "";
    if ((was.get(k) ?? "") === text) continue;
    mine.set(k, { text, rev: mine.get(k)?.rev ?? snap?.drafts[k]?.rev ?? 0 });
    if (text.length > MAX_TEXT) notify(t("shared.tooLong"), "error");
    else ops.push({ t: "draft", key: k, text, base: 0 }); // base: mine's rev when sent
  }
  ops.length ? push(...ops) : show();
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
  save: (all) => push(...Object.entries(all).filter(([k, n]) => n > (known.get(k) ?? 0)).map(([k, n]): Op => (known.set(k, n), { t: "seen", key: k, seq: n }))),
};

// Resolves with the seen store for connect() once serve's first snapshot is in.
export function startShared(c: Serve, reload = () => location.reload()): Promise<SeenStore> {
  client = c;
  const ready = Promise.withResolvers<SeenStore>();
  c.on((u) => {
    if (u.type !== "state") return;
    if (db === undefined) db = u.dbId;
    else if (db !== u.dbId) return reload();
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
  });
  return ready.promise;
}
