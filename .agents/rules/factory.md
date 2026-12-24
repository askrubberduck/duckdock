---
paths:
  - "src/protocol/factory-*.ts"
  - "src/protocol/rpc-factory.ts"
  - "src/params-factory-schema.ts"
  - "src/hostd/server-factory.ts"
  - "src/hostd/factory*.ts"
  - "src/hostd/scripts.ts"
  - "src/client/lane*.ts"
---
# Factory

- Factory persistence lives in `src/hostd/factory-store.ts` (`createFactoryStore`) and its parts `src/hostd/factory-store-*.ts`, the one place that holds factory SQL. They own the schema, the row
  types, the decoders and each query, named by what it means (`itemsIn`, `setItem`, `reholdAll`). An item's chats are
  rows of `factory_chats`, one for each binding (run, role, seat), never columns of the item or its run. The factory
  modules hold no SQL and no table names. They keep the decisions and the `raw.transaction` boundaries. Only
  `factory-machine.ts` calls `moveItem`.
- A factory decision that needs no I/O is a pure function in `src/hostd/factory-policy.ts` or its part for that
  context, `src/hostd/factory-policy-*.ts` (rules, router, verdict, merge, release). It takes `now` and its
  other inputs as parameters, never calls `Date.now()` itself, and returns the decision. The closure does the
  effects. Test the policy in `factory-policy.test.ts`, without a hostd: one structural table per decision, not one test
  per threshold. A stage's decide (what its item does next) follows the same rule in `factory-steps.ts`, tested in
  `factory-steps.test.ts`.
- A command that the factory runs (a check, a test) is a list of the project's `[scripts.run]` names. `runNamed`
  (`src/hostd/scripts.ts`) runs it, with `[scripts.setup]` first in a fresh checkout. Never a shell string in
  `[factory]`.
- The line takes its models from the matrix's rows `code`, `routine` and `review`, with the Labs `tasks` on or off (the human,
  2026-12-04). `factory.tasks` is the line's own list over a row. `lineConfig` (`protocol.ts`) resolves both. The builder comes
  from `taskPick` through `linePick` (the human, 2026-12-16): a `light` item takes the row `routine` (empty: `code`'s),
  any other class `code`, in the human's spawn bounds. The router's best counts only when it is one of the row's models.
  `reviewerOrder` takes `review`. Of these rows the line reads only their models.
- A diverged review loop takes its next builder from the matrix row `opinion` (the human, 2026-12-16): through
  `lineConfig` and `taskPick`, in the row's order, a model the chain has not used, of another family than the chain's
  last builder when the row says `other`. Every fit out: the first waits for its provider (`pickOrWait`). An empty
  row: the builder's row, the other family first.
- A run's review converges (the human, 2026-12-22). After `FACTORY_LOOP.rounds` failed rounds since the human queued it,
  over every builder, it goes to the human (`rounds`); a rework gives one more round. From the third round a reviewer
  judges from its own last verdict on (`sinceOwn`): the findings of every seat since then, and what changed. A new
  finding in older code goes to the notes and fails nothing. A document has no diff: there a new finding fails a criterion
  only if a reader would decide wrongly or build the wrong thing by it. An agent that never judged at its seat reads the whole work.
- A rework by the human needs a new commit (the human, 2026-12-22). A claim of the same commit whose review failed on
  criteria still asked goes back to the human (`sameWork`), with no review. `reviewAgain` still judges that commit. A
  document is exempt. A park after a failed review names a criterion that failed rounds in a row (`reviewRepeat`).
- The human's accept on a commit (`signed`: to PR, or the sign-off) stands for its review at the merge, never for CI (the
  human, 2026-12-22). A red CI that is over sends the PR back to its builder with the failed jobs' names (`M3red`), at the
  queue's head or not. No chat or no attempt left: it stays with that wait. A cancelled check, or one that waits for an
  approval (`PrCheck.unrun`), goes to no builder. A PR with no pass and no accept on its commit waits for the human (M1).
- The foreman (`factory-foreman.ts`; the human, 2026-12-22) advises on a park, a builder's question, a dispute and a
  ticket at the gate (`foremanKind`), never on a write batch. `store.toAdvise` lists the rows, the gate's last. It waits
  while the decide model has the matter (`thinks`). Past half of its dollars a day it asks nothing new at the gate
  (`spent`'s share): proposals leave the rest to the work under way. It is a model without tools (claude,
  `factory.foreman.model`) and it moves nothing: the human's button acts, or a rule. hostd builds the case,
  numbers the facts, checks the answer (an open act of `ADVISED`, facts that exist) and quotes the facts itself.
  `foremanSays` refuses the rest, once with a second try. Never advise the item's end.
