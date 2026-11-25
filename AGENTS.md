# duckdock

A Conductor-like TUI that runs Claude Code and Codex sessions on your own SSH hosts. Bun and TypeScript.

## Build and test

Run the tests of the zone that you edited, not the full set:

| Edited | Run |
| --- | --- |
| `src/app/**`, `src/i18n/**` (design, styles, copy) | `bun run test:ui` and `bun run typecheck` |
| `src/tui/**` | `bun run test:tui` |
| `src/hostd/**` | `bun run test:hostd` |
| `src/client/**`, `src/serve/**`, `src/adapters/**`, root `src/*.ts` | `bun run test:core` |
| More than one zone | `bun run test` |
| `src/protocol.ts`, `src/test-setup.ts`, a harness, `package.json` | `bun run test:all` |

- `bun run test` runs all tests but the TUI's tmux tests (`tuiHarness`). `bun run test:slow` runs those.
  `bun run test:all` runs both.
- `bun run test` runs files in parallel on half the cores. A worker on each core makes timing tests flaky.
- The two patterns in `package.json` select tests by name. A new `tuiHarness` test is `src/tui/tui-*.test.ts`. No other
  test has this name.
- A PR runs the tests of its zones. Run one `bun run test:all` only before a release.
- CI (`check.yml`) runs `test:ui` and `test:core` on Ubuntu. hostd and TUI tests run only locally.
- `test`, `test:slow`, `test:all`, `test:tui`, `test:hostd` and `test:core` go through `scripts/test.sh`. It takes a
  machine lock (`flock`, else macOS `lockf`) and waits for the run that holds it. Each run starts hostds, tmux and git
  by the hundred.
- **Caution:** run heavy tests only through these scripts. A bare `bun test --parallel` ignores the lock.
- Before you finish, run `bun run check` (oxfmt, type-aware oxlint, tsc). `bun run fix` formats and applies safe
  fixes. Claude Code runs both on each edited file through `.claude/settings.json`.
- `bun run dist` builds all targets. It needs the OpenTUI native package of each platform:
  install with `bun install --os='*' --cpu='*'`.

### Tests

- The wall time is the sum of the files' times over the workers. So cut the cost of each test. Share its setup
  through the harnesses: `src/tui/app-harness.tsx` and `src/tui/tui-harness.ts` for the TUI,
  `src/hostd/hostd-harness.ts` for hostd.
- Test what the App shows or does in-process with `app-harness.tsx` (`src/tui/app-*.test.tsx`). Use tmux only for the
  real terminal: exit code, tty modes, suspend, watchdog, SIGHUP.
- Put a new test in the directory of its zone.
- A `src/app` test that starts a process (hostd, serve, tmux, git, Chrome) moves from `test:ui` to `test:core`. Add it
  to the `--path-ignore-patterns` of `test:ui` and to the paths of `test:core`. `test:ui` stays pure.
- Commit only tests that pin a contract or a regression. Keep TDD steps and tests of implementation details in a
  `__scratch__/` directory beside the code. Git ignores it, and bun runs it. Delete it when the work lands.
- A test waits for a state by the clock (`until`, `waitStatus`), never by a fixed sleep or a count of polls. Use a
  sleep only after that wait, for a thing that must not occur.
