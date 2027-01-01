# duckdock

A Conductor-like TUI, desktop app and web UI for agent chats on your own SSH hosts. The agents are Claude Code,
Codex, opencode, Antigravity and Grok. Bun and TypeScript.

In these rules "the human" is the person who uses duckdock. If a rule needs the human's decision, the maintainer makes
it. "Stacked PRs" and the feed are for the maintainer's chats. A PR from a fork follows
[CONTRIBUTING.md](CONTRIBUTING.md).

## Build and test

Run the tests of the zone that you edited, not the full set:

| Edited                                                              | Run                                       |
| ------------------------------------------------------------------- | ----------------------------------------- |
| `src/app/**`, `src/i18n/**` (design, styles, copy)                  | `bun run test:ui` and `bun run typecheck` |
| `src/tui/**`                                                        | `bun run test:tui`                        |
| `src/hostd/**`                                                      | the tests beside the changed file and those of the behaviour that you changed: `bun test --timeout 15000 <files>`. CI runs all of `test:hostd` |
| Any other file in `src/` (`client`, `serve`, `lib`, `node`…) | the test files that import a changed module: `bun test <files>`. CI runs all of `test:core` |
| More than one zone                                                  | the run of each zone above, never `bun run test` |
| `src/protocol.ts`, `src/protocol/**`, `src/test-setup.ts`, a harness (`src/hostd/hostd-harness.ts` too), `package.json`   | the tests beside the changed file and those of the behaviour that you changed: `bun test <files>`. CI runs every zone |

- `package.json` selects tmux tests by name. Name each new `tuiHarness` test
  `src/tui/tui-*.test.ts`. Give no other test such a name.
- Commit only the kinds of test that `.agents/rules/tests.md` allows, never TDD steps. Read it before you add a test.
- Run `bun run test:all` only before a release, one time. For a PR, CI runs the zones that the change can break.
- CI (`check.yml`) runs `check`, `test:ui` and `test:core` on Ubuntu. If a PR can break hostd or the TUI, CI
  also runs their tests (`slow`). A failed test in `slow` is a red check too. The job's summary lists it. Do not
  merge on it.
- **Caution:** run a test zone only through its `bun run` script. The script takes a machine lock and waits for the
  run that holds it. A bare `bun test --parallel` ignores the lock. A bare `bun test` of named files needs no lock.
- Before you finish, run `bun run check` (oxfmt, type-aware oxlint, tsc, the ceiling of tests). `bun run fix` formats
  and applies safe fixes.
- `bun install` resolves no package version younger than 7 days (`minimumReleaseAge` in `bunfig.toml`).
- `bun run dist` builds all targets. It needs the OpenTUI native package of each platform:
  install with `bun install --os='*' --cpu='*'`.

## Rules by path

Codex: before you read or edit a file, run `head -30 .agents/rules/*.md` and read each rule whose `paths` match it.
Claude Code: do not read them. It loads them by itself through the `.claude/rules` link to `.agents/rules`.

## Product, design and security

- [docs/PRODUCT.md](docs/PRODUCT.md) says who duckdock is for and what it must do. Only the human changes it.
- [docs/DESIGN.md](docs/DESIGN.md) is the design system. It describes what the code does. The code is its source.
  Read it before UI work. A PR that changes a token, a kit component or a status word changes it too.
- [docs/security.md](docs/security.md) is the security model: each trust boundary, what closes it and what stays
  open. Read its "Rules for code" before you touch secrets, paths, commands, the agent's methods or a project's own
  settings. A PR that moves a boundary changes it too. Write there only a limit that the human accepted. Tell the
  human about a new gap. Do not publish it.
- [docs/architecture.md](docs/architecture.md) shows the processes, the data and the main flows in diagrams. A PR that
  changes a process, a link between hosts, a chat state, the factory line or the order of a flow changes its diagram too.
  Draw only what changes rarely: no file names, limits, counts or full lists. `src/protocol/architecture.test.ts`
  compares the states, the line and the methods with the code. It cannot check the rest.

## Find the code

Open one level at a time, and stop when you have the answer:

1. The map below names the zone and what to read first.
2. A zone's folders are its domains. The file with the folder's name is the domain's main file. A comment at its top
   says what the domain owns and where to go next. In a folder without such a file, start from the
   file names: most files open with what they do.
