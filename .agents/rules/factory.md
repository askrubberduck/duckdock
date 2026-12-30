---
paths:
  - "src/protocol/factory-*.ts"
  - "src/protocol/rpc-factory.ts"
  - "src/schema/params/factory.ts"
  - "src/hostd/server/factory.ts"
  - "src/hostd/factory/**"
  - "src/hostd/scripts.ts"
  - "src/client/lane*.ts"
  - "src/client/factory-*.ts"
  - "src/client/foreman*.ts"
  - "src/client/feed.ts"
  - "src/client/talk.ts"
  - "src/schema/external/foreman.ts"
---
# Factory

## Where code goes

- Factory SQL and table names live only in `src/hostd/factory/store/`. Name a
  query for what it means (`itemsIn`, `keepRun`). The other factory modules keep the decisions and the
  `raw.transaction` boundaries. Only `hostd/factory/machine.ts` calls `moveItem`.
- An item's chats are rows of `factory_chats`, one for each binding (run, role, seat). They are never columns of the
  item or of its run.
- A factory decision that needs no I/O is a pure function in `src/hostd/factory/policy/policy.ts` or `factory-policy-*.ts`.
  It takes `now` as a parameter and never calls `Date.now()`. The caller does the effects. What an item does next at
  its stage is decided the same way in `src/hostd/factory/steps.ts`.
- Test a policy in `hostd/factory/policy/policy.test.ts` and a stage's decision in `hostd/factory/steps.test.ts`, without a hostd. Write
  one table per decision, not one test per threshold.
- A new reason to wait is a kind in `WAITS` (`src/protocol/factory-waits.ts`) plus its entry in `BRANCH`
  (`src/hostd/factory/waits.ts`). It is never a new item field. `WAITS` is the one order of importance.
- A new act of the human's on an item is a row in `ACTS` (`src/protocol/factory-acts.ts`), a member of the `act`
  schema, and an effect in hostd's and the mock's records. It is never a new method or a predicate in a client. A
  screen sends an act with `doAct` and the item that it drew.
- Both frontends draw the thread from `dialogueOf` (`src/client/talk.ts`), the advice from `foremanOf`
  (`src/client/foreman.ts`) and the factory settings from `foremanTab` (`src/client/foreman-settings.ts`). A key that
  the trusted project file sets is read-only in `foremanTab`.
- `factory.line` shows the engine's own verdicts (`pathOf`, `readWhen`). Add a reason there, never in a second
  evaluator.

## Messages and judgments

- Store a message to a builder with the move or the act that causes it, in one write (`ItemRow.due`, `sendBack`). Only
  `deliver` (`hostd/factory/stage/build.ts`) sends it. Never move an item and then send. One exception: the note on a write
  batch's result, which no move of the builder's item causes.
- A park and the human's stop keep what is due. A later message goes after it, never over it. A requeue drops what is
  due, unless the item's builder is gone: then the next builder gets it. A swap, an end and a leave of the build drop
  it.
- Each turn end of a builder chat is judged once (the human, 2026-12-17). The binding's `judged` mark commits in the
  same transaction as the act (`judge`).
- Read the builder's identity only through `authorOf` (the human, 2026-12-17). A run's start reads `picked`. The
  review seats, the risk seats and the builder chain read `wrote`. No stage reads `agentOf`: it only shows the item.
- An item at its build that nothing can move goes to the human with the code `stuck`. Never leave such an item silent.

## Models

- A command that the factory runs is a list of the project's `[scripts.run]` names, run by `runNamed`
  (`src/hostd/scripts.ts`). Never write a shell string in `[factory]`.
- The line takes its models from the task matrix, with the Labs `tasks` on or off (the human, 2026-12-04).
  `lineConfig` (`src/protocol/factory-models.ts`) resolves them. `factory.tasks` goes over a matrix row.
- The builder comes from `taskPick` through `linePick`, in the human's spawn bounds (the human, 2026-12-16). The
  router's best counts only when it is one of the row's models.
- Another builder after a failed review (`swap`) comes from the matrix row `opinion`, in the row's order (the human,
  2026-12-16). It is a model that the chain has not used. When the row says `other`, its family is not the family of
  the chain's last builder. If the row is empty, the builder's row applies, the other family first. The row `opinion`
  picks a builder in no other case.
- A class's stages are data in its `FACTORY_CLASSES` row (the human, 2026-12-17). Read the row, never a class's name.

