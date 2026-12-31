# Commands in a container

A chat can run its commands in a container. You choose two things in the chat: the pool or the chat's host, and a
sandbox or not.
The choice stays until you change it. This is a beta feature: turn on "Commands in a container" in Settings › Containers.
While it is on, your hosts are one [pool](#the-pool), and a new chat uses it.

| Choice                | Where a command runs                                                   | What it can reach                                                               |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| this host             | on the host, as always                                                 | all that you can                                                                |
| this host, sandbox    | a container here                                                       | the project's files and the package registries                                  |
| another host          | a container there                                                      | the project's files, `.env`, and the network and `localhost` of the chat's host |
| another host, sandbox | a container there                                                      | the project's files and the package registries                                  |
| Pool                  | tests and checks: the host where they end first; the rest: on the host | as on this host, or as on another host                                          |
| Pool, sandbox         | a container on a host of the pool that has a place                     | the project's files and the package registries                                  |

The menu offers another host by its name only if the chat uses it already.
An automation can still name one.

The agent, its keys and git stay on the chat's host. The commands that the agent runs with its `box_run` tool go to
the container. In a sandbox the agent has no shell of its own on the host. It uses the `git_run` tool for `git`, `gh` and
`glab`, and the hooks of the repository do not run there. The MCP servers from the agent's own settings are off, because
one of them can run commands on the host. The servers from duckdock's settings stay. Claude Code and opencode
do not load the project's own settings and hooks. If you turn the sandbox on while the agent has background tasks, they end
before its next turn. Claude Code, Codex and opencode work
in a sandbox. duckdock cannot turn off the shell of the other agents, so it refuses them there.

Each agent has the `box_run` tool. It gets the tool, or loses it, before its next turn. Claude Code and Codex wait
for the command's end. The other agents get an answer within 40 seconds, and ask again while the command runs. Another host
gives its processor, memory and disk. A command never uses the network of that host. Only the
making of an image does, and only for public base images and packages.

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
- A sandbox reaches the package registries of npm, PyPI, crates.io, Go, Maven, NuGet, RubyGems, Packagist, Debian, Ubuntu
  and Alpine. All other sites are closed. Change this in the project's settings, under Scripts › Internet:
  - **Packages only** is the default. Add more sites there, for example for the browsers of Playwright, for Electron or
    for a dependency from GitHub. Commands can download from such a site and send to it.
    Some packages lie on GitHub, not in a registry, and GitHub stays closed by default. The Gradle wrapper needs
    `github.com` and `release-assets.githubusercontent.com` for its distribution. Composer needs `api.github.com` and
    `codeload.github.com` for most packages. You can also put Gradle or the packages into the project's image.
  - **All** opens the public internet. The code can then send the repository's content out.
  - **None** closes it. The setup installs the packages beforehand, from the default branch. New packages of a chat's branch
    do not install, and a task of several repositories gets none. Use it for secret code.
- A command that asked for a closed site shows it in the chat. You can open the site for the project there.
- A repository's `.duckdock/settings.toml` cannot change this. If a host has the internet of its sandboxes off, that wins.
- If the other host does not answer, the command fails at once. duckdock does not run it on the chat's host.
- Your choice of another host lets the chat's host run commands there. This ends when no chat and no automation uses that
  host.
- An automation has the same choice for its command and for its new chat. It uses the pool only for a sandbox. A command
  runs in a new container, which goes when the run ends.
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
- A terminal that an agent opens in such a chat runs in the same container. The container stays up while the terminal is
  open. The container ends with its terminals if you stop a command, a command runs out of time, or the image or the setup changes. A host keeps terminals in
  as many containers at one time as it runs commands. A server in a sandbox cannot be opened from outside it.
- The settings of a host hold its limits: memory, cores, commands at one time outside the pool, work on battery, days to
  keep.
- If the disk under the containers has less than 2 GB free, duckdock stops what runs in them.

## The pool

The pool is all your hosts that can run containers. The agent stays on its chat's host. Its tests and checks go to the
host where they end first.

- A host that you add to duckdock comes into the pool by itself. It takes commands of all chats at once, the open ones
  too. Host groups do not matter.
- The agent keeps its own shell: you and the agent change nothing. duckdock times each test and check program. It sends
  the program to another host if earlier runs say that it ends sooner there. The first run is on the chat's host, unless
  that host has no place.
- If the chat's host has no place, the program goes at once to a free host that ends it no later. A slower host gets it
  only after a wait on the chat's host: for the time that the program would lose there. If that is two minutes or more,
  the program does not go there.
- Commands of one project can wait for each other on one host, for example at a lock of the project's own. duckdock learns
  this from earlier runs, and sends the next one to another host.
- duckdock measures the cores and the memory of each run in a container. A host has a place for a command only if this
  much is free: the load of other programs counts too, and duckdock never gives out more cores or memory than the host
  has. The container of a command gets the memory that duckdock counts for it: half more than the last runs took, and
  no more. A command that no container has measured yet runs alone on a host.
- A command can wait for a host that is not ready yet: for half of the time that this host saves. It waits
  a minute at most for all such hosts together.
- If none of these hosts has a place, the command waits at each host that fits it, and takes the first place. At a
  slower host its wait begins later, by the rule above. The chat shows what is missing. On the chat's own host it
  waits two minutes at most, because the agent's shell has a limit. Then it runs there without a place.
- Settings › Containers shows for each host what is free, how many commands run and about how many more fit. Open a row to
  see the commands. **Memory** and **Cores** there are all that the host gives to commands.
- `duckdock pool explain "<command>"`, run in the folder of a project, says where the command would go now and why.
- If a command fails to start on a host, duckdock tries another one. A command that started never runs a second time
  after a lost connection. A failure on another host runs again on the chat's host, unless it fails there too.
- A program that changes files of the repository stays on the chat's host. So does a build, unless the project names what
  the build leaves (`out` below). Then only these files and folders come back into the workspace, over the ones that are
  there. Nothing is deleted. Git must ignore each of them. If one does not come back whole, the build runs again on the
  chat's host. Codex needs full access for the pool. In its
  other modes all commands stay on the chat's host.
- A sandbox of the pool goes to the chat's host if that has a place, else to the host with the most free cores. It stays
  there for all commands of the workspace. The host needs gVisor, or a Mac's VM.
- After each command, duckdock copies the files that the command changed in such a sandbox to the chat's host, as git sees
  them. If the host of the sandbox does not answer for 15 seconds, or refuses the command, the sandbox goes on another
  host with these files. The setup runs again there. Ignored files, links and files with a secret's name are not copied.
  Neither is what one command changes past 100 MB. The agent is told that the sandbox is a new one. A
  command that ran at that moment does not run again.
- To keep the pool's commands off a host, turn off **Give power to the pool** in Settings › Containers. The chats of that
  host still use the other hosts. A host that you chose in a chat or in an automation still runs its commands there.
- To keep a project's commands on the chat's host, turn off **Pool** in the project's settings. A file in the repository
  cannot change this.
- A host gets ready for the projects that ran tests, checks or builds in the last week, three at most: it makes an image
  with the project's packages. The image stays while that is so, also with no container on the host. It starts as the host comes into the pool. Until a host is ready for a workspace, the
  commands of that workspace go to the other hosts, or wait if that still ends sooner.
- A project can say what one command needs at least, and where it may run. The key is the command or its first words, in
  any folder of the project. `memory` is in GB. If duckdock measured more, that holds. `memory` counts only after a first
  run in a container. `where` is `"here"` for the chat's host only, or a list of host names. The chat's host is always
  allowed:

```toml
[sandbox.commands."bun run test:ui"]
memory = 6
cores = 4
where = ["build-1"]

[sandbox.commands."bun run build"]
out = ["dist"]
```

`out` counts from the folder in which the command runs. Name all that the build writes: other files stay on the host that
ran it.

- A host that you remove from duckdock leaves the pool at once, and its commands on the other hosts stop. If it is
  disconnected at that time, the other hosts still refuse it.
- The computers with duckdock and the hub each give the hosts a list of the pool, and renew it every day. The open row of a
  host in Settings › Containers shows who gave it a list and when. **Remove** ends that list, for example of a computer
  that you no longer have. A list that nobody renews for 30 days ends by itself.
- With a hub, the hub tells its members about each other when no client is open. Without one, an open client does it.
- If two hosts cannot reach each other over SSH, the hub connects them. Without a hub, the computer where duckdock is open
  does it. The files of the commands then go through that machine. A host tries a direct connection first, if it knows an
  address of the other one.
- A computer that no host can reach, such as your Mac, needs no open port. It calls the other hosts itself.
- If a Linux host lacks gVisor and needs no sudo password, duckdock installs gVisor when the host comes into the pool. If
  sudo needs a password, the host runs commands, but no sandboxes. **Install** in Settings › Containers then opens a
  terminal.

See [docs/security.md](security.md#commands-in-containers) for the isolation boundaries.
