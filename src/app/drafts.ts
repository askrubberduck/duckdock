// The composer's drafts by key: a chat's key, or "new:" + the workspace for its new-chat composer.
import { useEffect, useRef, useState } from "react";
import * as shared from "./shared.ts";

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

// The drafts, kept in localStorage as they change (open: the shown one's key), so they outlive a quit. Last writer wins
// between windows. Builds before 0.2.21 kept them in sessionStorage: read once, for a reload during the upgrade. With
// serve's state.db, its drafts (shared.ts); until serve says which, only what is typed is written (else the store's
// copy would turn into drafts to import).
export function useDrafts(open: string | undefined) {
  const [mine, setMine] = useState(() => { try { return loadDrafts(localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY)); } catch { return new Map<string, string>(); } });
  const [, typedNow] = useState(0); // a store edit renders at once: a controlled textarea would put back the old text
  const typed = useRef(false), m = shared.on() ? shared.drafts() : mine;
  useEffect(() => {
    if (shared.on()) shared.keepCopy(m, open);
    else if (typed.current || shared.legacy()) try { localStorage.setItem(KEY, saveDrafts(m, open)); } catch {}
  }, [m, open]);
  const set = (f: (m: Map<string, string>) => Map<string, string>) => (shared.on() ? (shared.setDrafts(f), typedNow((n) => n + 1)) : ((typed.current = true), setMine(f)));
  return [m, set] as const;
}
