// The composer's drafts by key: a chat's key, or "new:" + the workspace for its new-chat composer.
import { useEffect, useState } from "react";
import * as shared from "./shared.ts";

// An empty draft is no draft; the same map back when nothing changed, so React skips the render.
export function putDraft(m: Map<string, string>, k: string, s: string): Map<string, string> {
  if (s === (m.get(k) ?? "")) return m;
  const n = new Map(m);
  s ? n.set(k, s) : n.delete(k);
  return n;
}

// The drafts are serve's state.db's (shared.ts), the open one's text also kept in localStorage for main.rs's error page.
export function useDrafts(open: string | undefined) {
  const [, typedNow] = useState(0); // a store edit renders at once: a controlled textarea would put back the old text
  const m = shared.drafts();
  useEffect(() => void (shared.on() && shared.keepCopy(m, open)), [m, open]);
  const set = (f: (m: Map<string, string>) => Map<string, string>) => (shared.setDrafts(f, m), typedNow((n) => n + 1));
  return [m, set] as const;
}
