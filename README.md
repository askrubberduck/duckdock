<p align="center">
  <img src="assets/logo.svg" width="96" alt="duckdock">
</p>

# duckdock

[duckdock.dev](https://duckdock.dev)

Run Claude Code, Codex, opencode, Antigravity and Grok on your own SSH hosts. Control every chat from one TUI, desktop
app or web UI. A daemon (`hostd`) keeps sessions, logins and secrets on each host when the client closes.

<p align="center">
  <img src="assets/work-en.webp" alt="Work board: tickets, workspaces and PRs across hosts">
</p>

> Before 1.0: compatible with the previous minor version only. Update hosts and clients together.

## What it does

- **Persistent SSH hosts.** `hostd` deploys over SSH and runs on each host. Chats outlive your client session.
- **Workspaces.** Git worktrees, plain folders or multi-repo workspaces with setup, teardown and run scripts. Move idle
  workspaces between hosts.
- **Five agents, one interface.** Claude Code, Codex, opencode (v2), Antigravity and Grok. Hand off a chat with
  condensed context, or run a read-only review in another agent family.
- **Permission modes.** `bypass` (default), `ask` (approve from TUI, app or paired phone) and `auto` (rules plus a
  reviewer model).
- **Work board, diffs and PRs.** Tickets from Linear, Jira, GitHub and GitLab Issues. Turn-by-turn diffs with file
  revert. PR status, CI checks and stacks.
- **Pool of hosts (beta).** Chats run their commands in containers and sandboxes. Tests and checks go to the host where
  they end first.
- **Remote access.** An encrypted panel for a paired phone, at home or by VPN. Access from any network is a beta feature,
  off by default.
- **Tools.** Built-in MCP server, per-repo MCP relay, host groups and kits, chat archive, routines and any agent over
  ACP.
- **Labs.** Off by default. The factory takes a ticket to a reviewed PR. Helpers watch your projects, do tasks and talk with
  you, in Slack, Discord or Telegram too.

## Install

**An agent acts as your host user.** By default, it runs commands and edits files without asking (`bypass`). Use a host
where you accept this, and keep backups. Select `ask` if you want approvals.

### Homebrew

```bash
brew tap askrubberduck/tap
brew trust --tap askrubberduck/tap               # required on Homebrew 7 for third-party taps
brew install --cask askrubberduck/tap/duckdock   # macOS Apple Silicon: desktop app + CLI, TUI and hostd
brew install askrubberduck/tap/duckdock          # Linux: CLI, TUI and hostd
```

Upgrade with `brew upgrade --cask askrubberduck/tap/duckdock` (macOS) or `brew upgrade askrubberduck/tap/duckdock`
(Linux).

### macOS dmg

1. Download `duckdock-macos-arm64.dmg` from the
   [latest release](https://github.com/askrubberduck/homebrew-tap/releases/latest). It needs Apple Silicon.
2. Open it and drag duckdock to Applications.
3. The app is not notarized, so macOS blocks it. Before the first start, run
   `xattr -dr com.apple.quarantine /Applications/duckdock.app`.
4. For the `duckdock` command, run
   `sudo mkdir -p /usr/local/bin && sudo ln -s /Applications/duckdock.app/Contents/MacOS/duckdock /usr/local/bin/duckdock`.

To update, do steps 1 to 3 again. Homebrew does this for you.

### Manual release binaries

Download `duckdock-darwin-arm64`, `duckdock-linux-{x64,arm64}.gz` (`gunzip`, `chmod +x`) or
`duckdock-macos-arm64.app.zip` from GitHub Releases.

The macOS app is not notarized. Homebrew removes the quarantine flag; if you unpack the zip yourself, run
`xattr -dr com.apple.quarantine duckdock.app`.

### From source

Requires [Bun](https://bun.sh):

```bash
bun install
bun src/main.ts       # TUI
bun run app:dev       # web UI
```

To use `host add` from source, build the host binaries first: `bun install --os='*' --cpu='*' && bun run dist`.

## Quick start

Start on this computer. You need no server.

**Desktop app (macOS)**

1. Open duckdock. If no agent is signed in, click **Sign in** on the start card.
2. Click **Add…** and select a repository.
3. Type a task and press Enter. The chat gets its own git worktree.

**TUI (macOS, Linux)**

1. Run `duckdock`.
2. Press `H` to install missing tools and sign in to an agent.
3. Press `a` to add a project. Press `n` to create a workspace and start a chat.

### Add an SSH host

Chats on a remote host keep running after you close the client. Add any host that you can reach over SSH without a
password prompt:

```bash
duckdock host add buildbox                 # alias from ~/.ssh/config
duckdock host add ssh://me@buildbox:2222   # writes the Host block for you
```

Then install its tools and sign in there: `H` in the TUI, or the host's settings in the app.

### Keys

In the TUI, press `^k` for the command palette, `/` for slash commands, `?` in an empty composer for keybindings, and `!` to run a
shell command. In an unsafe project, permission mode defaults to `ask`. Every agent except opencode starts in plan mode.

## Security and privacy

- No duckdock account, no telemetry and no crash reports. Data leaves your hosts only for the providers and services you
  use, plus an hourly version check against duckdock.dev or GitHub.
- Access from any network uses a relay service of duckdock. It sees IP addresses and the traffic volume, never a chat. You
  can run your own.
- Host secrets and the vault are plain-text files readable only by your user. Encrypt the host disk and backups.
- A project's `.duckdock/settings.toml` applies only after you approve its exact content or mark the project trusted.
- Full security model: [docs/security.md](docs/security.md). Privacy details: [duckdock.dev/privacy](https://duckdock.dev/privacy).

## Documentation

- [Architecture](docs/architecture.md) — processes, data and main flows
- [Hosts](docs/hosts.md) — remote hosts, hub, tools, logins, upgrading and uninstalling
- [Local models](docs/local-models.md) — opencode chats on Ollama, LM Studio or vLLM
- [MCP servers](docs/mcp.md) — built-in `duckdock` MCP tools and project MCP relay
- [Containers (beta)](docs/containers.md) — running chat commands in containers and sandboxes, and the pool of hosts
- [Factory (Labs)](docs/factory.md) — configuring a project's factory line
- [Remote access](docs/remote.md) — paired phone panel, access from anywhere (beta) and Claude Remote Control
- [Security](docs/security.md) — trust boundaries, secrets and limits
- [Protocol](src/protocol.ts) — wire contract between `hostd` and clients
- [Desktop build](desktop/README.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## Feedback

- [Report a bug](https://github.com/askrubberduck/duckdock/issues/new?template=bug.yml)
- [Suggest an idea](https://github.com/askrubberduck/duckdock/issues/new?template=idea.yml)
- [Ask a question](https://github.com/askrubberduck/duckdock/discussions/new?category=q-a)

The same links are in the app: in Settings › General, in the command palette and in the Help menu. In the TUI, use
`/report-bug`, `/suggest-idea` and `/ask-question`. A vulnerability goes to a private report: see [SECURITY.md](SECURITY.md).

## Known limits

- Released desktop app: macOS Apple Silicon only. On Linux, build a `.deb` from source.
- Hosts: Linux x86_64 and aarch64, macOS Apple Silicon.

## License

MIT ([LICENSE](LICENSE)). Release builds include third-party components listed in `THIRD_PARTY_NOTICES.md`.

The Claude Agent SDK is not open source; [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) apply.
Agent names and logos belong to their owners. duckdock is not affiliated with them.
