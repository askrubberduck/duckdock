---
paths:
  - "**/*.test.{ts,tsx}"
  - "src/**/*-harness.{ts,tsx}"
  - "src/**/*-fixture.ts"
  - "src/test-setup.ts"
  - "scripts/test.sh"
---
# Tests

- Cut the cost of each test: the wall time is the sum of all files. Share setup through the harnesses: `src/tui/app-harness.tsx` and `src/tui/tui-harness.ts` for the TUI,
  `src/hostd/hostd-harness.ts` for hostd.
- `test:hostd` runs with `--no-isolate`: a worker keeps its modules and `globalThis` across its files. Put back what
  a file changes, in `afterAll`: env (`setEnv` in `src/test-hostd.ts`), `mock.module`, `limits`, stubs.
- Test what the App shows or does in-process with `app-harness.tsx` (`src/tui/app-*.test.tsx`). Use tmux only for the
  real terminal: exit code, tty modes, suspend, watchdog, SIGHUP.
- Put a new test in the directory of its zone.
- A `src/app` test that starts a process (hostd, serve, tmux, git, Chrome) moves from `test:ui` to `test:core`. Add it
  to the `--path-ignore-patterns` of `test:ui` and to the paths of `test:core`. `test:ui` stays pure.
- Commit only three kinds of test (the human, 2026-11-28). Existing tests of other kinds go in the test
  overhaul campaign.
  - An integration test runs the real thing: hostd, serve, git, ssh, a recorded agent stream.
  - A scenario walks one real flow through hostd, serve, the app harness or the mock. Its steps carry the state
    over. The mock counts as real because it follows hostd's rules.
  - A structural test is one table over the whole case set of a shared rule: a `protocol.ts` table, a
    `src/client` rule, a schema at its boundary, a `factory-policy.ts` decision, an item builder.
- Each test pins a contract or a named regression. A regression test names its bug or ticket.
- Never commit TDD steps, or tests of one helper, formatter, width, copy, CSS, threshold or constant. Keep them
  in a `__scratch__/` directory beside the code. Git ignores it, and bun runs it. Delete it when the work lands.
  A ticket's acceptance criteria do not override this rule.
- Test a rule that the app and the TUI share once, in `src/client`. Each frontend keeps one render scenario of it.
- An integration test or a scenario takes its inputs from the real producer: hostd's own results
  (`factory.list`, the mock), recorded agent turns, the tool's real output format. Do not hand-build a state that
  hostd never produces. A structural table may hand-build its inputs.
- A review rejects a test of another kind.
- A test waits for a state by the clock (`until`, `waitStatus`), never by a fixed sleep or a count of polls. After
  that wait, for a thing that must not occur, wait for the factory's own runs (`aTick`, `polls(n)` in
  `hostd-harness.ts`), or advance fake timers (`jest.advanceTimersByTime`). Use a sleep only for a timer that neither
  reaches, and size it to that timer.
- Never use `expect(promise).rejects` or `.resolves` while this process reads a child's pipe (a hub's ssh, a bridge, an
  adapter). Bun runs the event loop inside the matcher, and an event of the pipe can be lost. Await the promise first,
  then check its value or its error.
- A hostd interval that a test waits past is a field of `limits` (`src/hostd/limits.ts`), set short in
  `src/test-setup.ts`. Never a constant that a test must outwait.
- hostd moves on from some states by itself (a reason that a tick clears, an item that a sync drops). Read such a
  state from the journal (`factory.list`'s `log`), not from the item.
- A test that fails under `bun run test:all` and passes alone two times is a load flake. Say so in the PR. Do not fix
  it in an unrelated change. Known flakes: `tui-misc` (watchdog), `hosts-lock`, `serve.test` (a failed deploy, DD-231),
  `hub.test` (two members of one origin: ENG-1 working times out).
- If you think that your change causes a flake, run the file alone on your branch and on `main` in turns. Do it five
  times each, and compare the failure rates.
- **Caution:** stop only a test run that you started, by its PID. Never `pkill` or `killall` a shared pattern such
  as `scripts/test.sh`. It kills the runs of all other agents on the machine.
- Tests make data with the shared fixtures (`factoryItem` in `src/client/lane-fixture.ts`) and the harness helpers
  (`client`, `readBlob`, `sha256`, `commit`, `waitStatus` in `src/hostd/hostd-harness.ts`). Do not write a local copy.
