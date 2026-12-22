# Hosts

duckdock runs agents on your own machines over SSH. Each machine (a "host") runs `hostd`, a small daemon that
owns the sessions, workspaces and scripts there; the TUI, web UI and desktop app are clients that connect to it.
`local` (this machine) is always there; other hosts are SSH aliases.

## Remote hosts

### Adding a host

A host is an alias from your `~/.ssh/config` that you can reach without a password prompt (duckdock runs ssh
with `BatchMode=yes`). Supported: Linux x86_64 and aarch64, macOS on Apple silicon. Install the agent CLIs you
want (claude, codex, opencode, antigravity, grok), plus git, tmux and, for GitHub, gh, on the host itself; duckdock
can install the missing ones (below).

```bash
duckdock host add <ssh-alias>   # or: bun src/main.ts host add <ssh-alias>
duckdock host add ssh://me@box:2222 --name box   # no alias yet: duckdock writes its Host block
duckdock host ls
duckdock host rm <ssh-alias>
```

In the app: **+ host** in the sidebar, or Settings › **Add host…**.

`host add` deploys duckdock to the host: it copies the build for the host's platform to
`~/.duckdock/bin/duckdock` (streamed over ssh) and saves the alias in `~/.config/duckdock/hosts` on this
machine. Clients then connect with `ssh <alias> ~/.duckdock/bin/duckdock hostd --bridge`, which starts hostd
there if it isn't running. hostd keeps running after you disconnect: chats, scripts and their state stay on the
host.

### The hub

`duckdock host hub <alias>` makes that host (or `local`) the dock's hub. Its hostd keeps a connection to every
other host you added, even with no client open. It logs in with its own key. The command adds that key to each
host's `~/.ssh/authorized_keys`, restricted to running `duckdock hostd --bridge`. It copies to the hub where each
host is (HostName, User, Port) and the host keys your `~/.ssh/known_hosts` holds for it. Connect to each host with
ssh from this machine once first. A host behind `ProxyJump` or `ProxyCommand` cannot be a member; the others are set up.
`duckdock host unhub <alias>` ends it; the keys stay on the hosts. To move the hub, unhub the old one first.
`host.info` lists the hub's members and whether each is connected.

With a hub, your client gives the hub the tracker tokens, as in Sync mode, unless the agents mode is Off. The hub
relays tickets to its members' agents, so they get tickets with no client open. The members keep the agents mode
you set: in Relay, an open client relays to them too; in Sync, they also hold the tokens themselves.

The hub's project MCP servers (README, Project MCP servers) serve its members' chats too: a member's chat calls the
hub, which runs the server. While the hub is unreachable, such a call fails with "no host runs MCP server …".

### Folders of a group (beta)