## Review

- If every fit for a swap is out, the first fit waits for its provider (`pickOrWait`).
- A run's review converges (the human, 2026-12-22). After `FACTORY_LOOP.rounds` failed rounds over all builders since
  the human queued the item, it goes to the human. A rework or a swap gives one more round.
- From the third round a reviewer judges from its own last verdict on (`sinceOwn`). A new finding in older code goes
  to the notes and fails nothing. A new finding in a document fails a criterion only if it makes a reader decide
  wrongly or build the wrong thing. A reviewer that never judged at its seat reads the whole work.
- A rework by the human needs a new commit (the human, 2026-12-22). After a failed review on criteria still asked, a
  claim of the same commit goes back to the human without a review (`sameWork`). `reviewAgain` still judges that
  commit. A document is exempt.
- Review seats rise by one for each risk signal and never fall (the human, 2026-12-17). Risk seats stop at the free
  review entries outside the builder's family. A class with no reviewers
  stays unreviewed, whatever its risk. Its check still runs.
- The human changes a criterion of a parked code item with the act `amend` (2026-12-22). The change holds for the run.
  The ticket keeps its text. Only the task's own criteria change (`ownAsked`), never the two fixed ones or the kind's.
  Read the criteria through `ownOf`, and those asked no more through `goneOf`.
- One item, one build (the human, 2026-12-22): the line races no twin.

## Pull request and merge

- A PR with a red CI and no attempt left stays with that wait.
- The human's accept on a commit (`signed`) stands for its review at the merge (the human, 2026-12-22). It never
  stands for CI. A PR with no pass and no accept on its commit waits for the human.
- A failed CI sends the PR back to its builder, also when it is not the PR's turn to merge. A cancelled check, or one
  that waits for an approval (`PrCheck.unrun`), goes to no builder.
- Work sent back from its PR never waits for a workspace (the human, 2026-12-24). hostd restores an archived workspace
  and makes a removed one again.
- The first PR of the queue that is ready merges (the human, 2026-12-24). A PR that waits holds no other. Only the PR
  that has the turn (`mergeHead`) takes the base in, runs the base test and merges.
- Past the PR, the item's limits stop nothing. `reason` is the PR's URL there, and the landed sha after the merge. A
  step there never writes its own why into `reason`.

## The foreman

- Two bad results in a row rest the foreman's rule for `RULE_REST.days`.
- An advice form (`QuestionForm`) has at most two answers.
- The foreman (the human, 2026-12-22) is a model without tools. It moves nothing: the human's button acts, or hostd by
  the level `rule`. It never advises on a write batch. hostd checks each answer and quotes the facts itself.
- The foreman may advise to drop a task (the human, 2026-12-28), never to kill a ticket at the gate. A drop is never a
  rule's act, and each screen asks before it.
- A document's criterion may change, as a code task's may (the human, 2026-12-28). A document that a review failed stays
  while its task is parked. Work that goes on drops it (`refusedDoc`).
- What the foreman's model reads is a row of `SOURCES` (`src/hostd/factory/policy/foreman.ts`). Never add text to
  `foremanCase` for a new fact.
- A bot's opinion (`src/hostd/factory/roles.ts`; the human, 2026-12-28) acts on nothing and is never a proof. hostd
  asks at most `MAX_ADVISERS` before the foreman's call, once a wait, on the bot's own dollars. The human's word to the foreman
  asks them no second time. It asks none on a stop that the foreman may settle itself: no card would show them. The screens show a disagreement (`viewsOf`, `src/client/foreman.ts`), never hide it.
- What the line around a task tells the foreman is a row of `SIGNALS` (`src/hostd/factory/policy/signals.ts`): code finds
  it, with no model. A new signal needs real cases that it is right on: words that two titles share do not find a
  duplicate.
- Tasks that one task off the line holds up ask the human one question, not one each (`heldBy`, `src/client/held-by.ts`).
  `waitingOn` finds them for the foreman and for the screens. A queued task that waits for a blocker drops with them.
- A quote from the line has two texts: `text` for the model, `signal` for the screens to say in the human's language.
- Right before a ticket's first start the foreman's model says what only the human can give (`ownerNeeds`), once for its
  text. Anything named sends the ticket back to the gate (`owner`), with no work done. The human's go starts it.
  Change the question (`needsAsk`) only after a run on past tickets: a wider one took finished tasks for the human's.
