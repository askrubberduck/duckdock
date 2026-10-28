// The app's seen marks, drafts and shelf (groups and pins) in serve's state.db (client/state.ts), shared with the
// TUIs, when serve has one: state: 1 is its first message on a connection. Shown: serve's snapshot with this
// browser's pending journal (client/journal.ts) applied over it. The journal is kept in localStorage under the db's id
// before a batch goes out, one batch at a time, sent again after a reconnect or reload until a reply says the store
// has it. Against an older serve: localStorage as before, imported on the next state.db like this browser's older
// stores, as one op; those keys go once it is acked, and only as imported. A mock db never imports nor removes them.
import { applyDelta, applyShelf, journal, newId, validGroup, validOp, type Op, type StateMsg } from "../client/journal.ts";
import type { Snapshot } from "../client/state.ts";
import type { Shelf } from "../client/sidebar.ts";
import { changed, notify, state, type SeenStore } from "../client/store.ts";
import type { ClientUpdate } from "../client/types.ts";
import { loadDrafts } from "./drafts.ts";
import { prefs, setPrefs, shareShelf } from "./settings.tsx";

type Import = Extract<Op, { t: "import" }>;
export interface Serve {
  on(fn: (u: ClientUpdate) => void): unknown;
  connected(): boolean;
  stateOps(batch: { client: string; from: number; ops: Op[] }): Promise<{ hi?: number; busy?: true }>;
}
const SEEN = "duckdock.seen", DRAFTS = "duckdock.draft", PREFS = "duckdock.prefs", JOURNAL = "duckdock.journal.";
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const del = (k: string) => { try { localStorage.removeItem(k); } catch {} };
const parse = (s: string | null) => { try { return JSON.parse(s ?? "null"); } catch { return null; } };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// One window owns the journal: a second one on this origin, refused by serve, would otherwise overwrite it.
const locks = (globalThis.navigator as { locks?: { request(n: string, f: () => Promise<void>): void } } | undefined)?.locks;
const owner = !locks ? Promise.resolve(true)
  : new Promise<boolean>((res) => (locks.request("duckdock.journal", () => (res(true), new Promise(() => {}))), setTimeout(res, 1000, false)));

let db: string | undefined; // the state.db's id, "" for an older serve; per page, as serve of another kind reloads it
let mock = false, own = true, snap: Snapshot | undefined, jr = journal();
let shown = { drafts: new Map<string, string>(), shelf: { groups: [], pins: [] } as Shelf, lost: [] as Snapshot["lost"] };
const known = new Map<string, number>(); // seen seqs the store has or was sent

export const on = () => !!snap; // the store's, from its first snapshot on
export const legacy = () => db === "";
export const drafts = () => shown.drafts;
export const shelf = (): Shelf => (snap ? shown.shelf : { groups: prefs().groups, pins: prefs().pins });
export const lostOf = (k: string | undefined) => shown.lost.filter((x) => x.key === k);

const save = () => own && (mock && !jr.j.ops.length ? del(JOURNAL + db) : set(JOURNAL + db, JSON.stringify(jr.j)));
function push(...ops: Op[]) {
  if (!ops.length) return;
  ops.forEach(jr.push);
  save();
  show();
  void flush();
}
function show() {
  const d = new Map(Object.entries(snap!.drafts).map(([k, x]) => [k, x.text]));
  let sh = snap!.shelf;
  for (const op of jr.j.ops) {
    if (op.t === "draft") op.text ? d.set(op.key, op.text) : d.delete(op.key);
    if (op.t === "import") for (const [k, x] of Object.entries(op.drafts ?? {})) d.get(k) || d.set(k, x);
    sh = applyShelf(sh, op);
  }
  const gone = new Set(jr.j.ops.flatMap((op) => (op.t === "lost.dismiss" ? [op.id] : [])));
  shown = { drafts: d, shelf: sh, lost: snap!.lost.filter((x) => !gone.has(x.id)) };
  changed();
}
let client: Serve;
async function flush() {
  const b = jr.take();
  if (!b) return;
  let r: { hi?: number; busy?: true };
  try { r = await client.stateOps(b); } catch (e: any) {
    jr.fail();
    if (!e?.offline) return void notify(String(e?.message ?? e), "error"); // tried again on the next connection
    return void (client.connected() && flush()); // dropped and back already: its snapshot found this batch in flight
  }
  if (r.hi === undefined) return void (jr.fail(), setTimeout(flush, 250)); // BUSY
  // The store forgot this journal (idle 90 days, state.ts): the rest under a new id, never applied under the old one.
  if (r.hi < b.from - 1) jr = journal({ id: newId(), next: jr.j.ops.length + 1, ops: jr.j.ops });
  else jr.ack(r.hi);
  save();
  for (const op of b.ops.slice(0, Math.max(0, r.hi - b.from + 1))) if (op.t === "import") cleanup(op);
  show();
  void flush();
}

