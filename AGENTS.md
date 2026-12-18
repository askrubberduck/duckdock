# duckdock

A Conductor-like TUI that runs Claude Code and Codex sessions on your own SSH hosts. Bun and TypeScript.

## Build and test

Run the tests of the zone that you edited, not the full set:

| Edited                                                              | Run                                       |
| ------------------------------------------------------------------- | ----------------------------------------- |
| `src/app/**`, `src/i18n/**` (design, styles, copy)                  | `bun run test:ui` and `bun run typecheck` |
| `src/tui/**`                                                        | `bun run test:tui`                        |
| `src/hostd/**`                                                      | `bun run test:hostd`                      |
| `src/client/**`, `src/serve/**`, `src/adapters/**`, root `src/*.ts` | the test files that import a changed module: `bun test <files>`. CI runs all of `test:core` |
| More than one zone                                                  | the run of each zone above, never `bun run test` |
| `src/protocol.ts`, `src/protocol/**`, `src/test-setup.ts`, a harness, `package.json`   | `bun run test:all`                        |

- `bun run test` runs all tests but the TUI's tmux tests (`tuiHarness`). `bun run test:slow` runs those.
  `bun run test:all` runs both.
- `package.json` selects tmux tests by name. Name a new `tuiHarness` test `src/tui/tui-*.test.ts`, and no other test.
- Commit only integration, scenario and structural tests. Never commit TDD steps (`.agents/rules/tests.md`).
- A PR runs the tests of its zones. Run one `bun run test:all` only before a release.
- CI (`check.yml`) runs `test:ui` and `test:core` on Ubuntu. hostd and TUI tests run only locally.
- `test`, `test:slow`, `test:all`, `test:tui`, `test:hostd` and `test:core` go through `scripts/test.sh`. It takes a
  machine lock (`flock`, else macOS `lockf`) and waits for the run that holds it.
- **Caution:** run heavy tests only through these scripts. A bare `bun test --parallel` ignores the lock. A bare
  `bun test` of a few named files is light: the core zone's row above uses it.
- Before you finish, run `bun run check` (oxfmt, type-aware oxlint, tsc). `bun run fix` formats and applies safe
  fixes.
- `bun run dist` builds all targets. It needs the OpenTUI native package of each platform:
  install with `bun install --os='*' --cpu='*'`.

## Rules by path

Codex: before you read or edit a file, read each rule whose paths match it. Claude Code: do not read them. It loads
them by itself through the `.claude/rules` link to `.agents/rules`.