- An advice with no act is a question to the human (`askedBy`), with two answers at most. `ANSWER_ACTS` may go ahead with
  one: acts that need no words and that a later act undoes. Never add a drop, a merge or an accept to it.
- The human's answer is a `decision` in the foreman's memory (`notes`, owner `foreman`). The memory enters each case as
  facts (`memoryFacts`). Words of their own are kept only when the model says that they answer the question.
- A kept answer starts with the question in quotes (`keptText`): a builder may have asked it, so its words are no proof.
- The human's words in an act or to the foreman become a `decision` too, when the model says that they hold for other
  tasks (`keepWords`). hostd stores them as they were said, never the model's words. The foreman's own draft is not one.
- The foreman proposes by itself (`src/hostd/factory/offers.ts`): a rule, a task, a task to put first. Three a day and
  three open at most (`roomFor`). It acts only on the human's yes, and never proposes a declined one again.
- A proposal stands on records that hostd checks (`src/hostd/factory/policy/offers.ts`): a rule on three messages of the
  human from two days, a task on two tasks. The model names them, and hostd quotes them. Those of an
  earlier proposal serve no new one (`fresh`), so a no holds in other words too.
- A rule that the human took is a line of `agentRules`, not of `prompt`: a local `prompt` hides the lower layers' one.
  The line's own chats never get it: "merge on green" would send a builder past the review.
- The factory is one over all the hosts, and so is its foreman, with one conversation (the human, 2026-12-29). Only a
  project whose foreman is on enters it. A chat that calls the foreman is read by its own project's model alone.
- A host does not know the others. The client merges the talks and asks one host (`readTalk`, `askLine`,
  `src/client/line-talk.ts`), with the facts of the others and their last answers (`factory.chat_facts`). A step for
  another host's project goes to that host (`lineAct`). A messenger's talk knows its own host alone.
- That talk (`src/hostd/factory/talk-line.ts`) is one call without tools an answer. The model names tasks
  by number, and hostd allows only `open` and `first` (`talkSays`). Of the human's words, only an order to put a task first
  acts at once: the queue's order can always go back. Any other act stays on the task's own card.
- The model never says that something was done: hostd's own line says it (`did`). An order goes into the memory
  (`order`) only on the human's yes.
- `split` makes a proposal of the part that an agent can do. The ticket goes to deferred, and stays the human's.
- Past half of its dollars a day the foreman asks nothing new at the gate, so that proposals leave the rest to the
  work under way.
- The foreman's model names the cause of each failed review and of each escape (`src/hostd/factory/causes.ts`). Only
  `foreman.model = false` stops it. No level does. Its dollars are the foreman's: past half of a day's limit it waits.
- A cause goes to the human after two tasks failed for it (the human, 2026-12-27). The card shows each failure and the
  whole task. A yes puts that task on the line. It becomes a check or a rule of the project, never a text in a prompt.
- The Causes tab lists a cause from its second task on (`factory.causes`). A change is judged only by the tasks after it
  landed, and by fewer than ten not at all (`causeNow`, `src/client/feed.ts`).
- A failure counts from the human's last no, or from the landing of the last change against its cause. While that
  change is on the line, hostd asks nothing.
- An advice belongs to one wait (`factory_advice.wait`). An act carries the advice's id, and `refusalOf` refuses a
  stale one.
- `factory.foreman_ask` and `factory.foreman_undo` are the human's alone, never an agent's.
- An advice, and each text of the foreman's page (`src/client/feed.ts`), has no codes: no ticket key, criterion
  id, round or commit. hostd's own words (`doesOf`) say what an answer does, never the model's.
- Read the human's level for a kind of decision through `advisesOn`. A new kind goes into `FOREMAN_KINDS` only with
  the advice behind it: a control that changes nothing is a defect. Merge, release, a change of a criterion and the
  foreman's own rights are never a kind.
- At the level `rule` (the human, 2026-12-22) hostd takes an act of `RULED` by itself. It is the default for a failed
  review (the human, 2026-12-24). A ticket's go has no such level. Such an act never accepts work and never changes a
  criterion. No kind acts past the week cap, and a failed review not at the limit of rounds either.
- The foreman answers a builder's question by itself only with the human's recorded decision or order, and only where
  the human turned that on (the human, 2026-12-28). The builder gets the record's text with the answer.
