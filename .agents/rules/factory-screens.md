---
paths:
  - "src/protocol/factory/{talk,waits}.ts"
  - "src/client/factory/**"
  - "src/hostd/factory/{shown,waits}.ts"
  - "src/app/factory/**"
  - "src/tui/{lane*.tsx,ticket-page*.ts}"
  - "src/tui/items/{factory,factory-*,foreman,lane-*}.ts"
---
# Factory: what the screens show

## What the human owes

- What an item owes the human is `needOf`, its first wait held by the human (the human, 2026-12-19). Each text, form
  and button about the wait comes from that wait through a table by its kind (`perKind`), never from the item's step.
- `owedOf` (`src/client/factory/lane.ts`; the human, 2026-12-19) is the one list of what waits for the human. A new thing that
  waits for the human goes into it, so that the count, the page and the TUI agree.
- The factory is one page (the human, 2027-01-01), with four sections: what needs the human, what goes on, what is put off
  and what got done. `factoryPage` (`src/client/factory/page.ts`) is the model of both frontends. Add no view, tab or
  second page. Counts and measures of the line stay off it.
- A card of the page has one question, one reason and one main button, or at most two ready answers and a field. Each
  other act is in the ⋯ menu.
- Codes stay off the page: no gate id, criterion id, round or commit. What the human can read more of is in the task's details.
- A release's sign-off is its project's (`LineProject.signoff`): one entry and one count for a project, not for a
  ticket.
