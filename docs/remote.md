# The remote panel and what it trusts

`duckdock remote` (also Settings › Devices, the TUI's `/devices`) runs a web panel for a paired
device, a phone, over your tailnet: its own tailnet node with `tailscale serve` in front, the panel
itself listening on `127.0.0.1` only. Over the tailnet, a request needs the Tailscale login the device
paired with (the `Tailscale-User-Login` header that `tailscale serve` sets) and the device's token.

## What a paired device may do

A phone may watch and drive sessions and workspaces, and in the factory it may accept or reject a
ticket's work (`factory.accept`), merge a PR (`pr.merge`) and sign off a release
(`factory.release_signoff`). This is intended. It cannot change the factory's rules: settings,
trust, host and project configuration are not reachable from it, nor pairing or revoking devices.

## What it does not protect against

On the machine running the panel, the panel trusts every process of your own user. These are known
limits, accepted rather than closed:

- **`Tailscale-User-Login` proves nothing locally.** The header is only trustworthy on requests that
  came through `tailscale serve`. A process on the same machine can connect to `127.0.0.1` directly
  and send any login and any `Origin`.
- **A process of your user can act as a paired device.** `remote.db` (beside the prefs, mode 0600)
  holds the devices and their token hashes. Any process running as you, an agent included, can write a
  row there with a token of its own, then connect as that device and call everything a phone may,
  merge and release sign-off included. This is the same limit hostd states for its own socket
  (`src/hostd/peer.ts`): a same-user process that detaches from hostd is no longer recognized as an
  agent. Only a separate OS user, or a sandbox, for agents closes it.
- **Another local user can burn a pending pairing code.** Each code allows one attempt, right or
  wrong. Any local user who can reach `127.0.0.1` can send a wrong code with the owner's login and use
  it up; `GET /pair` tells them whether a login is the owner's. Issue a new code and pair again. On a
  machine you share with other users, do not run the panel.

What does hold: from the tailnet, a request without a paired device's token and login is refused, and
a tailnet guest (not the node's owner) cannot use up a pairing code.