| Rule                              | Paths                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.agents/rules/tests.md`          | `**/*.test.{ts,tsx}`, `src/**/*-harness.{ts,tsx}`, `src/**/*-fixture.ts`, `src/test-setup.ts`, `scripts/test.sh`                                                                                                                                                                                            |
| `.agents/rules/sql.md`            | `src/hostd/schema.ts`, `src/hostd/*-store.ts`, `src/hostd/*-store-*.ts`, `src/hostd/db.ts`                                                                                                                                                                                                                                            |
| `.agents/rules/settings.md`       | `src/settings-schema.ts`, `src/hostd/settings.ts`, `src/hostd/settings-layers.ts`                                                                                                                                                                                                                           |
| `.agents/rules/schemas.md`        | `src/*-schema.ts`, `src/mcp.ts`, `src/hostd/server.ts`, `src/hostd/server-*.ts`, `src/protocol/rpc*.ts` |
| `.agents/rules/agent-adapters.md` | `src/adapters/**`, `src/agents.ts`, `src/install-cmd.ts`, `src/hostd/accounts.ts`, `src/hostd/updates.ts`, `src/hostd/usage-scan.ts`, `src/client/native.ts`, `src/native-cmd.ts`, `src/protocol/adapter.ts`, `src/protocol/base.ts` |
| `.agents/rules/composition.md`    | `src/hostd/factory*.ts`, `src/hostd/sessions*.ts`, `src/hostd/server.ts`, `src/client/mock.ts`, `src/client/mock/**`, `src/client/conn.ts`, `src/lifetime.ts`, `src/serve/main.ts`, `src/serve/remote.ts`                                                                                                   |
| `.agents/rules/factory.md`        | `src/hostd/factory*.ts`, `src/hostd/scripts.ts`, `src/client/lane*.ts`, `src/protocol/factory-*.ts`, `src/protocol/rpc-factory.ts`, `src/params-factory-schema.ts`, `src/hostd/server-factory.ts` |
| `.agents/rules/board.md`          | `src/hostd/sessions-board.ts`, `src/hostd/sessions-peers.ts`, `src/client/spawn.ts`, `src/hostd/board-store.ts`, `src/ducks.ts`, `src/client/board*.ts`, `src/client/mock.ts`, `src/client/mock/**`, `src/app/board*.tsx`, `src/app/items/board.ts`, `src/tui/hooks/use-board.ts`, `src/tui/items/board.ts`, `src/protocol/board.ts`, `src/protocol/rpc-board.ts`, `src/params-board-schema.ts`, `src/hostd/server-hub.ts` |
| `.agents/rules/kits-hub.md`       | `src/kit*.ts`, `src/hostd/kits.ts`, `src/hostd/vault.ts`, `src/hostd/secrets.ts`, `src/hostd/hub*.ts`, `src/client/hub*.ts`, `src/client/kit-*.ts`, `src/protocol/kits.ts`, `src/protocol/tracker.ts`, `src/protocol/rpc-kits.ts`, `src/protocol/rpc-hub.ts`, `src/params-kits-schema.ts`, `src/params-hub-schema.ts`, `src/hostd/server-kits.ts`, `src/hostd/server-hub.ts` |
| `.agents/rules/delivery-ops.md`   | `src/hostd/once.ts`, `src/hostd/host-ops.ts`, `src/hostd/sessions-turns.ts`, `src/hostd/trackers.ts`, `src/client/installs.ts`                                                                                                                                                                              |
| `.agents/rules/frontends.md`      | `src/app/**`, `src/tui/**`, `src/i18n/**`, `**/*.tsx`                                                                                                                                                                                                                                                       |
| `.agents/rules/release.md`        | `release/**`, `scripts/release.sh`, `scripts/brew-release.sh`, `.github/workflows/brew.yml`                                                                                                                                                                                                                 |

## Code rules

- `src/protocol.ts` and its modules in `src/protocol/` are the wire contract. Change them first, then all users. A type with a schema changes in its
  schema, and `protocol.ts` re-exports it.
- hostd must not import `src/tui/` (headless hosts). `src/main.ts` loads modes lazily.
- Compatibility covers the previous minor release only. At 0.9.x, a 0.8.x hostd, client, DB row or setting still
  works. Older versions get no guarantee: delete their shims, and dismiss review findings that rest only on them.
  Rollback gets no support. A shim's comment names its release (`before 0.9.0`), so it goes with that minor.
  The factory wire (`factory.*`) gets no compatibility at all (the human, 2026-12-18). The migration converts stored
  items one time.

## Type contracts

- Parse data that crosses a trust boundary one time, at that boundary, with one zod schema. This applies to
  settings, RPC params, MCP tool input, and tracker, gh and agent-adapter JSON. Its type is `z.infer` of the schema,
  never a hand-written type beside it.
- Schemas live in `src/*-schema.ts`. An MCP tool's own input lives in `src/mcp.ts`. `protocol.ts` re-exports the wire
  types.
- The app imports types only: zod must not go into `dist/app`. Parse with `parse` from `src/settings-schema.ts`. Its
  errors read `<path> must be <what>`.
- A module that the app bundles reads nothing untrusted itself. The read and its parse go to the side that does the
  I/O (serve, TUI, hostd). A value that only the app reads (its `localStorage`) or must check before it sends
  (`validOp`, serve's own limits) keeps a zod-free guard.
- After the boundary, trust the type. No `any`, no `as` to skip a check, no shape checks again in handlers. Semantic
  checks (the project exists, the branch is valid) stay in handlers.
- Own data (DB rows, hostd results on the client) gets typed decoders, never runtime checks.
- Brand ids (`SessionId`, `WorkspaceId`, `ProjectId`). `params-schema.ts` brands them where it parses them, and
  a row type or a result type carries them. Only `src/ids.ts` applies a brand without a parse: hostd's minting in
  `db.ts`, the mock's, a client's own composite key, a test's literal. Type an id field or parameter with its brand,
  never `string`. Never use `as` to put a brand in place.
- Shared code branches on an error's `kind` (`isKind(e, 'busy')`), never on its text. A new branch needs a kind in
  `ErrorKind` (`src/protocol/rpc.ts`). hostd throws a `HostError` with it, the wire and each transport carry it, and the
  mock throws it too. Match only the text of an external tool (git, gh, ssh stderr).

## One owner per rule

- A rule lives in one place, and each side imports it. Two copies drift: one gets a fix, the other does not. Before
  you write a helper, a state list or a status word, grep for the one that exists.
- If you find two copies that disagree, do not select one yourself. Ask the human which behaviour is correct. Then pin
  it with a test.
- A rule that hostd and the clients share goes to its module in `src/protocol/`. Examples: the factory line (`LINE`,
  `canMove`), what a place means (`hasPr`, `isOffLine`, `takesWip`…), `landed`, the session predicates `midTurn` and
  `settled`. Keep
  `src/protocol/**` free of zod and node imports, because the app bundles it.
- The order of the factory steps and the goal of each outcome live in `LINE` (`src/protocol/factory-steps.ts`). `nextOf`
  reads them. `canMove` holds only the fixed moves. hostd moves an item only through `advance` or `transition`, which
  checks `reaches`. The mock uses the same functions. Never write a list of places inline, in TypeScript or SQL. Use a
  predicate over the place (`inPlaces` builds the SQL `IN` from one).
- A rule that the app and the TUI share goes to `src/client`. Status words and colours go to `look.ts`, chat state
  (`chatMark`, `waits`, `msg`) to `store.ts`, the factory lane and its needs (`needOf`) to `lane.ts`. The two
  frontends only render.
- Status that hostd derives goes on the wire as a field (`Session.bg`, `FactoryItem.doc`). A client reads the field.
  It does not calculate the status again from raw rows.
- New client state is an eddy domain (`@askrubberduck/eddy`) in the one scope of `src/client/scope.ts`.
  `store.ts` and the frontends' own pollers and `Map`s only shrink. A host's load is `src/client/host-domain.ts`:
  read it through `useHostLoad`, never with your own `host.system` or `host.procs` timer.
- The mock (`src/client/mock.ts`) follows hostd's rules. It imports the shared tables and sets, and refuses what
  hostd refuses.
- A toast is `notify()` (`src/client/notices.ts`), never a list or timer of your own. The notices domain decides
  repeats, replacement and expiry. A toast that a state causes takes a `cause`, and `clear(cause)` runs when the
  state goes.
- The prefs (loadout, labs, language, links, dock.json's switches) are the `prefs` domain
  (`src/client/prefs-domain.ts`). The app fills it from serve's message, the TUI from the files (`src/tui/prefs-feed.ts`).
  Read it with `labOn`, `prefsRead` or `useDomainValue('prefs')`. A frontend never reads the file on render. A TUI
  change goes through `saveLinks`, so the next read sees it.
- A running time renders only through `Elapsed` (`src/app/ui/elapsed.tsx`, TUI `views.tsx`). It ticks on the one
  shared ticker (`src/client/clock.ts`). `timer()` formats a finished duration. Never format a live time from a
  `now` that you keep.
- A value that you keep for a time is a `ttlCache` (`src/cache.ts`, zod- and node-free): `get`/`peek`, the
  single-flight `once` that drops a rejected promise, `clear` by key. Never a `Map` of `{ at, … }`. Use a finite
  `max` only when a cache miss reads the values again. A record that a contract counts on (a dedupe, a
  limit's counter) sweeps by its own ttl alone (`max` `Infinity`, `sweep` on), never by capacity.
- Delete what nothing uses. Grep for dynamic use (``t(`prefix.${x}`)``) first.
  - An export without an importer loses `export`. Then it goes if its file does not use it either.
  - An i18n key without a `t()` goes from both `en.ts` and `ru.ts`.
  - A CSS class without a `className` goes.
  - Generated code that you import one type from does not belong in the repo. Write that type.

## Architecture

- A module has one context. Above ~1.5k lines, or with several unrelated state owners, split it by context. Do not
  make it larger. Put new code into the module that owns its context, not into the composition root.
- An external system is behind a port: an interface with one implementation for each system.
  - Trackers: `TrackerPort` in `src/tickets.ts`, implemented in `src/tickets-linear.ts` and `src/tickets-jira.ts`.
  - Agents: `AdapterFactory` in `src/protocol/adapter.ts`, implemented in `src/adapters/`.
  - Shared code (requests, redaction, cache, errors) stays in the module that owns the port.
  - A new operation is a port method in each implementation, never a `tracker === '…'` or `agent === '…'` branch in
    shared code.
  - A tracker's not-found is the error's `absent` (the port's `absent` for a refusal, set on its own errors too).
    Shared code never matches a tracker's error text.

## Refactors and merges

- A refactor changes no output: the same messages, request order, SQL text, bound values, broadcast order and
  timers. Existing tests pass with their expectations unchanged.
- A behaviour change goes in its own commit and says so in its message. It needs the human's decision.
- Each step is its own PR. It gets an independent review, and runs its zones' tests one time, before the PR. Fix the
  review's findings, or say in the PR why one waits.
- Then `main` can move. Rebase onto it. A clean rebase needs only `bun run check` and a green CI: no second gate, no
  second test run.
- Run the zones' tests again only after you resolve a conflict in code by hand.
- `src/i18n/en.ts` and `ru.ts` merge as a union (`.gitattributes`): two new keys never conflict. Two edits of one key
  keep both lines, and `bun run check` fails on them (TS1117 or a syntax error). Keep one line.
- A semantic conflict can break `main`. The first chat that sees it posts to the feed and fixes it in its own PR.
  Do not revert.
- Agents that work in parallel get disjoint files. Merge their work one at a time.

## Stacked PRs

- A PR that needs another open PR goes on top of it in a GitHub stack. Do not wait for the merge, and do not put
  both steps in one branch. Independent PRs never go into a stack.
- Use `gh stack` (`gh extension install github/gh-stack`). Each layer is one branch `duckdock/<name>`.
- Start with `gh stack init --base main duckdock/<a>`. Add each next layer with `gh stack add duckdock/<b>`.
- `gh stack submit` opens the PRs with the right bases. Each PR body follows "Commits and PRs".
- Read a stack with `gh stack view --short` or `--json`. A plain `gh stack view` is interactive: it waits for keys
  and holds your turn open until the human stops it.
- Each layer is one step: its own review and its zones' tests, as in "Refactors and merges".
- After you change a lower layer, run `gh stack rebase`, then `gh stack push`. Never rebase a layer by hand.
- Merge the whole stack at one time, never layer by layer: `gh stack merge --squash --yes <top PR>`. Each layer
  lands as its own squash commit. First wait for a green CI on every layer.
- "PR, мёрж" on a stack means this whole-stack merge.
- GitHub does not let a bypass merge a whole stack. If the ruleset refuses the merge, post to the feed and tell the
  human. Do not merge the layers one by one.
- After the merge, run `gh stack sync --prune`. It deletes the merged branches.

## Commits and PRs

- The text of a subject, a body and a PR follows "Message text" in the commit-authoring skill. This section adds
  duckdock's own rules.
- A subject is an Angular conventional commit, as in the org's other repos: `type(scope): summary`. Write it
  lowercase and in the imperative, with no period at the end, in at most 72 characters.
- Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  - `feat`: a capability that the human did not have: a command, a page, a setting, a tool, an agent.
  - `fix`: behaviour that is different from the intended one.
  - Polish of an existing capability (layout, look, a moved control) is a `fix`. Copy alone is `chore(i18n)`.
    Select the type by what the human gets, not by the size of the diff.
- The scope is the zone: `app`, `tui`, `hostd`, `factory`, `chat`, `board`, `client`, `serve`, `protocol`, `i18n`,
  `deps`. Two zones are `feat(app,tui)`. A change across the repo has no scope.
- A ticket goes before the PR number: `fix(app): keep a late result visible (DD-180) (#465)`. The squash merge adds
  `(#n)`.
- `!` after the scope (`feat(factory)!: …`) marks a minor release. It takes one of three cases, and the body names it:
  - The human must act after the update: a settings format changed, a feature or a command is gone, data or state is
    lost. The body says `Breaking: <what to do>`. The release notes put it in `## What to do`.
  - A new area that the human did not have: a page, a mode, a workflow, an integration. A new button or option is
    not one.
  - A full rework of an important area (the factory line, the board, the chat layout). A polish of it is not one.
- A behaviour change outside these cases takes no `!`. Its body says `Behaviour change: <what>`, with the human's
  decision.
- The PR title is the subject. The squash makes the PR body the commit body. The body tells what the diff cannot
  show: the intent, the constraints, what stays as is and why. If you tested the behaviour, give what you checked
  and the result. For UI work, add the design line. Do not tell the edits or list the files. Do not write test
  counts or the CI state.
- The message ends with a `Quacked-At: <agents>` trailer that names each AI agent that contributed. Never use
  `Co-Authored-By` for an agent.
- A branch is `duckdock/<name>`. A ticket's branch is `duckdock/dd-<n>`.

## Texts

- Write each text for the human in Simplified Technical English, in Russian too: UI copy, README, release notes, PR
  bodies, agent messages. One idea a sentence, at most 20 words, active voice, the imperative for steps, one term for
  one thing. No filler, no preamble, no recap, no hedging.
- UI copy:
  - Do not repeat what the screen already shows beside the text.
  - A hint says what happens for the human, not how the code does it. Name the one who acts.
  - Use the words that people commonly use for the thing, not a literal translation of the other language.
  - A button or a switch option has one to three words, four at most, plus a name such as a host or a branch. The
    details go to the row's hint: check that it has one.
  - Use the same words in the app and the TUI. Keys are shared: check each `t()` use.
  - Never cut a warning about safety, data loss or a confirmation. Make it shorter, with its condition.
- Chats get the same rule from `STYLE_TEXT.askrubberduck` (`src/hostd/settings-layers.ts`).
- Release notes have their own rules in `.agents/rules/release.md` (the human, 2026-11-24).
- Address the human as "you" («вы»). In the third person, write "the human" («человек»), never "the user" or "the
  owner".
- No emoji, no exclamation marks. Do not write "AI", "smart", "magical", "powerful", "supercharge", "unleash",
  "delightful" or "excited to announce" (duck-brand `BRAND.md`). "Agent" («агент») stays: duckdock runs agents.
- The brand is `duckdock by askrubberduck`: lowercase, one word each.
- Russian copy uses «» quotes. Buttons, labels and headings use sentence case in both languages (the human, 2026-12-11).

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`. All worktrees share the stash stack.
- Push with `git push -u origin HEAD` and open a PR with `--head "$(git branch --show-current)"`. Never type a branch
  name: hostd renames a workspace's placeholder branch after the chat's title, so the session-start name goes stale.

## The human's shorthand

Answer in the human's language (usually Russian).

- "PR, мёрж": push, open a PR, `gh pr merge <n> --squash --admin --match-head-commit <sha>`. The org ruleset lets
  only admins into `main`, so `--admin` is the normal path.
- "без гейта": skip the review gate, but run the tests. "без гейтов и тестов": skip both.
- "гейт только свой": your own review only, no cross-model reviewers.
- "на зелёном": merge when tests and CI pass.
- "релиз": the recipe in `.agents/rules/release.md`.
- "локальная сборка", "скомпилируй локально": only `bun run desktop:build`. No tag, no GitHub release, no brew.
- "в бэклог": `backlog.md` in the human's docs dir. The human's global agent instructions name it. If you do not
  have them, ask.
- "заведи билет": Jira project `DD` through the duckdock MCP `ticket_create`.
- "кодекс закончился": Claude takes the Codex reviewer seats until "кодекс вернулся".
