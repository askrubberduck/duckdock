// The composer's drafts by key: a chat's key, or "new:" + the workspace for its new-chat composer.
import { useEffect, useState } from "react";
import { fileDrafts, onDrafts, rebase, shareDrafts } from "./shared.ts";

// An empty draft is no draft; the same map back when nothing changed, so React skips the render.
export function putDraft(m: Map<string, string>, k: string, s: string): Map<string, string> {
  if (s === (m.get(k) ?? "")) return m;
  const n = new Map(m);
  s ? n.set(k, s) : n.delete(k);
  return n;
}

// Stored as { k: the open draft's key, text: its text, all: every draft }; desktop/src-tauri main.rs's error page
// reads text. Builds before 0.2.11 stored only k and text.
export function saveDrafts(m: Map<string, string>, open: string | undefined): string {
  return JSON.stringify({ k: open, text: (open && m.get(open)) || "", all: Object.fromEntries(m) });
}

export function loadDrafts(raw: string | null): Map<string, string> {
  try {
    const d = JSON.parse(raw ?? "null");
    const m = new Map(Object.entries(d?.all ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]));
    if (typeof d?.k === "string" && typeof d.text === "string" && d.text) m.set(d.k, d.text);
    return m;
  } catch { return new Map(); }
}

const KEY = "duckdock.draft"; // desktop/src-tauri main.rs's error page reads it too
const MERGED = "duckdock.draft.merged"; // set once this browser's drafts from before 0.2.51 are all in the file

// The file's drafts with this browser's from before they were shared: one the file lacks is added; of two that differ,
// one holding the other wins, else both are kept, the file's first.
export function mergeOld(file: Record<string, string>, old: Map<string, string>) {
  const n = new Map(Object.entries(file));
  for (const [k, v] of old) {
    const f = n.get(k);
    n.set(k, !f || v.includes(f) ? v : f.includes(v) ? f : `${f}\n\n${v}`);
  }
  return n;
}

// The drafts by key (open: the shown one's), in serve's drafts.json shared with the TUI (shared.ts): last writer wins
// per draft, and one changed here stays until the file has it. The copy in localStorage is for the desktop's error page
// (serve gone), and merged into the file until it has them all (MERGED). Builds before 0.2.21 kept it in
// sessionStorage: read once, for a reload during the upgrade.
export function useDrafts(open: string | undefined) {
  const [drafts, setDrafts] = useState(() => { try { return loadDrafts(localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY)); } catch { return new Map<string, string>(); } });
  useEffect(() => {
    const take = (prev: Record<string, string> | undefined, next: Record<string, string>) => setDrafts((m) => {
      let merged = false;
      try { merged = !!localStorage.getItem(MERGED); } catch {}
      const n = prev ? rebase(m, prev, next) : merged ? new Map(Object.entries(next)) : mergeOld(next, m);
      if (!merged && [...n].every(([k, v]) => next[k] === v)) try { localStorage.setItem(MERGED, "1"); } catch {}
      return n;
    });
    const f = fileDrafts();
    if (f !== null) take(undefined, f);
    return onDrafts(take);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(KEY, saveDrafts(drafts, open)); } catch {}
    shareDrafts(drafts);
  }, [drafts, open]);
  return [drafts, setDrafts] as const;
}