- The foreman's model (`foremanModel`) words the lessons of failed runs too, whatever the levels. Only
  `foreman.model = false` stops them. A lesson is a proposal: the human approves it.
- An advice belongs to one wait: `factory_advice.wait` is that wait's id, and `waitsOf` shows it on `needOf` alone.
  The act carries the advice's id, and `refusalOf` refuses a stale one. `did` holds what the human did.
- The human talks to the foreman through `factory.foreman_ask` (theirs alone, never an agent's), on the wait they saw.
  Each word is a new `factory_advice` row (`ask`), and its answer comes with a whole new advice. No answer leaves the
  advice before it. The thread reads these rows (`talkOf`): the line writes no copy into `factory_talk`.
- The human changes a criterion of a code item parked by a failed review (the act `amend`, 2026-12-22). hostd judges the
  same commit whole again by the new words. The change holds for the run (`factory_items.amended`): the ticket keeps its
  text, and `amendNote` tells each agent both wordings. Only the task's own criteria change (`ownAsked`): never the two
  fixed ones, nor the kind's. Read the criteria through `ownOf`, and those asked no more through `goneOf`. The foreman may
  advise a change (`Advice.amend`). Then `missing` names what the human must check on their own.
- An advice puts its matter as one question in plain words (`Advice.say`): no criterion ids, rounds or codes. It labels
  the main answer and the next best one (`other`). hostd's own words (`doesOf`) say what an answer does, never the model's.
- `FOREMAN_KINDS` lists the kinds of decision that the foreman may advise on. The human sets a level for each one
  (`factory.foreman.levels`: `human`, `advise`, `rule`), and hostd and the mock read it through `advisesOn`. A new kind goes into
  that list only with the advice behind it: a control that changes nothing is a defect. Merge, release, a change of a
  criterion and the foreman's own rights have no level.
- The level `rule` (the human, 2026-12-22; the default of a failed review since 2026-12-24, `foremanLevel`): hostd takes an act of `RULED` by itself, and `mayRule` says when, from hostd's
  own facts. A run's first dispute keeps its criterion. After any failed review the foreman leads: its model picks
  `rework` (its note goes to the builder) or `swap` (a builder of another model on the same branch), and hostd does it.
  Never at the limit of rounds, never past the week cap, never an act that accepts work or changes a criterion. After
  the same commit again (`sameWork`) only `swap`: no round is counted, so more words would never end (`leadsBy`). While it
  reads or acts, the hold is the line's (`led`): the human owes nothing, and no push goes out. It leaves the ticket to
  the human only for what the product must do, or a known defect or risk to accept. `factory_ruled` has each act and its result. Two bad results in a
  row rest the rule for `RULE_REST.days`. All else is advised on. A ticket's go has no such level: `[[factory.rules]]`
  owns it. The journal's `by` is `foreman`.
- A project's Factory tab in the app and its rows in the TUI's project popup draw `foremanTab`
  (`src/client/foreman-settings.ts`). It names the layer of each value. A key that the trusted project file sets is
  read-only there. The limits and the foreman in a copy's local layer turn no line on (`effective`).
- A screen draws the advice from `foremanOf` (`src/client/foreman.ts`): one main button, the other acts under "Other"
  (`act`). The gate, a question and a dispute keep their own form: it takes the advised button (`pick`) or the draft (`note`).
- A dispute asks `decide.model`, then it is the human's (the human, 2026-12-22): the row `opinion` picks a diverged run's
  next builder alone. An admitted sure keep keeps the criterion. A sure drop is the human's alone.
- No agent decides for the human in place of a role (the human, 2026-12-22): the product role and its watch are gone. The
  decide model settles what the human admitted it to, a role answers its step, and the rest is the human's. The journal
  keeps the old rows for the history and the costs. The gate's pause (`paused`, `factory.resume`) stays.
- A ticket needs no `Kind:` line and no criteria (the human, 2026-12-23). `specTicket` (`factory-foreman.ts`) is the one
  way the line reads a ticket: the foreman's model writes what the text lacks, once a text (`factory_specs`). Without an
  answer the kind is `code`, and no criteria is `not ready`. Criteria that the foreman wrote (`isDrafted`) wait at the
  gate for the human: no rule and no model confirms them. A go covers the criteria that the item showed. Others,
  written since (`unseen`: an edit, a filed proposal), bring it back to the gate.
- An eval of the decide model counts its misses apart (`FactoryMisses`): `allow` passes what the human stopped, `refuse`
  stops what the human let go, `undecided` settles nothing. One `allow` keeps the question in shadow, at
  any share of agreement. So do fewer than `admitStops` stops of the human's, where an answer can pass one (the human,
  2026-12-23). An eval without these counts admits nothing.
