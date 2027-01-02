# How duckdock is built

This page is for you if you want to change duckdock or know what runs on your machines. It shows the processes, the data
and the main flows. It shows only what changes rarely. The code is the source for the details:

- [src/protocol.ts](../src/protocol.ts): the contract between hostd and its clients.
- [security.md](security.md): the trust boundaries and their limits.
- [factory.md](factory.md): how a project changes the factory line.

If a PR changes something that a diagram shows, change the diagram in the same PR. A test compares the chat states, the
factory line and the method names on this page with the code.

## Clients, host and agents

`hostd` is a daemon that runs on each host. It owns the chats, the workspaces and the agent processes there. A client
only shows them, so an agent keeps working when you close the client.

```mermaid
flowchart LR
  subgraph yours["Your machine"]
    app["App<br/>desktop or browser"]
    tui["TUI"]
    serve["duckdock serve"]
  end
  phone["Phone<br/>paired device"]
  meet["Relay service<br/>optional"]
  subgraph host["Each host"]
    hostd["hostd"]
    db[("Database")]
    agent["Agent CLI"]
    mcp["MCP server<br/>one for each chat"]
  end
  app -- "WebSocket, token" --> serve
  phone -- "WebRTC or your HTTPS proxy" --> serve
  phone -. "asks for a way" .-> meet
  serve -. "waits for its phones" .-> meet
  serve -- "JSON-RPC: local socket or SSH" --> hostd
  tui -- "JSON-RPC: local socket or SSH" --> hostd
  hostd --> db
  hostd -- "starts, one adapter for each kind" --> agent
  agent -- "MCP" --> mcp
  mcp -- "the agent's methods only" --> hostd
```

- The relay service helps a phone in another network find your machine. It never reads the traffic. It is off until you
  turn it on.
- The host `local` is your own machine. It has the same `hostd`.
- An agent reaches duckdock through its MCP server. hostd gives it fewer methods than it gives you.
- For Claude Code that server runs inside hostd. Each other agent starts it as a process, `duckdock mcp`.

## Who trusts whom

Each arrow crosses a boundary. Its text says what closes that boundary.

```mermaid
flowchart LR
  you["Your client<br/>app, TUI or panel"]
  phone["Phone<br/>paired device"]
  relay["Relay service<br/>optional"]
  settings["Settings file<br/>of a project"]
  subgraph host["Each host, as your OS user"]
    hostd["hostd<br/>chats and secrets"]
    agent["Agent"]
  end
  sandbox["Sandbox"]
  you -- "file rights of your OS user, or SSH" --> hostd
  phone -- "a token for each device" --> you
  relay -. "gets addresses and encrypted traffic only" .-> you
  agent -- "the agent's methods only" --> hostd
  settings -- "your approval, or a trusted project" --> hostd
  sandbox -- "a container with no mount and no address of the host" --> hostd
```

- duckdock limits what an agent can tell hostd. It does not limit what the agent's process can do to your files. For
  that, use a sandbox or a separate OS user.
- [security.md](security.md) has every boundary and what stays open at each one.

## Links between hosts

A **hub** is optional. It is a host that you choose to connect the others. Without a hub, your client connects to each
host by itself.

```mermaid
flowchart LR
  client["Your client"]
  hub["hostd of the hub"]
  member["hostd of a member"]
  forge["GitHub, GitLab<br/>and other forges"]
  tracker["Issue tracker"]
  messenger["Messenger"]
  client -- "SSH" --> hub
  client -- "SSH" --> member
  hub -- "SSH with the hub's own key" --> member
  member -- "PRs" --> forge
  member -- "issues, with a token on the host" --> tracker
  client -- "issues, with no token on the host" --> tracker
  member -- "the helpers' conversations" --> messenger
```

- The hub gives each factory ticket to one member, so two hosts never build the same one.
- The hub sends feed posts between the members of one project.
- An agent on a host without the tracker's token asks through your client.
- A host calls the messenger of its helpers itself. The messenger never opens a connection to the host.

## A phone that connects

Pairing gives a phone a token of its own. Later the phone proves that it has the token. With access from anywhere
(beta) on, the relay service helps the two to find each other from different networks.

```mermaid
sequenceDiagram
  participant phone as Phone
  participant relay as Relay service
  participant machine as Your machine
  Note over phone,machine: Pairing, one time
  phone->>machine: code from the QR
  machine-->>phone: token for this device
  Note over phone,machine: Each connection
  phone->>machine: tries the machine's own addresses
  opt no answer after a second
    phone->>relay: asks for the machine, with a proof of the token
    relay->>machine: the proof
    machine-->>relay: yes
    relay-->>phone: a way to the machine
  end
  phone->>machine: encrypted connection, token
  machine-->>phone: the panel's data
```

