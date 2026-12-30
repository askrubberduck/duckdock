// A chat's transcript less what session.rewind rewound away, from the agent's last clear (claude's /clear) on: what
// came before stays behind one line until shown, the rewound events behind another that shows and hides them (TUI and
// web app). Both remembered by their clear or rewound event, so a newer one, or another chat's, folds again.
import { useMemo, useState } from 'react'

import { liveEvents } from '../../protocol.ts'
import type { SessionEvent } from '../../protocol.ts'

// hidden: how many loaded events are folded away (0: none); rewound: how many were rewound away, unfolded or not
// (rewoundShown, by toggleRewound alone); all: no clear folds (the TUI's /expand).
export function useCleared(events: SessionEvent[], all = false) {
  const [shown, setShown] = useState<SessionEvent>()
  const [unfolded, setUnfolded] = useState<SessionEvent>() // the last rewound event while its rewound events show
  // length: the store may append in place
  const reset = useMemo(() => events.findLast((e) => e.type === 'rewound'), [events, events.length])
  const rewoundShown = !!reset && unfolded === reset
  const live = useMemo(() => liveEvents(events), [events, events.length])
  const kept = rewoundShown ? events : live
  const clear = live.findLast((e) => e.type === 'cleared') // a rewound-away clear folds nothing
  const at = clear ? live.indexOf(clear) : -1
  const hidden = at > 0 && !all && clear !== shown ? at : 0
  // The fold takes the live events before the clear only: rewound ones the line shows stay, wherever they are.
  const rest = useMemo(() => {
    if (!hidden) return kept
    const folded = new Set(live.slice(0, hidden))
    return kept.filter((e) => !folded.has(e))
  }, [kept, kept.length, live, hidden])
  return {
    hidden,
    rewound: events.length - live.length,
    rewoundShown,
    events: rest,
    show: () => setShown(clear),
    toggleRewound: () => setUnfolded(rewoundShown ? undefined : reset),
  }
}
