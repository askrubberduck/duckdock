// The composer's drafts by key: a chat's key, or "new:" + the workspace for its new-chat composer.
import { useEffect, useState } from "react";
import { fileDrafts, onDrafts, seedDrafts, shareDrafts } from "./shared.ts";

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

// The drafts by key (open: the shown one's), in serve's drafts.json shared with the TUI (shared.ts): the file's win over
// this browser's copy, which seeds an absent file; last writer wins per draft. The copy stays in localStorage for the
// desktop's error page (serve gone). Builds before 0.2.21 kept it in sessionStorage: read once, for a reload during the
// upgrade.
export function useDrafts(open: string | undefined) {
  const [drafts, setDrafts] = useState(() => { try { return loadDrafts(localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY)); } catch { return new Map<string, string>(); } });
  useEffect(() => {
    const take = (prev: Record<string, string> | undefined, next: Record<string, string> | undefined) => setDrafts((m) => {
      if (!next) return (seedDrafts(m), m);
      let n = prev ? m : new Map<string, string>();
      for (const k of new Set([...Object.keys(prev ?? {}), ...Object.keys(next)])) if (prev?.[k] !== next[k]) n = putDraft(n, k, next[k] ?? "");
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
