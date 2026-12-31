# The remote panel and what it trusts

This page is for you if you want to reach your chats from a phone or another computer. It tells how to reach them, what
a paired device may do and what the remote panel does not protect against.

Two features let you reach your chats from another device:

- **The remote panel** shows the chats of every agent and does most of what the app does. No duckdock server can
  read your chats. With **Access from anywhere**, a relay service sees your addresses and carries the encrypted
  traffic. With your own domain, the service that ends TLS can read your chats.
- **Remote Control** shows one Claude chat on claude.ai. See [below](#remote-control-on-claudeai).

## Turn the panel on and pair a device

A paired device is a phone or another computer that the panel lets in. In the app:

1. Open Settings › Remote access and turn it on.
2. Select **Add a device**.
3. On the device, open the QR code or the link. It holds a pairing code for this one device.

In the TUI, `/devices` does the same. In a shell:

```bash
duckdock remote enable        # turn the panel on
duckdock remote pair          # print a code and a link; open the link on the device
duckdock remote status        # each way, and why it does not serve
duckdock remote devices       # the paired devices and their ids
duckdock remote log           # the journal: what the devices did, 50 last actions
duckdock remote revoke <id>   # remove a device; its connections close at once
duckdock remote disable
```

## How a device reaches the panel

A device reaches the panel in one of two ways, or both:

- **Direct** (`rtc`): the browser connects through WebRTC to one UDP port of this machine. A request needs only the
  device's token. The page itself is static and comes from `app.duckdock.dev`. That site gets none of your data.
  **The page's code runs on the device and holds its token.** You trust the site to serve the right code. If the
  device is outside your networks, do one of these:
  - Turn on [Access from anywhere](#access-from-anywhere).
  - Use a VPN such as Tailscale on both sides.
  - Forward the UDP port on your router. Set **External IP** in Settings › Remote access, under Connection.
- **Own domain** (`proxy`): you use your own HTTPS proxy or tunnel, for example Caddy, Cloudflare Tunnel or ngrok. It
  leads to the port on `127.0.0.1`.
  - **Anyone on the internet who knows the domain reaches this way.** They see the page where a device pairs.
  - A request needs only the device's token. A new device needs a pairing code.
  - The service that ends TLS, such as Cloudflare or ngrok, can read the traffic.
  - If you want a domain in your tailnet only, run `tailscale serve --bg 7787`. Then set the domain that it prints.

Direct access is on by default. You can turn it off only while a domain is set. If you clear the domain, direct access
comes back on.

Both ways use one port number, 7787 by default. Direct access uses UDP. The proxy uses TCP on `127.0.0.1`. A stranger
who finds the UDP port can read this machine's name and duckdock version. The stranger can also try a pairing code. Only
a code or a token gets in.

The UDP port of direct access is open on all network interfaces of the machine. A separate process owns it and passes
requests to the panel. The panel itself listens on `127.0.0.1` only, on a port of its own for each way. It knows a
request's way by that port, never by what the request says. A device's token works only on the way that the device
paired on. If you turn a way off, its devices stay paired but cannot connect.

The panel runs as you. On a Mac, it is a LaunchAgent. On Linux, it is a systemd user unit. When the machine sleeps, its
panel stops. To move the panel to a host that stays on, use **Runs on** in Settings › Remote access. The pairings stay,
but a device that connects directly needs a new link, unless [access from anywhere](#access-from-anywhere) is on. **The move copies your client's settings to that host, tracker
tokens included.**

A device names itself when it pairs. To change the name, use `duckdock remote rename <id> <name>` or the device's row.

## Access from anywhere

This is a beta feature. It is off by default. While it is on, a device that connects directly reaches the panel from any
network, with no VPN. To turn it on, use the switch in Settings › Remote access, under Connection, or in `/devices`. The devices stay
paired and need no new link.

A device first tries this machine's own addresses. After one second it also asks the relay service. At home and in a VPN
the traffic goes straight to this machine. If a VPN takes longer than the relay to connect, the relay carries that
connection.

The relay service is a small program on Cloudflare, at `relay.duckdock.dev`. The device and this machine find each other
there. If no straight way opens between them, the traffic goes through Cloudflare's TURN servers. WebRTC encrypts it from
the device to this machine.

- **What Cloudflare and the service see:** the IP addresses of the device and of this machine, the time of each
  connection and the traffic volume.
- **What they never get:** a chat, a device's token or a pairing code. The device proves that it knows its token, and
  this machine checks the proof. If this machine says no, the service gives the device nothing.
- **What each part of the service can do:** it can refuse to connect you. It cannot pair a device or open the panel.
- While the switch is off, this machine sends nothing to the service. The page on a device still asks the service when
  this machine does not answer.
- The service lets in a new device only while a pairing code waits.

The service pays for no traffic, so it has limits: 5 GB a day for one machine, 60 GB a day and 900 GB a month for all
machines. Past a limit the relay stops within minutes. The device and Settings show when it is back. In one network, five machines a day
can use the relay. For the others it gives no answer until the next day, UTC. To count them, the service keeps the network
address of each machine that used the relay until the end of that day. It also knows the address of a machine or a device
while that is connected to it. Access over LAN and VPN has no limit.

If the network of this machine blocks outgoing UDP, this way does not work. Use your own domain there.

### Your own relay

You can run the service in your own Cloudflare account. Then the limits are yours, and duckdock's service sees nothing.

1. In the Cloudflare dashboard, open Realtime › TURN and create a key.
2. Create an API token with the right **Account Analytics: Read**. The relay reads the traffic volume with it.
3. In a clone of this repository, write the values to `relay/.env`:

   ```bash
   ACCOUNT_ID=        # your Cloudflare account's id
   TURN_KEY_ID=
   TURN_KEY_TOKEN=
   ANALYTICS_TOKEN=   # the token from step 2
   ```

4. Publish the relay, then delete the file. Cloudflare keeps the values:

   ```bash
   bun install
   cd relay
   bun install
   bunx wrangler deploy --secrets-file .env
   rm .env
   ```

   For a name of your own, add `--domain relay.example.com`. The domain must be in the same Cloudflare account.
   Cloudflare makes the DNS record and the certificate.

5. Put the relay's address into **Own relay** in Settings › Remote access, under Connection.
6. Connect each paired device one time over LAN or VPN, so that it learns the address. A new device gets it from the QR
   code.

To update the relay, run `deploy` again without `--secrets-file`, with the same `--domain`. The limits are `DAY_GB`
(a machine's), `ALL_DAY_GB` and `MONTH_GB` (all machines') and `NET_ROOMS` (the machines of one network in a day) in `relay/wrangler.jsonc`. **Cloudflare bills you for the traffic past its free volume.** To stop the relay,
delete its TURN key in the dashboard.

## What a paired device may do

A paired device is a control panel, as the app is. It may do these things:

- drive chats, workspaces and the factory;
- read and post on the feed;
- change most settings and trust;
- approve and assign kits, and manage projects;
- run scripts, install tools and restart a host;
- load an HTML file in full. Its scripts then run in the device's browser, away from the device's token.

The panel refuses five kinds of calls (`REMOTE_DENIED` in `src/protocol/rpc/rpc.ts`, `REMOTE_DENIED_OPS` in
`src/serve/wire.ts`, `src/serve/denied-write.ts`). "This machine" is the one that runs the panel:

- **Pairing.** A device cannot pair or revoke a device. It cannot turn the remote panel off or move it.
- **This machine itself.** The panel refuses calls for these parts of it:
  - its clipboard, editor, browser and port forwards;
  - its dock file (the app layer of settings);
  - its host list and ssh config;
  - its archive folder;
  - its own update.
- **The client's roles.** These roles belong to this machine's client, not to a device:
  - the hub;
  - the MCP and tracker relays;
  - kit sync's routes;
  - the archive's pulls and restores;
  - the keepalive.
- **Where a secret goes.** A device cannot set variables, MCP servers, or the address and key of a decision provider.
  Nor can it choose the hosts that run commands for each other.
  It cannot add or edit a kit, or import a workspace. It cannot say how agents reach the trackers.
- **The security line.** A device never reads a secret's value (`vault.get`, a host's archived `state.db`). It runs no
  command of its own choice (`session.shell`, `pty.*` with another argv). It still can send a message to an agent, and
  that agent runs commands. A kit's own files are your content, not stored secrets. A device reads them as the app does.

## Terminals

If you turn terminals on for a device, it has a shell on each of your hosts. A stolen device then has it too.

A device opens no terminal until you turn terminals on for that device. Use Settings › Remote access, `/devices` in the
TUI, or `duckdock remote terminal <id> on`.

- It opens and ends terminals of a workspace, and of the host itself. The panel builds the command itself, from the
  workspace or the host and the number.
- It opens no sign-in, no install and no agent's own terminal.
- `off` closes its open terminals within a quarter of a second. The programs in them continue to run.
- The journal has each terminal that the device opens or ends. It never has what you type.
- If the device takes push, it also hears from terminals: a program waits, is done, failed or sent a notification. The
  push has the terminal's name, the host and the state. It never has the program's words.

## Screens

If you turn screens on for a device, it sees and controls the pages in Chrome on your hosts. This includes the pages
that you logged in to there. It also sees and controls the Android devices and iOS simulators of your hosts, with all
that is on their screens.

A device opens no workspace's screen until you turn screens on for that device. Use Settings › Remote access, `/devices`
in the TUI, or `duckdock remote screen <id> on`.

- It opens the screen of a known workspace only. A page opens only at `http` and `https` addresses.
- `off` closes its open screens within a quarter of a second.
- The journal has each screen that the device opens. It never has an address or what you type.

## What it does not protect against

On the machine that runs the panel, the panel trusts every process of your own user. duckdock accepts these known limits
and does not close them:

- **The way proves nothing locally.** A process on the same machine can connect to any way's port on `127.0.0.1`
  and send any `Origin`.
- **A process of your user can act as a paired device.** `remote.db` (beside the prefs, mode 0600) holds the devices and
  their token hashes. Any process of your user, an agent included, can write a row there with a token of its own. It can
  then connect as that device and call everything that a paired device may call. This includes settings, trust, merges
  and release sign-off.

  hostd states the same limit for its own socket (`src/hostd/peer.ts`). If a process of your user detaches from hostd,
  hostd no longer recognizes it as an agent. Only a separate OS user, or a sandbox, for agents closes this limit.
- **Another local user can reach the panel's ports.** They still need a device's token or a pairing code. If you share a
  machine with other users, do not run the panel on it.

These protections do hold:

- The panel refuses a request without a paired device's token.
- A pairing code lives for 5 minutes and pairs one device.
- A wrong code does not use up the pairing code. There are 31^8 codes, too many to guess in that time.

## Remote Control on claude.ai

Remote Control mirrors one Claude chat to a session on claude.ai. It is off until you turn it on. Use the chat's menu in
the app, or `/remote` in the TUI. Chats of other agents do not have it. For those chats, use the remote panel.

- **What goes to Anthropic:** the chat's title, folder and history, messages, thinking, tool calls and their output.
  `claude` sends them itself. duckdock masks the title only. A secret that the agent prints shows on claude.ai.
  claude.ai keeps the session in your account.
- **What comes back:** messages and images, answers to approvals and questions, a stop, a model and a title. claude.ai
  cannot widen the chat's permission mode. duckdock sets the mode back. It refuses the main agent's tool calls in the
  wider mode.
- **The login:** only `claude` reads its claude.ai login. duckdock does not see it. An `ANTHROPIC_API_KEY` in the
  chat's environment turns Remote Control off. `claude` needs a claude.ai subscription for Remote Control.
- **`claude` stays on:** an idle chat with Remote Control keeps its `claude` process, so that claude.ai can reach it.
- After a fork or a rewind, send one message in duckdock first. The agent gets the chat's history with that message.
- To turn Remote Control off, use the same menu or command. The session on claude.ai stays there until you delete it.
