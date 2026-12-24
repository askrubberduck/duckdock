# What duckdock trusts and what it protects

This page is the security model of duckdock: who trusts whom, what closes each boundary, and what stays open.
It describes what the code does. To report a vulnerability, read [SECURITY.md](../SECURITY.md).

A PR that moves a boundary changes this page too.

## The model in one paragraph

duckdock has no server of its own and no account. `hostd` runs on each host as your OS user and owns the chats, the
secrets and the agent processes. A client (the TUI, the app, a paired device) is a window to it. An agent is a process
that hostd starts as your user. duckdock limits what an agent can tell hostd. It does not limit what a process of your
user can do to your files: only a separate OS user or a sandbox does.

## Who trusts whom

| Boundary | What closes it | What stays open |
| --- | --- | --- |
| Another OS user → hostd | duckdock's home is mode 0700. The socket, the database and the secrets are in it. | Root, and a copy of the disk. |
| Client → hostd on a remote host | SSH. duckdock adds no login of its own. | Anyone who can SSH in as you is you. |
| Agent → hostd | hostd finds the processes that it started and gives them the agent's methods only. | A process that detaches from hostd looks like you. |
| A project's own settings file → host | The file applies only after you approve its exact content. | What you approve runs as you. |
| Chat → chat | A chat reads only chats of its own project. Text from another chat arrives marked as data. | An agent can still follow text that it reads. |
| Sandbox → host | A container with no mount, no capability and no address of the host. | The internet, while you leave it on. |
| Paired device → panel | A token for each device, stored as a hash. | See [remote.md](remote.md). |
| Hub → member host | The hub's key can run the bridge only. | The bridge reaches the member's hostd. |

## Transport

- **Local.** A client opens `hostd.sock` in duckdock's home. `src/hostd/home.ts` sets the home to 0700 at each start,
  also when it was wider.
- **Remote.** The client runs `duckdock hostd --bridge` through `ssh`. The bridge copies bytes between its stdio and
  the socket. SSH is the only authentication.
- **A new host key.** The client shows the key's fingerprint. When you accept it, the client scans the host again and
  adds the key only if the host still offers the same one (`src/client/deploy.ts`).
- **A hub.** The hub has its own SSH key. On a member, that key has `restrict` and a forced command: the bridge. A
  member's block in the hub's SSH config may hold only the host, the host name, the user and the port, because any
  other option could run a command on the hub (`src/hostd/hub.ts`).
- **The desktop app and the web UI.** `duckdock serve` listens on `127.0.0.1`, on a random port, and needs a random
  token. A request from a browser must come from duckdock's own page (`src/serve/main.ts`).
- **A paired device.** [remote.md](remote.md) owns this part: the two ways in, pairing, what a device may do and the
  known limits.

## What an agent may tell hostd

hostd looks at the process on the other end of the socket. If hostd started it (an agent, its shell, a script), the
process may call only the methods in `AGENT_METHODS` (`src/protocol/rpc.ts`). All other methods speak for you: send,
approve, deliver, trust, merge. hostd refuses them.

- An agent in `bypass` cannot approve its own work, and cannot write to another chat as you.
- What an agent puts on the factory line waits for your go, or for a rule that you set.
- A peer that hostd cannot identify counts as an agent: hostd refuses it.
- An agent's connection gets no broadcasts.
- Each chat has its own token for duckdock's MCP server. hostd writes it to a file that only you can read, never to
  the command line. A stopped agent's token is void.

**Known limit** (`src/hostd/peer.ts`): a process of your user that detaches from hostd (a double fork, `launchd`,
`cron`, `ssh localhost`) is not under hostd, so it passes as you. Only a separate OS user or an OS sandbox for agents
closes this.

## Permission modes

A chat runs in one of three modes (`src/protocol/session.ts`):

- `bypass`: the agent asks nothing before it runs a tool. **This is the default.**
- `ask`: each tool call waits for your approval.
- `auto`: your rules answer first, then the host's reviewer model, then you.

A project that you marked unsafe starts its chats in `ask`. The factory and a review start in `bypass`, whatever the
default says.

Permission rules are a convenience, not a sandbox (`src/rules.ts`). A deny rule sees through `;`, `&&`, `|`, `sh -c`,
`sudo` and `env`. It does not see through a script, an alias or `$(…)`.

## Secrets

- Host secrets and the vault are plain text in files of mode 0600 (`src/hostd/secrets.ts`, `src/hostd/vault.ts`). No
  encryption, no OS keychain. hostd repairs a wider mode and warns.
- Only hostd resolves `${secret:NAME}`, when it starts the agent. No RPC returns a secret's value: the secret methods
  write and list names only.
- An agent gets hostd's own environment, plus the env of its settings.
- duckdock keeps no copy of an agent's login. Each agent CLI keeps its own.
- `src/hostd/redact.ts` is the one redactor. It replaces each known secret with `${secret:NAME}` in what hostd stores
  or sends: events, errors, script output, MCP results, tracker and forge errors.

