---
paths:
  - "src/protocol/factory/{talk,waits}.ts"
  - "src/client/factory/**"
  - "src/client/talk.ts"
  - "src/client/board/feed.ts"
  - "src/hostd/factory/{shown,waits}.ts"
  - "src/app/factory/**"
  - "src/tui/lane.*"
  - "src/tui/items/{factory,factory-*,foreman,lane-*}.ts"
---
# Factory: what the screens show

## What the human owes

- What an item owes the human is `needOf`, its first wait held by the human (the human, 2026-12-19). Each text, form
  and button about the wait comes from that wait through a table by its kind (`perKind`), never from the item's step.
- `owedOf` (`src/client/factory/lane.ts`; the human, 2026-12-19) is the one list of what waits for the human. A new thing that
  waits for the human goes into it, so that the count, the YOU strip and the cards agree.
- The foreman's page shows one card for each entry of `owedOf` (the human, 2026-12-22). The YOU strip leads to it. One
  form of a wait shows at a time: the open card's or the ticket card's.
- A release's sign-off is its project's (`LineProject.signoff`): one entry and one count for a project, not for a
  ticket.
