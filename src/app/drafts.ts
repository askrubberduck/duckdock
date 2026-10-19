// The composer's drafts by key: a chat's key, or "new:" + the workspace for its new-chat composer.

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
