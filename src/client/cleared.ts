// A chat's transcript from the agent's last clear (claude's /clear) on: what came before stays behind one line until
// shown (TUI and web app). Remembered by that clear event, so a newer clear, or another chat's, folds again.
import { useMemo, useState } from "react";
import type { SessionEvent } from "../protocol.ts";

// hidden: how many loaded events are folded away (0: none); all: show everything regardless.
export function useCleared(events: SessionEvent[], all = false) {
  const [shown, setShown] = useState<SessionEvent>();
  const at = events.findLastIndex((e) => e.type === "cleared");
  const hidden = at > 0 && !all && events[at] !== shown ? at : 0;
  // length: the store may append in place
  const rest = useMemo(() => (hidden ? events.slice(hidden) : events), [events, events.length, hidden]);
  return { hidden, events: rest, show: () => setShown(events[at]) };
}
