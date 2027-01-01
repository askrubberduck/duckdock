---
paths:
  - "src/protocol/factory/**"
  - "src/protocol/rpc/factory.ts"
  - "src/schema/params/factory.ts"
  - "src/hostd/server/factory.ts"
  - "src/hostd/factory/**"
  - "src/hostd/scripts.ts"
  - "src/client/factory/**"
  - "src/schema/external/foreman.ts"
---
# Factory

These rules hold for the whole line. Three more files load with the code they are about: `factory-review.md` (review, PR
and merge), `factory-foreman.md` (the foreman) and `factory-screens.md` (what the human owes).

## Where code goes

- Factory SQL and table names live only in `src/hostd/factory/store/`. Name a
  query for what it means (`itemsIn`, `keepRun`). The other factory modules keep the decisions and the
  `raw.transaction` boundaries. Only `hostd/factory/machine.ts` calls `moveItem`.
- An item's chats are rows of `factory_chats`, one for each binding (run, role, seat). They are never columns of the
  item or of its run.
- A factory decision that needs no I/O is a pure function in `src/hostd/factory/policy/`.
  It takes `now` as a parameter and never calls `Date.now()`. The caller does the effects. What an item does next at
  its stage is decided the same way in `src/hostd/factory/steps.ts`.
- Test a policy in `hostd/factory/policy/policy.test.ts` and a stage's decision in `hostd/factory/steps.test.ts`, without a hostd. Write
  one table per decision, not one test per threshold.
- A new reason to wait is a kind in `WAITS` (`src/protocol/factory/waits.ts`) plus its entry in `BRANCH`
  (`src/hostd/factory/waits.ts`). It is never a new item field. `WAITS` is the one order of importance.
- The human's acts on a stopped item are four: `accept`, `requeue`, `defer` and `drop` (the human, 2027-01-01). The last
  three hold for an item at work too. Another builder, one more review or a new class is the ladder's, never a button.
- A new act of the human's on an item is a row in `ACTS` (`src/protocol/factory/acts.ts`), a member of the `act`
  schema, and an effect in hostd's and the mock's records. It is never a new method or a predicate in a client. A
  screen sends an act with `doAct` and the item that it drew.
- Both frontends draw the thread from `dialogueOf` (`src/client/factory/talk.ts`), the advice from `foremanOf`
  (`src/client/factory/foreman.ts`) and the factory settings from `foremanTab` (`src/client/factory/foreman-settings.ts`). A key that
  the trusted project file sets is read-only in `foremanTab`.
- `factory.line` shows the engine's own verdicts (`pathOf`, `readWhen`). Add a reason there, never in a second
  evaluator.

## Messages and judgments

- Store a message to a builder with the move or the act that causes it, in one write (`ItemRow.due`, `sendBack`). Only
  `deliver` (`hostd/factory/stage/build.ts`) sends it. Never move an item and then send. One exception: the note on a write
  batch's result, which no move of the builder's item causes.
- A park and the human's stop keep what is due. A later message goes after it, never over it. A requeue keeps it
  too: its builder, or the next one, gets it. An end and a leave of the build drop
  it. A swap tells it to the next builder instead.
- Each turn end of a builder chat is judged once (the human, 2026-12-17). The binding's `judged` mark commits in the
  same transaction as the act (`judge`).
- Read the builder's identity only through `authorOf` (the human, 2026-12-17). A run's start reads `picked`. The
  review seats, the risk seats and the builder chain read `wrote`. No stage reads `agentOf`: it only shows the item.
- An item at its build that nothing can move parks with the code `stuck`, and the ladder begins it again. Never leave
  such an item silent.

## Models

- A command that the factory runs is a list of the project's `[scripts.run]` names, run by `runNamed`
  (`src/hostd/scripts.ts`). Never write a shell string in `[factory]`.
- The line takes its models from the task matrix, with the Labs `tasks` on or off (the human, 2026-12-04).
  `lineConfig` (`src/protocol/factory/models.ts`) resolves them. `factory.tasks` goes over a matrix row.
