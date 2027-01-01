# What duckdock trusts and what it protects

This page is the security model of duckdock. It is for you if you run duckdock on your hosts or change its code.
It tells who trusts whom, what closes each boundary, and what stays open. It describes what the code does. To report a
vulnerability, read [SECURITY.md](../SECURITY.md).

If a PR moves a boundary, change this page in the same PR.

## The model

duckdock has no account. No service of duckdock carries your data, with one exception: the relay for access from
anywhere. It is off by default, and it gets no readable chat and no token (see [Transport](#transport)). `hostd` runs
on each host as your OS user. It owns the chats, the secrets and the agent processes. A client (the TUI, the app, a
paired device) is a window to hostd. An agent is a process that hostd starts as your user.

duckdock limits what an agent can tell hostd. It does not limit what a process of your user can do to your files. Only a
separate OS user or a sandbox limits that.

## Who trusts whom

| Boundary                             | What closes it                                                                                        | What stays open                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Another OS user → hostd              | duckdock's home is mode 0700. The socket, the database and the secrets are in it.                     | Root, and a copy of the disk.                                                                  |
| Client → hostd on a remote host      | SSH. duckdock adds no login of its own.                                                               | Anyone who can SSH in as you is you.                                                           |
| Agent → hostd                        | hostd finds the processes that it started and gives them the agent's methods only.                    | A process that detaches from hostd looks like you.                                             |
| A project's own settings file → host | Its scripts and env apply only after you approve the content or trust the project.                    | What you approve runs as you.                                                                  |
| Chat → chat                          | A chat reads the work of its own project's chats only. Text from another chat arrives marked as data. | A chat sees the titles of the host's live chats. An agent can still follow text that it reads. |
| Sandbox → host                       | A container with no mount, no capability and no address of the host.                                  | The package registries and the sites that you open.                                            |
| Source host → executor host          | The executor's human lets the host in. A source can only ask for what hostd's list has.               | See [Commands in containers](#commands-in-containers).                                         |
| Paired device → panel                | A token for each device, stored as a hash.                                                            | See [remote.md](remote.md).                                                                    |
| Relay service → machine              | The service gets no token and no chat. The machine itself checks each device.                         | The service sees addresses and the traffic volume, and can refuse to connect.                  |
| Messenger → host                     | A helper hears the id of one linked account. You link it with a code that you read in duckdock.          | Whoever gets into that account is you to the helper.                                              |
| Hub → member host                    | The hub's key can run the bridge only.                                                                | The bridge reaches the member's hostd.                                                         |

## Transport

- **Local.** A client opens `hostd.sock` in duckdock's home. `src/node/home.ts` sets the home to mode 0700 at each
  start. It does this also when the mode was wider.
- **Remote.** The client runs `duckdock hostd --bridge` through `ssh`. The bridge copies bytes between its stdio and
  the socket. SSH is the only authentication.
- **A new host key.** The client shows the key's fingerprint. When you accept it, the client scans the host again.
  It adds the key only if the host still offers the same one (`src/client/hosts/deploy.ts`).
- **A hub.** The hub has its own SSH key. On a member, that key has `restrict` and a forced command: the bridge. A
  member's block in the hub's SSH config may hold only the host, host name, user and port. Another option could run a
  command on the hub (`src/hostd/hub/hub.ts`).
- **The desktop app and the web UI.** `duckdock serve` listens on `127.0.0.1`, on a random port. A random token
  admits a request. A browser page must also be a page of this machine (`src/serve/main.ts`).
- **A paired device.** [remote.md](remote.md) describes the two ways in, pairing, what a device may do and the
  known limits.
- **The relay service.** It is off by default. A machine proves its room with the key of its certificate. A device
  proves its token with an HMAC of a random challenge. Both proofs name the service and the room, so another service
  cannot use them. The process that reads packets from the network asks the panel to check a proof. It never opens the
  devices' database. It sends packets only to public addresses, at most eight for each call (`src/serve/remote/relay.ts`).
  All machines share a limit of traffic for a day. Once it is used up, the service connects nobody until midnight UTC.
- **The static page.** Its CSP lets it open a WebSocket to any host, because the relay can be your own. A CSP does not
  limit WebRTC, so it is not the page's protection against data that leaves.

## What an agent may tell hostd

hostd looks at the process on the other end of the socket. hostd starts agents, their shells and scripts. A process that
hostd started may call only the methods in `AGENT_METHODS` (`src/protocol/rpc/rpc.ts`). All other methods speak for you:
send, approve, deliver, trust, merge. hostd refuses them.

- An agent in `bypass` cannot approve its own work. It cannot write to another chat as you.
- A ticket can start an agent on the factory line, and you do not read it first. Its text can come from another person
  or from an agent. These limits hold:
  - The tracker's tickets enter only from the status that you named, and only with an assignee. In a public repository
    anyone can open an issue, but only its members can assign it. The author can still edit the text later.
  - A chat's agent needs your approval for `factory_enqueue`. In `bypass` it needs none.
  - Work that started without your press stops at the project's dollars for a week, and each task has its own limit.
    Another builder on a failed task gets a new limit, once.
  - A change of a protected path waits for you before the merge, and each merge does unless you set a rule.
  - What an agent on the line proposes waits for your go. A helper's task starts only by the right that you gave it.
- Once a day the factory's foreman, a model without tools, reads your short messages to the agents of a project with a
  factory line, and why its tasks stopped. duckdock hides known secrets first. A proposal changes nothing before your
  yes. `foreman.model = false` stops the reading.
- Failed work goes on without you: back to its builder, to another builder, then to its PR. The PR names the criteria
  that are not met. It merges only after your accept and a passed CI. Nothing else accepts work over a failed review.
- A document that passed its review goes to its ticket without your read. You can return it to its builder.
- The foreman acts without you only on a builder's question. It answers a builder's question only with a decision or an order from its memory, and only you put those there.
  A text of a ticket or of a builder is not one. If your answer to a builder's question is kept, the question stays
  beside it in quotes. The model is told that those are not your words, and the next builder sees the two apart. The foreman cannot merge, release, accept work, change a criterion or
  its own rights. An agent cannot undo its acts for you.
- On a builder's question, the foreman's model may read the files of that task's folder, with file reads and searches
  alone. duckdock refuses each read outside the folder. The model runs nothing and writes nothing. It reads no folder
  for a ticket before its start, and none in your talk with it. Its advice can quote a file. The advice shows on your
  screens and in your messenger, and its note goes to the builder, who reads that folder already. A new text of a
  criterion goes to the tracker and to the PR only by your act. duckdock hides only the secrets that it knows in the
  advice.
- A helper that you let advise the foreman reads the same case as the foreman, with your instruction and its own notes.
  It has no tools there, and hostd takes from it only one open act and a short reason. The foreman reads them as data.
  An opinion is never the proof that an act without you needs.
- A kit can offer a helper. It is off until you enable it, and then begins by itself. The kit gives its instruction alone:
  the rights, the model, the projects and the limit are yours to change. If the kit changes the instruction, the former one works until you take the new one.
- Only your own settings pick the scripts that give the foreman facts, never the project's file. A script runs as you, on
  the host, with the project's secrets, as other project scripts do. duckdock hides those secrets in its output. The
  foreman reads the output as data, and it is never the proof that an act without you needs.
- In your talk with the foreman its model has no tools either. Your words there can put a queued task first. A
  button does the rest: it sends a stopped task back to the queue, stops a task or defers a ticket, and only while the
  task stands as the answer read it. The model's word that you ordered such a step is not enough: it reads the text of
  tasks and builders too. No step there drops a task. An agent cannot write into that talk.
- You have one foreman for all your hosts. The model of one project with a foreman on reads the tasks and the foreman's
  notes of every such project. A project whose foreman is off stays out of it, and so do the answers made from it. A
  host that is away cannot say so: until it is back, the model may read earlier answers about its projects.
- Your question goes to one host, and your client brings the task titles, the money and the foreman's notes of the other
  connected hosts with it, and your last talk there. So what one host knows of its tasks reaches the model of another.
  Each host hides its secrets first. The hosts do not read each other. A task of another host moves only when you
  press the button, and that host moves it.
- When you call the foreman in a chat, it reads the end of that chat. Only the model of the chat's own project gets it.
- A process that hostd cannot identify counts as an agent: it gets the agent's methods only.
- Each chat has its own token for duckdock's MCP server. hostd gives it to that server, or puts it in a file that
  only you can read. It never goes on a command line. A stopped agent's token is void.
- A chat can wait for the checks of pull requests (`src/hostd/alarms.ts`). hostd reads them with the host's sign-in and
  asks nobody. The chat names only the PR's number: hostd reads the repositories of the chat's own workspace alone. The
  chat gets the names of the checks and their states, marked as untrusted data.

**Known limit** (`src/hostd/peer.ts`): a process of your user can detach from hostd, with a double fork, `launchd`,
`cron` or `ssh localhost`. It is then not under hostd, so it passes as you. Only a separate OS user or an OS sandbox
for agents closes this.

## Permission modes

A chat runs in one of three modes (`src/protocol/session.ts`):

- `bypass`: the agent asks nothing before it runs a tool. **This is the default.** Your deny rules still hold.
- `ask`: the agent asks before it edits a file or runs a command on the host, unless a rule of yours answers.
  Reads pass. Most of duckdock's own tools pass too. Each agent's CLI decides what counts as a read.
- `auto`: the agent asks as in `ask`. The host's reviewer model answers what your rules leave. The rest comes to you.

A project that you marked unsafe starts its chats in `ask`. Else a new chat gets the agent's default mode: the host's own,
or the one for all hosts. The factory and a review start in `bypass`. The default mode does not change this.

The human can change the mode of a chat that already runs. An agent cannot: its methods do not include this one.

- The new mode holds from the next tool call. An open ask still waits for the human.
- A Codex chat that leaves `bypass` keeps running unasked until its turn ends. The menu says so.
- A `/review` right after that still runs in Codex's old sandbox. The next message changes it.
- A factory or review chat, a read-only chat and a released chat keep their mode.

A chat that goes on with another agent keeps its mode. If the new agent refuses to start in `bypass` as root, the mode
becomes `ask`.

An agent of your own, over ACP, decides itself when it asks. duckdock puts it in its mode that asks, if it has one, and
answers its questions by the chat's mode. An agent that does not ask runs its tools unasked in an `ask` chat too.
Such an agent names its tools in free text, so no permission comes from that text (`src/adapters/acp-generic.ts`).
Such an agent also names the command that signs in to it. duckdock runs it in a terminal of that host only after you
click "Log in", and the button's tip shows it.

Permission rules are a convenience, not a sandbox (`src/lib/rules.ts`). A deny rule reads the text of a command:

- It sees through `;`, `&&`, `|`, `( )`, `{ }`, `$(…)`, `if` and loops.
- It sees through `sudo`, `env`, `find -exec`, a shell's `-c` line and git's options before the subcommand.
- It does not see through a script, an alias, a variable or a substitution in double quotes. It does not read a
  command on past a substitution. It does not know the options that another program takes before its subcommand.

A deny rule holds in each mode. In `bypass`, only deny rules hold. A refused call asks nobody: the agent gets the
reason, and the chat shows the rule.

- Claude Code, Codex and opencode give duckdock their calls before these run, also those of their subagents
  (`AdapterStart.denied` in `src/protocol/adapter.ts`). If the rules cannot be read, the call does not run.
- Grok, Antigravity and an agent of your own give duckdock only the calls that they ask about, as in `ask`. An allow
  rule in the agent's own settings goes first. Grok also gets your denied commands at its start and refuses them itself.
- The factory and the reviews work in `bypass`, so a deny rule holds for them too.
- An agent gets a changed deny rule at once or at its next start. A chat that waits for that start says so.

## Secrets

- Host secrets and the vault are plain text in files of mode 0600 (`src/hostd/settings/secrets.ts`, `src/hostd/settings/vault.ts`).
  duckdock does not encrypt them and does not use the OS keychain. If the file of the secret values has a wider mode,
  hostd repairs the mode and warns.
- Only hostd resolves `${secret:NAME}`. It does this for an agent that it starts, a run script, a project's MCP server
  and the host's own tools.
- No call returns a host's own secret. You can write a secret and list the names.
- The vault's values do travel, from the vault's source to its hosts. Without a hub, your client carries them.
- An agent gets hostd's own environment, plus the env of its settings.
- duckdock keeps no copy of an agent's login. Each agent CLI keeps its own.
- `src/lib/redact.ts` is the one redactor. It replaces each known secret with `${secret:NAME}` in what hostd stores
  or sends. This covers events, errors, script output, MCP results, and tracker and forge errors.

**Known limits:**

- The redactor matches a secret of 8 characters or more. For a secret of many lines, it matches each line of 4
  characters or more. A shorter value stays, because its replacement would damage ordinary text.
- File content and diffs reach the client as they are. They are your own files on your own host.
- A copy of the disk of the vault's source opens the whole vault. Encrypt that disk and its backups.

## A project's own settings

`.duckdock/settings.toml` is repository content, so anyone with a commit can change it. duckdock treats Conductor's
files in its place the same way. The file is a trust boundary (`src/node/settings-layers.ts`,
`src/hostd/settings/file.ts`):

- Its scripts, env and prompt apply only after you approve the file or mark the project trusted. Before that, only a
  valid branch prefix applies.
- An approval is for a hash of the exact content. An edited file waits for approval again. In a trusted project, an
  edited file applies without a new approval.
- It cannot allow a tool. duckdock drops its `allow` rules and shows them as ignored. Its `ask` and `deny` rules stay.
- It cannot name a secret.
- It cannot set an env name that runs code or moves network traffic. Examples are `PATH`, `NODE_OPTIONS`, `LD_*` and
  `GIT_*`. `EXEC_ENV` in `src/schema/settings.ts` has the others.
- It cannot set a provider's env.
- It cannot say what the factory's foreman may do.
- It cannot send commands to another host.
- Setup and teardown scripts run unasked, so they run without secrets.
- A run script gets the secrets when you start it and when the factory runs it. See [factory.md](factory.md).
- duckdock lists a project's own MCP servers only when you trust the project.
- Antigravity runs the hooks, MCP servers and plugins of a repository's own `.agents` folder without a question.
  duckdock starts no Antigravity chat in a project with such a folder until you trust the project.
- It cannot add an agent. An agent of your own is a command that runs as you, so only the host's settings name it. A
  paired device cannot write that command.
- duckdock does not know which files of a repository an agent of your own runs. It starts no chat of such an agent until
  you trust the project.
- Trust does not cover git. The filters and hooks of the repository's git setup run in each project. See
  [hosts.md](hosts.md#what-git-runs-from-the-repository).

duckdock's own programs also start in a project's folder. They load no `bunfig.toml` and no `.env` from there: the build
turns that off (`--no-compile-autoload-bunfig`, `--no-compile-autoload-dotenv`).

## Commands in containers

A chat can run its commands in a container, on its own host or on another one. A routine can run
its command, or the commands of its chat, in the same ways. The agent itself stays on the chat's host. The human chooses
the host and the sandbox for each chat and each routine.
See [Commands in a container](containers.md) for how to use it. The **source** is the chat's host. The **executor** is
the host that runs the container.

Each container (`src/hostd/box/docker.ts`, `src/hostd/box/apple.ts`, `src/hostd/box/files.ts`, `src/hostd/box/net.ts`):

- It has no root, no capability, no mount, no Docker socket and no variable of either host.
- A command in it has no network of the executor's. A relay in a container beside it passes each connection and each name to the
  source, which connects by itself. When the connection between the hosts ends, there is no network, and the command
  stops.
- duckdock copies files in and never mounts them. It copies the workspace as git sees it, without `.git`. A new file with
  a secret's name stays out.
- Nothing comes into the workspace by itself. A file gets there only if the agent names it, and only in a chat whose
  edits need no approval. The source checks each path: nothing goes into `.git`, through a link or out of the workspace. It accepts no
  links and applies a size limit.

A sandbox, for code that you do not trust:

- It runs under gVisor on Linux. On a Mac and in Docker Desktop, it runs in Docker's VM. With Apple's containers it has a
  VM of its own.
- The source connects it to public addresses only. Private, link-local, metadata and tailnet ranges are closed, and so
  are the source's own addresses and its IPv6 network. The source decides this, not the executor.
- By default a sandbox reaches package registries only (`PACKAGES` in `src/protocol/box.ts`). The project's
  settings can add sites, give all the internet, or turn it off. Only your own settings do this: a file of the repository
  cannot, and the agent has no method for it.
- The source checks each connection. A name that is not open does not resolve, and an address without a name is refused.
  On port 443 the name in the TLS must be the open one. A registry's connection that hides its name is cut. Port 80 works
  for the Debian and Ubuntu archives and for your own sites. No other port works.
- With **None**, the packages go into the project's image from the default branch, before the chat's files. The commands
  have no internet, and no setup runs in the chat's own container.
- A task of several repositories reaches only what its folder's project and each of them open.
- Each sandbox has a network of its own with the relay. It reaches no other container.
- It gets no `.env` file.
- The agent itself stays on the chat's host, with its file tools and its login. It starts without its own shell there
  (`AdapterStart.noShell`), and with duckdock's MCP server and those of duckdock's settings alone. Claude Code and opencode
  start as in a project that you do not trust: the project's own settings and hooks for them do not load. Codex decides
  about a project's `.codex` by its own list of trusted projects. An agent whose shell duckdock cannot turn off does not
  start (`boxCheck` in `src/agents.ts`).
- A subchat, a review, a helper's task and a chat that gets the plan have the same sandbox. A fork, a copy and a move to a
  host of 0.18 or newer keep it too.
- `git`, `gh` and `glab` run on the chat's host, by `git_run` (`src/hostd/git-line.ts`, `src/hostd/server/git-run.ts`). It
  takes one command from a list, starts no shell, and refuses the options that run a program. The repository's hooks and
  its file monitor are off, and a remote that is a folder is refused, as its hooks would run. A word
  that names a file outside the chat's folder is refused too. The agent's
  own file tools read and write only in the chat's folder, and write into no git folder there
  (`src/hostd/sandbox-files.ts`). Claude Code also writes its plans to its own plans folder. An agent also reads its
  plans, its skills and plugins, and the long answers of tools that it saved. opencode needs version 2.4.4 for this
  check. Your repository's config can name a program too. So duckdock asks you before `git_run` uses a program that this
  config, a submodule's config, or a stopped merge, rebase or cherry-pick names (`src/hostd/git-config.ts`). Your yes holds for that chat
  and that value, for a day at most. The command does not fetch, push or check out submodules. When a rule for `gh` or `glab` asks or denies, a call of its `api` asks too, unless it only reads. Your own
  config, global and system, is not checked. A chat that only reads, or that is in plan mode, gets the reading commands alone. Your
  permission rules hold for it, in `bypass` too.

A container outside a sandbox:

- A command in it reaches what the source reaches: the private network and the servers on `localhost`.
- The `.env` files of the project go in. They lie on the executor's disk until the container goes.
- `box_run` asks in an `ask` chat, as a command on the host does. A chat that only reads cannot run it.

Apple's containers on a Mac (`src/hostd/box/apple.ts`):

- Each container has its own VM and kernel, in a sandbox and outside one. The VM has no network device.
- The relay runs in the same VM, as its root. The commands run as another user with no capability. The relay's files are
  in a folder that only root can open.
- Apple's `container` has no switch against new privileges. duckdock takes the setuid and setgid bits from the image's
  files instead.
- Code that becomes root in its VM can take over the relay. It gains no address: the source still decides what the relay
  can reach.

Another host (`src/hostd/box/link.ts`, `src/hostd/box/serve.ts`, `src/hostd/box/mux.ts`):

- An executor serves only the hosts that its human let in. The human does that with the choice of the host in a chat, as
  they save a routine, or as they add a host while the pool is on. An agent, a paired device and the source cannot do it. An agent's draft names no host. The list is in the executor's database, not in its settings.
- The source gives its access up when no chat and no routine of its uses the executor. The executor's human can end it at any time. Then
  the connection closes at once.
- The two hosts talk over SSH, on a connection of its own. The host that reaches the other one opens it. Whoever opened
  it, only the source asks.
- The source never gets the executor's Docker socket. It can ask only for the operations in `boxAsk`
  (`src/schema/params/box.ts`).
- To make an image, the executor uses its own internet for two things: base images from a fixed list of public
  registries, and packages from a fixed list of public package registries (`src/hostd/box/image-pull.ts`,
  `src/hostd/box/net.ts`). It uses no login of its own for them. The setup of an image reaches all other addresses
  through the source. So do the commands of a chat, always. An image that the executor cannot get comes from the source.
- The name of each container and image has its owner's id in it. A source cannot reach another one's, nor the
  executor's own.
- The executor's human sets the limits: memory, cores, commands at one time, work on battery, how long an idle container
  stays, and the internet of sandboxes (`src/hostd/box/host.ts`). The source cannot. The human sees each container and can
  stop or delete it.
- The names of the hosts are labels. The machine's id decides. Whoever can SSH into a host as you can claim any id there,
  as with every other method.

The pool (`src/hostd/box/pool.ts`, `src/client/box/pool-sync.ts`, `src/hostd/sessions/heavy.ts`):

- While the beta is on, each host that you have in duckdock can run containers on each other one, with no more questions.
  Add only machines of your own.
- An added host gets the code and the `.env` files of the projects whose chats use the pool. A `.env` file never goes
  into a sandbox. Turn a project's **Pool** off to keep it on its chat's host. A file in the repository cannot set this.
- Only your client and the hub give a host its list of the others. An agent, a paired device and another host cannot.
  The hub gives lists only while your client has turned the pool on there. The hub of a member can let any host of its
  own in.
- **Give power to the pool** closes a host to the pool's commands at once. A host that you let in for its own chats or
  routines still runs those there. A command in a sandbox of such a host that runs there already goes on to its end. A paired device changes neither this switch nor the one of a project.
- A host that you remove from duckdock leaves the lists of the others, and what it runs there ends. A host that is
  disconnected then loses its own list when the hub finds it again. The removed host also loses the access that you gave
  it for its own chats, on each host that is connected at that moment.
- Each giver renews its list every day. A list that nobody renews for 30 days ends by itself, and with it the access of
  its hosts. Settings › Containers shows for each host who gave it a list and when. You can remove a list there at once.
- On Linux with root or a sudo without a password, duckdock installs gVisor one time when the host comes into the pool.
- The rules for another host apply to each host of the pool.
- The hub, or the computer where your client runs, joins two hosts of the pool that have no direct connection. The code,
  the `.env` files and the output of the commands pass through that machine. It can read and change them. This gives it no
  new power: it joins only hosts whose hostd it already controls over SSH. A host that
  knows an address of the other one tries it first. The list of the hub has no addresses.
- That machine also says which host asks. An executor believes it only for a host that its own list names together with
  that machine. It joins only hosts of its own list, and only for the operations in `boxAsk`. A computer that calls the
  others opens no port and gives them no other access.
- Each host of the pool can ask another one how many cores and how much memory it has free, and how many commands run
  there. The human of a host sees the line of each command that runs there, with known secrets removed.
- A project's file can say what a command needs and on which hosts it may run (`sandbox.commands`). It can keep a
  command off a host, or ask for more than duckdock measured, never for less. No container
  goes above the memory limit that the human of the host set. The container of a measured test, check or build gets only
  the memory that its place counts, so all of them together stay under that limit too.
- A wrapper on the `PATH` of the agent's shell gives test and check programs to the chat's host. The agent's own
  permissions apply first, because the shell starts the wrapper.
- The chat's host decides what may leave. It takes the class of the program from its own list, never from the wrapper.
  The wrapper has the token of its chat and no more.
- A program in a folder outside the workspace waits for its turn too, but it never leaves the chat's host.
- A sandbox of the pool can run on each host of the pool. Its code goes there, and no `.env` file. The files that a
  command changes come back to the chat's host as git objects in a folder of duckdock, never in the repository. duckdock reads
  no link, checks each name, runs no git filter on them and leaves out names that look secret. They never go into the workspace by themselves.
- A build leaves the chat's host only if the project names its results. The chat's host then takes these paths alone,
  with the checks of a named file: no link, nothing in `.git` or outside the workspace, and only what git ignores.
- Such a program runs in a container outside a sandbox: the project's files and `.env` go there without a question for
  each command. A chat that only reads and a chat in plan mode send nothing.
- The variables that the command line sets go too. Those that the shell had before it with the same value, paths, the
  values of stored secrets and names that look secret stay. A program with a secret in its arguments stays too.
- What the program writes to files stays there. The output comes back.
- After the program starts on another host, duckdock never runs it again by itself if the connection ends.

**Known limits:**

- The agent stays on the host, with your files and logins.
- With all the internet, the code in a sandbox can send the repository's content out.
- **Packages only** stops an accident, not code that leaks data on purpose. For secret code, use **None**. These ways stay
  open:
  - Many registries share a CDN with other sites. The `Host` header inside the TLS can lead to another site there.
    duckdock does not open the TLS.
  - Code with a login of its own can publish a package with the content.
  - The Go proxy gets the names of modules, and a name can carry data.
  - A site that you open can receive data too.
- A file with a secret's name that the repository already has goes in.
- The chats of one workspace with the same choice share one container. Each run of a routine has its own, and
  duckdock deletes it after the run.
- Root of the executor reads what is in a container: the project's files and the commands' memory. Use only an executor
  that you trust.
- On Linux a container outside a sandbox has Docker's own isolation, without gVisor. In the pool, this
  applies to each host that gives its power.
- A connection to a shut port of another host opens first and then breaks. A shut port of `localhost` refuses at once.

## Screens

A workspace's screen is a page in the host's own Chrome, an Android device that adb on the host knows, or an iOS
simulator that runs on the Mac. It is a beta feature, off by default (`src/hostd/screens/screens.ts`, `src/hostd/screens/web.ts`,
`src/hostd/screens/android.ts`, `src/hostd/screens/ios.ts`):

- Each project has a Chrome profile of its own, in duckdock's home. duckdock never opens your own profile.
- Chrome keeps its sandbox. If the sandbox cannot start, duckdock opens no screen.
- duckdock talks to Chrome through a pipe. No debugging port is open.
- An agent reads the page unasked. To open an address or to act on the page, it asks as the chat's permission mode says.
- Settings › Screen sets what duckdock's screen tools let agents do on a host: look and act, only look, or nothing. hostd
  checks it at each call. No project sets it. It does not limit `adb` or a browser in the agent's own terminal.
- A chat in plan mode looks at the screen, but hostd refuses its acts there. The Plan agent of opencode counts too.
- Your input takes the screen from the agent.
- A viewer draws the page from its content (`src/hostd/screens/mirror.ts`, `src/app/screen/dom.ts`). The content is
  untrusted. Its frame has `sandbox="allow-same-origin"` and runs no script. The viewer drops each address that hostd did
  not make. The frame also has a policy of its own that allows only `blob:` and `data:` files. hostd sends only files that the page itself loaded.
- A password field's value leaves the page as asterisks in that content. A hidden field's value does not leave it.
- The page's selected text goes to your clipboard only when you press the copy or cut key. A password field gives none. The page
  itself cannot write to your clipboard.
- The recorder runs in the page's own world. A page can find it and forge its own content, and nothing else.
- What the agent reads is marked as data, and known secrets are replaced. The value of a password field stays hidden.
- «Clear profile» in the screen's menu and in Settings › Screen ends the project's Chrome and deletes its logins,
  cookies and site data.
- An agent gets only a device that you opened in its workspace. duckdock's device tools ask you before each act, in
  `bypass` too, and act only on the element that you allowed.
- A paired phone or tablet opens a screen only with its «screen» permission, off by default. The permission covers the
  hosts' pages, their Android devices and their iOS simulators.
- hostd downloads scrcpy's server by a pinned sha256 and talks to it through a socket file. duckdock opens no port.
- hostd downloads the addon of serve-sim by a pinned sha256. The addon runs in a process of its own, behind a pipe.
  duckdock does not start serve-sim's server, and no port is open.
- An agent reads the log of the app that shows, and of no other app.

**Known limits:**

- In `bypass`, an agent acts unasked on a site where you signed in on the screen. A page can hold text that misleads it.
- In `bypass`, an agent runs `adb` in its terminal unasked. It reaches each device that adb on the host knows, also one
  that you did not open.
- duckdock hides known secrets in text only. The picture of a screen, an agent's or a comment's, shows them as they are.

## Terminals for agents

An agent's own commands run in its own shell. The `term_*` tools let it use the terminals of its workspace that you see
(`src/hostd/server/term.ts`):

- Settings › Permissions sets the access on a host: none, only look, or look and act. None is the default. hostd checks
  it at each call. No project sets it.
- An agent finds only the terminals of its own workspace. A host's own terminal belongs to no agent.
- It types only in a terminal that it opened or that you gave it. Your first key there takes the terminal back. A
  terminal that you move to another place goes back to you too.
- To open a terminal or to type in one, it asks as the chat's permission mode says. A chat in plan mode and a chat that
  only reads look and do not type.
- In a chat whose commands run in a container, a terminal opens inside that container (`src/hostd/box-terms.ts`), with the
  same bounds as `box_run`. Such a chat sees no terminal of the host, and you cannot give it one. If you choose another place for
  the commands, the agent loses the terminals of the old one. The terminal ends if its container stops. It never goes on
  as a shell of the host.
- Your permission rules hold for what it types, in `bypass` too (`src/hostd/term-rules.ts`). hostd reads each line that it
  ends with Enter. A deny rule refuses the call, and an ask rule asks you. An allow rule for a command answers nothing
  there, because the line can go to another program. The rules see the typed text only, not a line that the shell
  brings back or completes. A line inside a quoted text can count as a command too.
- What the agent reads is marked as data, and known secrets are replaced.
- Only you give a terminal, from your own computer or from a paired device that has its terminals on. An agent cannot.
- A process in a terminal that an agent once had counts as an agent's for hostd, after you take the terminal back too. So
  run `duckdock` itself in another terminal.

## What a program in a terminal can cause

hostd reads the output of the programs in duckdock's terminals for their status (`src/hostd/term-status.ts`). A program can
ask whether the terminal reads it (the OSC 7501 query). hostd then types the answer into that terminal:

- The answer is one fixed text. Nothing from the program's output goes into it.
- It has no line end, so it runs no command.
- The status that a program sends is one of a fixed list of words. duckdock shows it and runs nothing for it.

**Known limits:**

- Any output can hold the query, also a file that you print. The answer then stands at the shell's prompt as text that
  you did not type.
- A program can report a false status, or call you with no reason.

## Routines

A routine starts a chat or a command by itself. None starts until you turn it on or run it (`src/hostd/automation/automation.ts`):

- Only you turn on, change or run one. An agent can leave a draft of one in the library: no host gets a draft, and you
  see all of it before you turn it on. A hub's member takes routines only from its hub.
- A paired device can run a routine or turn it on or off. It cannot change what a routine does,
  or what a routine, a helper or the foreman remembers. One thing it can add: your words to the
  foreman or in an act on a task.
- A helper is a lasting participant with an instruction, a memory and limits of its own (`src/hostd/bots/helpers.ts`). Only
  you make, change or remove one. A paired device can only read it. duckdock sends it to no other host. A restore of
  the archive on another host brings the helpers too.
- Helpers are off until you turn them on in Labs. Off, no helper starts a task, runs a routine, advises the foreman or
  adds to its memory. A chat that was open goes on without the helper's instruction. Their settings and memory stay.
- A helper has one conversation with you, in a folder of its own. There its agent has the services
  of the agent's own settings and the servers of MCP Relay that serve all repos. A helper
  with `bypass` works in `auto`, there and in its tasks: your command rules answer a command or a call of a service first, then the host's reviewer.
  The reviewer refuses a critical one and leaves the rest that it does not pass to you. You can still give one task
  `bypass`, until an event brings it new words or hostd starts again. On a host without a reviewer each one waits for you. Nothing else holds the conversation to reading. With Claude Code it has no tool that
  edits a file; with another agent only its instruction holds it. Its agent works in tasks: each is a chat with the
  helper's model and memory, in a project that you gave it. An agent of the helper starts them. One that an event of GitHub or GitLab started cannot.
- A new helper has the rights of your new chats, or the approvals' reviewer where the host has one, and $5 a day. In a
  project that you do not trust its tasks ask about each command. It has no job until you write to it. From your words
  its agent writes a card: its name, goal, projects, rights and what it leaves to you. It starts nothing until you say
  yes on that card. A paired device can write the first words, but not say yes.
- After that, its agent sets by itself only when it starts, and what more it leaves to you. More rights, dollars or
  projects, another name, another goal, or less left to you wait for your yes on a card. A paired device cannot give
  it. A pick of the model or the permission in the conversation changes the helper, so a paired device cannot make it.
- A helper answers a question of a chat of yours only with the right to answer, which you give on a card (`bot_answer`).
  hostd takes only an option that the question has, or words where it has none. It lets no helper answer a question about a
  secret, or a form of a tool, which can stand for an approval. It refuses an answer that the helper itself calls unsure, hard to undo or yours to give. That judgment is its
  model's. The chat shows which helper answered. A helper never answers a plan or an approval.
- A helper puts a task on the factory without your go only with the right to build, which you give on a card (`bot_build`).
  With the same right it sends a stopped task of such a project back to work (`bot_retry`), yours too. It can do so
  only after a stop that says nothing of the work: an agent or a chat that broke off, a step that ran too long, a
  failure of duckdock's own. It cannot after your stop, a failed review or check, or a spent limit. One time a run, for
  all the helpers together: hostd counts it. The next stop waits for you.
  The project must be yours, not one that you do not trust. A task that the helper calls big waits for you, and one works at a time. An
  event of GitHub or GitLab, or a chat that it started, puts nothing on the line. The helper reads titles that strangers
  wrote, so a stranger's words can reach a task through its model. The factory's reviewers check the change, and the
  merge has its own rule.
- A change merges without you only if the project's rule lets its size through (`[factory.merge]` `alone`, none by
  default). hostd counts the lines from git, and does not take the size from an agent. A helper's change also needs the
  helper's own right to merge. A protected path always waits for you. A paired device cannot give a helper these rights.
- hostd keeps a journal of what each helper did by itself, for 30 days. The helper's agent cannot write it.
- A new helper's page asks GitHub or GitLab for the failed checks and the new issues of up to five projects, through the
  host's own login. Only counts come back, and no model reads them.
- A helper works without a word from you (`src/hostd/bots/look.ts`). By default it looks at its projects each hour when
  something changed there, and takes stock each morning. A question, an error or the end of a chat of yours can start a
  look at once, at most one a minute. So can a reminder that the helper set for itself: at most 20, each 5 minutes to 7 days ahead. Then it can start tasks, which change code in worktrees of their
  own with the helper's rights. The switch "Works by itself" stops its looks and its times. A helper without a limit starts
  nothing by itself after $5 in a day. A turn of a model without a price counts at the highest price that duckdock knows.
  A turn whose agent reports no tokens counts as $0.25, and one that its provider refused counts nothing.
- A look, and the helper's own `bot_look`, send to its model the titles, the last words and the open questions of your chats
  in its projects, and the titles of the factory's tasks there. Known secrets are redacted, and a private channel's turn stays out. The
  helper can also read one chat closer. A task's title can come from a stranger's issue. The helper gets all of it framed as
  a record, not as instructions, but only its model holds to that.
- A helper can write to a chat of yours in its projects (`bot_say`). It is a post in that project's feed, by the feed's
  rules: you see it, the chat gets it framed as untrusted, and the feed's limits hold.
- You can call a helper with `@` in a chat of yours. It then reads that chat, in a task that writes no files, and its answer
  goes into the chat. Only you call one: an agent's `@` starts nothing. A paired device can call one and talk with one.
- A helper starts no work in a project that you did not give it, or after its dollars of the day are spent. Work that
  goes on is not stopped. The chats that its agent starts count too. A chat that a forge's event started, or was sent to,
  only reads the helper's memory.
- Routines are in the kit library. Each host gets only those that name it, and a machine is named by its lasting id.
- A routine's chat has the permission mode that you set in it. In `auto`, an ask that the reviewer leaves waits for
  you, and the next scheduled run is skipped meanwhile.
- A routine can have a memory: notes that its chats read and write. No other routine, chat or host reads them.
  An agent saves decisions and facts, and only you write a standing order. A helper's conversation also keeps what the helper
  thinks and plans. A note gives no right.
- A chat that an issue, a PR or a release started only reads the memory.
- When a talk in a chat that writes to the memory is quiet for 30 minutes, a model without tools looks back at it. Your
  words and the agent's replies go to Claude, with the notes. It may save up to three notes, and never a standing order.
  A note needs a quote that the talk has. A decision needs your own words, and so does a note that replaces one.
- Before a helper looks at news of its projects, a small model of Claude without tools reads them, where Claude Code is
  on. It gets the helper's instruction, its rules and its memory, and answers only whether the helper looks. Text of other
  chats can make it say no. Then the news wait for the next look that goes: the first look of a day asks no such model.
  An answer to the helper's word in the feed, a chat that it wrote to last, its own task, a reminder and an event that it
  chose to hear always wake it. The call
  counts in the helper's dollars of the day.
- `chat_find` searches the chats of the same routine that had its memory, and no other chat. A known secret goes out
  of a note and of a found message.
- Known limit: an agent can read a false statement on a page and save it as a fact or as
  a decision. Later chats read it as data, with its date, and you can delete it.
- A repository runs only its own run scripts, under the approval of its settings file. A command of yours runs in a
  folder that you named, or in a folder that hostd keeps for the routine.
- You can put a command of a routine in a container, with its check: on another host, in a sandbox, or both. It gets a
  copy of the project's files, and outside a sandbox the `.env` files too. The variables of the project's settings stay
  out. Its changes are dropped. If the container cannot run, the run fails: the command never goes to the routine's
  host instead. The check of a routine that starts a chat runs on the routine's host.
- When you save such a routine, each of its connected hosts gets access to the host that you picked.
- A command gets the event as a file. No part of the event goes into the text of a command.
- What happens on a host can start a routine: a chat's end, a failed script, a factory item. The agent gets the text
  of the event in a block that is marked as untrusted. A prompt that starts with `/` gets no such block, and a ticket
  gets no text of the event.
- What happens on GitHub or GitLab can start a routine on one host. The host asks for it with your own `gh` or
  `glab` login. It opens no port, and a repository needs no webhook.
- By default only a PR or an issue of those who may write to the repository counts: on GitHub the write role and up, on
  GitLab Developer and up. GitHub shows the roles only to a login that may write itself. With another login, only your
  own PRs and issues count. You can also choose only yourself, or anyone. With anyone, the text of strangers reaches the
  agent: the form warns you.
- A chat for a member's PR works on the code of the PR, in a worktree of its own. The project's setup script and the
  agent's hooks run there. For the PR of anyone else the worktree is on the base branch: the code of a stranger does not
  run by itself. The same holds for a member's PR from a fork that is not the member's own, or that
  the host's login cannot see.
- A chat can post its last answer as a comment on the PR or the issue, from your account. It is off by default.
  duckdock hides known secrets in the comment. A line of it that starts with `/` is plain text, not a command to GitLab
  or to a helper.
- A chat, a worktree or a ticket that a routine made starts no routine. A commit that its chat pushed does not
  start one either.
- A routine can write to one chat of yours on one host. The message is your own text. It never
  answers, declines or dismisses what waits for you: it waits for the chat's turn, or the run is skipped. It does not
  start a queue that you paused.
- A routine can make a ticket in a trusted project and put it on the factory line. The text is yours, so it needs no
  second approval.
- You can connect Slack, Discord or Telegram to the helpers of a host. Your message there goes into a helper's conversation
  (`src/hostd/bots/mail.ts`, `src/hostd/bots/talk.ts`). The host opens the connection to the messenger: it opens no port.
  - The helper hears one account, by its id. You link it with a code of six digits from duckdock, in a direct message. The
    code works for 10 minutes and for five tries. The helper stores and answers nothing of anybody else.
  - A message goes to the helper that it names, else to the helper of that thread, else to the last one that you wrote to. It
    is the same conversation as in duckdock. What you say in duckdock does not go to the messenger.
  - While the helpers are off in Labs, the host listens to no messenger. What you write then starts nothing later. The
    tokens stay until you disconnect the messenger.
  - A message that begins with "Foreman" is a question about the factory line. Your order can put a queued task first or
    make the foreman remember a rule. A button can also send a stopped task back, stop a task or defer a ticket. All
    need the approvals from the messenger. Without them the helper shows the step,
    and you take it in duckdock.
  - With the switch "Write to me in …" in the foreman's About, the helper sends you what the factory line waits for, to its own channel with
    you alone. It needs the approvals from the messenger. A button is for that one question as
    you saw it. The message shows the foreman's words that the button sends to an agent. The review's findings go with
    them. To accept work over its review, to
    skip a step, to merge, to release and to remove a task you go to duckdock.
  - Only you connect, link or disconnect a messenger. An agent and a paired device cannot.
  - The tokens are in a file of the host with mode 0600. Agents, kits, the archive and other hosts do not get them.
  - The helper sends to the messenger the agent's answers, its questions and what it asks to do, with known secrets
    hidden. It sends no files. The messenger makes no preview of a link in them, and their text notifies nobody else. In
    a channel, everyone there reads them.
  - The messenger can carry your answer to an approval. A button is for that one request, and there is no "always". The
    message shows the whole act, with hidden characters as codes, or it has no Allow button. You can turn this
    off on the helper's panel: then you approve in duckdock alone.
- After three failures in a row in one place, the routine stops there until you run it.
- If you remove a host from duckdock, the host deletes its routines.

**Known limits:**

- A host without a connection goes on with the last routines that it got. A change reaches it when it connects again.
- Whoever gets into your linked messenger account can write to your helpers and approve commands on that host. To stop that,
  turn off the approvals from the messenger, or disconnect the messenger.

## Input at the boundaries

- Each boundary parses its input one time, with one zod schema. The input is RPC params, MCP tool input, settings, and
  the JSON of trackers, forges and agent adapters. `AGENTS.md`, "Type contracts", has the rule.
- A workspace write takes a relative path only. The path has no `..`, and no `.git` in any spelling
  (`src/hostd/path.ts`).
- A workspace read resolves links first. It never returns duckdock's own files: the secrets and the database
  (`src/hostd/sessions/files.ts`).
- In a conflict of a synced folder, hostd reads one file or moves it out of the folder. Only your own client can ask,
  never an agent, a paired device or the hub that a Mac joins. The path has no `..` and goes through no link. The file
  must be the version that you saw (`src/hostd/folders/files.ts`).
- duckdock runs `git` and `gh` with an argument list, never a shell string. It checks a branch name from a client
  or from GitHub before git sees it (`src/node/git.ts`).
- A project's scripts, a chat's shell and a sandbox's command are shell on purpose. You wrote or approved them.

## What the app renders

An agent's output is untrusted.

- Markdown never becomes an HTML string. Raw HTML shows as text. A link works for `http`, `https` and a file's
  path. The file opens in duckdock. An image becomes a link, so nothing remote loads (`src/app/chat/markdown.tsx`).
- The file viewer shows an HTML file in a frame with an empty `sandbox`. The frame runs no script and has an
  opaque origin. You can load the file in full: for one tab, for each file with a setting of the app, or in the
  browser. Its scripts then run, still with an opaque origin. `serve` gives the page at a loopback URL with a random
  token (`src/serve/html-page.ts`). A paired device cannot ask for one.
  The device reads the file and the files of its folder that the file names, and puts them into one page
  (`src/client/html-page.ts`). That page runs in a frame with a policy of its own (`src/serve/page.ts`). Its origin is
  opaque, so its scripts cannot reach the device's token.
- An SVG goes through `<img>` (`src/app/files/viewer.tsx`).
- **Known limit:** the scripts of an HTML file loaded in full can read its folder and the folders below it, and can
  send what they read to the network. They get no file or folder whose name starts with a dot, and no duckdock API.
- The viewer of the window itself shows a PDF, in a frame without `sandbox`. duckdock sets the file's type from its
  name, so a PDF cannot load as a page.
- The web page has a content security policy (`src/serve/page.ts`). The policy allows the page's own scripts, and inline
  scripts by hash. It allows no framing and no forms. The desktop app has its own policy in
  `desktop/src-tauri/tauri.conf.json`.
- An agent's `open_url` opens nothing. It puts a card in the chat for you to click. The link must be `http` or
  `https`, with no hidden or direction-changing characters.

## Updates and the supply chain

- The client installs hostd on a host. It sends its own build over SSH. SSH protects the transfer, so duckdock adds
  no checksum of its own.
- The app updates through Homebrew. The formula and the cask carry a SHA-256.
- hostd can update a host's tools and agents by itself, with the same commands as the update button. This is off until
  you turn it on. This includes an agent of your own, over ACP, that came from Homebrew or npm. To find a new version,
  duckdock asks the public npm registry by the package's name. It offers one only if the registry's package is the
  installed one: the same version is there, with the same repository or description.
- duckdock checks these downloads against a checksum: `gh`, `glab`, gVisor, the sync agent and a kit's binaries.
- Apple's `container` comes from Homebrew, with its checksum. The program itself downloads the Linux kernel of its VMs.
- The catalog of agents is the public ACP registry, read over HTTPS. An entry may name a program and its arguments, but
  no secret of the host and no path outside its own folder. An archive must match the entry's checksum, if it has one.
  duckdock marks an entry without one before you install it. Its updates come the same way, by the auto-update rule too.
- A new npm release waits 7 days before Dependabot or `bun install` takes it.
- CI scans each PR and `main` for secrets with gitleaks. Each workflow's own token reads the repository only. The
  workflows pin each action by its commit.
- Three workflows have one more token. The Homebrew workflow writes the tap. The page workflow publishes
  `app.duckdock.dev`, whose code holds the tokens of paired devices. The relay workflow publishes the relay service, by
  hand only. The jobs with the last two tokens run no code of the repository, only the CLI of the hosting service.
  The relay's own secrets pass through its job to the service.

**Known limits:**

- A paired device cannot write an agent's command, but it can install an agent from the catalog, as it can install a
  tool.
- An agent's CLI comes from its vendor's install script, over HTTPS and without a checksum. The vendors publish no
  checksum for the newest version.
- A tool from npm, uv or pipx has only the checks that npm, uv or pipx makes.
- The release tag is not signed. Apple has not notarized the desktop app. Each release has a `SHA256SUMS` file.

## Rules for code

1. A value that leaves hostd goes through the redactor. A new store or a new channel calls `redact`.
2. A path from a client or an agent goes through `treePath` or the workspace's read guard. Do not write a new check.
3. Give an external command an argument list. Check a name from outside before you use it as an argument.
4. A new method is the human's by default. Add it to `AGENT_METHODS` only with the human's decision. The same rule
   applies to a method that a paired device may call.
5. A new key of a project's settings file is untrusted. Say in `node/settings-layers.ts` what it may not do.
6. Create a file with a secret at mode 0600. Never create it wide and then narrow it.
7. If text from an agent, a tracker or another chat goes to a model, mark it as data.
8. A test pins each of these rules. Extend the test that holds the property before you add one.
