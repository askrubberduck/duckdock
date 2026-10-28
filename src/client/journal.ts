// Shared client state ops (state.ts applies them) and one writer's journal of them. No node or DOM here: the app
// keeps its journal too.
import type { Place, Shelf } from "./sidebar.ts";

export type Op =
  | { t: "seen"; key: string; seq: number } // max
  | { t: "draft"; key: string; text: string; base: number } // base: the rev the text was typed over; "" deletes
  | { t: "place"; key: string; where: Place }
  | { t: "rekey"; from: string; to: string } // a workspace moved to another host
  | { t: "group.create"; id: string; name: string; color: number }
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
