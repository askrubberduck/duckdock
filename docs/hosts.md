# Hosts

This page is for you if you run agents on another machine. It tells how to add a host, update hostd, install tools, log
in agents and give the host GitHub access.

duckdock runs agents on your own machines over SSH. Each machine is a host. A host runs `hostd`, a small daemon that
owns the chats, workspaces and scripts there. The TUI, the web UI and the desktop app are clients that connect to
hostd. The host `local` is this machine, and it is always there. Each other host is an alias of your SSH config.

## Remote hosts

### Adding a host

Before you add a host, check these conditions:

- The host is an alias from your `~/.ssh/config`, or you know its SSH URL.
- You can reach the host without a password prompt. duckdock runs ssh with `BatchMode=yes`.
- The host runs Linux x86_64, Linux aarch64, or macOS on Apple silicon.
- The host itself has the agent CLIs that you want: claude, codex, opencode, antigravity, grok. It also has git, tmux
  and, for GitHub, gh. duckdock can install the missing ones: see
  [Installing tools on a host](#installing-tools-on-a-host).

To add, list or remove a host, use these commands:

```bash
duckdock host add <ssh-alias>   # or: bun src/main.ts host add <ssh-alias>
duckdock host add ssh://me@box:2222 --name box   # no alias yet: duckdock writes its Host block
duckdock host ls
duckdock host off <ssh-alias>   # stop connecting to it; its hostd keeps running. host on: connect again
duckdock host rm <ssh-alias>
```

`host rm` erases the shared secrets on the host. If the host does not answer, the secrets stay there, and the command
says so.

In the app, use **+ host** in the sidebar, or Settings › **Add host…**.

`host add` deploys duckdock to the host:

- It copies the build for the host's platform to `~/.duckdock/bin/duckdock`, streamed over ssh.
- It saves the alias in `~/.config/duckdock/hosts` on this machine. For an SSH URL, it writes the Host block to
  `~/.config/duckdock/ssh_config`.

Clients then connect with `ssh <alias> ~/.duckdock/bin/duckdock hostd --bridge`. If hostd is not running on the host,
this command starts it. hostd keeps running after you disconnect. Chats, scripts and their state stay on the host.

Some Linux hosts end your processes when you log out. hostd and its chats then stop too. The app's check of a new host
says so. On such a host, run `loginctl enable-linger` one time.

While "Commands in a container" is on, the new host also runs tests and checks of your other hosts' chats. It gets their
code and `.env` files. See [The pool](containers.md#the-pool).

### The hub

The hub is one host whose hostd keeps a connection to the other hosts that you added. It does this even with no client
open. It logs in with its own key. The other hosts are its members. `local` is never a member. A host behind
`ProxyJump` or `ProxyCommand` cannot be one.

The hub also keeps your kits, the vault's secrets and the folders of your groups, and gives them to its members.

To make a host the hub:

1. Connect to each host one time with ssh from this machine.
2. Run `duckdock host hub <alias>`, or use Settings › Hub. The alias can be `local`. The hub then stops when this
   machine sleeps.

To move the hub, do the same for the other host. The kits, secrets and folders move too. If the old hub does not
answer, or a host lacks the newest files, the command stops. It says what you can lose and names the flag to go on.

The command sets up each host that can be a member:

- It adds the hub's key to the host's `~/.ssh/authorized_keys`. The key can only run `duckdock hostd --bridge`.
- It copies to the hub where the host is (HostName, User, Port).
- It copies to the hub the host keys that your `~/.ssh/known_hosts` holds for the host.

Settings › Hub lists the members and says which are connected. To end the hub, run `duckdock host unhub <alias>`. The
keys stay on the hosts.

Settings › Trackers › Agents says how agents reach your tickets:

- **Off:** they do not.
- **Relay:** they ask through your open client. The tracker tokens stay on this machine.
- **Sync:** each host gets the tokens as secrets.

With a hub, your client gives the tokens to the hub in Relay and in Sync. A member gets no tokens. It asks the hub, so
its agents get tickets with no client open. In Relay, an open client answers its agents too.

The hub's [project MCP servers](mcp.md#project-mcp-servers) serve its members' chats too. A member's chat calls
the hub, and the hub runs the server. While the hub is unreachable, such a call fails.

### Folders of a group (beta)

A group is a set of hosts that share kits, variables and folders. Each host is in one group. A new host joins the group
**Main**, unless you change that. To make a group, use **New group…** in Settings › Hosts. Then move hosts into it.

A folder of a host group stays the same on all hosts of the group, also when every client is closed. Add it in
Settings › Hosts, or with `/groups` in the TUI. The folder has one path for all hosts. A host can have its own path.
You can leave files out by pattern.

The hub passes the changes on. Without a hub, this machine does. duckdock installs [Mutagen](https://mutagen.io) for the
folder on each host. This copy is separate from your own Mutagen.

This machine takes part only where you allow it: **Allow** or **Add this computer** at the folder. It can then take part
in a folder of any group. A hub can change the files in that folder, and in no other.

If two hosts change one file at the same time, both versions stay and the folder shows a conflict. Open the folder in the
app or the TUI, compare the versions and select **Keep this one**. duckdock moves the other versions out of the folder.
It deletes none of them, and a notice gives the path of each one on its host.

Settle two kinds of conflict by hand, on the hosts: one between a file and a folder, and one with a host that your client
cannot reach.

If you delete the folder from the group, its files stay on all hosts.

### Updating and restarting hostd

```bash
brew upgrade --cask askrubberduck/tap/duckdock   # macOS
brew upgrade askrubberduck/tap/duckdock          # Linux
```

A packaged client is the app or an installed `duckdock`, not one that runs from source. A packaged client updates an
older hostd to its own version by itself. If chats or scripts are busy, the client waits until they end. The sidebar
shows **hostd outdated · restart** meanwhile.

**Caution:** a restart stops running turns and scripts. The chats resume afterwards. To restart an outdated hostd, use
the host's menu in the app, or in the TUI:

1. Quit the app. If it is open, it takes hostd back.
2. Select a row of that host.
3. Press **R**.

### Uninstalling

**Caution:** `~/.duckdock` on each host holds its chats, secrets and worktrees. If you delete it, work that you did not
push is lost. An uninstall keeps this folder.

1. If you turned on remote access, turn it off in Settings › Remote access. This also stops a panel that you moved to a
   host. `duckdock remote disable` stops only the panel of the machine where you run it.
2. If you have a hub, run `duckdock host unhub <alias>`.
3. Run `duckdock host rm <alias>` for each remote host. This erases the shared secrets there, if the host answers.
   hostd stays on the host.
4. On each remote host, stop hostd: `kill $(cat ~/.duckdock/hostd.pid)`.
5. Quit the app. Then run `duckdock host off local`. This stops hostd on this machine.
6. Run `brew uninstall --cask askrubberduck/tap/duckdock` on macOS, or `brew uninstall askrubberduck/tap/duckdock` on
   Linux.

### Installing tools on a host

The host's settings (Overview and system) list the tools that hostd finds on the host. Start an install in one of these
places:

- **App:** a missing tool has an **Install** button. An agent that shows "not installed" in Settings › Agents has one
  too.
- **TUI:** the host popup (**H**) has a row for each missing tool. Select the row and press enter.

The install runs in the background. If sudo needs a password, duckdock offers a terminal, where you can type it. When
the install succeeds, hostd reads your login shell's PATH again. It then finds the tool without a restart.

If a chat's agent is already running, it keeps the PATH that it started with. To use a new tool in that chat (for
example gh from claude), do one of these:

- Stop the chat's agent and send again.
- Restart hostd.

If the host has Homebrew, brew installs gh and glab. On macOS, brew also installs every agent but opencode. In all other
cases, this runs:

| Tool | Method | sudo | Lands in |
|---|---|---|---|
| claude | Anthropic's installer, `https://claude.ai/install.sh` (run with bash) | no | `~/.local/bin/claude`, updates itself |
| codex | OpenAI's installer, `https://chatgpt.com/codex/install.sh` (non-interactive) | no | `~/.local/bin/codex` |
| opencode | opencode's v2 installer, `https://opencode.ai/v2/install` (run with bash) | no | `~/.opencode/bin/opencode` |
| antigravity | Google's installer, `https://antigravity.google/cli/install.sh` (run with bash) | no | the installer's own folder |
| grok | xAI's installer, `https://x.ai/cli/install.sh` (run with bash) | no | the installer's own folder |
| gh | GitHub's release archive for the host's platform, checked against the release's checksums file | no | `~/.local/bin/gh` |
| glab | GitLab's release archive for the host's platform, checked against the release's checksums file | no | `~/.local/bin/glab` |
| chrome | Google's package `google-chrome-stable`: .deb with apt, .rpm with dnf or yum; `chromium` with apk, pacman or zypper; on macOS, Homebrew's cask | yes on Linux (none as root); no on macOS | the system's |
| adb | the package manager's `adb` or `android-tools`; on macOS, Homebrew's `android-platform-tools` | yes on Linux (none as root); no on macOS | the system's |
| git, tmux | the system's package manager: apt, dnf, yum, apk, pacman or zypper; on macOS, Homebrew | yes on Linux (none as root); no on macOS | the system's |

- The installers need curl or wget. The gh, glab and Chrome installers need curl. The claude, opencode, antigravity and grok
  installers need bash.
- An agent picks its executable from the PATH that it runs with. A `PATH` in Settings › Environment, or in an agent's
  env, wins over hostd's PATH. A wrapper or another installation that you set there thus stays in use.
- If the folder `~/.local/bin` exists, duckdock adds it to hostd's PATH. Not every shell has it on PATH.
- Without Homebrew, gh comes from GitHub, not from the distribution. Distribution packages are often too old. Ubuntu
  24.04 has 2.45, and duckdock needs 2.81 or newer.
- **No sudo:** git and tmux need an admin. The install log or the terminal names the exact command, for example
  `apt-get update && apt-get install -y tmux`. Most servers already have git.
- **macOS without Homebrew:** the install log tells you to install Homebrew, which needs an admin account. Then it tells
  you to `brew install` the tool.
- **opencode v2 only:** duckdock uses the API of opencode v2. A host with opencode 1.x shows "needs opencode v2", and
  its opencode chats do not start.
  - After v2 has run, it has migrated opencode's sessions, and v1 cannot open them any more. The install warns when it
    replaces a v1.
  - To upgrade opencode, use its **Install** button.
  - If `opencode --version` still says 1.x afterwards, an older copy (npm or Homebrew) comes first on PATH. Remove that
    copy.
- **opencode chats:**
  - A denied approval ends opencode's whole turn, not only that tool call. To continue, send a new message.
  - "Always" lasts until the chat's agent stops. It is never saved into opencode.
  - duckdock's instructions reach opencode as the first message of its session. A resumed chat thus keeps the
    instructions that it started with. After you change the project's prompt, start a new chat.

## Logging in agents on a remote host

Agent logins and the GitHub and GitLab logins run **on the host**, so their credentials live there. On the local host,
you log in as usual, in your own browser.

Where to start a login:

- **App:** use one of these places:
  - Settings › Agents, for claude, codex, opencode, antigravity and grok;
  - Settings › Git, for GitHub and GitLab;
  - the command palette ("Log in … on host").
- **TUI:** press **H** for the host popup. It has a row for each login. Select the row and press enter.

A paired device cannot open a login that needs a terminal.

### claude and codex

hostd runs these logins itself, without a terminal. A dialog shows the page's link.

- **claude:** select your kind of account. Sign in on the page. It shows a code. Paste the code into the dialog.
- **codex:** open the link on any device and type the code that the dialog shows.

The login stops if it does not end in 15 minutes.

### opencode, antigravity, grok, GitHub and GitLab

These logins run their own CLI in a terminal over `ssh -t`. In the app, this is a terminal tab, which closes when the
login succeeds. A device code (GitHub) stays visible there.

duckdock catches the login's page on the host and opens it on your machine. Settings › General › **Links** says how. The
default is to ask each time:

- **Through the host:** a separate browser opens. Its traffic goes through the host, so the page sees the host's IP. A
  callback to `http://localhost:…` reaches the CLI on the host. Use this for a login with such a callback.
- **My browser:** the page opens in your usual browser. It sees your IP. A device code works here.

How "Through the host" works:

- The browser goes through a keeper of its own, a `duckdock browse-keeper` process. The keeper holds the browser's proxy
  port while the browser runs. Behind the port is an `ssh -D` tunnel to the host. If the tunnel is down, pages fail.
  They never go out from your machine. The tunnel starts again by itself.
- The browser's proxy is the tunnel. The host resolves host names, and `localhost` goes to the host. WebRTC sends
  nothing outside the proxy.
- Settings › General › **Browser profile** says what stays. **Per host** is the default: the browser and the host's
  cookies and logins stay. With **One-time**, duckdock closes the browser and deletes its profile after the login.
  With **Shared**, all hosts use one profile.
- On the host, the login runs with `BROWSER` and `GH_BROWSER` and PATH shims (`open`, `xdg-open`, `sensible-browser`,
  `x-www-browser`, `www-browser`). These give the URL back to your client over the terminal. The login installs nothing
  on the host. The shims live in a temporary folder for the login only.

Requirements and fallbacks:

- **A Chromium-family browser on your machine**, for "Through the host": Google Chrome, Chromium, Microsoft Edge or
  Brave. On macOS, it must be in `/Applications` or `~/Applications`. On Linux, it must be on PATH, with a display. The
  command line cannot point other browsers at a SOCKS proxy and a fresh profile.
- **None found** (or it fails to start): the login cannot open through the host here. The error shows the URL. Run the
  login from duckdock on a machine that has one of these browsers.
- **A CLI that opens no browser itself:** duckdock watches what the login prints. It looks for a login URL: one with
  `auth`, `login`, `device` or `redirect_uri=` in its path or query. It waits 3 s after the last new login URL. If the
  CLI has not opened one, duckdock opens that URL. It only lists other printed links (docs, pricing).
- **macOS hosts:** opencode can open its own browser on the host's desktop and not use the shims. Then the printed URL
  above opens on your side.

### When the login page does not open

If the page of a terminal login does not open, or the printed URL opens instead, read two logs. They show where the
login stopped. Each log has one line for each step and keeps the last 200 lines. A log cuts each URL to its scheme,
host, path and the callback's origin. Only you can read the logs.

- **On the host, `~/.duckdock/login.log`** has these lines:
  - the login's start (its terminal);
  - each browser call from the CLI, and how its hand-back went;
  - the exit.
- **On your machine, `~/.config/duckdock/login.log`** has what the app or the TUI received:
  - the hand-back;
  - the URL that it opened;
  - a fallback and its reason;
  - a browser that failed to start.

A hand-back is the URL's way from the host back to your client. `via=tty` means that it went straight to the terminal.
`via=file` means that the CLI's opener could not write to the terminal. The login then picks up the URL from a file. The
log also has the error.

If a browser call on the host has no matching line on your machine, the hand-back got lost on the way. For example, a
terminal multiplexer in the SSH session can cause this. If there is no browser call, the CLI never asked for a browser.

## Git and GitHub access on a host

Agents push, pull and open PRs with the host's git and gh, so the host needs its own GitHub access. Options a, b and c
below give this access. The recommended option comes first. For GitLab, log in with glab as above. It asks which GitLab
to use.

### a) gh login through the host, with git over HTTPS (what duckdock does)

The GitHub login (app or TUI, above) runs this command:

```bash
gh auth login --web --git-protocol https --hostname github.com
```

1. gh asks _Authenticate Git with your GitHub credentials?_ Answer **Y**. Git then uses gh as its credential helper for
   `https://github.com`. Plain `git push` over HTTPS then works for agents and scripts.
2. gh prints a one-time code and _Press Enter to open https://github.com/login/device in your browser..._ Press Enter.
3. Enter the code on the device page that opens.

After the login, Settings › Git shows gh's account. If you answered n in step 1, run `gh auth setup-git` on the host
later.

gh keeps the token in the host's credential store. If the host has none, gh keeps the token in a plain file.
`gh auth status` says where the token is.

duckdock reads the login state with `gh auth status --json`. If gh is too old for that, Settings › Git shows
"gh auth status failed (needs a gh with --json)". Update gh on the host.

### b) An SSH key on the host, for `git@github.com:` remotes

If the key has an empty passphrase, agents can use it unattended. Anyone with access to the host's account can use it
  too.

Generate a key on the host, not on your machine. Then add its public half to GitHub:

```bash
ssh-keygen -t ed25519 -C "duckdock@<host>" -f ~/.ssh/id_ed25519
gh auth refresh -h github.com -s admin:public_key   # once: lets gh add keys
gh ssh-key add ~/.ssh/id_ed25519.pub --title "<host>"
ssh -T git@github.com                                # check
```

You can also paste `~/.ssh/id_ed25519.pub` into GitHub › Settings › SSH and GPG keys.

### c) A token in duckdock's host secrets

Prefer a **fine-grained** token limited to the repositories that you need. It needs these permissions: Contents (read
and write), Pull requests (read and write), Metadata (read).

1. Open Settings › Environment on that host.
2. Save a secret with the GitHub token, for example `GH_TOKEN`.
3. Add the env entry `GH_TOKEN` = `${secret:GH_TOKEN}`.

hostd resolves the secret for its own gh calls (PR lists), for agents and for run scripts. Setup scripts, teardown
scripts and terminals do not get it. gh prefers `GH_TOKEN` over its stored login.

- The token **expires** on the date that you pick. Replace the secret before that date.
- If plain `git` over HTTPS must use the token too, set gh as git's credential helper one time:
  `gh auth setup-git --hostname github.com --force`. With `--force`, the host needs no gh login. gh reads `GH_TOKEN`
  when git asks.

### d) Why not SSH agent forwarding (`ssh -A`)

hostd and the agents keep working while you are disconnected. A forwarded SSH agent exists only while your ssh session
is open, so pushes would fail at random. duckdock's logins are meant to live on the host, independent of your machine.

## What git runs from the repository

Diffs, checkpoints and the per-file revert of the Changes tab run git in the workspace on the host. Git then also runs
these parts of the repo's own setup:

- the filter drivers in the repo's git config (`filter.<name>.clean`/`smudge`), for example git-lfs or git-crypt;
- the hooks `post-checkout` and `post-index-change`, on a revert;
- the hook `reference-transaction`, when duckdock writes a checkpoint ref;
- a `core.fsmonitor` hook, each time git refreshes the index.

They run whatever the project's trust in duckdock is. Trust governs the project's duckdock settings and scripts, not
git's own configuration. Commit hooks (`pre-commit`, `commit-msg`) never run, because duckdock writes checkpoints with
`git commit-tree`.

Revert takes only files that git tracks. It never touches untracked and ignored files. A renamed file goes back together
with its old path, in one restore.
