<p align="center">
  <img src="assets/logo.svg" width="112" alt="duckdock">
</p>

# duckdock

[English](README.md) · [Русский](README.ru.md) · [duckdock.dev](https://duckdock.dev)

**One dock for every agent you let loose.**

Run Claude Code, Codex, opencode, Antigravity and Grok sessions on your own SSH hosts. Watch, approve, steer, hand off and
move them from one TUI, desktop app or web UI. A small daemon, `hostd`, lives on each host and keeps the
sessions, the secrets and the logins there, where the work is.

<p align="center">
  <img src="assets/work-en.webp" alt="The Work board: tasks from all projects and hosts, by state">
</p>

**Before 1.0.** duckdock changes fast. A version works with the previous minor version only, so update your hosts and
clients together.

Rubber duck debugging started with one developer explaining one bug to one duck. Now there is a Claude on
your laptop, a Codex on the build box, an opencode on the big machine, and six terminal tabs that all say
`waiting for approval`.

The ducks need a dock. Close the client and hostd keeps going. Your laptop can leave the conversation; the
work stays where it runs.

## You say, the duck does

| You say | What comes back |
|---|---|
| "give this task some room" | A workspace: its own git worktree on a branch named after a duck (`mallard`, `teal`, `eider`…), setup script run, a port of its own. Several chats can share it. A plain folder works too, and one with several repositories in it can run a task across them: a worktree of each, one chat. |
| "run it there, not here" | `duckdock host add <ssh-alias>`: the build streams to `~/.duckdock/bin/duckdock` on the host, hostd starts on first connect, chats outlive your session. |
| "ask before you do that" | In `ask` mode, every tool call waits for allow, deny or always, from the TUI, the app or a notification. What "always" grants is spelled out before you grant it. |
| "Codex, take it from here" | A handoff: a new chat in the same workspace, opening with the old chat's condensed transcript and the git state, secrets redacted. The original chat stays. |
| "this belongs on the other machine" | Move an idle workspace between hosts: commits, uncommitted and untracked work, chats if you want them. Ignored files and host secrets stay behind. |
| "what did it change?" | The changes panel: the workspace against its base, or one turn at a time. Revert a file; a checkpoint is taken first. Folded steps show their `+N −M`. |
| "open the PR" | PR, review state, CI checks and mergeability next to the work. A workspace straight from a PR number. Merged branches archived for you if you ask. |
| "run the project" | Setup, teardown and named run scripts, with their output and start, stop, restart. |
| "how much runway is left?" | Context use and plan limits (the 5-hour and weekly windows, credits) as each agent reports them. |
| "where do the keys live?" | On the host. Agent and GitHub logins run there, through the host's network. Clients can set a secret and list names; no call returns a host's own value. The vault's secrets go from its source (the hub, or your machine) to the hosts you name. |
| "give me the terminal" | `/native` hands the chat to the agent's own TUI on the host, then takes it back. `!` in the composer runs a shell command in the workspace. |

[`src/protocol.ts`](src/protocol.ts) is the contract: every row above is a method there, and every client follows it.

## Before you install

**An agent acts as you.** By default it runs commands and changes files on the host and does not ask first. Choose the
`ask` mode if you want approvals. Use a host where you accept that, and keep backups.

## Install

The client runs on your machine. A host is anything you can `ssh` to without a password prompt.

```bash
brew install --cask askrubberduck/tap/duckdock   # macOS, Apple Silicon: desktop app + CLI, TUI and hostd
brew install askrubberduck/tap/duckdock          # Linux: CLI, TUI and hostd, one binary
```

Release assets for doing it by hand: `duckdock-darwin-arm64`, `duckdock-linux-{x64,arm64}.gz` (`gunzip`,
`chmod +x`) and `duckdock-macos-arm64.app.zip`.

The app is not notarized by Apple. The cask removes its quarantine flag; a zip you unpacked yourself needs
`xattr -dr com.apple.quarantine duckdock.app` before the first launch.

From source:

```bash
bun install
bun src/main.ts       # TUI
bun run app:dev       # web UI, prints its URL
```

## First host, first chat

`local` is always there. For another machine, use an alias from `~/.ssh/config`:

```bash
duckdock host add buildbox
duckdock
```

No alias yet? Give the ssh URL: `duckdock host add ssh://me@buildbox:2222`. duckdock writes the Host block itself.

The host popup (`H`) in the TUI shows what is missing there and installs it: claude, codex, opencode, antigravity,
grok, gh, glab, git and tmux among them. Log in from the same popup. In the app, use the host's settings and
Settings › Agents; the GitHub and GitLab logins are in Settings › Git. The browser opens on your machine; the
traffic goes through the host, so the login belongs to the host. opencode must be v2.

Then, in the TUI: `a` adds a project, `n` makes a workspace and opens the new-chat form, pick the agent,
the model and the permission mode, type, `enter`.

**Pick `ask` if you want approvals.** The default is `bypass`, unless you changed it in settings or the
project is marked unsafe, which forces `ask`. Chats of every agent but opencode start in plan mode unless you turn it off
in settings or in the composer's `+` menu.

## From a phone or another computer

- **The remote panel** (`duckdock remote`, Settings › Remote access) shows the chats of every agent. No duckdock server
  gets them.
- **Remote Control** mirrors one Claude chat to claude.ai, both ways. Turn it on in the chat's menu, in the TUI with `/remote`. Anthropic then gets
  the chat's text and tool output. duckdock does not mask secrets in them.

[docs/remote.md](docs/remote.md) tells what each way sends and trusts.

## In the TUI

The composer always types. `tab` moves between it and the lists, whose letters act only while they have
focus. `^k` is the palette: chats, workspaces, every action. `/` lists commands (`/model`, `/usage`,
`/tasks`, `/move`, `/native`, `/shell`, `/keys` …). `?` on an empty composer shows the keys. `esc`
interrupts a running turn; `^c ^c` quits, even a hung TUI.

| Where | Keys |
|---|---|
| Workspaces | `n` new, `a` add project, `d` remove, `m` move, `r` restore, `w` details, `p` trust, `c` checks, `[` `]` the PR stack, `I` import a chat |
| Chats | `enter` send, `^j` newline, `!` shell, `←` `→` between chat tabs |
| Host | `H` host popup, `R` restart an outdated hostd |

On a Russian keyboard layout the keys still work: the duck reads the key, not the letter.

## Trust, secrets, approvals

- A project's own `.duckdock/settings.toml` (scripts, env, prompt) applies only after you approved that
  exact content, or marked the project trusted. An edited file waits for approval again.
  It also shapes the project's factory line: [docs/factory.md](docs/factory.md).
- Setup and teardown are `[scripts.setup]` and `[scripts.teardown]` with a `command`.
- A run script is `[scripts.run.<id>]` with `command` and optional `cwd`, `default` and `title` (the name shown instead of the id).
- `${secret:NAME}` in env is resolved by hostd alone, when it starts the agent: the host's own value, else the one its
  vault's source sent. Both stay in 0600 files on the host, not encrypted. A client shows no value. Without a hub, your
  client carries the vault's values from your machine to the hosts. Agent output is redacted before it is stored.
- The vault stores its secrets and files as plain text. Two threats open the whole vault:
  - a copy of the source's disk: a VPS snapshot, a Time Machine backup, a copy of `~/.duckdock`;
  - a break-in on the source.
- With any encryption, the entries for the source itself stay as plain text in its `secrets.json`. Its hostd reads
  them there.
- To protect the vault, encrypt the source's disk and its backups.
- Setup and teardown scripts run unasked, so they run without secrets.

## Sandboxes

A chat can run code apart from your files, logins and keys. Turn it on for a host in its settings, under Sandboxes.
The agent stays on the host. Its `sandbox_run` tool runs the command in a Docker container of the chat's workspace.

- The container needs Docker 28 or newer. A Linux host also needs gVisor: the settings install it. A Mac uses the VM of
  Docker Desktop.
- `engine` moves the containers to another host over SSH: `ssh://user@build-1`. The chat stays where it is.
- The workspace's files go in as git sees them. `.git`, ignored files and new files with a secret's name stay out.
- The code can use the internet, so it can send the repository's content out. Turn the internet off if you do not want
  that. The host and its private network are closed always.
- A project names its image and setup in its settings, under Scripts, or in `.duckdock/settings.toml`. The first
  sandbox runs the setup. The next ones start from an image that has it, made from the default branch:

```toml
[sandbox]
image = "node:26.13.0-trixie"
setup = "npm ci"
```

- A sandbox stops after 15 minutes without a command. It goes after a week without one, or when you archive its
  workspace. The next command makes a new one.
- What runs in the sandboxes ends when the disk under them has less than 2 GB free.

## Privacy

There is no duckdock account, no telemetry and no crash reports. Your chats, code and secrets never reach duckdock's
makers. Data leaves your hosts only for the services that you use:

- **Agents** send your prompts and your code to their providers, as they do without duckdock.
- **Git remotes, forges and trackers** get what your work with them needs.
- **Updates:** once an hour the app asks duckdock.dev, or GitHub, for the newest version. The request carries only the
  version of the app.
- **Remote Control** shows a Claude chat on claude.ai. It is off until you turn it on.

The full list is at [duckdock.dev/privacy](https://duckdock.dev/privacy).

## duckdock's MCP server

Every chat hostd starts gets a stdio MCP server named `duckdock` (`duckdock mcp`)
beside the user's own. It talks to hostd over `hostd.sock` with a token valid while that chat's agent runs.

| Tool | Does | Asks |
|---|---|---|
| `session_list` | the host's other chats: id, title, workspace, branch, status | no |
| `session_start` | a subchat of any agent that your settings allow; its answer comes back to the chat | only with Start set to Ask |
| `session_send` | one more message to a subchat it started | only with Start set to Ask |
| `session_read` | the state and the last answer of another chat of the same project | no |
| `sandbox_run` | a command in the workspace's sandbox; listed while the host has sandboxes on | no |
| `ticket_get` | a Linear or Jira ticket, a GitHub or GitLab issue: title, status, description, latest comments | no |
| `ticket_search` | my open tickets, filtered by key or title | no |
| `ticket_comment` | a plain-text comment on a ticket | yes |
| `ticket_move` | the ticket to its tracker's first `started` or `done` status | yes |

Ticket tools appear once trackers are set up (app: Settings › Trackers, mode Relay or Sync); the key defaults to
the ticket the workspace branch names. Relay asks through your connected client and its tokens never leave it;
Sync copies them to each host as secrets and works with the client offline. With a hub (`duckdock host hub`), the hub gets them in Relay mode too and relays to the other hosts with the client offline. `ticket_comment` and `ticket_move`
are listed only in a trusted project, and in an `ask` chat wait for approval like any other tool.

## Project MCP servers

A host can run your own stdio MCP servers for the chats of chosen repos. Declare them in its host settings:

```toml
[mcp.figma]
command = "npx"
args = ["-y", "figma-mcp"]
env = { FIGMA_TOKEN = "${secret:FIGMA_TOKEN}" }
repos = ["git@github.com:acme/app.git"]
```

A chat whose project's git origin is in `repos` gets the server under its name. Reviewer chats do not.
The host starts the server at the first call and keeps one process for all chats. Only tools pass through:
resources, prompts and sampling do not. On a hub (`duckdock host hub`), the hub runs the servers it declares and
its members' chats call them through it, with no client open.

- A server is matched by the project's `git remote` origin, which an agent that can write the repo can change. Give
  a server only what that project's agents may use.
- A chat gets its servers when its agent starts. A server added later, or a hub that came up later, reaches it at
  its next start.
- A server's name replaces the agent's own MCP server of that name in those chats.
- What a server answers has its env's secrets masked.

## Upgrading

```bash
brew upgrade --cask askrubberduck/tap/duckdock   # macOS
brew upgrade askrubberduck/tap/duckdock          # Linux
```

A newer client brings an idle hostd up to its version by itself. A busy one is left alone and marked
outdated: quit the app, then in the TUI select the host's row and press `R`. Running turns and scripts
stop; the chats resume afterwards.

## Read next

- [docs/hosts.md](docs/hosts.md): hosts, tools, logins through the host, GitHub access, and why not `ssh -A`.
- [docs/factory.md](docs/factory.md): the steps that a project adds to the factory line.
- [docs/remote.md](docs/remote.md): the remote panel for a phone, Remote Control on claude.ai, what a paired device may do, and
  what the panel does not protect against.
- [docs/security.md](docs/security.md): what duckdock trusts, what it protects and what stays open.
- [desktop/README.md](desktop/README.md): building the desktop app and the Linux `.deb`.

## Known limits

- The desktop app is macOS on Apple Silicon only, and not notarized by Apple.
- Hosts: Linux x86_64 and aarch64, macOS on Apple Silicon.
- `host add` needs an alias that works with `BatchMode=yes`: no password prompts, no agent forwarding.

## License

duckdock is under the [MIT license](LICENSE). Its builds carry parts under other licenses. Each release lists them in
`THIRD_PARTY_NOTICES.md`; the desktop app has the file in its resources.

The Claude Agent SDK is one of these parts and is not open source.
[Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) apply to it.

The names and logos of the agents belong to their owners. duckdock is not affiliated with them.
