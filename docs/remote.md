# The remote panel and what it trusts

`duckdock remote` (also Settings › Remote access, the TUI's `/devices`) runs a web panel for a paired
device, a phone, over your tailnet: its own tailnet node with `tailscale serve` in front, the panel
itself listening on `127.0.0.1` only. Over the tailnet, a request needs the Tailscale login the device
paired with (the `Tailscale-User-Login` header that `tailscale serve` sets) and the device's token.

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

- **`Tailscale-User-Login` proves nothing locally.** The header is only trustworthy on requests that
  came through `tailscale serve`. A process on the same machine can connect to `127.0.0.1` directly
  and send any login and any `Origin`.
- **A process of your user can act as a paired device.** `remote.db` (beside the prefs, mode 0600)
  holds the devices and their token hashes. Any process running as you, an agent included, can write a
  row there with a token of its own, then connect as that device and call everything a phone may:
  settings, trust, merges and release sign-off included. This is the same limit hostd states for its own socket
  (`src/hostd/peer.ts`): a same-user process that detaches from hostd is no longer recognized as an
  agent. Only a separate OS user, or a sandbox, for agents closes it.
- **Another local user can burn a pending pairing code.** Each code allows one attempt, right or
  wrong. Any local user who can reach `127.0.0.1` can send a wrong code with the owner's login and use
  it up; `GET /pair` tells them whether a login is the owner's. Issue a new code and pair again. On a
  machine you share with other users, do not run the panel.

What does hold: from the tailnet, a request without a paired device's token and login is refused, and
a tailnet guest (not the node's owner) cannot use up a pairing code.