3. The rules of `.agents/rules` that match the path say what you must not break there.
4. A folder inside a domain is its inside (`src/hostd/factory/{stage,store}`). Other domains do not import it, and the
   linter refuses that.

| Zone                | What it is                                                              | Read first |
| ------------------- | ----------------------------------------------------------------------- | ---------- |
| `src/protocol`      | the wire between hostd and its clients, and the rules both sides share  | `src/protocol.ts` |
| `src/hostd`         | the daemon on each host: chats, workspaces, agents, the factory         | `server/server.ts`, then `sessions/sessions.ts` |
| `src/hostd/factory` | the factory line                                                        | `factory.ts`, [docs/factory.md](docs/factory.md) |
| `src/hostd/box`     | commands in a container and on another host                             | [docs/containers.md](docs/containers.md) |
| `src/client`        | the client's state and what both frontends say, with no rendering       | `store.ts`, `scope.ts`, `look.ts` |
| `src/client/hosts`  | the connections to the hosts                                            | `conn.ts`, [docs/hosts.md](docs/hosts.md) |
| `src/client/mock`   | a hostd for tests and demos, by hostd's rules                           | `src/client/mock.ts` |
| `src/app`           | the desktop app and the web UI                                          | `main.tsx`, [docs/DESIGN.md](docs/DESIGN.md) |
| `src/tui`           | the terminal UI                                                         | `app.tsx`, `keys.ts` |
| `src/serve`         | the app's local backend                                                 | `main.ts` |
| `src/serve/remote`  | the panel for paired devices, and the ways to it                        | [docs/remote.md](docs/remote.md) |
| `src/adapters`      | one module for each agent                                               | `index.ts`, `src/protocol/adapter.ts` |
| `src/mcp`           | the tools that duckdock gives an agent                                  | `mcp.ts`, [docs/mcp.md](docs/mcp.md) |
| `src/trackers`, `src/forges`, `src/messengers` | external systems, each behind its port       | `port.ts`; for forges `forges.ts` |
| `src/kits`          | the kit format                                                          | `kit.ts` |
| `src/schema`, `src/node`, `src/lib` | what the zones share                                    | "Folders" below |
| `relay`             | the meeting service on Cloudflare, published by hand                    | `index.ts`, [docs/remote.md](docs/remote.md) |
| `desktop`           | the app's native shell (Tauri) and its packages                         | [desktop/README.md](desktop/README.md) |

Some names in the code differ from the screens. A routine is an `automation`. The project's feed is the `board`.

To add a project setting, follow the list in `.agents/rules/settings.md`.

## Folders

- A file's place is its zone, its domain and its own name: `src/trackers/jira.ts`. A domain gets a folder from four
  files on. With fewer, its files stay at the zone's root. Only `src/hostd/factory` has a third level.
- The folder's name does not repeat in the file's name. The main file has the folder's name: `src/forges/forges.ts`.
  Put a comment at its top, over the imports: what the domain owns, where to start, what lies in the other files.
- A domain's tests, fixtures and styles lie beside its code.
- Import the file itself by its relative path. Add no `index.ts` that re-exports and no path alias.
- What two zones share lies outside both: `src/lib` (free of node and zod, the app bundles it), `src/node` (processes,
  files, sockets), `src/schema` (zod), `src/protocol` (the wire).
- A lower layer never imports a higher one. `no-restricted-imports` in `.oxlintrc.json` holds the rule and names each
  exception. That list only shrinks. Move the shared code down instead of a new exception.
- Two modules never import each other, directly or through others. `import/no-cycle` refuses it. Types and `import()`
  are excepted. Move what both need to a module below them.

## Code rules

- `src/protocol.ts` and its modules in `src/protocol/` are the wire contract. Change them first, then all users.
  A type with a schema changes in its schema, and `protocol.ts` re-exports it.
- hostd must not import `src/tui/` (headless hosts). `src/main.ts` loads modes lazily.
- Compatibility covers the previous minor release only. At 0.9.x, a 0.8.x hostd, client, DB row or setting still
  works. Older versions get no guarantee. Delete their shims. Dismiss review findings that rest only on them.
  Rollback gets no support. A shim's comment names its release (`before 0.9.0`), so the shim goes with that minor.
  The factory's wire (`factory.*`), rows and settings get no compatibility and no migration (the human, 2026-12-24).

