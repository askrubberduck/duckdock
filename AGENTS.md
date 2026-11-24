# duckdock

Conductor-like TUI for running Claude Code / Codex sessions on own SSH hosts. Bun + TypeScript.

- `src/protocol.ts` is the wire contract; change it first, then all users. A type with a schema
  (below) changes in its schema; `protocol.ts` re-exports it.
- `bun run test` runs tests, files in parallel on half the cores (a worker per core flakes timing
  tests), all but the TUI's tmux tests (`tuiHarness`): `bun run test:slow` runs those, `bun run
  test:all` both in one run. The two patterns in `package.json` select by name: a new `tuiHarness`
  test is `src/tui/tui-*.test.ts`, and no other test is named so. The wall time is the files'
  summed time over the workers, so a test's own cost is what to cut: share its setup through the
  harnesses (`src/tui/app-harness.tsx` and `src/tui/tui-harness.ts` for the TUI,
  `src/hostd/hostd-harness.ts`). Test what the App renders or does in-process (`app-harness.tsx`,
  `src/tui/app-*.test.tsx`); tmux only for the real terminal: exit code, tty modes, suspend,
  watchdog, SIGHUP.
  `bun run dist` builds all targets; it needs every platform's OpenTUI native package, so install
  with `bun install --os='*' --cpu='*'`.
- Run the zone you edited, not the full set:
  - `src/app/**`, `src/i18n/**` (design, styles, copy): `bun run test:ui` and `bun run typecheck`.
  - `src/tui/**`: `bun run test:tui`.
  - `src/hostd/**`: `bun run test:hostd`.
  - `src/client/**`, `src/serve/**`, `src/adapters/**`, root `src/*.ts`: `bun run test:core`.
  - More than one zone: `bun run test`. `src/protocol.ts`, `src/test-setup.ts`, a harness or
    `package.json`: `bun run test:all`.
  - A PR runs its zones' tests. One `bun run test:all` runs only before a release.
  - CI (`check.yml`) runs `test:ui` and `test:core` on Ubuntu. hostd and TUI tests run only locally.
  - Put a new test in its zone's directory. A `src/app` test that spawns a process (hostd, serve,
    tmux, git, Chrome) moves from `test:ui` to `test:core`: add it to the `--path-ignore-patterns` of
    `test:ui` and to the paths of `test:core`. `test:ui` stays pure.
  - Commit only tests that pin a contract or a regression. Keep TDD steps and tests of
    implementation details in a `__scratch__/` directory beside the code: git ignores it, bun
    runs it. Delete it when the work lands.
- Before you finish: `bun run check` (oxfmt, oxlint type-aware, tsc); `bun run fix` formats and applies safe fixes.
  Claude Code runs both on each edited file through `.claude/settings.json`.
- oxfmt collapses runs of spaces in JSX text, as HTML would; the TUI prints them. Write padded text as a string:
  `<text>{'  ⎿  '}{x}</text>`, never `<text>  ⎿  {x}</text>`.
- `test`, `test:slow`, `test:all`, `test:tui`, `test:hostd` and `test:core` go through
  `scripts/test.sh`: it takes a machine lock (`flock`, else macOS `lockf`) and waits for the run that holds it, because each run spawns
  hostds, tmux and git by the hundred. Run heavy tests only through these scripts, never a bare
  `bun test --parallel`: that one ignores the lock.
- hostd must not import `src/tui/` (headless hosts); `src/main.ts` loads modes lazily.
- No backward compatibility: one human, always on the latest build. No migrations or shims for old
  rows, old hostd/client versions, rollback or mixed-version moves; dismiss review findings that rest
  only on them.
- A retired setting never breaks anything and never nags (the human, 2026-11-21). Delete its key from the
  schema; the saved layers' sweep (`createSettings`, `src/hostd/settings.ts`) drops it silently
  (`unknownKey`). No error, no warning, no `!` for a key that changes nothing. A key from a repo's file still
  shows as ignored: that file is a trust boundary.
- A table's schema is its `CREATE TABLE` in a `table()` call (`src/hostd/schema.ts`), one column a
  line. A new column goes there: `table()` adds it to a database the installed build made. Such a
  column is a type, at most `NOT NULL` with a literal `DEFAULT`: `table()` cannot add a constraint
  (`UNIQUE`, `REFERENCES`, `CHECK`) or a generated column. No `ALTER TABLE` or backfill by hand.
- SQL that fits on its code line, or on a line of its own, is one string. Longer SQL is a template
  literal, one clause a line: `SELECT … FROM t` of one table stays one line, a `WHERE` too while it
  fits in 120 columns. A fragment that takes more than a line of code is a named `const`.

## Type contracts

- Data crossing a trust boundary is parsed once, at that boundary, by one zod schema: settings,
  RPC params, MCP tool input, tracker, gh and agent-adapter JSON. Its type is `z.infer` of the
  schema, never a hand-written type beside it.
- Schemas live in `src/*-schema.ts` (an MCP tool's own input in `src/mcp.ts`); `protocol.ts`
  re-exports the wire types. The app imports types only: zod must not enter `dist/app`. Parse with
  `parse` from `src/settings-schema.ts`: its errors read `<path> must be <what>`.
- An agent pick (provider, model, effort, fast) is one `AgentConfig` (`agentConfig` in
  `src/settings-schema.ts`): the builder, a kind's builder, a pool entry, a role, the loadout's
  `Slot`, and a gate's model (`gateConfig`: claude or typesafe). A layer and a patch replace it
  whole (`merge`'s `ATOMIC` in `src/hostd/settings.ts`). The app edits it with `ModelMenu`, the
  TUI with `modelPick`.
- A module the app bundles reads nothing untrusted itself: the read and its parse go to the side
  that does the I/O (serve, TUI, hostd). What the app alone reads (its `localStorage`) or must
  check before sending (`validOp`, serve's own limits) keeps a zod-free guard.
- Past the boundary, trust the type: no `any`, no `as` to skip a check, no shape re-checks in
  handlers. Semantic checks (the project exists, the branch is valid) stay in handlers.
- Own data (DB rows, hostd results on the client) gets typed decoders, never runtime checks.
- Ids are branded (`SessionId`, `WorkspaceId`, `ProjectId`): `params-schema.ts` brands them where
  it parses them, a row type or a result type carries them, and only `src/ids.ts` applies a brand
  without a parse (hostd's minting in `db.ts`, the mock's, a client's own composite key, a test's
  literal). Type an id field or parameter with its brand, never `string`, and never `as` one into
  place.
- A new RPC method gets a params schema in `PARAMS` (`src/params-schema.ts`); `server.ts` dispatch
  parses it before the handler, and the method's `Methods` entry is `ParamsOf` of it.
- A new MCP tool's input is a zod schema (its method's params or a pick of `trackerArgs`): it makes
  the tool's `inputSchema` (`z.toJSONSchema`) and parses its arguments. A field agents see needs a
  real zod type (`typed`, not `rule`), or it drops out of the JSON Schema.
- Shared code branches on an error's `kind` (`isKind(e, 'busy')`), never on its text. A new branch
  needs a kind in `ErrorKind` (`src/protocol.ts`): hostd throws a `HostError` with it, the wire
  and every transport carry it, the mock throws it too. Only an external tool's text (git, gh,
  ssh stderr) may still be matched.

## One owner per rule

- A rule lives in one place; every side imports it. Before you write a helper, a state list or a
  status word, grep for the one that exists. Two copies drift: one gets a fix, the other does not.
- A rule hostd and the clients share goes to `src/protocol.ts`: the factory move table
  (`canMove`), the state sets (`GATE`, `RUNNING`, `OFF_LINE`, `HELD`…), `landed`, and the session
  predicates `midTurn` and `settled`. Keep `protocol.ts` free of zod and node imports: the app
  bundles it.
- A factory item changes state only through hostd's `move()`, which checks `canMove`. A new state
  or edge goes into the table first. Never write a state list inline, in TypeScript or SQL: use the
  exported set (`sqlIn` builds an SQL `IN` from a constant).
- A rule the app and the TUI share goes to `src/client`. Status words and colours go to `look.ts`,
  chat state (`chatMark`, `waits`, `msg`) to `store.ts`, the factory lane and its needs (`needOf`) to
  `lane.ts`. The two frontends only render.
- Status that hostd derives goes on the wire as a field (`Session.bg`, `FactoryItem.doc`). A client
  reads the field. It does not compute the status again from raw rows.
- The mock (`src/client/mock.ts`) follows hostd's rules: it imports the shared tables and sets and
  refuses what hostd refuses.
- Tests build data with the shared fixtures (`factoryItem` in `src/client/lane-fixture.ts`) and the
  harness helpers (`client`, `readBlob`, `sha256`, `commit`, `waitStatus` in
  `src/hostd/hostd-harness.ts`). Do not write a local copy of them.
- A value kept for a while is a `ttlCache` (`src/cache.ts`, zod- and node-free): `get`/`peek`, the
  single-flight `once` that drops a rejected promise, `clear` by key. Never a `Map` of `{ at, … }`.
  A finite `max` only on a cache of values read again on a miss; a record a contract counts on (a dedupe, a
  limit's counter) sweeps by its own ttl alone (`max` `Infinity`, `sweep` on), never by capacity.
- A command the factory runs (a check, a test) is a list of the project's `[scripts.run]` names, run by
  `runNamed` (`src/hostd/scripts.ts`), with `[scripts.setup]` first in a fresh checkout. Never a shell
  string in `[factory]`.
- When you find two copies that disagree, do not choose one yourself. Ask the human which
  behaviour is right, then pin it with a test.
- Delete what nothing uses: an export without an importer loses `export`, then goes if its file
  does not use it either; an i18n key without a `t()` goes from both `en.ts` and `ru.ts`; a CSS
  class without a `className` goes. Grep for dynamic use (`` t(`prefix.${x}`) ``) first.
  Generated code you import one type from does not belong in the repo: write that type.

## Architecture

- A module has one context. Above ~1.5k lines or with several unrelated state owners, split it by
  context; do not grow it. New code goes into the module that owns its context, not into the
  composition root.
- An external system sits behind a port: an interface with one implementation per system. Trackers:
  `TrackerPort` in `src/tickets.ts`, implemented in `src/tickets-linear.ts` and
  `src/tickets-jira.ts`. Agents: `AdapterFactory` in `src/protocol.ts`, implemented in
  `src/adapters/`. Shared code (requests, redaction, cache, errors) stays in the module that owns the
  port. A new operation is a port method in each implementation, never a `tracker === '…'` or
  `agent === '…'` branch in shared code. A tracker's not-found is the error's `absent` (the port's
  `absent` for a refusal, set on its own errors too); shared code never matches a tracker's error text.
- A hub move is a new epoch (`moveHub`, `src/client/hub.ts`). A member takes a join, a hub's enqueue,
  release or answer only from the connection of the join it took, in its epoch (`hub-member.ts`); an
  older epoch gets kind `hub`. A member with a hub puts a tracker key only with the hub's claim
  (`hub.ask`), from every path. The hub (`hub-line.ts`) decides an origin's claims only once the origin
  is active in its epoch; `claimFor` (`hub-policy.ts`) is the grant rule for hostd and the mock.
- Kits (`src/kit.ts`, `src/kit-schema.ts`) and the vault (`src/hostd/vault.ts`) live on the kits' source:
  `kitSource` (`src/client/kit-look.ts`), the hub if there is one, else `local`. One owner a route: the hub's
  hostd places on itself and its members (`src/hostd/hub.ts`), the Mac's `kitSyncClient` on the rest; a member
  takes `kit.apply`, `kit.drop`, `vault.put`, `vault.drop` and a secret from vault only from its hub. A kit's file is
  written by `src/hostd/kits.ts` alone, one owner a path; a file the kit found and never wrote is released, never
  removed. What a version may run is its `exec` (`execOf`: install.sh, MCP or frontmatter hooks: the whole
  version; tools alone: their hash): only `kit.approve` approves one, never a pack, capture, import or edit.
  `kit.edit` builds a version from the one the editor showed (`editKit`, `src/kit.ts`), refused once a newer one is
  there. The editor's draft, its parts as listed and its save are `src/client/kit-edit.ts`: the app's
  and the TUI's editors render it. A library marked `pending` (a hub's move) places, drops and takes nothing till its copy lands. Neither the vault nor its
  files go into the archive (`hidden`, by device and inode).
- Agents talk through their project's board (`sessions-board.ts`), never chat to chat. A post reaches
  another agent only framed as untrusted input, and only a tag of it or a reply to its post wakes it:
  once settled, one post a turn, at most `BOARD_DEPTH` wakes deep and `BOARD_WAKES` per
  `BOARD_WINDOW_MS`. The human chose no gate on posts (2026-11-15). A chat `session.start` made
  still waits for the human's Deliver of its first task.
  The factory talks to its chats through the board too (`boardFactory`): a factory post tagging the
  chat and the item's ticket, sent at once, outside the board's limits; the line keeps its fence and
  counts. A line chat's `factory_*` call goes on the board as its post. Every chat of the project
  tags and wakes every other, line chats and the human's alike (2026-11-17), and every chat's
  instructions carry the board's rules (`boardRules`). A reviewer, role or product chat judges on its
  own: before its first call, and while the factory's latest message to it has no call of its after
  it, it reads no board and wakes for none; between its calls it reads its ticket's posts alone (a
  judge of no ticket, a product's, none). A builder's wakes wait while the line judges or lands its
  commit (`TREE_HELD`, `boardHold`); one held for a reviewer whose item left review without its verdict is dropped. A turn a wake started is paid but no turn of the line's work
  (`boardTurn`). Line chats waking the human's chats is the human's choice: the frame is the guard.
  A chat's post carries its branch's ticket (`keyOf`), and a reply its post's labels.
- A chat's name on the board is its handle (`src/ducks.ts`, the human, 2026-11-24): its workspace's breed, else
  the first free one, an epithet when held. hostd and the mock assign it by one rule (`handleFor`,
  `heldHandles`, `renamed`). A handle is held while its chat lives, a week after it leaves, and while
  the last week's posts name it; every chat id is held too, so a handle never shadows an id tag. A
  rename keeps the old handle as an alias. `tagsIn` reads ids, handles and aliases (`chatNames`).
  A chat coming or going is a quiet factory post (`CHAT_NOTES`, `boardChat`), a workspace review's
  chat excepted; no agent reads it and no count holds it.
- A private channel (`channel.*`, the human, 2026-11-24) is a chat's: it calls chats of its project
  and the human in, never a judge of the factory. Its posts reach and wake its members alone: a
  chat reads only its channels (`since` with `reader`), a tag outside is refused (kind `channel`),
  a reply stays in its post's channel, and `session.read` keeps a channel's turn from others
  (`boardPrivate`). The human reads every channel and posts in one once called and joined; a
  member's `@human` calls them. The last live chat out, or the human, closes it. `inChannel` and
  `humanIn` (`src/protocol.ts`) are the one membership rule.
- A chat message is delivered at least once. `session.deliver` resolves it on the agent's receipt
  (`Adapter.send`'s promise), and hostd's start sends again one a stop or kill cut before that. A kill
  between receipt and resolution sends it twice: the human chose that over a lost message. A
  `host.shutdown` with `hold` makes the next start, once, start no chat by itself: no such resend,
  no board wake, and every factory line halted; the human delivers and resumes by hand.
- A host has one queue of ops, owned by hostd (`createHostOps`, `src/hostd/host-ops.ts`; the human,
  2026-11-23): tool installs and updates (`tool.install`) and kit applies, drops and runs, one at a
  time, every client told by `hostOps`. A client runs no install itself; it renders hostd's ops
  (`src/client/installs.ts`). Only duckdock's own update runs on the client: it works with local's
  hostd off, and it replaces hostd's binary.
- A call whose second run repeats an effect is a `ONCE` method (`src/protocol.ts`); its params take
  `rid`. `src/hostd/once.ts` runs a rid once and keeps its row `retentionDays` (a host setting,
  default off; `off` keeps it for good). A sync run's writes and its done share one transaction. A
  run awaiting an effect is running till done; after a restart it is unknown, and its retry gets
  kind `unknown` and runs nothing. An agent's `ticket_create` and `ticket_comment` take their own
  `rid` (`src/hostd/trackers.ts`), never a dedupe by content.
- Per-agent facts live in `AGENT_TRAITS` (`src/agents.ts`, zod- and node-free: hostd and the clients
  read it), in the agent's adapter module, or in a per-agent table in the module that owns the
  operation; never in an `agent === '…'` branch. A new agent is an entry in `AGENTS`
  (`src/protocol.ts`), `AGENT_TRAITS`, the five tables of `src/adapters/index.ts`, `importers`
  (`src/adapters/import.ts`, with its module's `importer`), `RESOLVE` (`src/hostd/accounts.ts`),
  `AGENT_INSTALL` (`src/install-cmd.ts`), `AGENT_LATEST` (`src/hostd/updates.ts`), `LOGIN_ARGS`
  (`src/client/native.ts`) and, with transcripts, the scanner in `src/hostd/usage-scan.ts`. A role's
  agent stays `claude` in `src/settings-schema.ts` (`factoryRole`): its type is that literal.
- Factory persistence lives in `src/hostd/factory-store.ts` (`createFactoryStore`). It owns the
  schema, the row types, the decoders and every query, named by what it means (`itemsIn`,
  `setItem`, `reholdAll`). The factory modules hold no SQL and no table names. They keep the
  decisions and the `raw.transaction` boundaries; `move()` stays in `factory.ts`.
- A factory decision that needs no I/O is a pure function in `src/hostd/factory-policy.ts`. It takes
  `now` and its other inputs as parameters, never calls `Date.now()` itself, and returns the
  decision. The closure performs the effects. Test the policy in `factory-policy.test.ts`, without a
  hostd.
- The hostd factory is seven context modules that `createFactory` (`src/hostd/factory.ts`) composes:
  `factory-line.ts` (tick, admission, builder and reviewer chats, settle, views), `factory-roles.ts`
  (role chats, questions, disputes, acceptance), `factory-gate.ts` (enqueue, intake, the gate's
  verdicts, class, tracker writes), `factory-product.ts` (product, watch, decide model),
  `factory-release.ts` (PR, status comment, merge, held windows, cut), `factory-lessons.ts`,
  `factory-metrics.ts`. `factory.ts` keeps the item's core (`set`, `move()`, `log`, config) and the
  startup. Each module owns its state. The others reach it only through the typed `Ctx`, by a call,
  never by reading its maps. A new `Ctx` member needs a second module that uses it.
- hostd sessions are six context modules that `createSessions` (`src/hostd/sessions.ts`) composes:
  `sessions-turns.ts` (live chats, turns, asks, tasks), `sessions-workspaces.ts` (projects,
  worktrees), `sessions-diff.ts`, `sessions-transfer.ts`, `sessions-peers.ts`, `sessions-board.ts`
  (the project board; its SQL in `board-store.ts`). Each owns its state.
  The others reach it only through the typed `Ctx`, by a call, never by reading its maps. A new
  `Ctx` member needs a second module that uses it.
- A composition root (`createFactory`, `createSessions`, the mock's `createMockClient`) builds
  without a cast. Each module is `createX(cx: Deps, mods: () => Ctx)`: it reads `Deps` at
  construction and calls other modules only through `mods()`, inside a function body. The root checks
  `Deps` with `satisfies`, types the helpers as `Omit<Ctx, keyof Deps>` and builds
  `const cx: Ctx = Object.assign(deps, helpers)`. A handle that only the root uses (timers, stop
  functions) stays out of `Ctx`.
- A composition root that stops (hostd's `createFactory`, `createSessions`, `server.ts`; serve's
  `main.ts` and `remote.ts`; `conn.ts` per host) registers its timers and subscriptions in one
  `lifetime()` (`src/lifetime.ts`) where it starts them; its `stop()` is that lifetime's stop, which
  runs them newest first. No bare `setInterval` in such a root. A stop that must run in another order
  is one ordered `add`; an async teardown (sessions, scripts, remote `stopAll`) stays outside it. The
  mock and the frontends have no stop and live as long as their process: they keep bare timers.
  React hooks keep their `useEffect` cleanups.
- A frontend `App` composes. It does not build lists. A menu or palette builder is a function
  `(model, actions) => Item[]` in `src/tui/items/` or `src/app/items/`, tested with fake actions. It
  calls no hooks. Pass the values the callbacks need; do not capture `App` state.
- No shared model bag. Each app module (pane, menu, act group, render function) owns its `Model`/
  `Actions` (or `Deps`) type. App derives its state in hooks per concern (`src/app/hooks/`:
  `useWorkspace`, `useChat`, `useWorkspaceGit`, `useSidebar`…) and passes each module a literal of
  just what it reads, built once per render; a factory takes the hooks' results spread in, typed
  as `Pick<ReturnType<typeof useX>, …>`. Act groups (`src/app/acts/`) and menu sets whose builders
  call each other (`sidebarMenus`) are factories of their deps. App keeps no wrapper that only
  forwards: its state, the effects that must keep their place, short derivations and the
  composition stay in it.
- The TUI's `App` (`src/tui/main.tsx`) calls its hooks in the order their effects run, composes and
  renders. `src/tui/hooks/` holds one concern per hook (`useNav`, `useChat`, `useComposer`,
  `useKeys`…); a hook returns only what its callers read. The key bindings' acts are factories by
  context (`acts-nav.ts`, `acts-ws.ts`, `acts-chat.ts`, joined in `acts.ts`); the screen is plain
  render functions in `src/tui/screen/`; the shared components are `views.tsx` (palette, marks,
  `Click`), `panel.tsx`, `transcript.tsx`, `cards.tsx` and `popup.tsx`. No shared model bag, as in
  the app: each module owns its `Model` type, picks of the hook results it reads (`Pick<Nav, …>`),
  and `App` passes it literals of just those (a builder: model and actions). A hook that calls
  something composed further down (a cycle the effects' order fixes) takes it as a `late` arrow.

## Refactors

- A refactor changes no output: the same messages, request order, SQL text, bound values, broadcast
  order and timers. Existing tests pass with their expectations unchanged. A behaviour change goes in
  its own commit, says so in its message, and needs the human's decision.
- Each step is its own PR, gets an independent review, and runs its zones' tests on the rebased
  branch before the merge. If `main` moves after that and its new commits touch none of
  the PR's files or what they use, merge as is: no second gate, no second run. A harness,
  `src/test-setup.ts`, `package.json` or `scripts/test.sh` always counts as used. Fix the review's
  findings, or say in the PR why one waits.
- A test waits for a state by the clock (`until`, `waitStatus`), never by a fixed sleep or a count of polls; a sleep
  comes only after that wait, for what must not happen. A state hostd moves on from by itself (a reason a tick clears,
  an item sync drops) is read from the journal (`factory.list`'s `log`), not from the item.
- A test that fails under `bun run test:all` and passes alone, twice, is a load flake: say so in the PR.
  Do not fix it in an unrelated change. Known: `tui-misc`
  (watchdog), `hostlogin`, `hosts-lock`, `proc.test`
  (`killRunning`), `hostd-factory-merge` (DD-131: its merge-queue wait times out under load),
  `hostd-factory-gate`, `serve.test` (a failed deploy), `app-board` (DD-231). When you suspect
  your change, run the file alone on your branch and on `main` in turns, five times each, and
  compare the failure rates.
- Agents that work in parallel get disjoint files. Merge their work one at a time, and rebase each
  onto the new `main` before its test run. Merge only a branch whose test run was on the current
  `main`; if `main` moved, rebase and run again, or show that no file overlaps.
- Stop only a test run you started, by its PID. Never `pkill` or `killall` a shared pattern such as
  `scripts/test.sh`: it kills every other agent's run on the machine.
- The TUI's stderr is its screen. Code that the TUI runs never writes to `console` or stderr: a
  logger it takes defaults to a no-op, and serve and hostd pass `console.error` themselves.

## The human's shorthand

Answer in the human's language (usually Russian).

- "PR, мёрж": push, open a PR, `gh pr merge <n> --squash --admin --match-head-commit <sha>`. The org
  ruleset lets only admins into `main`, so `--admin` is the normal path.
- "без гейта": skip the review gate, still run the tests. "без гейтов и тестов": skip both.
  "гейт только свой": your own review only, no cross-model reviewers. "на зелёном": merge once tests
  and CI pass.
- "релиз": the release recipe below. "локальная сборка", "скомпилируй локально": only
  `bun run desktop:build` (step 2 below); no tag, no GitHub release, no brew.
- "в бэклог": `backlog.md` in the human's docs dir (named in the human's global agent instructions;
  ask if you don't have them). "заведи билет": Jira project `DD` through the duckdock MCP
  `ticket_create`.
- "кодекс закончился": Claude takes the Codex reviewer seats until "кодекс вернулся".

## Commits and PRs

- A subject is an Angular conventional commit, as in the org's other repos: `type(scope): summary`.
  Write it lowercase and in the imperative, with no trailing period, in at most 72 characters.
- Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  - `feat`: a capability the human did not have: a command, a page, a setting, a tool, an agent.
  - `fix`: behaviour that differs from the intended one.
  - Polish of an existing capability (layout, look, a moved control) is a `fix`; copy alone is
    `chore(i18n)`. Pick the type by what the human gains, not by the diff's size.
- The scope is the zone: `app`, `tui`, `hostd`, `factory`, `chat`, `board`, `client`, `serve`,
  `protocol`, `i18n`, `deps`. Two zones are `feat(app,tui)`. A change across the repo has no scope.
- A ticket goes before the PR number: `fix(app): keep a late result visible (DD-180) (#465)`.
  The squash merge adds `(#n)`.
- `!` after the scope (`feat(factory)!: …`) marks a minor release. It takes one of three cases, and
  the body names it:
  - the human must act after the update: a settings format changed, a feature or a command is gone,
    data or state is lost. The body says `Breaking: <what to do>`; the release notes carry it in
    `## What to do`;
  - a new area the human did not have: a page, a mode, a workflow, an integration. A new button or
    option is not one;
  - a full rework of an important area (the factory line, the board, the chat layout). A polish of
    it is not one.
- A behaviour change outside these cases takes no `!`. Its body says `Behaviour change: <what>`,
  with the human's decision.
- The release commit is `chore(release): X.Y.Z`; `scripts/release.sh` writes it.
- The PR title is the subject. The squash makes the PR body the commit body. The body carries what
  the diff cannot show: the intent, the constraints, what stays as is and why. Then come
  `Tests: <command> <pass> pass, <fail> fail`, the CI state as it is, and for UI work the design
  line. Do not narrate the edits or list the files.
- The message ends with a `Quacked-At: <agents>` trailer naming every AI agent that contributed;
  never `Co-Authored-By` for an agent.
- A branch is `duckdock/<name>`; a ticket's branch is `duckdock/dd-<n>`.

## Texts

- Write every text for the human in Simplified Technical English, in Russian too: UI copy, README,
  release notes, PR bodies, agent messages. One idea a sentence, at most 20 words, active voice,
  the imperative for steps, one term for one thing. No filler, no preamble, no recap, no hedging.
  Chats get the same rule from `STYLE_TEXT.askrubberduck` (`src/hostd/settings.ts`).
  Release notes keep the plain words and drop the 20-word and one-idea limits: their sentences may
  join with "and", "but", "so" (the human, 2026-11-24).
- Address the human as "you" («вы»). In the third person, write "the human" («человек»), never "the
  user" or "the owner".
- No emoji, no exclamation marks. Do not write "AI", "smart", "magical", "powerful", "supercharge",
  "unleash", "delightful" or "excited to announce" (duck-brand `BRAND.md`). "Agent" («агент») stays:
  duckdock runs agents.
- The brand is `duckdock by askrubberduck`: lowercase, one word each.
- Russian copy uses «» quotes. Buttons and headings keep their present case in both languages.

## Release

Run one `bun run test:all` on `main` first. `scripts/release.sh X.Y.Z <notes>` (`--dry-run` prints the commands). It refuses outside the main
checkout (first entry of `git worktree list`), on a dirty tree or behind `origin/main`: a dirty tree
stamps `-dirty` into the build id. It needs the `bun install --os='*' --cpu='*'` above. With no
arguments it is the `[factory.release]` recipe (`.duckdock/settings.toml`): run by hostd in its own
detached worktree at `origin/main`, it bumps the newest tag and installs the packages itself. Its notes
are `release/notes.md`, media beside it, landed on `main` by a `docs(release): …` PR first; without the
file it refuses. The release commit removes `release/`. With nothing but release commits since the tag,
it refuses too.

The version follows the commit subjects since the previous tag. Before 1.0, a `!` bumps the minor
(`0.4.3` to `0.5.0`); any other subject, a `feat` too, bumps the patch. A major is the human's
decision, given by hand.

The notes file's first line is the title phrase, the image alone: the release's title is
`vX.Y.Z — <image>`. The image is one lowercase
phrase of at most 8 words, one idea: the release's main change as the human sees it, as in the
skills repo (`v3.24.0 — the duck gets its own folder`). No type, zone or code name in it.

The notes are public: `scripts/brew-release.sh` copies them to the tap's release, and duckdock.dev's
changelog reads them from there. The repo, its PRs and its tickets are private. So the notes carry:
- no refs (`#n`, `DD-n`) and no "your decision";
- nothing of how duckdock itself is made: no gate, review, test counts, CI, release recipe, version
  rules, AGENTS.md, repo scripts or the repo's own factory line. Those go in the PR body.

Notes tell the release as a story for a person who never saw the code (the human, 2026-11-24):
- One topic is one thing the human can now do, or no longer suffers from. A feature and the fixes it
  got before the release are one topic, never a bullet each. Lead plus 3 to 6 topics; small fixes
  nobody felt go into one closing `Also: …` line, or out.
- No split by kind: no feature, fix, improvement or experimental groups, no `(Labs)` tag. A Labs
  feature says in its text how to turn it on ("turn on the Factory lab in Settings").
- No insides: no process or module names (hostd, serve, a tick, a pass), no setting keys the human
  does not type, no query counts. Say what they see, where, and why it matters to them.
- A behaviour change is a sentence in its topic: what the human meets now, and what to do if they
  want the old way. No "Behaviour change." label.
- The duck's voice (askrubberduck `BRAND.md`): dry, a little tired, technically exact. The duck says
  what bothered it and what it did about it. The lead gives the punchline first and ends with
  something true. One aside a topic at most; the joke is on tools, never on people. Nothing
  celebrates: the duck is mildly relieved. "The duck" is duckdock, "you" the human.

Before: `**Faster host status.** A tool's version is asked once per binary and kept until the binary
changes. A CLI that takes over 3 seconds to answer --version no longer holds the page.`
After: `**Host status stops waiting.** Some CLIs take their time to say which version they are. The
duck now asks once and remembers, and a CLI that thinks for more than 3 seconds shows no version
instead of holding the page.`

An image or a video shows a visible change. Put the file beside the notes file and link it by the
tap release's URL: `![what it shows](https://github.com/askrubberduck/homebrew-tap/releases/download/duckdock-X.Y.Z/<file>)`.
`release.sh` refuses a linked file it cannot find, and attaches it; `brew-release.sh` copies it to the
tap. Formats: png, jpg, gif, webp, mp4, webm. No name starts with `duckdock-`.

The rest, the release body, covers the changes since the previous tag:
- a lead paragraph: what changed for the human;
- `## What changed`: a bold topic per bullet, as above, an image where it helps;
- `## What to do`: only when the human must act;
- `## What this release does not claim`: only the limits the human meets, such as a feature the TUI
  lacks. Leave it out when there are none;
- `## Assets`: the files and how to install them.

Publishing (not a prerelease) triggers `.github/workflows/brew.yml` (`scripts/brew-release.sh`).
Watch the run, then check that the tap's `Casks/duckdock.rb` carries the new version. Rerun with
`gh workflow run brew -f tag=vX.Y.Z`. Once the tap release is out, the script calls `SITE_DEPLOY_HOOK`
(a repo variable, and an environment variable in duckdock's settings for a local run): duckdock.dev rebuilds its changelog.

## UI work

- Design first, in the one OpenDesign project `duckdock`; never create a per-task project. After the
  change lands, update the design to match what shipped.
- A feature lands in the app (`src/app`), the TUI (`src/tui`) and both `src/i18n/{en,ru}.ts`, unless
  the human scopes it to one.
- Conductor is a reference, not a template.

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`: the stash stack is shared by every worktree.