- A class's stages are data in its `FACTORY_CLASSES` row (engine v2, the human, 2026-12-17): `plan` (a plan stage
  before the build) and `rows.build: 'routine'` (`light` builds from the routine
  row; others `code`). Code reads the row, never a class's name.
- A `deep` item plans before it is built (the human, 2026-12-16): the step `plan` before `build`. `plannerPick`
  takes the matrix row `plan`, only its models that enforce read-only (`AGENT_TRAITS` `roles`), in the human's bounds.
  None fits: the item builds without a plan, and the log says why. The planner is a read-only chat in the item's
  worktree. Its `factory_plan` goes into the builder's first prompt as another agent's text.
- A plan may split its item (the human, 2026-12-16): `factory_plan`'s `subtasks` (2 to `MAX_SUBTASKS`, in build order).
  At the planner's turn's end `splitPlan` puts each on the gate as an FP-<n>, through the path `factory.propose` uses,
  each blocked by the one before. The item drops (`planSplit`), as an epic's split. The gate admits them as usual.
  A subtask (`split`) may plan, never split again. An FP-<n> blocker off the line has no ticket: its dependent goes to
  the human at once (`blockerNoTicket`).
- Review seats rise by one a risk signal, never fall (the human, 2026-12-17): `seatsOf` is the class's seats plus the item's
  `risk`, the most signals of its rounds (`risksOf`). The signals: a protected path (or an unlisted diff) its class did
  not already rise for, a diff over `RISK.lines`, a directory (a root file: the file) that an escape or a late defect of the last
  `RISK.escapeMs` touched, a diverged run. `riskOf` counts them for each round, and the log says
  `seats: n (class k + …)`. Risk seats stop at the free review entries outside the builder's family; the log names the
  capped ones. A class with no reviewers stays unreviewed.
- One item, one build (the human, 2026-12-22): the line races no twin. The column `race` marks the old twins, which the
  history and the metrics leave out.