## Type contracts

- If data crosses a trust boundary, parse it one time, at that boundary, with one zod schema. This applies to
  settings, RPC params, MCP tool input, and tracker, gh and agent-adapter JSON. Its type is `z.infer` of the schema.
  Never write a type by hand beside it.
- Schemas live in `src/schema/`. An MCP tool's own input lives in `src/mcp/mcp.ts`. `protocol.ts` re-exports the wire
  types.
- The app imports types only. zod must not go into `dist/app`. Parse with `parse` from `src/schema/settings.ts`. Its
  errors read `<path> must be <what>`.
- A module that the app bundles reads nothing untrusted itself. The read and its parse go to the side that does the
  I/O (serve, TUI, hostd). A value that only the app reads (its `localStorage`) keeps a zod-free guard.
  A value that the app must check before it sends it (`validOp`, serve's own limits) keeps one too.
- After the boundary, trust the type. Do not use `any`. Do not use `as` to skip a check. Do not check the shape again
  in handlers. Semantic checks (the project exists, the branch is valid) stay in handlers.
- Own data (DB rows, hostd results on the client) gets typed decoders, never runtime checks.
- Brand ids (`SessionId`, `WorkspaceId`, `ProjectId`, `ChannelId`, `GroupId`, `MachineId`). The schemas brand them
  where they parse them. A row type or a result type carries them. Only `src/protocol/ids.ts` applies a brand without a parse.
  The cases are a fresh id (hostd's, the mock's), an id that this side stored or built itself, and a test's literal.
  Type an id field or parameter with its brand, never `string`. Never use `as` to put a brand in place.
- Shared code branches on an error's `kind` (`isKind(e, 'busy')`), never on its text. A new branch needs a kind in
  `ErrorKind` (`src/protocol/rpc/rpc.ts`). hostd throws a `HostError` with the kind. The wire and each transport
  carry it. The mock throws it too. Match only the text of an external tool (git, gh, ssh stderr).

## Documents about code

- Before a document changes an RPC method, a right or the protocol between the hub and its members, find every caller:
  hub, CLI, TUI, app, serve, the agent's MCP tools and helper commands. For each one, say what breaks and what replaces
  it. Follow the route through the bridge too.
- Read the function that a statement is about, not only its name. If the statement is about an input that the code accepts
  or refuses, run the code on that input.
- Check both pairs with the previous minor release: the old side with the new one, and the new side with the old one.
  `factory.*` is exempt ("Code rules").
- A restriction ships no earlier than the method that its callers need in its place.

## One owner per rule

- A rule lives in one place, and each side imports it. Two copies drift: one gets a fix, the other does not. Before
  you write a helper, a state list or a status word, grep for the one that exists.
- If you find two copies that disagree, do not select one yourself. Ask the human which behaviour is correct. Then pin
  it with a test.
- A rule that hostd and the clients share goes to its module in `src/protocol/`. Examples: the factory line (`LINE`,
  `canMove`), what a place means (`hasPr`, `isOffLine`, `takesWip`…), `landed`, the session predicates `midTurn` and
  `settled`. Keep `src/protocol/**` free of zod and node imports, because the app bundles it.
- The order of the factory steps and the goal of each outcome live in `LINE` (`src/protocol/factory/steps.ts`). `nextOf`
  reads them. `canMove` holds only the fixed moves. hostd moves an item only through `advance` or `transition`, which
  checks `reaches`. The mock uses the same functions. Never write a list of places inline, in TypeScript or SQL. Use a
  predicate over the place (`inPlaces` builds the SQL `IN` from one).
- A rule that the app and the TUI share goes to `src/client`. Status words and colours go to `look.ts`. Chat state
  (`chatMark`, `waits`) goes to `store.ts`. The factory lane goes to `factory/lane.ts` there. What an item needs from the human
  (`needOf`) is hostd's rule too, so it is in `src/protocol/factory/waits.ts`. The two frontends only render.
- Status that hostd derives goes on the wire as a field (`Session.bg`, `FactoryItem.doc`). A client reads the field.
  It does not calculate the status again from raw rows.
- Write minutes, hours and days with `Duration` (`src/lib/time.ts`): `5 * Duration.Minute`, `ms / Duration.Hour`, never
  `300_000`. A wait of seconds stays a number (`15_000`). Work with calendar days through the functions there
  (`startOfDay`, `daysBetween`, `isoDay`): a day is not always 24 hours.
- A time that the app or the TUI shows comes from `src/client/time.ts` (`ago`, `span`, `clock`, `fmtTime`, `dayText`), never from
  `toLocaleString` in a component. A new form goes there.
- A constant's place follows from who reads it:
  - One file: that file, beside its use. One domain: the module that owns the topic, below its readers.
  - hostd and the clients: the topic's module in `src/protocol/`. The app and the TUI: `src/client`.
  - Zones with no other shared topic: `src/lib`. A hostd interval that a test waits past: `src/node/limits.ts`.
  - Add no common `constants.ts`. Two equal numbers with different reasons stay two constants.
- If you keep a value for a time, use a `ttlCache` (`src/lib/cache.ts`, zod- and node-free). Never use a `Map` of
  `{ at, … }`. Use a finite `max` only when a cache miss reads the values again. A contract can count on a record (a
  dedupe, a limit's counter). Such a record sweeps by its own ttl alone (`max` `Infinity`, `sweep` on), never by
  capacity.
- Do not work around a shared owner's limit in one caller. If a comment must say "the shared one would break this",
  fix the owner. Move all callers in the same PR. If that is too large, tell the human.
- Delete what nothing uses. Grep for dynamic use (``t(`prefix.${x}`)``) first.
  - An export without an importer loses `export`. If its file does not use it either, it goes.
  - An i18n key without a `t()` goes from both `en.ts` and `ru.ts`.
  - A CSS class without a `className` goes.
  - Generated code that you import one type from does not belong in the repo. Write that type.

## Architecture

- A module has one context. If it is above ~1.5k lines or has several unrelated state owners, split it by context. Do
  not make it larger. Put new code into the module that owns its context, not into the composition root.
- An external system is behind a port: an interface with one implementation for each system.
  - Trackers: `TrackerPort` in `src/trackers/port.ts`, implemented in `src/trackers/<tracker>.ts`.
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
- Each step is its own PR. It gets an independent review, and runs its tests by "Build and test" one time, before the PR. Fix the
  review's findings, or say in the PR why one waits.
- Then `main` can move. If it moves, rebase onto it. A clean rebase needs only `bun run check` and a green CI. It needs
  no second gate and no second test run.
- Run those tests again only after you resolve a conflict in code by hand.
- `src/i18n/en.ts` and `ru.ts` merge as a union (`.gitattributes`): two new keys never conflict. Two edits of one key
  keep both lines, and `bun run check` fails on them (TS1117 or a syntax error). Keep one line.
- A semantic conflict can break `main`. The first chat that sees it posts to the feed and fixes it in its own PR.
  Do not revert.
- Agents that work in parallel get disjoint files. Merge their work one at a time.

## Stacked PRs

- A PR that needs another open PR goes on top of it in a GitHub stack. Do not wait for the merge. Do not put
  both steps in one branch. Independent PRs never go into a stack.
- Use `gh stack` (`gh extension install github/gh-stack`). Each layer is one branch `duckdock/<name>`.
- Start with `gh stack init --base main duckdock/<a>`. Add each next layer with `gh stack add duckdock/<b>`.
- `gh stack submit` opens the PRs with the right bases. Each PR body follows "Commits and PRs".
- Read a stack with `gh stack view --short` or `--json`. A plain `gh stack view` is interactive: it waits for keys
  and holds your turn open until the human stops it.
- Each layer is one step: its own review and its tests, as in "Refactors and merges".
- After you change a lower layer, run `gh stack rebase`, then `gh stack push`. Never rebase a layer by hand.
- Merge the whole stack at one time, never layer by layer: `gh stack merge --squash --yes <top PR>`. Each layer
  lands as its own squash commit. First wait for a green CI on every layer.
- GitHub does not let a bypass merge a whole stack. If the ruleset refuses the merge, post to the feed and tell the
  human. Do not merge the layers one by one.
- After the merge, run `gh stack sync --prune`. It deletes the merged branches.

## Commits and PRs

- Write a subject, a body and a PR in English, by the rules of "Texts".
- A subject is an Angular conventional commit: `type(scope): summary`. Write it
  lowercase and in the imperative, with no period at the end, in at most 72 characters.
- Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  - `feat`: a capability that the human did not have: a command, a page, a setting, a tool, an agent.
  - `fix`: behaviour that is different from the intended one.
  - Polish of an existing capability (layout, look, a moved control) is a `fix`. Copy alone is `chore(i18n)`.
    Select the type by what the human gets, not by the size of the diff.
- The scope is the zone: `app`, `tui`, `hostd`, `factory`, `chat`, `board`, `client`, `serve`, `protocol`, `i18n`,
  `deps`. Two zones are `feat(app,tui)`. A change across the repo has no scope.
- The squash merge adds `(#n)` to the subject.
- `!` after the scope (`feat(factory)!: …`) marks a minor release. It takes one of three cases, and the body names it:
  - The human must act after the update. The cause is a changed settings format, a feature or a command that is gone, or
    lost data or state. The body says `Breaking: <what to do>`. The release notes put it in `## What to do`.
  - A new area that the human did not have: a page, a mode, a workflow, an integration. A new button or option is
    not one.
  - A full rework of an important area (the factory line, the board, the chat layout). A polish of it is not one.
- While the factory is in Labs, a change of it takes no `!` (the human, 2027-01-01). If the human must act, the body still
  says `Breaking: <what to do>`. The change that takes the factory out of Labs takes the `!`.
- A behaviour change outside these cases takes no `!`. Its body says `Behaviour change: <what>`, with the human's
  decision.
- The PR title is the subject. The squash makes the PR body the commit body. The body tells what the diff cannot
  show: the intent, the constraints, what stays as is and why. If you tested the behaviour, give what you checked
  and the result. Do not tell the edits or list the files. Do not write test
  counts or the CI state.
- A branch is `duckdock/<name>`.
- The repo is public. Write no private path, host name, tracker link or other private project in code, a commit or a PR.

## Texts

- Write each text for the human in Simplified Technical English, in Russian too: UI copy, README, release notes, PR
  bodies, agent messages. One idea a sentence, at most 20 words, active voice, the imperative for steps, one term for
  one thing. No filler, no preamble, no recap, no hedging.
- UI copy:
  - Do not repeat what the screen already shows beside the text.
  - A hint says what happens for the human, not how the code does it. Name the one who acts.
  - Use the words that people commonly use for the thing, not a literal translation of the other language.
  - A button or a switch option has one to three words, four at most. It can also have a name, such as a host or
    a branch. The details go to the row's hint. Check that the row has a hint.
  - Use the same words in the app and the TUI. Keys are shared: check each `t()` use.
  - Empty screens, the first run, a page crash and greetings have the duck's dry voice. Its rules are in section 11 of
    [docs/DESIGN.md](docs/DESIGN.md).
  - Never cut a warning about safety, data loss or a confirmation. Make it shorter, but keep its condition.
- Chats get the same rule from `STYLE_TEXT.askrubberduck` (`src/node/settings-layers.ts`).
- Release notes have their own rules in `.agents/rules/release.md` (the human, 2026-11-24). They do not keep the
  20-word and one-idea limits.
- Address the human as "you" («вы»). In the third person, write "the human" («человек»), never "the user" or "the
  owner".
- No emoji, no exclamation marks. Do not write "AI", "smart", "magical", "powerful", "supercharge", "unleash",
  "delightful" or "excited to announce". "Agent" («агент») stays: duckdock runs agents.
- The brand is `duckdock by askrubberduck`: lowercase, one word each.
- Russian copy uses «» quotes. Buttons, labels and headings use sentence case in both languages (the human, 2026-12-11).

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`. All worktrees share the stash stack.
- Push with `git push -u origin HEAD`. Open a PR with `--head "$(git branch --show-current)"`. Never type a branch
  name. hostd renames a workspace's placeholder branch after the chat's title, so the session-start name goes stale.