- An act on a question or a twin needs its `proof` (`proves`): one fact that settles it alone. A builder's, a ticket's or
  the model's words are never a proof. Without one, the question is the human's.
- A twin is put off once a run, and only while the other task is on the line. `nearest` (`src/hostd/factory/similar.ts`)
  only picks whose text the model reads: it never decides that two tasks are the same.
- A fault (`isFault`) is a step that broke for a reason outside the work. hostd picks its act (`faultAct`), no model
  does, once a run: the step that broke, never another. Past a review that passed, and at a project's own step, it has
  none. A new cause goes there only if a repeat can help and loses nothing.
- A twin and a fault without a level of their own follow the gate's and the hold's: a human who took those takes both.
- Each act without the human is a row of `did` (`src/hostd/factory/did.ts`) with its rule and its way back. A new act
  brings its own undo there (`didUndo`), or says that there is none. An undone act counts as one that did not help. So
  does a twin that the human brings back while the other task is on the line.
- After `sameWork` a rule takes only `swap`. No round is counted there, so more words to the builder never end.
- While the foreman reads a failed review or acts on it, the human owes nothing and no push goes out (`led`). The
  foreman leaves that ticket to the human only for what the product must do, or for a known defect or risk to accept.
- The limits and the foreman in a copy's local layer turn no line on (`effective`).
- No agent decides for the human (the human, 2026-12-22 and 2026-12-24). A document is the human's. So is a question,
  but for one that their own record settles. So is a dispute, except that the level `rule` keeps the criterion of a
  run's first dispute. Only the human drops a criterion.

## Tickets and the gate

- A ticket whose `Kind:` line names no kind of the project (`Kind: owner`) stays off the line (the human, 2026-12-27).
- A ticket needs no `Kind:` line and no criteria (the human, 2026-12-23). `specTicket`
  (`src/hostd/factory/foreman.ts`) is the one way the line reads a ticket.
- Criteria that the foreman wrote (`isDrafted`) wait at the gate for the human: no rule confirms them. A go covers
  only the criteria that the item showed. Later ones (`unseen`) bring the item back to the gate.
- An `FP-<n>` blocker off the line has no ticket: its dependent goes to the human at once (`blockerNoTicket`).

## What the human owes

- What an item owes the human is `needOf`, its first wait held by the human (the human, 2026-12-19). Each text, form
  and button about the wait comes from that wait through a table by its kind (`perKind`), never from the item's step.
- `owedOf` (`src/client/lane.ts`; the human, 2026-12-19) is the one list of what waits for the human. A new thing that
  waits for the human goes into it, so that the count, the YOU strip and the cards agree.
- The foreman's page shows one card for each entry of `owedOf` (the human, 2026-12-22). The YOU strip leads to it. One
  form of a wait shows at a time: the open card's or the ticket card's.
- A release's sign-off is its project's (`LineProject.signoff`): one entry and one count for a project, not for a
  ticket.

## Steps

- `LINE` and its predicates say what a place means (`AGENTS.md`, "One owner per rule"). The wire's `steps` is the
  item's own line: a client draws it and never works it out again.
- An item keeps the steps that its run started with (`factory_items.line`). Read them with `stepsIn`, never from
  `LINE`. A queued item has none. The human's requeue takes the project's present line.
- A backward move spends an attempt, unless its outcome is `free` in `LINE`.
- An item whose builder asked the human holds no wip place, and the answer sends it on over the limit (`holds`; the
  human, 2026-12-24). A parked item with a builder chat keeps its place: a cause that parks every item must not run
  through the whole queue.
- Only `lineOf` (`src/protocol/factory-steps.ts`) orders and refuses a project's `[factory.steps]`. An error there
  stops new starts only.
- Read a project step's command from the trusted settings at each run, never from the item's line.
- A project's step at or past its PR that waits for the human keeps its place (`standsFast`). Its acts are `rerun`
  and `skip`.
- A client draws a project's step from its title and its outcomes, as plain text. It has no code for one step.

## The thread

- hostd writes each word of an item's agents and of the human into `factory_talk` (`store.talk`; the human,
  2026-12-22), in the act's transaction if there is one. The thread reads verdicts, moves and the foreman's advice
  from their own tables: never copy them into `factory_talk`.
- The thread decides nothing. A message to a chat never settles a wait: only the act of that wait does.
