// Shared client state ops (state.ts applies them) and one writer's journal of them. No node or DOM here: the app
// keeps its journal too.
import { place, placeOf, rekey, type Place, type Shelf, type UserGroup } from "./sidebar.ts";
import type { Snapshot } from "./state.ts";

export type Op =
  | { t: "seen"; key: string; seq: number } // max
  | { t: "draft"; key: string; text: string; base: number } // base: the rev the text was typed over; "" deletes
  | { t: "place"; key: string; where: Place; at?: number } // at: its index there (Undo); absent: the end
  | { t: "rekey"; from: string; to: string } // a workspace moved to another host
  | { t: "group.create"; id: string; name: string; color: number; collapsed?: boolean; at?: number }
  | { t: "group.edit"; id: string; name?: string; color?: number; collapsed?: boolean }
  | { t: "group.delete"; id: string }
  | { t: "lost.dismiss"; id: number }
  | { t: "import"; seen?: Record<string, number>; drafts?: Record<string, string>; shelf?: Shelf };
// ops[i] has seq from + i.
export interface Batch { client: string; from: number; ops: Op[] }
// The pending ops have seqs next - ops.length … next - 1. One journal is one writer: never shared, never restarted.
export interface Journal { id: string; next: number; ops: Op[] }

export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

// Ordered pending ops, one batch in flight; ack(hi) drops what the store has (seq <= hi). An op once sent is never
// changed (the store may have it under that seq), so only a draft typed after the last send merges into the one before.
export function journal(j: Journal = { id: newId(), next: 1, ops: [] }) {
  let flying = false, sent = j.next - 1; // a restored journal's ops may have been sent
  return {
    j,
    push(op: Op) {
      const last = j.ops.at(-1);
      if (op.t === "draft" && last?.t === "draft" && last.key === op.key && j.next - 1 > sent) last.text = op.text;
      else j.ops.push(op), j.next++;
    },
    take(): Batch | undefined {
      if (flying || !j.ops.length) return;
      flying = true, sent = j.next - 1;
      return { client: j.id, from: j.next - j.ops.length, ops: j.ops.slice() };
    },
    ack(hi: number) {
      flying = false;
      j.ops.splice(0, Math.max(0, hi - (j.next - j.ops.length) + 1));
    },
    fail() { flying = false; },
    pending: (key: string) => j.ops.some((op) => op.t === "draft" && op.key === key),
  };
}

// serve's boundary: an op the store can apply as is. Keys are "host/id" (or "new:host/id"); texts at most 1 MB.
const str = (v: unknown, max = 512): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const int = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const text = (v: unknown) => typeof v === "string" && v.length <= 1 << 20;
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const bool = (v: unknown) => typeof v === "boolean";
const name = (v: unknown) => typeof v === "string" && v.length <= 200;
const rec = (v: unknown, ok: (v: unknown) => boolean) =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([k, x]) => str(k) && ok(x));
const keys = (v: unknown) => Array.isArray(v) && v.every((k) => str(k));
export const validGroup = (g: any): g is UserGroup => !!g && str(g.id, 64) && name(g.name) && int(g.color) && keys(g.members) && opt(g.collapsed, bool);
export function validOp(o: any): o is Op {
  switch (o?.t) {
    case "seen": return str(o.key) && int(o.seq);
    case "draft": return str(o.key) && text(o.text) && int(o.base);
    case "place": return str(o.key) && (o.where === null || str(o.where, 64)) && opt(o.at, int);
    case "rekey": return str(o.from) && str(o.to);
    case "group.create": return validGroup({ ...o, members: [] }) && opt(o.at, int);
    case "group.edit": return str(o.id, 64) && opt(o.name, name) && opt(o.color, int) && opt(o.collapsed, bool);
    case "group.delete": return str(o.id, 64);
    case "lost.dismiss": return int(o.id);
    case "import": return opt(o.seen, (v) => rec(v, int)) && opt(o.drafts, (v) => rec(v, text))
      && opt(o.shelf, (s: any) => !!s && Array.isArray(s.groups) && s.groups.every(validGroup) && keys(s.pins));
  }
  return false;
}
export const validBatch = (b: any): b is Batch =>
  !!b && /^[0-9a-f]{32}$/.test(b.client) && Number.isSafeInteger(b.from) && b.from > 0 && Array.isArray(b.ops) && b.ops.length <= 10_000 && b.ops.every(validOp);

