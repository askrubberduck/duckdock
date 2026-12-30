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
