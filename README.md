<p align="center">
  <img src="assets/logo.svg" width="112" alt="duckdock">
</p>

# duckdock

[English](README.md) · [Русский](README.ru.md) · [duckdock.dev](https://duckdock.dev)

**One dock for every agent you let loose.**

Run Claude Code, Codex, opencode, Antigravity and Grok chats on your own SSH hosts. Watch, approve, steer, hand off and
move them from one TUI, desktop app or web UI. A small daemon, `hostd`, runs on each host. It keeps the chats, the
secrets and the logins there, where the work is.

<p align="center">
  <img src="assets/work-en.webp" alt="The Work board: tasks from all projects and hosts, by state">
</p>

**Before 1.0.** duckdock changes fast. A version works with the previous minor version only. Update your hosts and
clients together.

Rubber duck debugging started with one developer explaining one bug to one duck. Now there is a Claude on your
laptop, a Codex on the build box, an opencode on the big machine. Six terminal tabs all say `waiting for approval`.

The ducks need a dock. If you close the client, hostd continues to work. Your laptop can leave the conversation. The
work stays where it runs.

## You say, the duck does

| You say | What comes back |
|---|---|
| "give this task some room" | A workspace: its own git worktree on a branch named after a duck (`mallard`, `teal`, `eider`…), setup script run, a port of its own. Several chats can share it. A plain folder works too, and one with several repositories in it can run a task across them: a worktree of each, one chat. |
| "run it there, not here" | `duckdock host add <ssh-alias>`: the build streams to `~/.duckdock/bin/duckdock` on the host, hostd starts on first connect, chats outlive your session. |
| "ask before you do that" | In `ask` mode, the agent waits before it edits a file or runs a command. Allow, deny or always: answer from the TUI, the app or a paired phone. In `auto` mode, your rules and a reviewer model answer first. What "always" grants is spelled out before you grant it. |
| "Codex, take it from here" | A handoff: a new chat in the same workspace, opening with the old chat's condensed transcript and the git state, secrets redacted. The original chat stays. |
| "this belongs on the other machine" | Move an idle workspace between hosts: commits, uncommitted and untracked work, chats if you want them. Ignored files and host secrets stay behind. A chat in a plain folder moves with its history, without the files. |
| "what did it change?" | The changes panel: the workspace against its base, or one turn at a time. Revert a file; a checkpoint is taken first. Folded steps show their `+N −M`. |
| "open the PR" | PR, review state, CI checks and mergeability next to the work. A workspace straight from a PR number. A workspace goes to the archive when its PR merges, if you turn that on. |
| "get a second opinion" | A review: a read-only chat of another agent family reads the work and gives a verdict. |
| "what is on my plate?" | The Work board: tickets, workspaces and PRs of all projects and hosts, by state. Tickets come from Linear, Jira, GitHub Issues and GitLab Issues. |
| "run the project" | Setup, teardown and named run scripts, with their output and start, stop, restart. |
| "how much runway is left?" | Context use and plan limits (the 5-hour and weekly windows, credits) as each agent reports them. |
| "where do the keys live?" | On the host. Agent and GitHub logins run there. Clients can set a secret and list names; no call returns a host's own value. The vault's secrets go from its source (the hub, or your machine) to the host groups you select. |
| "give me the terminal" | `/native` hands the chat to the agent's own TUI on the host, then takes it back. `!` in the composer runs a shell command in the workspace. |

## Before you install

**An agent acts as you.** By default, it runs commands and changes files on the host. It does not ask first. Use a host
where you accept this behaviour. Keep backups. If you want approvals, select the `ask` mode.

## Install

The client runs on your machine. A host is any machine that you can `ssh` to without a password prompt.

```bash
brew tap askrubberduck/tap
brew trust --tap askrubberduck/tap               # Homebrew 7 loads a third-party tap only after this
brew install --cask askrubberduck/tap/duckdock   # macOS, Apple Silicon: desktop app + CLI, TUI and hostd
brew install askrubberduck/tap/duckdock          # Linux: CLI, TUI and hostd, one binary
```

For a manual install, use the release assets: `duckdock-darwin-arm64`, `duckdock-linux-{x64,arm64}.gz` (`gunzip`,
`chmod +x`) and `duckdock-macos-arm64.app.zip`.

Apple has not notarized the app. The cask removes the app's quarantine flag. If you unpack the zip yourself, run
`xattr -dr com.apple.quarantine duckdock.app` before the first launch.

From source, with [Bun](https://bun.sh):

```bash
bun install
bun src/main.ts       # TUI
bun run app:dev       # web UI, prints its URL
```

From source, `host add` needs the host builds. Make them first: `bun install --os='*' --cpu='*'`, then `bun run dist`.

## First host, first chat

`local` is always there. For another machine, use an alias from `~/.ssh/config`:

```bash
duckdock host add buildbox
duckdock
```

If you have no alias, give the ssh URL: `duckdock host add ssh://me@buildbox:2222`. duckdock writes the Host block
itself.

In the TUI, the host popup (`H`) shows the tools that the host does not have, and installs them. Among them are claude,
codex, opencode, antigravity, grok, gh, glab, git and tmux. opencode must be v2.

Log in from the same popup. In the app, use the host's settings and Settings › Agents. The GitHub and GitLab logins are
in Settings › Git. The browser opens on your machine. duckdock asks whether the login's traffic goes
through the host. See [docs/hosts.md](docs/hosts.md).

Then, in the TUI:

1. Press `a` to add a project.
2. Press `n` to make a workspace. The new-chat form opens.
3. Select the agent, the model and the permission mode.
4. Type your message.
5. Press `enter`.

**If you want approvals, select `ask`.** The default is `bypass`, unless you changed it in settings. In a project that
you marked unsafe, the default is `ask`. Chats of every agent but opencode start in plan mode. You can turn
plan mode off in settings or in the composer's `+` menu.

## More features

- **Host groups** (Settings › Hosts) give their hosts the same variables, secrets, kits and folders. A kit is a set of
  skills, MCP servers and tools.
- **The archive** (Settings › Archive) keeps a copy of each host's chats. If you lose a host, restore the copy on
  another one.
- **The usage report** shows the use of all hosts. `duckdock usage` prints it.
- **The feed** (Settings › Feed) lets the chats of a project write to each other. It is off until you turn it on.
- **Artifacts** (Settings › Artifacts) are documents that agents make for you. They are off until you turn them on.
- **The screen** (Settings › Screen) is a tab with a page from Chrome on your host. It is off until you turn it on.
- **Automations** (Settings › Automations) start a chat, a command or a ticket on a schedule or when
  something happens in duckdock. They are off until you turn them on.
- **Labs** have one more feature, off by default. Type `labs` in the palette, or `/labs` in the TUI:
  - **Factory:** agents take tickets and hand them in, and you accept the work.

## From a phone or another computer

- **The remote panel** (Settings › Remote access, or `duckdock remote enable` and `duckdock remote pair`)
  shows the chats of every agent. No duckdock server gets them.
- **Remote Control** mirrors one Claude chat to claude.ai, both ways. Turn it on in the chat's menu. In the TUI, use
  `/remote`. Anthropic then gets the chat's text and tool output. duckdock does not mask secrets in them.

[docs/remote.md](docs/remote.md) tells what each way sends and trusts.

## In the TUI

In the composer, letters are always text. `tab` moves between the composer and the lists. The letters of a list act only
while the list has focus.

`^k` opens the palette: chats, workspaces, every action. `/` lists commands (`/model`, `/usage`, `/tasks`, `/move`,
`/native`, `/shell`, `/keys` …). In an empty composer, `?` shows the keys. `esc` interrupts a running turn. `^c ^c`
quits, even a hung TUI.

| Where | Keys |
|---|---|
| Workspaces | `n` new, `a` add project, `d` remove, `m` move, `r` restore, `w` details, `p` trust, `c` checks, `[` `]` the PR stack, `I` import a chat |
| Chats | `enter` send, `^j` newline, `!` shell, `←` `→` between chat tabs |
| Host | `H` host popup, `R` restart an outdated hostd |

The keys also work on a Russian keyboard layout. The duck reads the key, not the letter.

## Trust, secrets, approvals

- A project's own `.duckdock/settings.toml` (scripts, env, prompt) applies only after you approve that exact content or
  mark the project trusted. After an approval, an edited file waits again. In a trusted project, an edited file applies
  at once. The file also shapes the project's factory line: [docs/factory.md](docs/factory.md).
- Setup and teardown are `[scripts.setup]` and `[scripts.teardown]` with a `command`. hostd does not ask before it runs
  them. For this reason, they run without secrets.
- A run script is `[scripts.run.<id>]` with `command` and optional `cwd`, `default` and `title`. duckdock shows the
  `title` instead of the id.
- To give a secret to an agent, write `${secret:NAME}` in env. hostd uses the host's own value. If the host has none,
  hostd uses the vault's value.
- The vault holds the secrets and files that host groups share. Its source is the hub. Without a hub, it is your
  machine.
- **A host's secrets and the vault are plain text**, in files that only your user can read. Two threats open the whole
  vault:
  - a copy of the source's disk: a VPS snapshot, a Time Machine backup, a copy of `~/.duckdock`;
  - a break-in on the source.
- To protect the vault, encrypt the source's disk and its backups.

[docs/security.md](docs/security.md) has the full model, with the limits of each protection.

## Sandboxes

A chat can run code apart from your files, logins and keys. Turn sandboxes on for a host in its settings, under
Sandboxes. The agent stays on the host. Its `sandbox_run` tool runs the command in a Docker container of the chat's
workspace.

- The container needs Docker 28 or newer. A Linux host also needs gVisor: the settings install it. A Mac uses the VM of
  Docker Desktop.
- The workspace must be a git repository.
- "Where they run" moves the containers to another host over SSH: `ssh://user@build-1`. The chat stays where it is.
- The workspace's files go in as git sees them. `.git`, ignored files and new files with a secret's name stay out.
- The code can use the internet, so it can send the repository's content out. If you do not want that, turn the internet
  off. The host and its private network are always closed.
- A project names its image and its sandbox setup in its settings, under Scripts, or in `.duckdock/settings.toml`. This
  setup is not `[scripts.setup]`:

```toml
[sandbox]
image = "node:26.13.0-trixie"
setup = "npm ci"
```

- The first sandbox runs this setup. The next sandboxes start from an image that has the setup's result. duckdock makes
  this image from the default branch.
- A sandbox stops after 15 minutes without a command. duckdock removes it after a week without a command, or when you
  archive its workspace. The next command makes a new sandbox.
- If the disk under the sandboxes has less than 2 GB free, duckdock stops what runs in them.

## Commands on another host

A project can run its long commands on another of your hosts. The chat, the keys and git stay on the chat's host. The
other host gives its processor, memory and disk. This is a Labs feature: turn on "Commands on another host" under Labs.

1. Install Docker on the other host.
2. Open the project's settings, Scripts, and select "Only on" the chat's host.
3. Select the host for long commands. Allow the chat's host there.
4. List the commands that always run there, for example `bun test`. The agent uses its `remote_run` tool for them and
   for other long commands.

- A command has the network, the DNS and the `localhost` of the chat's host. It cannot reach the other host's network.
- duckdock sends the project's changes before a command and brings the changed files back after it. If a file changed
  on both sides, yours stays. The agent gets the path of the other version.
- `.env` files go along only if you turn that on.
- The administrator of the other host can read the project there. Allow only hosts that you trust.
- The hosts talk over SSH. Between two servers, the chat's host needs its own SSH alias for the other one. Give the alias
  the name that duckdock shows.
- If the other host is not available, the command fails at once. duckdock does not run it on the chat's host.
- The other host's settings set the limits, and list each project there with its size. You can stop or delete one.

## Privacy

There is no duckdock account, no telemetry and no crash reports. Your chats, code and secrets never reach duckdock's
makers. Data leaves your hosts only for the services that you use:

- **Agents** send your prompts and your code to their providers, as they do without duckdock.
- **Git remotes, forges and trackers** get what your work with them needs.
- **Updates:** once an hour, the app and the TUI ask duckdock.dev, or GitHub, for the newest version. The request
  carries only the version of duckdock.
- **Remote Control** shows a Claude chat on claude.ai. It is off until you turn it on.
- **Notifications on a paired device** go through the push service of its browser. Their text is encrypted.

The full list is at [duckdock.dev/privacy](https://duckdock.dev/privacy).

## duckdock's MCP server

Every chat that hostd starts gets a stdio MCP server named `duckdock` (`duckdock mcp`). It works beside your own MCP
servers. It talks to hostd over `hostd.sock` with a token. The token is valid while that chat's agent runs.

"Asks" tells what happens in an `ask` chat. In a `bypass` chat, only `mcp_relay_put` asks.

| Tool | Does | Asks |
|---|---|---|
| `session_list` | the host's other chats: id, title, workspace, branch, status | no |
| `session_read` | the state and the last answer of another chat of the same project | no |
| `session_start` | a subchat of any agent that your settings allow; its answer comes back to the chat | only with Start set to Ask |
| `session_send` | one more message to a subchat it started | only with Start set to Ask |
| `session_stop`, `session_options` | stop a subchat it started; read the limits that you set for subchats | no |
| `review_request` | an independent review of the chat's work; `review_read` reads the verdict | yes |
| `sandbox_run` | a command in the workspace's sandbox; listed while the host has sandboxes on | no |
| `remote_run` | a command on the project's other host, with this host's network; listed while the project has one | yes |
| `open_url` | a card with a link in the chat; the link opens when you click it | no |
| `ticket_get` | a Linear or Jira ticket, a GitHub or GitLab issue: title, status, description, latest comments | no |
| `ticket_search` | my open tickets, filtered by key or title | no |
| `ticket_comment`, `ticket_create`, `ticket_edit`, `ticket_link` | write a comment, tickets, a title or description, links | yes |
| `ticket_move` | the ticket to its tracker's first `started` or `done` status | yes |
| `factory_enqueue` | propose a ticket for the factory line; it waits for your go | yes |
| `kit_list`, `kit_read` | read your kits | no |
| `kit_save` | save a kit; it goes to no host until you approve it | yes |
| `mcp_relay_list` | the MCP servers that the host runs for its chats | no |
| `mcp_relay_put` | add, replace or remove such a server | always, in each mode |

The feed and artifacts add their own tools while they are on. Start is in Settings › Subchats. With Ask, each message
waits until you deliver it.

The ticket tools appear after you set up trackers (app: Settings › Trackers, mode Relay or Sync). The default key is the
ticket that is attached to the workspace.

- **Relay** asks through your connected client. Without a hub, the tokens never leave the client.
- **Relay with a hub** (`duckdock host hub <alias>`): the hub gets the tokens too. It relays to the other hosts while
  the client is offline.
- **Sync** copies the tokens to each host as secrets. With a hub, only the hub gets them. It works while the client is
  offline.

A chat lists the tools that write to a tracker only in a trusted project. **There, a `bypass` chat writes to the tracker
without asking.**

## Project MCP servers

A host can run your own stdio MCP servers for the chats of the repos that you select. To add a server in the app:

1. Open Settings › MCP Relay and select **Add server**.
2. Give the name, the command, its arguments and its env. Write a secret as `${secret:NAME}`.
3. Select the repos.
4. Select where it runs: on one host or on all hosts of a group.

The chats of these repos get the server under its name. Reviewer chats do not get it. The host starts the server at the
first call and keeps one process for all chats. Only tools pass through: resources, prompts and sampling do not.

A hub (`duckdock host hub <alias>`) also serves its own servers to the chats of its members, with no client open.

- duckdock matches a server by the project's git origin. If the origin changes to another repository, the chats keep the
  servers of the old one until you confirm the change.
- A chat gets its servers when its agent starts. If a server or a hub comes later, the chat gets the servers at
  the agent's next start.
- In those chats, a server replaces the agent's own MCP server of the same name.
- duckdock masks the secrets of a server's env in the server's answers.

## Upgrading

```bash
brew upgrade --cask askrubberduck/tap/duckdock   # macOS
brew upgrade askrubberduck/tap/duckdock          # Linux
```

A newer client updates an idle hostd to its own version by itself. It does not touch a busy hostd, but marks it
outdated.

**Caution:** a restart of an outdated hostd stops the running turns and scripts. The chats resume afterwards.

To restart an outdated hostd, use the host's menu in the app. Or use the TUI:

1. Quit the app. If it is open, it takes hostd back.
2. Select the host's row.
3. Press `R`.

## Uninstalling

**Caution:** `~/.duckdock` on each host holds its chats, secrets and worktrees. If you delete it, work that you did not
push is lost. An uninstall keeps this folder.

1. If you turned on remote access, run `duckdock remote disable` on the machine that runs the panel.
2. If you have a hub, run `duckdock host unhub <alias>`.
3. Run `duckdock host rm <alias>` for each remote host. This erases the shared secrets there, if the host answers.
   hostd stays on the host.
4. On each remote host, stop hostd: `kill $(cat ~/.duckdock/hostd.pid)`.
5. Quit the app. Then run `duckdock host off local`. This stops hostd on this machine.
6. Run `brew uninstall --cask askrubberduck/tap/duckdock` on macOS, or `brew uninstall askrubberduck/tap/duckdock` on
   Linux.

## Read next

- [docs/hosts.md](docs/hosts.md): hosts, tools, logins through the host, GitHub access, and why not `ssh -A`.
- [docs/factory.md](docs/factory.md): the steps that a project adds to the factory line.
- [docs/remote.md](docs/remote.md): the remote panel for a phone and Remote Control on claude.ai. It tells what a paired
  device may do and what the panel does not protect against.
- [docs/security.md](docs/security.md): what duckdock trusts, what it protects and what stays open.
- [SECURITY.md](SECURITY.md): how to report a vulnerability.
- [CONTRIBUTING.md](CONTRIBUTING.md): how to report a bug, propose a feature and send a PR.
- [desktop/README.md](desktop/README.md): building the desktop app and the Linux `.deb`.
- [src/protocol.ts](src/protocol.ts): the contract between hostd and its clients.

## Known limits

- The released desktop app is for macOS on Apple Silicon only. On Linux, you can build a `.deb` yourself.
- Hosts: Linux x86_64 and aarch64, macOS on Apple Silicon.

## License

duckdock is under the [MIT license](LICENSE). Its builds carry parts under other licenses. Each release lists them in
`THIRD_PARTY_NOTICES.md`. The desktop app has the file in its resources.

The Claude Agent SDK is one of these parts and is not open source.
[Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) apply to it.

The names and logos of the agents belong to their owners. duckdock is not affiliated with them.
