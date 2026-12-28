# Commands in a container

A chat can run its commands in a container. You choose two things in the chat: the host, and a sandbox or not.
The choice stays until you change it. A new chat runs its commands on its own host, without a container. This is a beta
feature: turn on "Commands in a container" in Settings › Containers.

| Choice | Where a command runs | What it can reach |
|---|---|---|
| this host | on the host, as always | all that you can |
| this host, sandbox | a container here | the project's files and the public internet |
| another host | a container there | the project's files, `.env`, and the network and `localhost` of the chat's host |
| another host, sandbox | a container there | the project's files and the public internet |
| Auto | tests and checks: the host where they end first; the rest: on the host | as on this host, or as on another host |

The agent, its keys and git stay on the chat's host. Only the commands that the agent runs with its `box_run` tool go to
the container. Claude Code and Codex have this tool. The agent gets it, or loses it, before its next turn. Another host
gives its processor, memory and disk. A command never uses the network of that host.

- The host that runs the container needs Docker 28 or newer. On Linux, a sandbox also needs gVisor: Settings › Containers
  installs it. A Mac without Apple's containers uses the VM of Docker Desktop.
- A Mac with macOS 26 or newer and Apple silicon can use Apple's `container` in place of Docker. Settings › Containers
  installs it with Homebrew. Each container then has a VM of its own. The Mac gets the memory back when the VM stops.
  duckdock uses Apple's containers as soon as they are installed. To go back to Docker, turn them off on the same page.
  A switch deletes the containers and the images that duckdock made on that host.
- The workspace must be a git repository. Its files go in as git sees them. `.git`, ignored files and new files with a
  secret's name stay out. Outside a sandbox, the `.env` files go in too.
- What a command changes stays in the container. The agent names the files that it wants in the workspace, and only a
  chat with full access can take them.
- The code in a sandbox can use the internet, so it can send the repository's content out. If you do not want that, turn
  the internet off in the settings of the host that runs it.
- If the other host does not answer, the command fails at once. duckdock does not run it on the chat's host.
- Your choice of another host lets the chat's host run commands there. This ends when no chat and no automation uses that
  host.
- Auto uses each connected host that can run containers. The agent keeps its own shell: you and the agent change nothing.
  duckdock times each test and check program, and sends it to another host only if earlier runs say that it ends sooner
  there. The first run is always on the chat's host.
- With Auto, a program that writes files stays on the chat's host, and so does a build. Codex needs full access for Auto.
  In its other modes all commands stay on the chat's host.
- The host's settings can turn on Auto for each new chat.
- An automation has the same choice, without Auto, for its command and for its new chat. A command runs in a new container, which goes
  when the run ends.
- A project names its image and its setup in its settings, under Scripts, or in `.duckdock/settings.toml`. This setup is
  not `[scripts.setup]`:

```toml
[sandbox]
image = "node:26.13.0-trixie"
setup = "npm ci"
```

- The first container runs this setup. The next sandboxes start from an image that has the setup's result. duckdock makes
  this image from the default branch.
- A container stops after 15 minutes without a command, and Apple's after a minute. duckdock removes it after a day without a command, or when you
  archive its workspace on the same host. The next command makes a new one.
- The settings of a host hold its limits: memory, cores, commands at one time, work on battery, days to keep.
- If the disk under the containers has less than 2 GB free, duckdock stops what runs in them.

See [docs/security.md](security.md#commands-in-containers) for the isolation boundaries.
