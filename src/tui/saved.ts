// The TUI's composer drafts (main.tsx), outliving it in drafts.json (client/prefs.ts draftsFile): saved shortly after a
// change and by flush (on any exit). Only the drafts typed here are written (dirty); the file's are taken in without
// being written back, at the start and when another client (the app, through serve; another TUI) changes it.
import type { Key } from "../client/store.ts";

export function draftMap(store: { load(): Record<string, unknown> | undefined; patch(p: Record<string, string>): void }, log: (e: string) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dirty = new Set<Key>();
  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    try { store.patch(Object.fromEntries([...dirty].map((k) => [k, drafts.get(k) ?? ""]))); } catch (e: any) { log(e?.message ?? String(e)); }
    dirty.clear();
  }
  const later = (k: Key) => void (dirty.add(k), (timer ??= setTimeout(flush, 500)));
  class Drafts extends Map<Key, string> {
    override set(k: Key, v: string) { later(k); return super.set(k, v); }
    override delete(k: Key) { later(k); return super.delete(k); }
    // The file's drafts; one typed here and not saved yet stays, and so does skip's (the open composer's).
    take(f: Record<string, unknown> | undefined, skip?: Key) {
      if (!f) return; // unreadable: keep what is here
      for (const k of new Set([...this.keys(), ...Object.keys(f)])) {
        const v = f[k];
        if (dirty.has(k) || k === skip) continue;
        if (typeof v === "string" && v) super.set(k, v);
        else super.delete(k);
      }
    }
  }
  const drafts = new Drafts(); // empty: Map's constructor would call set, marking every loaded draft dirty
  drafts.take(store.load());
  return { drafts, flush };
}
