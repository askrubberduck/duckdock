---
paths:
  - "src/hostd/once.ts"
  - "src/hostd/host-ops.ts"
  - "src/hostd/sessions/turns.ts"
  - "src/hostd/trackers/trackers.ts"
  - "src/client/installs/installs.ts"
  - "src/protocol/rpc/rpc.ts"
---
# Delivery, ops and once

- A chat message is delivered at least once. `session.deliver` resolves it on the agent's receipt (`Adapter.send`'s
  promise). hostd's start sends a message again if a stop or kill cut it before that. A kill between receipt and
  resolution sends it two times. The human chose that over a lost message.
- After a `host.shutdown` with `hold`, the next start, once, starts no chat by itself. It sends no such message again,
  makes no board wake, and halts each factory line. The human delivers and resumes by hand.
- A host has one queue of ops, and hostd owns it (`createHostOps`, `src/hostd/host-ops.ts`; the human, 2026-11-23).
  The queue holds tool installs and updates (`tool.install`), and kit applies, drops and runs. They run one at a time.
  `hostOps` tells each client.
- A client runs no install itself. It renders hostd's ops (`src/client/installs/installs.ts`). Only duckdock's own update runs
  on the client: it works with local's hostd off, and it replaces hostd's binary.
- A call whose second run repeats an effect is a `ONCE` method (`src/protocol/rpc/rpc.ts`). Its params take `rid`.
- `src/hostd/once.ts` runs a rid once and keeps its row `retentionDays` (a host setting, default off; `off` keeps it
  for good). A sync run's writes and its done share one transaction.
- A run that waits for an effect is running until done. After a restart it is unknown: its retry gets kind
  `unknown` and runs nothing.
- An agent's `ticket_create` and `ticket_comment` take their own `rid` (`src/hostd/trackers/trackers.ts`), never a dedupe by
  content.