**Known limits:**

- The redactor matches a secret of 8 characters or more, and each line of a multi-line secret of 4 or more. A
  shorter value stays, because its replacement would damage ordinary text.
- File content and diffs reach the client as they are. They are your own files on your own host.
- A copy of the disk of the vault's source opens the whole vault. Encrypt that disk and its backups.

## A project's own settings

`.duckdock/settings.toml` is repository content, so anyone with a commit can change it. duckdock treats it as a trust
boundary (`src/hostd/settings-layers.ts`, `src/hostd/settings-file.ts`):

- Nothing in it applies until you approve it or mark the project trusted. The approval is for a hash of the exact
  content: an edited file waits again.
- It cannot allow a tool. Its `allow` rules are dropped and shown as ignored. Its `ask` and `deny` rules stay.
- It cannot name a secret.
- It cannot set an env name that runs code or moves network traffic (`PATH`, `NODE_OPTIONS`, `LD_*`, `GIT_*` and
  others: `EXEC_ENV` in `src/settings-schema.ts`), nor a provider's env.
- It cannot say what the factory's foreman may do.
- Setup and teardown scripts run without secrets.
- duckdock reads a project's own MCP servers only when you trust the project.

## Sandboxes

A sandbox runs a chat's commands, not the agent. It is off by default. The README's "Sandboxes" section tells how to
use it. What it isolates (`src/hostd/sandbox-docker.ts`, `src/hostd/sandbox-files.ts`, `src/hostd/egress.ts`):

- The container runs under gVisor on Linux and in Docker Desktop's VM on a Mac. It has no root, no capability, no
  mount, no Docker socket and no variable of the host.
- Files are copied in, never mounted: the workspace as git sees it, without `.git`. A new file with a secret's name
  stays out.
- A file that comes out is untrusted: a size limit, no links.
- The only way out of the network is duckdock's proxy. It resolves each name itself and connects to public addresses
  only. Private, link-local, metadata and tailnet ranges are closed.

**Known limits:**

- The agent stays on the host, with your files and logins.
- While the internet is on, the code can send the repository's content out.
- A file with a secret's name that the repository already has goes in.
- The chats of one workspace share one sandbox.

## Input at the boundaries

- Each boundary parses its input one time, with one zod schema: RPC params, MCP tool input, settings, and the JSON of
  trackers, forges and agent adapters. `AGENTS.md`, "Type contracts", has the rule.
- A path that a write takes is relative, with no `..`, and no `.git` in any spelling (`src/hostd/path.ts`).
- A workspace read resolves links first. It never returns duckdock's own files: the secrets and the database
  (`src/hostd/sessions-files.ts`).
- duckdock runs `git` and `gh` with an argument list, never a shell string. A branch name from a client or from
  GitHub is checked before git sees it (`src/hostd/git.ts`).
- A project's scripts, a chat's shell and a sandbox's command are shell on purpose: you wrote or approved them.

## What the app renders

An agent's output is untrusted.

- Markdown never becomes an HTML string. Raw HTML shows as text. A link works only for `http` and `https`. An image
  becomes a link, so nothing remote loads (`src/app/markdown.tsx`).
- The file viewer shows an HTML file in a frame with an empty `sandbox`: no script, an opaque origin. An SVG goes
  through `<img>` (`src/app/viewer.tsx`).
- The web page has a content security policy: scripts by hash, no frames from other sites, no forms
  (`src/serve/page.ts`). The desktop app has its own in `desktop/src-tauri/tauri.conf.json`.
- An agent's `open_url` opens nothing. It puts a card in the chat for you to click. The link must be `http` or
  `https`, with no hidden or direction-changing characters.

## Updates and the supply chain

- The client installs hostd on a host: it sends its own build over SSH.
- The app updates through Homebrew. The formula and the cask carry a SHA-256.
- The tools that duckdock installs on a host by itself are checked against a checksum: `gh`, `glab`, gVisor, the
  sync agent and a kit's binaries.
- A new npm release waits 7 days before Dependabot or `bun install` takes it.
- CI scans each PR and `main` for secrets with gitleaks. The workflows read the repository only, and pin each action
  by its commit.

## Rules for code

1. A value that leaves hostd goes through the redactor. A new store or a new channel calls `redact`.
2. A path from a client or an agent goes through `treePath` or the workspace's read guard. Do not write a new check.
3. An external command gets an argument list. A name from outside is checked before it is an argument.
4. A new method is the human's by default. Add it to `AGENT_METHODS` only with the human's decision. The same holds
   for a method that a paired device may call.
5. A new key of a project's settings file is untrusted. Say in `settings-layers.ts` what it may not do.
6. A file with a secret is 0600 from its creation, never made wide and then narrowed.
7. Text from an agent, a tracker or another chat that goes to a model is marked as data.
8. A test pins each of these. Extend the test that holds the property before you add one.