A folder of a host group stays the same on all hosts of the group, with every client closed too. Add it in Settings ›
Groups, or with `/groups` in the TUI. It has one path for all hosts. A host can have its own path, and you can leave
files out by pattern. The hub passes the changes on; without a hub, this computer does. duckdock installs
[Mutagen](https://mutagen.io) for it on each host, apart from your own.

This computer takes part only where you allow it. It can then take part in a folder of any group. A hub can change the
files in that folder, and in no other.

If two hosts change one file at the same time, both versions stay and the folder shows a conflict. Delete the version
that you do not want, on its host. If you delete the folder from the group, its files stay on all hosts.

### Updating and restarting hostd

A packaged client (the app, or a built `duckdock`) brings an older hostd up to its own version by itself when
nothing is running there. If chats or scripts are busy it leaves hostd alone and the sidebar shows **hostd
outdated · restart**; in the TUI, select a row of that host and press **R**. Restarting stops running turns and
scripts; chats resume afterwards.

### Installing tools on a host

The host's settings (Overview and system) list the tools that hostd finds on the host. A missing tool has an
**Install** button, and so does an agent that shows "not installed" in Settings › Agents. In the TUI, the host popup (**H**) has a row for
each missing tool: select it and press enter.

Install runs in the background. If sudo needs a password, duckdock offers a terminal, where you can type it. When it
succeeds, hostd reads your login shell's PATH again and finds the tool without a restart. A chat whose agent is already running keeps the PATH it started with: to use a tool installed since from
inside it (say gh from claude), stop the chat's agent and send again, or restart hostd.

With Homebrew on the host, brew installs gh and glab, and on macOS every agent but opencode. Otherwise, this runs:

| Tool | Method | sudo | Lands in |
|---|---|---|---|
| claude | Anthropic's installer, `https://claude.ai/install.sh` (run with bash) | no | `~/.local/bin/claude`, updates itself |
| codex | OpenAI's installer, `https://chatgpt.com/codex/install.sh` (non-interactive) | no | `~/.local/bin/codex` |
| opencode | opencode's v2 installer, `https://opencode.ai/v2/install` (run with bash) | no | `~/.opencode/bin/opencode` |
| antigravity | Google's installer, `https://antigravity.google/cli/install.sh` (run with bash) | no | the installer's own folder |
| grok | xAI's installer, `https://x.ai/cli/install.sh` (run with bash) | no | the installer's own folder |
| gh | GitHub's release archive for the host's platform, checked against the release's checksums file | no | `~/.local/bin/gh` |
| glab | GitLab's release archive for the host's platform, checked against the release's checksums file | no | `~/.local/bin/glab` |
| git, tmux | the system's package manager: apt, dnf, yum, apk, pacman or zypper; on macOS, Homebrew | yes on Linux (none as root); no on macOS | the system's |

- The installers need curl or wget (gh's and glab's need curl). Those of claude,
  opencode, antigravity and grok need bash.
- An agent picks its executable from the PATH it runs with: a `PATH` set in Settings › Environment (or an agent's
  env) wins over hostd's, so a wrapper or another installation set there stays in charge.
- duckdock adds `~/.local/bin` to hostd's PATH when that folder exists, since not every shell has it on PATH.
- Without Homebrew, gh comes from GitHub, not the distribution: distribution packages are often too old
  (Ubuntu 24.04 ships 2.45; duckdock needs 2.81 or newer).
- **No sudo:** git and tmux need an admin. The install log or the terminal names the exact command, for example
  `apt-get update && apt-get install -y tmux`. Most servers already have git.
- **macOS without Homebrew:** the install log says to install Homebrew (it needs an admin account) and then `brew install`
  the tool.
- **opencode v2 only:** duckdock speaks opencode v2's API. A host with opencode 1.x shows "needs opencode v2" and
  its opencode chats don't start; its Install button upgrades it. The install warns when it replaces a v1: once v2
  has run, it has migrated opencode's sessions and v1 can't open them any more. If `opencode --version` still says
  1.x afterwards, an older copy comes first on PATH (npm or Homebrew): remove that one.
- **opencode chats:** a denied approval ends opencode's whole turn, not only that tool call; send a new message to go
  on. "Always" lasts until the chat's agent stops and is never saved into opencode. duckdock's instructions reach
  opencode as the first message of its session, so a resumed chat keeps the ones it started with: after changing the
  project's prompt, start a new chat.

## Logging in agents on a remote host

Agent logins and the GitHub and GitLab logins run **on the host**, so their credentials live
there. Since 0.2.15 the login's web traffic also goes **through the host's network**: the OAuth pages, the
device-code page and the CLI's `http://localhost:…` callback see the host's IP, not yours, while the browser
window opens on your machine.

How it works:

- The login runs in a terminal over `ssh -t`.
- The browser goes through a keeper of its own: a `duckdock browse-keeper` process holds the browser's proxy port
  while the browser runs, with an `ssh -D` tunnel to the host behind it. With the tunnel down, pages fail; they never
  go out from your machine. The tunnel starts again by itself.
- On the host, the login runs with `BROWSER` and `GH_BROWSER` and PATH shims (`open`, `xdg-open`,
  `sensible-browser`, `x-www-browser`, `www-browser`) that hand the URL back to your client over the terminal.
  Nothing is installed on the host; the shims live in a temp dir for the login only.
- Your client opens the URL in a **separate** Chromium-family browser with a throwaway profile, proxied through
  the tunnel: host names are resolved by the host, `localhost` goes to the host, and WebRTC sends nothing outside
  the proxy. When the login ends, that browser is closed and its profile deleted. With a kept profile (Settings ›
  General), the login opens in the host's browser, which stays.

Requirements and fallbacks:

- **A Chromium-family browser on your machine:** Google Chrome, Chromium, Microsoft Edge or Brave (macOS:
  in `/Applications` or `~/Applications`; Linux: on PATH, with a display). Other browsers can't be pointed at a
  SOCKS proxy and a fresh profile from the command line.
- **None found** (or it fails to start): the login can't open through the host here. The error shows the URL. Run
  the login from a duckdock that has one of these browsers.
- **A CLI that opens no browser itself:** duckdock watches what the login prints. 3 s after the last new
  authorization-looking URL (`auth`, `login`, `device` or `redirect_uri=` in its path or query), if the CLI hasn't
  opened one, that URL opens. Printed links that don't look like a login (docs, pricing) are only listed.
- **macOS hosts:** codex and opencode may open their own browser on the host's desktop instead of using the
  shims; then the printed URL above is what opens on your side. On Linux hosts, codex and claude use the shims.

Where to start a login:

- **App:** the host's menu (**Log in claude / codex / opencode / GitHub**), the command palette ("Log in … on
  host"), or Settings › Agents (each agent's **Run …** button; GitHub at the bottom). The login opens in a terminal
  tab; when it succeeds, the tab closes. A device code (GitHub) is printed there and stays visible.
- **TUI:** press **H** for the host popup, then **1** claude, **2** codex, **3** opencode, **4** GitHub.

The local host logs in as usual, in your own browser.

If the login page doesn't open (or the printed-URL fallback opens instead), two logs say where it stopped, one line
per step, URLs cut to scheme, host, path and the callback's origin, last 200 lines, readable only by you:

- on the host, `~/.duckdock/login.log`: the login's start (its terminal), each browser call from the CLI and
  how its hand-back went (`via=tty` straight to the terminal, `via=file` through a file the login picks up when the
  CLI's opener can't write the terminal, with the error), and the exit;
- on your machine, `~/.config/duckdock/login.log`: what the app or TUI received (the hand-back, the URL it opened,
  a fallback and why, a browser that failed to start).

A browser call on the host with no matching line on your machine means the hand-back was lost on the way (for
example a terminal multiplexer in the SSH session); no browser call means the CLI never asked for a browser.

## Git and GitHub access on a host

Agents push, pull and open PRs with the host's git and gh, so the host needs its own GitHub access. Options,
recommended first:

Diffs, checkpoints and the Changes tab's per-file revert run git in the workspace on the host. Any filter
drivers the repo's git config sets up (`filter.<name>.clean`/`smudge`, e.g. git-lfs or git-crypt) run then too,
whatever the project's trust in duckdock: trust governs the project's duckdock settings and scripts, not git's
own configuration. So do the repo's own hooks that those git commands fire: `post-checkout` and `post-index-change`
on a revert, `reference-transaction` when a checkpoint ref is written, a `core.fsmonitor` hook whenever the index is
refreshed. Commit hooks (`pre-commit`, `commit-msg`) never run: checkpoints are written with `git commit-tree`.
Revert takes only files git tracks; untracked and ignored files are never touched. A renamed file goes back
together with its old path, in one restore.

### a) gh login through the host, with git over HTTPS (what duckdock does)

The GitHub login (app or TUI, above) runs

```bash
gh auth login --web --git-protocol https --hostname github.com
```

gh first asks *Authenticate Git with your GitHub credentials?*: answer **Y** so git uses gh as its credential
helper for `https://github.com`, and plain `git push` over HTTPS works for agents and scripts. If you answered n,
run `gh auth setup-git` on the host later. gh then prints a one-time code and *Press Enter to open
https://github.com/login/device in your browser...*; enter the code on the device page that opens. Settings › Agents shows gh's account once logged in.
gh keeps the token in the host's credential store, or in a plain file when the host has none (`gh auth status`
says where). duckdock reads the login state with `gh auth status --json`; a gh too old for that shows "gh auth status
failed (needs a gh with --json)" in Settings › Agents: update gh on the host.

