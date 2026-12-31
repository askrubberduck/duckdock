# Contributing to duckdock

## Before you start

- **A bug that you can fix, or another small fix:** open a PR at once.
- **A bug that you cannot fix:** open an issue with the "Bug" form.
- **A new feature, a change of behaviour or a large refactor:** open an issue first. Wait for an answer before you
  write the code. The maintainer can close a PR without an agreed issue.
- **A question:** ask it in [Discussions](https://github.com/askrubberduck/duckdock/discussions/new?category=q-a).
- **A vulnerability:** do not open an issue. Read [SECURITY.md](SECURITY.md).

[AGENTS.md](AGENTS.md) has the code rules. They apply to people and to agents. "Stacked PRs" and the feed
are for the maintainer's own chats. Skip those.

## Run it from source

You need [Bun](https://bun.sh) and git. The TUI and hostd tests also need tmux.

A development copy must not share state with a duckdock that you use. Without these two lines, it connects to your real
hosts and changes their settings:

```bash
export DUCKDOCK_HOME="$PWD/tmp/home"
export XDG_CONFIG_HOME="$PWD/tmp/config"
```

Other tools, such as `gh`, then read their settings from the second directory too. Then run it:

```bash
bun install
bun src/main.ts       # TUI
bun run app:dev       # web UI, prints its URL
```

`host add` needs the host builds. Make them first: `bun install --os='*' --cpu='*'`, then `bun run dist`.

[desktop/README.md](desktop/README.md) tells how to build the desktop app.

[docs/architecture.md](docs/architecture.md) shows how the parts of duckdock work together. If your change makes one of
its diagrams wrong, change the diagram too.

## Check your change

Run `bun run check` (format, lint, types) and the tests of the part that you edited:

| Edited | Run |
|---|---|
| `src/app/**`, `src/i18n/**` | `bun run test:ui` |
| `src/tui/**` | `bun run test:tui` |
| `src/hostd/**` | `bun test --timeout 15000 <files>`: the tests beside the changed file and those of the behaviour that you changed. CI runs all of `test:hostd` |
| `src/protocol.ts`, `src/protocol/**`, `src/test-setup.ts`, a test harness, `package.json` | `bun test <the test files of what you changed>`. CI runs every zone |
| Other files in `src/` | `bun test <the test files that import the module>` |
| More than one of these parts | the command of each part |

- `bun run fix` formats the code and applies the safe lint fixes.
- A new test must catch a break that matters. Extend a test before you add one. `bun run check` holds the
  limit on the number of tests (`scripts/test-budget.json`).
- Interface text is in English and Russian. Add each key to `src/i18n/en.ts` and `src/i18n/ru.ts`. If you do not
  know Russian, say so in the PR.
- If you change what an agent, a device or a project's own file may do, change [docs/security.md](docs/security.md)
  too.

## Open the PR

- One PR does one thing.
- The title is a [conventional commit](https://www.conventionalcommits.org): `fix(app): keep a late result visible`.
  The scope is the part that you changed: `app`, `tui`, `hostd`, `factory`, `chat`, `board`, `client`, `serve`,
  `protocol`, `i18n` or `deps`. A change across the repo has no scope.
- In the body, say what changes, why, and what you checked by hand. For a visible change, add an image.
- CI can wait until the maintainer approves it.
- The maintainer merges with a squash.

You can use an agent to write the code. You answer for the code: read it, run it, and be ready to explain it.

## License

What you submit is under the project's license, MIT. Submit only code that you have the right to give.
