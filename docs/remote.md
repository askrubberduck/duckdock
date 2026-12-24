# The remote panel and what it trusts

There are two ways to reach your chats from another device:

- **The remote panel** (this page): the chats of every agent, and most of what the app does. No duckdock server gets
  your chats. With your own domain, the service that ends TLS can read them.
- **Remote Control**: a Claude chat alone, on claude.ai. See [below](#remote-control-on-claudeai).

`duckdock remote` (also Settings › Remote access, the TUI's `/devices`) runs a web panel for a paired
device: a phone or another computer. A device reaches it in one of two ways, or both:

- **Direct** (`rtc`): WebRTC from the browser to one UDP port of this machine. A request needs the device's token
  alone. The page itself is static, from `app.duckdock.dev`: it never sees your data. For a device outside your
  networks, use a VPN such as Tailscale on both sides. Or forward the UDP port on your router and set the external IP.
- **Own domain** (`proxy`): your own HTTPS proxy or tunnel, for example Caddy, Cloudflare Tunnel or ngrok. It leads to
  the port on `127.0.0.1`. **Anyone on the internet who knows the domain reaches this way.** They see the page where a
  device pairs. A request needs the device's token alone, and a new device needs a pairing code. The service that
  ends TLS, such as Cloudflare or ngrok, can read the traffic. For a domain in your tailnet alone, run
  `tailscale serve --bg 7787` and set the domain that it prints.

Direct access is on by default. You can turn it off only while a domain is set. If you clear the domain, direct access
comes back on.

Both ways use one port number, 7787 by default: UDP for direct access, TCP on `127.0.0.1` for the proxy. A stranger who
finds the UDP port can read this machine's name and duckdock version, and try a pairing code. Only a code or a token
gets in.

The panel listens on `127.0.0.1` only, on a port of its own for each way. It knows a request's way by that port, never
by what the request says. A device's token works only by the way it paired by. Turn a way off, and its
devices stay paired but can't connect.

The panel runs as you: a LaunchAgent on a Mac, a systemd user unit on a Linux host. When the Mac sleeps, its panel stops.
A move to a host that stays on keeps the pairings.

A device names itself when it pairs. `duckdock remote rename <id> <name>` or the device's row changes the name.

## What a paired device may do

A phone is a control panel, as the app is. It may drive chats, workspaces and the factory, read and
post on the board, change settings and trust, manage kits and projects, run scripts, install tools and
restart a host. The panel refuses only four kinds of calls (`REMOTE_DENIED` in `src/protocol.ts`,
`REMOTE_DENIED_OPS` in `src/serve/wire.ts`):

- **Pairing.** A device pairs or revokes no device and does not turn the remote panel off or move it.
- **The Mac itself.** Its clipboard, editor, browser and port forwards, its dock file (the app layer
  of settings), its host list and ssh config, its archive folder and its own update.
- **The dock client's roles.** The hub, the MCP and tracker relays, kit sync's routes, the archive's
  pulls and restores, and the keepalive belong to the Mac's client, not to a device.
- **The security line.** A device never reads a secret's value (`vault.get`, a host's archived
  `state.db`) and runs no command of its own
  choice (`session.shell`, `pty.*` with another argv). A kit's own files are your content, not
  stored secrets: a phone reads them as the app does (the human, 2026-11-25).

## Terminals

A device opens no terminal until you turn it on for that device: Settings › Remote access, the TUI's `/devices`, or
`duckdock remote terminal <id> on`. The device then has a shell on each of your hosts, so a stolen phone has it too.

- It opens and ends terminals of a workspace, and of the host itself. The panel builds the command itself, from the workspace or the host and the number.
- It opens no sign-in, no install and no agent's own terminal.
- `off` closes its open terminals within a quarter of a second. The programs in them run on.
- The journal has each terminal that the device opens or ends. It never has what you type.

## Screens

A device opens no workspace's screen until you turn it on for that device: Settings › Remote access, the TUI's
`/devices`, or `duckdock remote screen <id> on`. The device then sees and controls the pages in Chrome on your hosts,
those that you logged in to there too.

- It opens the screen of a known workspace only, at `http` and `https` addresses.
- `off` closes its open screens within a quarter of a second.
- The journal has each screen that the device opens. It never has an address or what you type.

## What it does not protect against

On the machine running the panel, the panel trusts every process of your own user. These are known
limits, accepted rather than closed:

- **The way proves nothing locally.** A process on the same machine can connect to any way's port on `127.0.0.1`
  and send any `Origin`.
- **A process of your user can act as a paired device.** `remote.db` (beside the prefs, mode 0600)
  holds the devices and their token hashes. Any process running as you, an agent included, can write a
  row there with a token of its own, then connect as that device and call everything a phone may:
  settings, trust, merges and release sign-off included. This is the same limit hostd states for its own socket
  (`src/hostd/peer.ts`): a same-user process that detaches from hostd is no longer recognized as an
  agent. Only a separate OS user, or a sandbox, for agents closes it.
- **Another local user can reach the panel's ports.** They still need a device's token or a pairing code. On a machine that you share with other users, do not run the panel.

What does hold: a request without a paired device's token is refused. A pairing code lives for 5 minutes and pairs one device. A
wrong code does not use it up: there are 31^8 codes, too many to guess in that time.

## Remote Control on claude.ai

Remote Control mirrors one Claude chat to a session on claude.ai. It is off until you turn it on: in the
chat's menu of the app, or with `/remote` in the TUI.
Chats of other agents do not have it: use the remote panel.

- **What goes to Anthropic:** the chat's title, folder and history, messages, thinking, tool calls and their output.
  `claude` sends them itself. duckdock masks the title only. A secret that the agent prints shows on claude.ai.
  claude.ai keeps the session in your account.
- **What comes back:** messages and images, answers to approvals and questions, a stop, a model and a title. claude.ai
  cannot widen the chat's permission mode: duckdock sets it back, and refuses the main agent's tool calls in the wider mode.
- **The login:** only `claude` reads its claude.ai login. duckdock does not see it. An `ANTHROPIC_API_KEY` in the
  chat's environment turns Remote Control off: `claude` needs a claude.ai subscription for it.
- **`claude` stays on:** an idle chat with Remote Control keeps its `claude` process, so that claude.ai reaches it.
- After a fork or a rewind, send one message in duckdock first. The agent gets the chat's history with it.
- Turn it off the same way. The session on claude.ai stays there until you delete it.