### b) An SSH key on the host, for `git@github.com:` remotes

Generate a key on the host (not on your machine) and add its public half to GitHub:

```bash
ssh-keygen -t ed25519 -C "duckdock@<host>" -f ~/.ssh/id_ed25519
gh auth refresh -h github.com -s admin:public_key   # once: lets gh add keys
gh ssh-key add ~/.ssh/id_ed25519.pub --title "<host>"
ssh -T git@github.com                                # check
```

Or paste `~/.ssh/id_ed25519.pub` into GitHub › Settings › SSH and GPG keys. An empty passphrase lets agents use
the key unattended; anyone with access to the host's account can use it too.

### c) A token in duckdock's host secrets

In Settings › Environment on that host, save a secret (e.g. `GH_TOKEN`) with a GitHub token, then add the env
entry `GH_TOKEN` = `${secret:GH_TOKEN}`. hostd resolves it for its own gh calls (PR lists) and for agents and
scripts; it is not given to terminals. gh prefers `GH_TOKEN` over its stored login.

- Prefer a **fine-grained** token limited to the repositories you need (Contents: read and write, Pull requests:
  read and write, Metadata: read).
- It **expires** on the date you pick; replace the secret before then.
- For plain `git` over HTTPS to use it too, set gh as git's credential helper once:
  `gh auth setup-git --hostname github.com --force` (`--force`: no gh login on the host is needed; gh reads
  `GH_TOKEN` when git asks).

### d) Why not SSH agent forwarding (`ssh -A`)

hostd and the agents keep working while you are disconnected; a forwarded agent exists only while your ssh
session is open, so pushes would fail at random. duckdock's logins are meant to live on the host, independent of
your machine.