- The builder comes from `taskPick` through `linePick`, in the human's spawn bounds (the human, 2026-12-16). The
  router's best counts only when it is one of the row's models.
- Another builder after a failed review (`swap`) comes from the matrix row `opinion`, in the row's order (the human,
  2026-12-16). It is a model that the chain has not used. When the row says `other`, its family is not the family of
  the chain's last builder. If the row is empty, the builder's row applies, the other family first. The row `opinion`
  picks a builder in no other case.
- A class's stages are data in its `FACTORY_CLASSES` row (the human, 2026-12-17). Read the row, never a class's name.

## The ladder

- A stop is not the human's (the human, 2027-01-01). `ladderOf` (`src/hostd/factory/policy/ladder.ts`) is the one rule
  of what the line does next with a parked item, for every cause: again, rework, swap, present, aside. A new cause
  gets a place there. Never add a rule for one cause elsewhere.
- No rung left means that the stop is the human's: their own stop, a CI file before its push, a missing setting.
- The end of the ladder is work for the human's accept (`present`), or a ticket put off with why (`aside`). `present`
  never merges: an unmet criterion is the merge's wait `M1unmet`, asked after CI is green.
- What a presented work lacks is stored with its PR (`unmet`), whatever its review said. No rule merges it. Never infer it
  from a verdict: a void pass and a failed project step leave a pass on the commit.
- A rung counts from the human's last move of the item. A rung that fails gives the stop to the human (`failed`).
- A builder whose work only the human can finish says so (`factory.blocked`): the ticket is put off.

## Tickets and the gate

- A ticket asks for no go (the human, 2027-01-01). `admit` (`src/hostd/factory/gate.ts`) is the one way in for each
  source: the ticket starts, it is put off (`deferred`, no question), or it asks the human one question (`asks`).
  Never add another stop before the build. An agent on the line proposes only: its `FP-<n>` is put off for the human.
- The tracker's intake takes only a ticket with an assignee: in a public repository anyone writes an issue.
- A ticket whose `Kind:` line names no kind of the project (`Kind: owner`) stays off the line (the human, 2026-12-27).
- A ticket needs no `Kind:` line and no criteria (the human, 2026-12-23). `specTicket`
  (`src/hostd/factory/foreman.ts`) is the one way the line reads a ticket: one call of the model for its text. Without a
  model the ticket starts.
- The human's go holds for the run (`letGo`): no later reading puts that ticket off again, only a fact (`notReady`) does.
- A blocker that left the line asks nothing. Its dependents wait in the queue until its ticket is done, the link is
  gone or the blocker is back.
- `weekUsd` holds back each ticket that started without the human's press (`weekWaits`), never one that they started.

## Steps

- `LINE` and its predicates say what a place means (`AGENTS.md`, "One owner per rule"). The wire's `steps` is the
  item's own line: a client draws it and never works it out again.
- An item keeps the steps that its run started with (`factory_items.line`). Read them with `stepsIn`, never from
  `LINE`. A queued item has none. The human's requeue takes the project's present line.
- A backward move spends an attempt, unless its outcome is `free` in `LINE`.
- An item whose builder asked the human holds no wip place, and the answer sends it on over the limit (`holds`; the
  human, 2026-12-24). A parked item with a builder chat keeps its place: a cause that parks every item must not run
  through the whole queue.
- Only `lineOf` (`src/protocol/factory/steps.ts`) orders and refuses a project's `[factory.steps]`. An error there
  stops new starts only.
- Read a project step's command from the trusted settings at each run, never from the item's line.
- A project's step at or past its PR that waits for the human keeps its place (`standsFast`). Its acts are `requeue`
  (once more) and `accept` (on past it).
- A client draws a project's step from its title and its outcomes, as plain text. It has no code for one step.

## The thread

- hostd writes each word of an item's agents and of the human into `factory_talk` (`store.talk`; the human,
  2026-12-22), in the act's transaction if there is one. The thread reads verdicts, moves and the foreman's advice
  from their own tables: never copy them into `factory_talk`.
- The thread decides nothing. A message to a chat never settles a wait: only the act of that wait does.
