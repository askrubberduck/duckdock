# duckdock

Run Claude Code, Codex and opencode sessions on your own SSH hosts and switch between them from one TUI,
web UI or desktop app.

```bash
bun install
bun src/main.ts                      # TUI
bun src/main.ts host add <ssh-alias> # deploy hostd to a host
bun src/main.ts hostd                # host daemon
bun src/main.ts serve                # local server for the web UI and desktop app
bun run test                         # bun test, with the 15 s timeout
```

Remote hosts, logins and GitHub access: [docs/hosts.md](docs/hosts.md).

The desktop app is unsigned. `brew install --cask askrubberduck/tap/duckdock-app` removes its quarantine flag; a
zip downloaded by hand needs `xattr -dr com.apple.quarantine duckdock.app` before the first launch.
