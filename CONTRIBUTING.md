# Contributing to duckdock

## Before you start

- **A bug or a small fix:** open a PR at once.
- **A new feature, a change of behaviour or a large refactor:** open an issue first. Wait for an answer before you
  write the code. A PR without an agreed issue can be closed.
- **A vulnerability:** do not open an issue. Read [SECURITY.md](SECURITY.md).

[AGENTS.md](AGENTS.md) has the code rules. They apply to people and to agents. Some of its sections are for the
maintainer's own chats: the merge, the release and the tickets. Skip those.

## Run it from source

You need [Bun](https://bun.sh) and git. The TUI and hostd tests also need tmux.

```bash
bun install
bun src/main.ts       # TUI
bun run app:dev       # web UI, prints its URL
```

A development copy must not share state with a duckdock that you use. Without these two lines it connects to your real
hosts and changes their settings:

```bash
export DUCKDOCK_HOME="$PWD/tmp/home"
export XDG_CONFIG_HOME="$PWD/tmp/config"
```

Other tools, such as `gh`, then read their settings from the second directory too.

[desktop/README.md](desktop/README.md) tells how to build the desktop app.

## Check your change

Run `bun run check` (format, lint, types) and the tests of the part that you edited:

| Edited | Run |
|---|---|
| `src/app/**`, `src/i18n/**` | `bun run test:ui` |
| `src/tui/**` | `bun run test:tui` |
| `src/hostd/**` | `bun run test:hostd` |
| `src/protocol.ts`, `src/protocol/**`, `package.json` | `bun run test:all` |
| Other files in `src/` | `bun test <the test files that import the module>` |

- `bun run fix` formats the code and applies the safe lint fixes.
- A new test must catch a break that matters. Extend a test before you add one. The number of tests has a limit
  (`scripts/test-budget.json`), and `bun run check` holds it.
- Interface text is in English and Russian. Add each key to `src/i18n/en.ts` and `src/i18n/ru.ts`. If you do not
  know Russian, say so in the PR.
- A change of what an agent, a device or a project's own file may do changes [docs/security.md](docs/security.md)
  too.

## Open the PR

- One PR does one thing.
- The title is a [conventional commit](https://www.conventionalcommits.org): `fix(app): keep a late result visible`.
  The scope is the part you changed: `app`, `tui`, `hostd`, `factory`, `client`, `serve`, `protocol` or `i18n`.
- The body says what changes, why, and what you checked by hand. For a visible change, add an image.
- CI can wait until a maintainer approves it.
- The maintainer merges with a squash.

You can use an agent to write the code. You answer for it: read it, run it, and be ready to explain it.

## License

What you submit comes in under the project's license, MIT. Submit only code that you have the right to give.
