# The remote panel and what it trusts

`duckdock remote` (also Settings › Remote access, the TUI's `/devices`) runs a web panel for a paired
device, a phone. A device reaches it by one of the ways that you turn on, several at once if you like:

- **Tailscale** (on by default): the panel's own tailnet node with `tailscale serve` in front. A request needs the
  Tailscale login that the device paired with (the `Tailscale-User-Login` header that `tailscale serve` sets)
  and the device's token.
- **Direct** (`rtc`): WebRTC from the browser to one UDP port of this machine. A request needs the device's token
  alone. The page itself is static, from `app.duckdock.dev`: it never sees your data. For a device outside your
  networks, forward the UDP port on your router and set the external address in Advanced.
- **Own address** (`proxy`): your own HTTPS proxy or tunnel, for example Caddy, Cloudflare Tunnel or ngrok. Point it at
  the port on `127.0.0.1` that `duckdock remote status` shows, 7788 by default. **Anyone on the internet who knows the address reaches this way.** They see the page where a
  device pairs. A request needs the device's token alone, and a new device needs a pairing code. The service that
  ends TLS, such as Cloudflare or ngrok, can read the traffic.

The panel listens on `127.0.0.1` only, on a port of its own for each way. It knows a request's way by that port, never
by what the request says. A device's token works only by the way it paired by. Turn a way off, and its
devices stay paired but can't connect.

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

## What it does not protect against

On the machine running the panel, the panel trusts every process of your own user. These are known
limits, accepted rather than closed:

- **The way and `Tailscale-User-Login` prove nothing locally.** The header is only trustworthy on requests that
  came through `tailscale serve`. A process on the same machine can connect to any way's port on `127.0.0.1`
  and send any login and any `Origin`.
- **A process of your user can act as a paired device.** `remote.db` (beside the prefs, mode 0600)
  holds the devices and their token hashes. Any process running as you, an agent included, can write a
  row there with a token of its own, then connect as that device and call everything a phone may:
  settings, trust, merges and release sign-off included. This is the same limit hostd states for its own socket
  (`src/hostd/peer.ts`): a same-user process that detaches from hostd is no longer recognized as an
  agent. Only a separate OS user, or a sandbox, for agents closes it.
- **Another local user can ask whose panel it is.** `GET /pair` on `127.0.0.1` tells whether a login is the
  owner's. On a machine that you share with other users, do not run the panel.

What does hold: from the tailnet, a request without a paired device's token and login is refused, and
a tailnet guest (not the node's owner) cannot pair. By the other ways, a request without a paired device's token is refused. A pairing code lives for 5 minutes and pairs one device. A
wrong code does not use it up: there are 31^8 codes, too many to guess in that time.