// The shelf as the store leaves it after op (state.ts's rules), for what a client shows before the store has it. An
// import's groups keep their ids here; the store gives them new ones.
export function applyShelf(s: Shelf, op: Op): Shelf {
  switch (op.t) {
    case "place": {
      const to = op.where && op.where !== "pin" && !s.groups.some((g) => g.id === op.where) ? null : op.where;
      return placeOf(s, op.key) === to ? s : place(s, op.key, to, op.at);
    }
    case "rekey":
      if (op.from === op.to || placeOf(s, op.from) === null) return s;
      return placeOf(s, op.to) !== null ? place(s, op.from, null) : rekey(s, op.from, op.to);
    case "group.create":
      if (s.groups.some((g) => g.id === op.id)) return s;
      return { ...s, groups: s.groups.toSpliced(op.at ?? s.groups.length, 0, { id: op.id, name: op.name, color: op.color, members: [], ...(op.collapsed && { collapsed: true }) }) };
    case "group.edit": {
      const { t: _, id, ...p } = op;
      return { ...s, groups: s.groups.map((g) => (g.id === id ? { ...g, ...p } : g)) };
    }
    case "group.delete": return { ...s, groups: s.groups.filter((g) => g.id !== op.id) };
    case "import": {
      if (!op.shelf) return s;
      let r: Shelf = { ...s, groups: [...s.groups, ...op.shelf.groups.filter((g) => !s.groups.some((x) => x.id === g.id)).map((g) => ({ ...g, members: [] }))] };
      for (const k of op.shelf.pins) if (placeOf(r, k) === null) r = place(r, k, "pin");
      for (const g of op.shelf.groups) for (const k of g.members) if (placeOf(r, k) === null) r = place(r, k, g.id);
      return r;
    }
  }
  return s;
}

// serve → app: state: 1 first on every connection (the advert), then the snapshot once, then deltas against what was
// sent on that socket. drafts: null for one gone.
export interface Delta { seen?: Record<string, number>; drafts?: Record<string, { text: string; rev: number } | null>; lost?: Snapshot["lost"]; shelf?: Shelf }
export interface StateMsg { type: "state"; state: 1; dbId: string; mock?: boolean; snapshot?: Snapshot; delta?: Delta }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function delta(a: Snapshot, b: Snapshot): Delta | undefined {
  const d: Delta = {}, seen = Object.entries(b.seen).filter(([k, n]) => a.seen[k] !== n), drafts: Delta["drafts"] = {};
  for (const [k, x] of Object.entries(b.drafts)) if (a.drafts[k]?.rev !== x.rev) drafts[k] = x;
  for (const k of Object.keys(a.drafts)) if (!(k in b.drafts)) drafts[k] = null;
  if (seen.length) d.seen = Object.fromEntries(seen);
  if (Object.keys(drafts).length) d.drafts = drafts;
  if (!same(a.lost, b.lost)) d.lost = b.lost;
  if (!same(a.shelf, b.shelf)) d.shelf = b.shelf;
  return Object.keys(d).length ? d : undefined;
}
export function applyDelta(s: Snapshot, d: Delta): Snapshot {
  const drafts = { ...s.drafts };
  for (const [k, x] of Object.entries(d.drafts ?? {})) x ? (drafts[k] = x) : delete drafts[k];
  return { ...s, seen: { ...s.seen, ...d.seen }, drafts, lost: d.lost ?? s.lost, shelf: d.shelf ?? s.shelf };
}
