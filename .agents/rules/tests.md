---
paths:
  - "**/*.test.{ts,tsx}"
  - "src/**/*harness.{ts,tsx}"
  - "src/**/*fixture.{ts,tsx}"
  - "src/test-setup.ts"
  - "src/test-hostd.ts"
  - "scripts/test.sh"
  - "scripts/test-budget.*"
---
# Tests

- Cut the cost of each test: the wall time is the sum of all files. Share setup through the harnesses:
  `src/tui/app-harness.tsx` and `src/tui/tui-harness.ts` for the TUI, `src/hostd/hostd-harness.ts` for hostd.
- `test:hostd` runs with `--no-isolate`: a worker keeps its modules and `globalThis` across its files. Put back what
  a file changes, in `afterAll`: env (`setEnv` in `src/test-hostd.ts`), `mock.module`, `limits`, stubs.
- Test what the App shows or does in-process with `app-harness.tsx` (`src/tui/app-*.test.tsx`). Use tmux only for the
  real terminal: exit code, tty modes, suspend, watchdog, SIGHUP.
- Put a new test in the directory of its zone.
- `test:core` names each folder of `src/` outside the other zones (`package.json`). Add a new folder to that list and
  to `shared` in `.github/workflows/check.yml`. If you do not, CI never runs its tests.
- CI scans for secrets (`.github/workflows/gitleaks.yml`). If a test value looks like a secret, allow that value in
  `.gitleaks.toml`.
- A `src/app` test that starts a process (hostd, serve, tmux, git, Chrome) moves from `test:ui` to `test:core`. Add it
  to the `--path-ignore-patterns` of `test:ui` and to the paths of `test:core`. `test:ui` stays pure.
- Commit only three kinds of test (the human, 2026-11-28). Existing tests of other kinds go in the test
  overhaul campaign.
  - An integration test runs the real thing: hostd, serve, git, ssh, a recorded agent stream.
  - A scenario walks one real flow through hostd, serve, the app harness or the mock. Its steps carry the state
    over. The mock counts as real because it follows hostd's rules.
  - A structural test is one table over the whole case set of a shared rule. Such a rule is a `protocol.ts` table, a
    `src/client` rule, a schema at its boundary, a `hostd/factory/policy/policy.ts` decision or an item builder.
- Each test catches an important break (the human, 2026-12-21). It is one of these:
  - Data, work or git state is lost or corrupted.
  - A secret leaks, or a trust or permission check is passed by.
  - The factory, a chat, the hub, a session or money makes a wrong move.
  - A main flow of the human breaks.
  - The output of an agent, a tracker, gh or ssh is parsed wrong.
  - A named bug with one of these effects comes back. The test names the bug or its ticket.
- One break has one test, across all zones. Two tests are duplicates if one defect in one rule fails both and the
  second catches nothing of its own. The test stays where the rule lives. Shared code on the path is no duplicate.
- Before you add a test, grep the tests for the rule's function. Extend or replace the test that is there. A bug fix
  adds a row to its table or a step to its scenario. Add a new test only for a new important break.
- When you delete a feature, delete its tests.
- `scripts/test-budget.json` holds the ceiling of tests and test lines for each zone. `bun run check` fails above it.
  Make room: merge, or delete a test that catches no important break. Never raise the ceiling yourself. Only the human
  raises it, and the PR names the break. Never move tests out of the count (another file name, a loop, a harness).
- Never commit TDD steps, or tests of one helper, formatter, width, copy, CSS, threshold or constant. Keep them
  in a `__scratch__/` directory beside the code. Git ignores it, and bun runs it. Delete it when the work lands.
  A ticket's acceptance criteria do not override this rule.
- Test a rule that the app and the TUI share once, in `src/client`. Each frontend keeps one render scenario of it.
- An integration test or a scenario takes its inputs from the real producer. These inputs are hostd's own results
  (`factory.list`, the mock), recorded agent turns and the tool's real output format. Do not hand-build a state that
  hostd never produces. A structural table may hand-build its inputs.
- A review rejects a test of another kind, a test with no important break, and a duplicate.
- A test waits for a state by the clock (`until`, `waitStatus`). It never waits by a fixed sleep or a count of
  polls. If a thing must not occur, do one of two things after that wait. Wait for the factory's own runs (`aTick`,
  `polls(n)` in `hostd-harness.ts`), or advance fake timers (`jest.advanceTimersByTime`). Use a sleep only for a timer
  that neither reaches, and size it to that timer.
- After a wait, check only the state that you waited for. A count of rows that is right does not say that each row has
  its last value: a process just started still has its parent's name.
- Never use `expect(promise).rejects` or `.resolves` while this process reads a child's pipe (a hub's ssh, a bridge, an
  adapter). Bun runs the event loop inside the matcher, and an event of the pipe can be lost. Await the promise first,
  then check its value or its error.
- A hostd interval that a test waits past is a field of `limits` (`src/node/limits.ts`), set short in
  `src/test-setup.ts`. Never make it a constant that a test must outwait.
- hostd moves on from some states by itself (a reason that a tick clears, an item that a sync drops). Read such a
  state from the journal (`factory.list`'s `log`), not from the item.
- A test that fails under `bun run test:all` and passes alone two times is a load flake. Say so in the PR. Do not fix
  it in an unrelated change. Known flakes: `tui-misc` (watchdog), `hosts-lock`, `serve.test` (a failed deploy, DD-231),
  `src/hostd/hub/hub.test.ts` (two members of one origin: ENG-1 working times out; a dropped member gets no `hub.leave`).
- If you think that your change causes a flake, run the file alone on your branch and `main` in turns. Do it five
  times each. Compare the failure rates.
- **Caution:** stop only a test run that you started, by its PID. Never `pkill` or `killall` a shared pattern such
  as `scripts/test.sh`. It kills the runs of all other agents on the machine.
- Tests make data with the shared fixtures (`factoryItem` in `src/client/factory/lane-fixture.ts`). They use the harness helpers
  too (`client`, `readBlob`, `sha256`, `commit`, `waitStatus` in `src/hostd/hostd-harness.ts`). Do not write a
  local copy.