- hostd moves on from some states by itself (a reason that a tick clears, an item that a sync drops). Read such a
  state from the journal (`factory.list`'s `log`), not from the item.
- A test that fails under `bun run test:all` and passes alone two times is a load flake. Say so in the PR. Do not fix
  it in an unrelated change. Known flakes: `tui-misc` (watchdog), `hosts-lock`, `serve.test` (a failed deploy),
  `app-board` (DD-231), `hub.test` (two members of one origin: ENG-1 working times out).
- If you think that your change causes a flake, run the file alone on your branch and on `main` in turns. Do it five
  times each, and compare the failure rates.
- **Caution:** stop only a test run that you started, by its PID. Never `pkill` or `killall` a shared pattern such
  as `scripts/test.sh`. It kills the runs of all other agents on the machine.

## Code rules

- `src/protocol.ts` is the wire contract. Change it first, then all its users. A type with a schema changes in its
  schema, and `protocol.ts` re-exports it.
- hostd must not import `src/tui/` (headless hosts). `src/main.ts` loads modes lazily.
- No backward compatibility: one human, always on the latest build. No migrations or shims for old rows, old
  hostd or client versions, rollback or mixed-version moves. Dismiss review findings that rest only on them.
- A retired setting never breaks a thing and never nags (the human, 2026-11-21). Delete its key from the schema.
  The sweep of the saved layers (`createSettings`, `src/hostd/settings.ts`) drops it silently (`unknownKey`). Show no
  error, no warning and no `!` for a key that changes nothing. A key from a repo's file still shows as ignored,
  because that file is a trust boundary.
- A table's schema is its `CREATE TABLE` in a `table()` call (`src/hostd/schema.ts`), one column a line. Add a new
  column there: `table()` adds it to a database that the installed build made. Such a column is a type, at most
  `NOT NULL` with a literal `DEFAULT`. `table()` cannot add a constraint (`UNIQUE`, `REFERENCES`, `CHECK`) or a
  generated column. Do not write `ALTER TABLE` or a backfill by hand.
- SQL that fits on its code line, or on a line of its own, is one string. Longer SQL is a template literal, one
  clause a line. `SELECT … FROM t` of one table stays on one line, and a `WHERE` too while it fits in 120 columns.
  A fragment longer than a line of code is a named `const`.
- oxfmt collapses runs of spaces in JSX text, as HTML does, and the TUI prints them. Write padded text as a string:
  `<text>{'  ⎿  '}{x}</text>`, never `<text>  ⎿  {x}</text>`.
- The TUI's stderr is its screen. Code that the TUI runs never writes to `console` or stderr. A logger that it takes
  is a no-op by default. serve and hostd pass `console.error` themselves.

## Type contracts

- Parse data that crosses a trust boundary one time, at that boundary, with one zod schema. This applies to
  settings, RPC params, MCP tool input, and tracker, gh and agent-adapter JSON. Its type is `z.infer` of the schema,
  never a hand-written type beside it.
- Schemas live in `src/*-schema.ts`. An MCP tool's own input lives in `src/mcp.ts`. `protocol.ts` re-exports the wire
  types.
- The app imports types only: zod must not go into `dist/app`. Parse with `parse` from `src/settings-schema.ts`. Its
  errors read `<path> must be <what>`.
- An agent pick (provider, model, effort, fast) is one `AgentConfig` (`agentConfig` in `src/settings-schema.ts`).
  This applies to the builder, a kind's builder, a pool entry, a role, the loadout's `Slot`, and a gate's model
  (`gateConfig`: claude or typesafe). A layer and a patch replace it whole (`merge`'s `ATOMIC` in
  `src/hostd/settings.ts`). The app edits it with `ModelMenu`, the TUI with `modelPick`.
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
- A new RPC method gets a params schema in `PARAMS` (`src/params-schema.ts`). The `server.ts` dispatch parses it
  before the handler. The method's `Methods` entry is `ParamsOf` of it.
- A new MCP tool's input is a zod schema (its method's params or a pick of `trackerArgs`). It makes the tool's
  `inputSchema` (`z.toJSONSchema`) and parses its arguments. A field that agents see needs a real zod type (`typed`,
  not `rule`). If not, the field drops out of the JSON Schema.
- Shared code branches on an error's `kind` (`isKind(e, 'busy')`), never on its text. A new branch needs a kind in
  `ErrorKind` (`src/protocol.ts`). hostd throws a `HostError` with it, the wire and each transport carry it, and the
  mock throws it too. Match only the text of an external tool (git, gh, ssh stderr).