- A stage reads the builder identity by its rule through one resolver, `authorOf` (engine v2, the human, 2026-12-17):
  `picked` is the builder a new chat of the run takes (the run's builder, else the human's pick, else the line's with
  the router); `wrote` is the agent that wrote the work (its chat's, else the run's builder with its reported model,
  else `picked`). The run's start and the planner read `picked`; the review and risk seats, the diverge's
  chain read `wrote`. The wire's `chats` gives each chat's agent
  (the builder's by `authorOf`, `picked`), and `pick` the human's pick. `agentOf` (the run's builder, else the pick)
  only shows the item; no stage reads it.
- Each turn end of a builder chat is judged once (the human, 2026-12-17). Its binding's `judged` holds the seq of the
  last turn it judged; the other roles count their answers (`sent`, `turns`) instead. The mark commits in the same
  transaction as the act (`judge` in `factory-machine.ts`). The tick judges an item at `build` whose idle builder chat
  has a turn past `judged`: a restart, or a trigger that is lost, leaves no turn unjudged.
- A late defect is a later commit that repairs an item's landed work (the human, 2026-12-22). `factory-late.ts` looks at
  code merged in the last `LATE.days`: a commit of the base that takes `LATE.lines` or more of its lines, by git blame.
  Tests and translations do not count, nor does a conventional commit that says it is no fix (`mayFix`). The decide model
  closes a sure no by itself, with no admission. The human rules on the rest (the wait `defect`).
- A late defect never moves the item: its code is in use, and `escaped` holds its dependents and the release. A
  confirmed one counts where an escape does: `riskOf`'s areas, its lessons' harm, a lesson, the router, the first pass,
  the reviewers whose pass was the run's last (`reviewersSince`).
- A new reason to wait is a kind in `WAITS` (`src/protocol/factory-waits.ts`) plus a branch in `waitsOf`
  (`src/hostd/factory-waits.ts`), never a new item field. `WAITS` is the one order of importance.
- One wait, one order (the human, 2026-12-19): what an item owes the human is `needOf`, its first wait held by the human.
  The pips, the line, `Session.owes`, the counts and the YOU strip ask `needsHuman`. Each text, form and button about the
  wait comes from that one wait, through a table by its kind (`perKind`), never from the item's step or other fields.
- Needs you is one list, `owedOf` (`src/client/lane.ts`; the human, 2026-12-19): its length is the count, its entries are
  the YOU strip. A new thing that waits for the human goes into it, so the number and the strip agree.
- The foreman's feed is the Factory's first view, in the app and the TUI (the human, 2026-12-22). It has a card for each
  entry of `owedOf` and draws no YOU strip. One form of a wait shows at a time: the feed's open card or the ticket card.
  Its texts have no codes: no ticket key, criterion id, round or commit. `src/client/feed.ts` owns them: `feedQuestion`,
  and under the cards what goes on without the human (`goingOn`) and what got done today (`doneToday`).
- An advice with a question (`Foreman.plain`) shows in the feed as `QuestionForm`: two answers at most, each with what it
  does and the words that go out in the human's name, and a field for the human's own words. The ticket card keeps every
  act. An advice without a question keeps the old form.
- A release's sign-off is its project's (`LineProject.signoff`): one YOU entry and one count a project. Its tickets wait
  on the line.
- A new act of the human's on an item is a row in `ACTS` (`src/protocol/factory-acts.ts`), a member of the `act` schema,
  and an effect in hostd's and the mock's records. It is never a new method or a predicate in a client. A screen sends
  it with `doAct` and the item that it drew.
- An item stands in one `phase`, at one `step` while it runs, with one `end` once it ends. A park sets `hold` and keeps
  the step. What a place means comes from its position in `LINE`, never from a list of names. The wire's `steps` is the
  item's own line: a client draws it and never works it out again.
- An item keeps the steps that its run started with (`factory_items.line`). Read them with `stepsIn`, never from `LINE`.
  The human's requeue takes the project's present line.
- A class with no reviewers stays unreviewed. Its check still runs.
- A backward move spends an attempt, unless its outcome is `free` in `LINE`.
- An item before its PR that nothing holds and nobody works on for three ticks goes to the human with the code `stuck`.
- A project shapes its line in `[factory.steps]`. `lineOf` (`src/protocol/factory-steps.ts`) is the one place that orders
  it and refuses it, as `<path> must be <what>`. A project's step is `<built-in>/<name>`: what its place means comes from
  the built-in part. A settings error stops new starts only.
- `factory-stage-run.ts` runs a project's command and takes the outcome of any project's step (`take`). It reads the
  command from the trusted settings at each run, never from the item's line.
- `askStep` (`factory-roles.ts`) puts the question of a step. The column `asked` holds whom it went to, and a move clears
  it. `asksOf` (`factory-waits.ts`) makes its wait. A role answers with `factory_outcome` alone.
- A project's step at or past its PR that waits for the human keeps its place (`standsFast`). Its acts are `rerun` and
  `skip`.
- A client draws a project's step from its title, its question and its outcomes, as plain text. It has no code for one
  step.
- Past the PR, `reason` is the PR's URL, and after the merge it is the landed sha. A step there never writes its own why
  into it.
- An answer to a step counts only after that step's question or brief went to that chat in the present stay.
- A step's agent is an `ItemChat` whose role is the step's id. Pick its model with `stepPick`. Only a step before the
  review may have `write`.
- An item has no stored line while it is queued. The line is written at its first step.
- An agent step of a project has 60 minutes unless `minutes` is set (`STEP_MIN`), as a role has. One with `write` stands
  after the build and before the review. Past the PR, the item's limits stop nothing.
- `[[factory.rules]]` sets class, reviewers, limits and place as an item goes on the line. The last match wins, and the
  human's class and place win over all. They apply again as a run starts, and the run keeps them (`ItemRow.rules`), also
  under a settings error. A new commit can only raise the class and the reviewers. `go = true` needs a `source`, and reads
  nothing that the gate does not know.
- `[[factory.hooks]]` (`factory-hooks.ts`) runs from the machine's listeners `log` and `outcome`, after the write. It
  never holds or moves an item. Code that takes a built-in step's outcome without `advance` calls `outcomeOf`.
- `factory.line` shows the engine's own verdicts (`pathOf`, `rulesOn`, `readWhen`). Add a reason there, never in a second
  evaluator.
- What an item's agents and the human say is one thread, `factory.talk` (the human, 2026-12-22). hostd writes each word
  into `factory_talk` as it is said (`store.talk`, in the act's transaction when it has one). The thread adds the
  verdicts and the moves of `talkMove` from their own tables. The human's message in any chat of the item counts too.
- The thread decides nothing. A message to a chat never settles a wait: only the act of that wait does.
- Both frontends draw the thread from `dialogueOf` (`src/client/talk.ts`): the ticket's page in the app, `h` on it in the
  TUI. The wait that is the human's stands as its last card, so its own row is left out there.
