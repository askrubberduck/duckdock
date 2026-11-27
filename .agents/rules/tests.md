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
- A hostd test file takes one hostd for all its tests: `const h = shared()` in `hostd-harness.ts`, then `h.client()`,
  `h.use(factory)`, `h.line()`. After each test the harness removes every project and wipes the DB. It fails the test
  that leaves a chat or a workspace, or a project that it cannot remove. Give a test its own hostd only for these
  cases: a restart, a stop, a kill, its own home, two hostds, a `limits` field that hostd reads at start. For such a
  test, call `start()`, or `h.alone()` before `h.line()`.
- On `shared()`, do not change what hostd reads at start. Change only what it reads at each use: `fetch`, `PATH`,
  settings through RPC, a `limits` field read at each use. A stub lives for its file only: put it back in `afterAll`.
- Under `--parallel`, bun runs each file with fresh modules and a fresh `globalThis` (bun 1.4.5). One hostd cannot
  serve two files.
- Test what the App shows or does in-process with `app-harness.tsx` (`src/tui/app-*.test.tsx`). Use tmux only for the
  real terminal: exit code, tty modes, suspend, watchdog, SIGHUP.
- Put a new test in the directory of its zone.
- A `src/app` test that starts a process (hostd, serve, tmux, git, Chrome) moves from `test:ui` to `test:core`. Add it
  to the `--path-ignore-patterns` of `test:ui` and to the paths of `test:core`. `test:ui` stays pure.
- Commit only tests that pin a contract or a regression. Keep TDD steps and tests of implementation details in a
  `__scratch__/` directory beside the code. Git ignores it, and bun runs it. Delete it when the work lands.
- A test waits for a state by the clock (`until`, `waitStatus`), never by a fixed sleep or a count of polls. After
  that wait, for a thing that must not occur, wait for the factory's own runs (`aTick`, `polls(n)` in
  `hostd-harness.ts`), or advance fake timers (`jest.advanceTimersByTime`). Use a sleep only for a timer that neither
  reaches, and size it to that timer.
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