## One owner per rule

- A rule lives in one place, and each side imports it. Two copies drift: one gets a fix, the other does not. Before
  you write a helper, a state list or a status word, grep for the one that exists.
- If you find two copies that disagree, do not select one yourself. Ask the human which behaviour is correct. Then pin
  it with a test.
- A rule that hostd and the clients share goes to `src/protocol.ts`. Examples: the factory move table (`canMove`),
  the state sets (`GATE`, `RUNNING`, `OFF_LINE`, `HELD`…), `landed`, the session predicates `midTurn` and `settled`. Keep
  `protocol.ts` free of zod and node imports, because the app bundles it.
- A factory item changes state only through hostd's `move()`, which checks `canMove`. Add a new state or edge to the
  table first. Never write a state list inline, in TypeScript or SQL. Use the exported set (`sqlIn` builds an SQL
  `IN` from a constant).
- A rule that the app and the TUI share goes to `src/client`. Status words and colours go to `look.ts`, chat state
  (`chatMark`, `waits`, `msg`) to `store.ts`, the factory lane and its needs (`needOf`) to `lane.ts`. The two
  frontends only render.
- Status that hostd derives goes on the wire as a field (`Session.bg`, `FactoryItem.doc`). A client reads the field.
  It does not calculate the status again from raw rows.
- The mock (`src/client/mock.ts`) follows hostd's rules. It imports the shared tables and sets, and refuses what
  hostd refuses.
- Tests make data with the shared fixtures (`factoryItem` in `src/client/lane-fixture.ts`) and the harness helpers
  (`client`, `readBlob`, `sha256`, `commit`, `waitStatus` in `src/hostd/hostd-harness.ts`). Do not write a local copy.
