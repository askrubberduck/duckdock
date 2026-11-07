// The chat open when the client quit, opened again on the next start (TUI and web app, each its own store).
import { useEffect, useRef, useState } from "react";
import { isUnread, key, state, type Key, type Mark } from "./store.ts";

// The workspace, and its chat if one was open.
export type LastOpen = { host: string; ws: string; chat?: string };
export interface LastStore {
  load(): LastOpen | null | undefined;
  save(l: LastOpen | null): void;
}

// What to reopen: the workspace and chat if its host is up and they are still there (not archived), else null.
export function reopenLast(l: LastOpen | null | undefined): { ws: string; chat?: Key } | null {
  const h = l && state.hosts.find((x) => x.name === l.host && x.connected);
  if (!l || !h || !h.workspaces.some((w) => w.id === l.ws && !w.archivedAt)) return null;
  if (l.chat && !h.sessions.some((s) => s.id === l.chat && s.workspace.id === l.ws)) return null;
  return { ws: l.ws, ...(l.chat && { chat: key(l.host, l.chat) }) };
}

// Decided once, when the remembered host has settled (connected, failed, or not among the hosts; with nothing
// remembered, once the host list is in): the stored one reopened, else the usual start. Until then nothing is saved;
// a host that never settles (stuck connecting) means nothing saved that run. Then now (what is open) is saved on every
// change. Call every render. Returns whether it has decided: from the render after, what is open is the user's or
// the restore's, not the store's automatic first selection.
export function useLastOpen(
  store: LastStore,
  now: LastOpen | null,
  open: (host: string, ws: string, chat?: Key) => void,
) {
  const [l] = useState(() => store.load());
  const [settled, setSettled] = useState(false);
  const saved = useRef<string>(undefined); // undefined: not decided yet
  useEffect(() => {
    if (saved.current === undefined) {
      const h = l && state.hosts.find((x) => x.name === l.host);
      if (!state.hosts.length || (h && !h.connected && !h.error)) return;
      const r = reopenLast(l);
      saved.current = JSON.stringify(l ?? null);
      setSettled(true);
      if (r) return open(l!.host, r.ws, r.chat);
    }
    const s = JSON.stringify(now);
    if (s !== saved.current) (store.save(now), (saved.current = s));
  });
  return settled;
}

// The chat to open on coming back to a workspace: one waiting for input, else one with an unread reply (a working
// one too: so opening a bold row reads it), else the one open there last, else the first.
export function reopen(
  keys: string[],
  last: string | undefined,
  mark: (k: string) => Mark | undefined,
  unread = isUnread,
): string | undefined {
  return keys.find((k) => mark(k) === "input") ?? keys.find(unread) ?? (last && keys.includes(last) ? last : keys[0]);
}
