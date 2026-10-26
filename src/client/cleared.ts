// A chat's transcript less what session.rewind rewound away, from the agent's last clear (claude's /clear) on: what
// came before stays behind one line until shown (TUI and web app). Remembered by that clear event, so a newer clear,
// or another chat's, folds again.
import { useMemo, useState } from "react";
import { liveEvents } from "../hostd/handoff.ts";
import type { SessionEvent } from "../protocol.ts";

// hidden: how many loaded events are folded away (0: none); rewound: how many were rewound away; all: show everything regardless.
export function useCleared(events: SessionEvent[], all = false) {
  const [shown, setShown] = useState<SessionEvent>();
  // length: the store may append in place
  const live = useMemo(() => (all ? events : liveEvents(events)), [events, events.length, all]);
  const at = live.findLastIndex((e) => e.type === "cleared");
  const hidden = at > 0 && !all && live[at] !== shown ? at : 0;
  const rest = useMemo(() => (hidden ? live.slice(hidden) : live), [live, live.length, hidden]);
  return { hidden, rewound: events.length - live.length, events: rest, show: () => setShown(live[at]) };
}
