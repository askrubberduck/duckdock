---
paths:
  - "src/hostd/factory/{acts,cut,engine,human,line,merge,outage,prompt,release,seats,steps,waits}.ts"
  - "src/hostd/factory/{accept,land,links,providers,review,steps,waits}.test.ts"
  - "src/hostd/factory/stage/**"
  - "src/hostd/factory/policy/{line,merge,policy,release,router,verdict}*.ts"
  - "src/protocol/factory/{models,steps,waits}.ts"
  - "src/client/mock/factory*.ts"
---
# Factory: review and merge

## Review

- If every fit for a swap is out, the first fit waits for its provider (`pickOrWait`).
- A run's review converges (the human, 2026-12-22). After `FACTORY_LOOP.rounds` failed rounds over all builders since
  the human queued the item, the ladder ends. A rework or a swap gives one more round.
- From the third round a reviewer judges from its own last verdict on (`sinceOwn`). A new finding in older code goes
  to the notes and fails nothing. A new finding in a document fails a criterion only if it makes a reader decide
  wrongly or build the wrong thing. A reviewer that never judged at its seat reads the whole work.
- A builder's claim of the commit that failed goes to no review (`sameWork`), unless the builder disputes a criterion.
  A document is exempt.
- A dispute is the next review's to weigh (the human, 2027-01-01): its brief has the builder's reason as untrusted text.
- A document that its review passed is accepted by that (the human, 2027-01-01), unless the project's `accept` step has
  a question. The act `return` sends it back.
- Review seats rise by one for each risk signal and never fall (the human, 2026-12-17). Risk seats stop at the free
  review entries outside the builder's family. A class with no reviewers
  stays unreviewed, whatever its risk. Its check still runs.
- One item, one build (the human, 2026-12-22): the line races no twin.

## Pull request and merge

- A PR with a red CI or a conflict and no attempt left goes to another builder once (`swapAt`). After that it stays with
  that wait, and no accept mends it.
- The human's accept on a commit (`signed`) stands for its review at the merge (the human, 2026-12-22). It never
  stands for CI. A PR with no pass and no accept on its commit waits for the human.
- A merge test that runs out of its `minutes` goes to no builder and spends no attempt. The PR waits for the human
  (`M3timeout`), and only their act `retest` runs the test again on that commit (`test_late`).
- While the builder's chat is in a turn, a merge does not wait for the human (the human, 2027-01-02): the commit can
  change. The wait is theirs again once the turn is over. If the human wrote to that builder, nothing merges till its
  turn and its background tasks end (`builderOn`; the human, 2027-01-02).
- A commit that the builder makes at its open PR, after the human's own message in its chat, goes to the first judging
  step by itself (`pickUp`; the human, 2027-01-02). Its pass pushes it to the same PR. A commit with no such message
  stays out of the PR: a builder that answers its reviewer would go round for ever.
- A failed CI sends the PR back to its builder, also when it is not the PR's turn to merge. A cancelled check, or one
  that waits for an approval (`PrCheck.unrun`), goes to no builder.
- Work sent back from its PR never waits for a workspace (the human, 2026-12-24). hostd restores an archived workspace
  and makes a removed one again.
- Once the work of an item merges, hostd archives its workspace, with no setting (the human, 2027-01-01). It tries once.
  Work that goes on there or uncommitted changes keep the workspace.
- An archive of a workspace asks only while the line works in its worktree (`needsTree`; the human, 2027-01-01): not at
  an open PR. A remove asks until the item leaves the line.
- The first PR of the queue that is ready merges (the human, 2026-12-24). A PR that waits holds no other. Only the PR
  that has the turn (`mergeHead`) takes the base in, runs the base test and merges.
- Past the PR, the item's limits stop nothing. `reason` is the PR's URL there, and the landed sha after the merge. A
  step there never writes its own why into `reason`.