export function setDrafts(fn: (m: Map<string, string>) => Map<string, string>) {
  const was = shown.drafts, now = fn(was);
  push(...[...new Set([...was.keys(), ...now.keys()])].filter((k) => (was.get(k) ?? "") !== (now.get(k) ?? ""))
    .map((k): Op => ({ t: "draft", key: k, text: now.get(k) ?? "", base: snap!.drafts[k]?.rev ?? 0 })));
}
// Groups and pins, by the store's ops; an older serve's: the prefs, by the same rules.
export function shelfOp(...ops: Op[]) {
  if (snap) return push(...ops);
  const s = ops.reduce(applyShelf, shelf());
  setPrefs({ groups: s.groups, pins: s.pins });
}
export const dismissLost = (id: number) => push({ t: "lost.dismiss", id });
// For main.rs's error page (the open draft's text) while the drafts are the store's; not over legacy drafts not
// imported yet. copy: never imported.
export function keepCopy(m: Map<string, string>, open: string | undefined) {
  const was = parse(get(DRAFTS));
  if (!was || was.copy) set(DRAFTS, JSON.stringify({ k: open, text: (open && m.get(open)) || "", copy: true }));
}

// This browser's older stores, valid entries only (serve refuses a batch with one bad op).
const okKey = (key: unknown) => validOp({ t: "place", key, where: null });
function legacyStores(): Import | undefined {
  const x: Import = { t: "import" }, d = parse(get(DRAFTS)), p = parse(get(PREFS)) ?? {};
  const seen = Object.entries<number>(parse(get(SEEN)) ?? {}).filter(([key, seq]) => validOp({ t: "seen", key, seq }));
  const drafts = d && !d.copy ? [...loadDrafts(get(DRAFTS))].filter(([key, text]) => validOp({ t: "draft", key, text, base: 0 })) : [];
  const groups = (Array.isArray(p.groups) ? p.groups : []).map((g: any) => ({ ...g, members: Array.isArray(g?.members) ? g.members.filter(okKey) : [] })).filter(validGroup);
  const pins = (Array.isArray(p.pins) ? p.pins : []).filter(okKey);
  if (seen.length) x.seen = Object.fromEntries(seen);
  if (drafts.length) x.drafts = Object.fromEntries(drafts);
  if (groups.length || pins.length) x.shelf = { groups, pins };
  return x.seen || x.drafts || x.shelf ? x : undefined;
}
// After its ack: each store as imported goes; one changed since (an older serve's page) is imported again next time.
function cleanup(x: Import) {
  const now = legacyStores();
  if (x.seen && same(now?.seen, x.seen)) del(SEEN);
  if (x.drafts && same(now?.drafts, x.drafts)) set(DRAFTS, JSON.stringify({ copy: true }));
  if (x.shelf && same(now?.shelf, x.shelf)) {
    const { groups: _, pins: __, ...p } = parse(get(PREFS)) ?? {};
    set(PREFS, JSON.stringify(p));
  }
}

function mergeSeen(seen: Record<string, number> = {}) {
  for (const [k, n] of Object.entries(seen)) {
    if (n > (known.get(k) ?? 0)) known.set(k, n);
    if (n > (state.seen.get(k) ?? 0)) state.seen.set(k, n);
  }
}
const legacySeen: SeenStore = { load: () => parse(get(SEEN)) ?? undefined, save: (seen) => set(SEEN, JSON.stringify(seen)) };
const sharedSeen: SeenStore = {
  load() {
    const all = { ...snap!.seen };
    if (!mock) for (const [k, n] of Object.entries(parse(get(SEEN)) ?? {})) if (typeof n === "number" && n > (all[k] ?? 0)) all[k] = n;
    return Object.keys(all).length ? all : undefined;
  },
  save: (all) => push(...Object.entries(all).filter(([k, n]) => n > (known.get(k) ?? 0)).map(([k, n]): Op => (known.set(k, n), { t: "seen", key: k, seq: n }))),
};

// Resolves with the seen store for connect() once serve's first message (and snapshot) says which kind it is.
export function startShared(c: Serve, reload = () => location.reload()): Promise<SeenStore> {
  client = c;
  const ready = Promise.withResolvers<SeenStore>();
  let fresh = true; // nothing yet on this connection
  async function take(u: StateMsg | { type: "hosts" }, up: boolean) {
    if (u.type === "hosts") {
      if (!up) return void (fresh = true);
      if (!fresh) return;
      fresh = false;
      if (db === undefined) (db = ""), shareShelf(false), ready.resolve(legacySeen);
      else if (db) reload();
      return;
    }
    fresh = false;
    if (db === undefined) {
      (db = u.dbId), (mock = !!u.mock);
      own = await owner;
      const j = own && parse(get(JOURNAL + db));
      if (j && typeof j.id === "string" && Number.isSafeInteger(j.next) && Array.isArray(j.ops)) jr = journal(j);
    } else if (db !== u.dbId) return reload();
    if (u.snapshot) {
      const first = !snap;
      snap = u.snapshot;
      mergeSeen(snap.seen);
      if (first) {
        shareShelf(true);
        const x = !mock && own && legacyStores();
        if (x && !jr.j.ops.some((op) => same(op, x))) jr.push(x), save();
        ready.resolve(sharedSeen);
      }
      show();
      void flush();
    } else if (u.delta && snap) {
      snap = applyDelta(snap, u.delta);
      mergeSeen(u.delta.seen);
      show();
    }
  }
  let chain = Promise.resolve();
  c.on((u) => {
    const up = c.connected();
    if (u.type === "hosts" || u.type === "state") chain = chain.then(() => take(u, up));
  });
  return ready.promise;
}