- A value that you keep for a time is a `ttlCache` (`src/cache.ts`, zod- and node-free): `get`/`peek`, the
  single-flight `once` that drops a rejected promise, `clear` by key. Never a `Map` of `{ at, … }`. Use a finite
  `max` only when a cache miss reads the values again. A record that a contract counts on (a dedupe, a
  limit's counter) sweeps by its own ttl alone (`max` `Infinity`, `sweep` on), never by capacity.
- A command that the factory runs (a check, a test) is a list of the project's `[scripts.run]` names. `runNamed`
  (`src/hostd/scripts.ts`) runs it, with `[scripts.setup]` first in a fresh checkout. Never a shell string in
  `[factory]`.
- Delete what nothing uses. Grep for dynamic use (`` t(`prefix.${x}`) ``) first.
  - An export without an importer loses `export`. Then it goes if its file does not use it either.
  - An i18n key without a `t()` goes from both `en.ts` and `ru.ts`.
  - A CSS class without a `className` goes.
  - Generated code that you import one type from does not belong in the repo. Write that type.

## Architecture

### Modules

- A module has one context. Above ~1.5k lines, or with several unrelated state owners, split it by context. Do not
  make it larger. Put new code into the module that owns its context, not into the composition root.
- An external system is behind a port: an interface with one implementation for each system.
  - Trackers: `TrackerPort` in `src/tickets.ts`, implemented in `src/tickets-linear.ts` and `src/tickets-jira.ts`.
  - Agents: `AdapterFactory` in `src/protocol.ts`, implemented in `src/adapters/`.
  - Shared code (requests, redaction, cache, errors) stays in the module that owns the port.
  - A new operation is a port method in each implementation, never a `tracker === '…'` or `agent === '…'` branch in
    shared code.
  - A tracker's not-found is the error's `absent` (the port's `absent` for a refusal, set on its own errors too).
    Shared code never matches a tracker's error text.
- Per-agent facts live in `AGENT_TRAITS` (`src/agents.ts`, zod- and node-free: hostd and the clients read it), in the
  agent's adapter module, or in a per-agent table in the module that owns the operation. Never in an
  `agent === '…'` branch.
- A new agent is an entry in: `AGENTS` (`src/protocol.ts`), `AGENT_TRAITS`, the five tables of
  `src/adapters/index.ts`, `importers` (`src/adapters/import.ts`, with its module's `importer`), `RESOLVE`
  (`src/hostd/accounts.ts`), `AGENT_INSTALL` (`src/install-cmd.ts`), `AGENT_LATEST` (`src/hostd/updates.ts`),
  `LOGIN_ARGS` (`src/client/native.ts`) and, with transcripts, the scanner in `src/hostd/usage-scan.ts`.
- A role's agent stays `claude` in `src/settings-schema.ts` (`factoryRole`). Its type is that literal.

### Composition roots

hostd's factory and sessions are context modules that a root composes:
- `createFactory` (`src/hostd/factory.ts`) composes seven: `factory-line.ts` (tick, admission, builder and reviewer
  chats, settle, views), `factory-roles.ts` (role chats, questions, disputes, acceptance), `factory-gate.ts` (enqueue,
  intake, the gate's verdicts, class, tracker writes), `factory-product.ts` (product, watch, decide model),
  `factory-release.ts` (PR, status comment, merge, held windows, cut), `factory-lessons.ts`, `factory-metrics.ts`.
  `factory.ts` keeps the item's core (`set`, `move()`, `log`, config) and the startup.
- `createSessions` (`src/hostd/sessions.ts`) composes six: `sessions-turns.ts` (live chats, turns, asks, tasks),
  `sessions-workspaces.ts` (projects, worktrees), `sessions-diff.ts`, `sessions-transfer.ts`, `sessions-peers.ts`,
  `sessions-board.ts` (the project board; its SQL in `board-store.ts`).
- In `createFactory` and `createSessions`, each module owns its state. The other modules get it only through the
  typed `Ctx`, by a call, never by a read of its maps. A new `Ctx` member needs a second module that uses it.
- A composition root (`createFactory`, `createSessions`, the mock's `createMockClient`) builds without a cast. Each
  module is `createX(cx: Deps, mods: () => Ctx)`. It reads `Deps` at construction, and calls other modules only
  through `mods()`, inside a function body.
- The root checks `Deps` with `satisfies`, types the helpers as `Omit<Ctx, keyof Deps>` and builds
  `const cx: Ctx = Object.assign(deps, helpers)`. A handle that only the root uses (timers, stop functions) stays out
  of `Ctx`.
- A root that stops (hostd's `createFactory`, `createSessions`, `server.ts`; serve's `main.ts` and `remote.ts`;
  `conn.ts` for each host) registers its timers and subscriptions in one `lifetime()` (`src/lifetime.ts`), where it
  starts them. Its `stop()` is that lifetime's stop, which runs them newest first. No bare `setInterval` in such a
  root. A stop that must run in another order is one ordered `add`. An async teardown (sessions, scripts, remote
  `stopAll`) stays outside it.
- The mock and the frontends have no stop and live as long as their process. They keep bare timers. React hooks keep
  their `useEffect` cleanups.

### Factory

- Factory persistence lives in `src/hostd/factory-store.ts` (`createFactoryStore`). It owns the schema, the row
  types, the decoders and each query, named by what it means (`itemsIn`, `setItem`, `reholdAll`). The factory
  modules hold no SQL and no table names. They keep the decisions and the `raw.transaction` boundaries. `move()`
  stays in `factory.ts`.
- A factory decision that needs no I/O is a pure function in `src/hostd/factory-policy.ts`. It takes `now` and its
  other inputs as parameters, never calls `Date.now()` itself, and returns the decision. The closure does the
  effects. Test the policy in `factory-policy.test.ts`, without a hostd.

### Board and channels

- Agents talk through their project's board (`sessions-board.ts`), never chat to chat. A post gets to another agent
  only framed as untrusted input. Only a tag of the agent or a reply to its post wakes it. When settled: one post a
  turn, at most `BOARD_DEPTH` wakes deep and `BOARD_WAKES` for each `BOARD_WINDOW_MS`.
- The human chose no gate on posts (2026-11-15). A chat that `session.start` made still waits for the human's
  Deliver of its first task.
- The factory talks to its chats through the board too (`boardFactory`). A factory post tags the chat and the item's
  ticket, goes at once, and is outside the board's limits. The line keeps its fence and counts. A line chat's
  `factory_*` call goes on the board as its post.
- Each chat of the project tags and wakes each other chat, line chats and the human's chats alike (2026-11-17). The
  instructions of each chat carry the board's rules (`boardRules`).
- A reviewer, role or product chat judges on its own. Before its first call, and while the factory's latest message
  to it has no call of its after it, it reads no board and wakes for none. Between its calls it reads only its
  ticket's posts. A judge of no ticket, and a product's judge, read none.
- A builder's wakes wait while the line judges or lands its commit (`TREE_HELD`, `boardHold`). Drop a held wake for a
  reviewer whose item left review without its verdict.
- A turn that a wake started is paid, but it is not a turn of the line's work (`boardTurn`). Line chats that wake
  the human's chats are the human's choice: the frame is the guard.
- A chat's post carries its branch's ticket (`keyOf`). A reply carries its post's labels.
- A chat's name on the board is its handle (`src/ducks.ts`, the human, 2026-11-24): its workspace's breed, else the
  first free breed, with an epithet when held. hostd and the mock assign it by one rule (`handleFor`, `heldHandles`,
  `renamed`).
- Hold a handle while its chat lives, for a week after it leaves, and while the last week's posts name it. Hold
  each chat id too, so a handle never hides an id tag. A rename keeps the old handle as an alias. `tagsIn` reads
  ids, handles and aliases (`chatNames`).
- A chat that comes or goes is a quiet factory post (`CHAT_NOTES`, `boardChat`), but not a workspace review's chat.
  No agent reads it and no count holds it.
- A private channel (`channel.*`, the human, 2026-11-24) belongs to a chat. The chat calls in chats of its project
  and the human, never a judge of the factory.
- A channel's posts get to and wake only its members. A chat reads only its channels (`since` with `reader`). Refuse a tag
  from outside (kind `channel`). A reply stays in its post's channel. `session.read` keeps a channel's turn
  from others (`boardPrivate`).
- The human reads each channel, and posts in one after a call and a join. A member's `@human` calls them. The last
  live chat out, or the human, closes the channel. `inChannel` and `humanIn` (`src/protocol.ts`) are the one
  membership rule.

### Hub and kits

- A hub move is a new epoch (`moveHub`, `src/client/hub.ts`). A member takes a join, a hub's enqueue, release or
  answer only from the connection of the join that it took, in its epoch (`hub-member.ts`). An older epoch gets kind
  `hub`.
- A member with a hub puts a tracker key only with the hub's claim (`hub.ask`), from each path. The hub
  (`hub-line.ts`) decides an origin's claims only when the origin is active in its epoch. `claimFor`
  (`hub-policy.ts`) is the grant rule for hostd and the mock.
- Kits (`src/kit.ts`, `src/kit-schema.ts`) and the vault (`src/hostd/vault.ts`) live on the kits' source: `kitSource`
  (`src/client/kit-look.ts`), the hub if there is one, else `local`.
- One owner for each route. The hub's hostd places on itself and its members (`src/hostd/hub.ts`). The Mac's
  `kitSyncClient` places on the rest. A member takes `kit.apply`, `kit.drop`, `vault.put`, `vault.drop` and a secret
  from vault only from its hub.
- Only `src/hostd/kits.ts` writes a kit's file, one owner for each path. Release a file that the kit found and never
  wrote. Never remove it.
- What a version can run is its `exec` (`execOf`). For install.sh, MCP or frontmatter hooks it is the whole version.
  For tools alone it is their hash. Only `kit.approve` approves one, never a pack, capture, import or edit.
- `kit.edit` builds a version from the one that the editor showed (`editKit`, `src/kit.ts`). Refuse it when a
  newer version is there.
- `src/client/kit-edit.ts` owns the editor's draft, its parts as listed and its save. The app's and the TUI's editors
  render it.
- A library marked `pending` (a hub's move) places, drops and takes nothing until its copy lands.
- The vault and its files do not go into the archive (`hidden`, by device and inode).

### Delivery, ops and once

- A chat message is delivered at least once. `session.deliver` resolves it on the agent's receipt (`Adapter.send`'s
  promise). hostd's start sends a message again if a stop or kill cut it before that. A kill between receipt and
  resolution sends it two times: the human chose that over a lost message.
- A `host.shutdown` with `hold` makes the next start, once, start no chat by itself: no such resend, no board wake,
  and each factory line halted. The human delivers and resumes by hand.
- A host has one queue of ops, owned by hostd (`createHostOps`, `src/hostd/host-ops.ts`; the human, 2026-11-23):
  tool installs and updates (`tool.install`), and kit applies, drops and runs. They run one at a time, and `hostOps`
  tells each client.
- A client runs no install itself. It renders hostd's ops (`src/client/installs.ts`). Only duckdock's own update runs
  on the client: it works with local's hostd off, and it replaces hostd's binary.
- A call whose second run repeats an effect is a `ONCE` method (`src/protocol.ts`). Its params take `rid`.
- `src/hostd/once.ts` runs a rid once and keeps its row `retentionDays` (a host setting, default off; `off` keeps it
  for good). A sync run's writes and its done share one transaction.
- A run that waits for an effect is running until done. After a restart it is unknown: its retry gets kind
  `unknown` and runs nothing.
- An agent's `ticket_create` and `ticket_comment` take their own `rid` (`src/hostd/trackers.ts`), never a dedupe by
  content.

### Frontends

- A frontend `App` composes. It does not build lists. A menu or palette builder is a function
  `(model, actions) => Item[]` in `src/tui/items/` or `src/app/items/`. Test it with fake actions. It calls no hooks.
  Pass the values that the callbacks need. Do not capture `App` state.
- No shared model bag. Each module (pane, menu, act group, render function) owns its `Model`/`Actions` (or `Deps`)
  type. `App` passes each module a literal of only what it reads, built once for each render.
- App derives its state in hooks, one for each concern (`src/app/hooks/`: `useWorkspace`, `useChat`,
  `useWorkspaceGit`, `useSidebar`…). A factory takes the hooks' results spread in, typed as
  `Pick<ReturnType<typeof useX>, …>`.
- Act groups (`src/app/acts/`) and menu sets whose builders call each other (`sidebarMenus`) are factories of their
  deps. App keeps no wrapper that only forwards. Its state, the effects that must keep their place, short
  derivations and the composition stay in it.
- The TUI's `App` (`src/tui/main.tsx`) calls its hooks in the order that their effects run, composes and renders.
  `src/tui/hooks/` holds one concern for each hook (`useNav`, `useChat`, `useComposer`, `useKeys`…). A hook returns
  only what its callers read.
- The key bindings' acts are factories by context (`acts-nav.ts`, `acts-ws.ts`, `acts-chat.ts`, joined in
  `acts.ts`). The screen is plain render functions in `src/tui/screen/`. The shared components are `views.tsx`
  (palette, marks, `Click`), `panel.tsx`, `transcript.tsx`, `cards.tsx` and `popup.tsx`.
- In the TUI, each module also owns its `Model` type, picks of the hook results that it reads (`Pick<Nav, …>`). `App`
  passes it literals of only those (a builder: model and actions).
- A hook that calls a thing composed further down (a cycle that the effects' order fixes) takes it as a `late` arrow.

## Refactors and merges

- A refactor changes no output: the same messages, request order, SQL text, bound values, broadcast order and
  timers. Existing tests pass with their expectations unchanged.
- A behaviour change goes in its own commit and says so in its message. It needs the human's decision.
- Each step is its own PR. It gets an independent review, and runs its zones' tests on the rebased branch before the
  merge. Fix the review's findings, or say in the PR why one waits.
- Then `main` can move. If its new commits touch none of the PR's files or what they use, merge as is: no second
  gate, no second run. A harness, `src/test-setup.ts`, `package.json` or `scripts/test.sh` always counts as
  used.
- Agents that work in parallel get disjoint files. Merge their work one at a time. Rebase each onto the new `main`
  before its test run.
- Merge only a branch whose test run was on the current `main`. If `main` moved, rebase and run again, or show that
  no file overlaps.

## Commits and PRs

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
- The release commit is `chore(release): X.Y.Z`. `scripts/release.sh` writes it.
- The PR title is the subject. The squash makes the PR body the commit body. The body tells what the diff cannot
  show: the intent, the constraints, what stays as is and why. Then come `Tests: <command> <pass> pass, <fail> fail`,
  the CI state as it is, and for UI work the design line. Do not tell the edits or list the files.
- The message ends with a `Quacked-At: <agents>` trailer that names each AI agent that contributed. Never use
  `Co-Authored-By` for an agent.
- A branch is `duckdock/<name>`. A ticket's branch is `duckdock/dd-<n>`.

## Texts

- Write each text for the human in Simplified Technical English, in Russian too: UI copy, README, release notes, PR
  bodies, agent messages. One idea a sentence, at most 20 words, active voice, the imperative for steps, one term for
  one thing. No filler, no preamble, no recap, no hedging.
- Chats get the same rule from `STYLE_TEXT.askrubberduck` (`src/hostd/settings.ts`).
- Release notes have their own rules in `docs/release.md` (the human, 2026-11-24).
- Address the human as "you" («вы»). In the third person, write "the human" («человек»), never "the user" or "the
  owner".
- No emoji, no exclamation marks. Do not write "AI", "smart", "magical", "powerful", "supercharge", "unleash",
  "delightful" or "excited to announce" (duck-brand `BRAND.md`). "Agent" («агент») stays: duckdock runs agents.
- The brand is `duckdock by askrubberduck`: lowercase, one word each.
- Russian copy uses «» quotes. Buttons and headings keep their present case in both languages.

## Release

Before a release or its notes, read `docs/release.md`.

## UI work

- Design first, in the one OpenDesign project `duckdock`. Never make a project for each task. After the change
  lands, update the design to agree with what shipped.
- A feature lands in the app (`src/app`), the TUI (`src/tui`) and both `src/i18n/{en,ru}.ts`, unless the human
  limits it to one.
- Conductor is a reference, not a template.

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`. All worktrees share the stash stack.

## The human's shorthand

Answer in the human's language (usually Russian).

- "PR, мёрж": push, open a PR, `gh pr merge <n> --squash --admin --match-head-commit <sha>`. The org ruleset lets
  only admins into `main`, so `--admin` is the normal path.
- "без гейта": skip the review gate, but run the tests. "без гейтов и тестов": skip both.
- "гейт только свой": your own review only, no cross-model reviewers.
- "на зелёном": merge when tests and CI pass.
- "релиз": the recipe in `docs/release.md`.
- "локальная сборка", "скомпилируй локально": only `bun run desktop:build`. No tag, no GitHub release, no brew.
- "в бэклог": `backlog.md` in the human's docs dir. The human's global agent instructions name it. If you do not
  have them, ask.
- "заведи билет": Jira project `DD` through the duckdock MCP `ticket_create`.
- "кодекс закончился": Claude takes the Codex reviewer seats until "кодекс вернулся".