- If no straight way opens between the two, the encrypted traffic goes through Cloudflare's TURN servers.
- If the machine says no, the service gives the phone nothing. With access from anywhere off, the machine is not at the
  service, so the service cannot help.
- A phone can use your own HTTPS domain instead. See [remote.md](remote.md#how-a-device-reaches-the-panel).

## What is copied where

Each kind of data has one source. Synced folders are the exception: they go both ways.

```mermaid
flowchart LR
  library["Library<br/>kits, vault, host groups, routines"]
  dock["Settings for all hosts"]
  data["Chats and data of a host"]
  post["Feed post"]
  folder["Synced folder"]
  hosts["Hosts"]
  archive[("Archive")]
  members["Members with the same project"]
  machines["The same folder<br/>on your other machines"]
  library -- "from the hub, else from your machine" --> hosts
  dock -- "from your machine" --> hosts
  data -- "to the hub, else to your machine" --> archive
  post -- "through the hub" --> members
  folder <-- "Mutagen, through the hub, else your machine" --> machines
```

- The archive never has the vault in it.
- If two machines change one file of a synced folder, the conflict waits for you. You choose the version to keep in
  duckdock. The other one leaves the folder and stays on its host.

## Where a chat's commands run

By default, an agent runs commands on the chat's host. A chat can run them in a container instead, on the same host or
on another one. The agent and its logins stay on the chat's host.

```mermaid
flowchart LR
  subgraph source["The chat's host"]
    agent["Agent CLI"]
    sh["hostd"]
  end
  subgraph executor["The host that runs the container"]
    eh["hostd"]
    box["Commands in a container"]
    relay["Relay"]
  end
  public["Public internet"]
  private["Private network<br/>and localhost"]
  agent -- "command" --> sh
  sh -- "command and copied files" --> eh
  eh --> box
  box -- "the only way out" --> relay
  relay -- "each connection" --> eh
  eh -- "back to the chat's host" --> sh
  sh --> public
  sh -- "never for a sandbox" --> private
```

- The container has no network of its own host. The chat's host makes each connection. For a sandbox it opens only what the
  project allows.
- All your hosts are one pool. A client, or the hub with no client open, tells each host which others may run commands
  there.
- If two hosts of the pool cannot reach each other, the machine that gave the list joins their connections: the hub, or
  the client's computer.
- In a chat of the pool, the agent uses its own shell. hostd times each test and check program. It runs the program on
  another host if that is faster by the times of earlier runs, and here if not. If this one is full, the program goes to
  a host that is no slower. A slower one gets it only after a wait here.
- The host that runs the commands counts its places: the free cores and memory against what a command took before. With no
  place anywhere, the command waits at each host that fits it and takes the first place.
- A sandbox of the pool stays on one host. Its changed files come back to the chat's host after each command, so that it can
  go on elsewhere.
- A sandbox is a stricter container, for code that you do not trust. See
  [Commands in containers](security.md#commands-in-containers).

## Core data

```mermaid
erDiagram
  PROJECT ||--o{ WORKSPACE : "has"
  PROJECT ||--o{ FEED_POST : "has a feed of"
  PROJECT ||--o{ CHANNEL : "has"
  PROJECT ||--o{ FACTORY_ITEM : "has a line of"
  WORKSPACE ||--o{ CHAT : "runs"
  CHAT ||--o{ EVENT : "logs in order"
  CHAT ||--o{ QUEUED_MESSAGE : "keeps for later"
  CHANNEL |o--o{ FEED_POST : "limits the readers of"
  FACTORY_ITEM |o--o{ CHAT : "is built and reviewed in"
```

- A workspace is a git worktree or a folder.
- The code calls a chat a `session`.
- The log of a chat gives each event a number. After a lost connection, a client asks for the events that it missed.

## Chat states

```mermaid
stateDiagram-v2
  direction LR
  state "needs-approval" as needs_approval
  [*] --> idle
  idle --> working: message
  working --> idle: turn end
  working --> needs_approval: ask
  needs_approval --> working: answer
  needs_approval --> idle: plan dismissed
  working --> error: failure
  error --> working: message
  idle --> released: release
  error --> released: release
  released --> idle: take back
```

You can release a chat to go on with it in the agent's own CLI. duckdock sends nothing to it until you take it back.

You can put a chat away: snooze it until a time or an event, or mark it done. Its state does not change. hostd keeps the
term and brings the chat back, so each client shows the same.

## The factory line

The factory is in Labs. It is off until you turn it on.

The factory takes a ticket from your tracker to a merged PR. A ticket from you, a chat or the tracker
goes to work as soon as a place is free. Before that, the foreman reads it: it starts it, puts it off or asks you one
question. A task that an agent on the line proposes waits for your go, and so does a big task of a helper. Each step ends with an outcome, and the outcome selects the next step. [factory.md](factory.md) tells what
each step does.

This is the line for code, with a project's check and automatic merge both on:

```mermaid
stateDiagram-v2
  direction LR
  [*] --> build
  build --> check: pass, already
  check --> review: pass
  check --> build: fail
  review --> pr: pass
  review --> build: fail
  review --> already: already
  review --> check: unchecked
  pr --> merge: pass
  pr --> window: merged
  pr --> check: moved
  pr --> closed: closed
  merge --> window: merged
  merge --> check: moved
  merge --> build: conflict, behind, fail
  merge --> pr: off
  merge --> closed: closed
  window --> kept: kept
  window --> escaped: escaped
```

This is the line for a document:

```mermaid
stateDiagram-v2
  direction LR
  [*] --> build
  build --> review: pass, already
  review --> accept: pass
  review --> build: fail
  review --> already: already
  accept --> accepted: accept
  accept --> build: reject
```

- An item passes over a step that its project or its class does not use.
- An item with no attempts left takes the ladder: another builder, then its PR for your accept. If there is no work, it
  is put off with the reason.
- A document that passed its review is accepted at once, unless the project puts a question of its own. You can return
  it to its builder.
- You can drop an item at each step before it lands.
- `window` is the time after the merge in which duckdock watches for a revert.

## A chat turn

```mermaid
sequenceDiagram
  actor you as You
  participant client as Client
  participant hostd
  participant agent as Agent CLI
  you->>client: message
  client->>hostd: session.send
  hostd->>agent: prompt
  hostd-->>client: state: working
  loop until the turn ends
    agent-->>hostd: text and tool calls
    hostd-->>client: live text, not stored
    hostd-->>client: numbered event, stored
  end
  agent-->>hostd: end of the turn
  hostd-->>client: state: idle
```

- Each client of the host gets the changes of the chat's state.
- A call that must not run twice has an id. If the client sends it again, hostd does not repeat the work.

## A lost connection

hostd does not need a client. If the connection breaks, the agent works on, and hostd stores its events.

```mermaid
sequenceDiagram
  participant client as Client
  participant hostd
  participant agent as Agent CLI
  agent-->>hostd: text and tool calls
  hostd-->>client: numbered event
  Note over client,hostd: The connection breaks
  agent-->>hostd: text and tool calls
  hostd->>hostd: stores the events
  client->>hostd: connects again
  client->>hostd: session.events, after the last number it has
  hostd-->>client: the events that it missed
  opt a call that must not run twice had no answer
    client->>hostd: the same call with the same id
    hostd-->>client: the answer of the first run
  end
```

- The client tries again by itself, with a longer wait after each failure.
- If hostd itself stopped in the middle of such a call, it does not run the call again. It answers that the result is
  unknown.

## A ticket tool with no token on the host

In the Relay mode, your tracker's token stays with your client. An agent on a host still reads and writes tickets:

```mermaid
sequenceDiagram
  participant agent as Agent CLI
  participant hostd
  participant client as Your client
  participant tracker as Issue tracker
  client->>hostd: tracker.offer: I have a tracker
  agent->>hostd: ticket tool, tracker.call
  hostd->>client: the operation, with no token
  client->>tracker: request with your token
  tracker-->>client: ticket
  client->>hostd: tracker.answer
  hostd-->>agent: ticket
```

- A write needs a trusted project. hostd checks that and tells the client. Without that word the client refuses it.
- With a hub, the hub has the token too. hostd can ask it instead of the client, so tickets work with no client open.
- A chat reaches the MCP servers of a hub in the same way: hostd asks the hub. See
  [mcp.md](mcp.md#project-mcp-servers).

## A permission ask

A chat in `ask` or `auto` mode asks before the agent uses a tool that changes something. A chat in `bypass` mode does
not ask. See [Permission modes](security.md#permission-modes).

```mermaid
sequenceDiagram
  actor you as You
  participant hostd
  participant reviewer as Reviewer model
  participant agent as Agent CLI
  agent->>hostd: may I use this tool?
  alt a rule of yours decides
    hostd-->>agent: allow or deny
  else auto mode, and the reviewer is sure
    hostd->>reviewer: the tool and its input
    reviewer-->>hostd: risk
    hostd-->>agent: allow a low risk, deny a critical one
  else the rest
    hostd-->>you: state: needs-approval
    you->>hostd: session.approve
    hostd-->>agent: your decision
  end
```

If rules disagree, a deny wins over an ask, and an ask wins over an allow.
