the app is redrawn around tabs
The app has a new look, and its main area is now tabs that you split, drag and fold, with every chat in a pane of its own. Pull requests also open on GitLab, Bitbucket, Azure DevOps and SourceCraft, a GitHub stack merges and rebases from one block, and a chat can start other chats inside limits that you set. Some settings moved to one place for all hosts, so read "What to do" before you update. A lot moved, so your hands will reach for the old places for a day or two.

## What changed

- **The app is redrawn, and everything is a tab.** Every screen follows one design: flat surfaces, one type scale, and the accent only on what you can press. The main area splits right or down into groups of tabs, and you drag a tab to a group's edge to split it or to another row to move it. Each chat is its own pane, so two chats stand side by side, each with its own composer. The right column and the dock are groups too, and a group folds. The duck remembers each workspace's layout, so your tabs come back after a reload. A new workspace starts from one screen in the main pane: pick a place, type the first message, and the workspace and its chat start together. The bottom status bar is gone: hosts and help are in the host popover and at the foot of the rail. The app also follows your system's contrast, motion and transparency settings, every action has a key, and a destructive one asks first, in the TUI too.
- **Pull requests leave GitHub.** GitLab, Bitbucket Cloud, Azure DevOps and SourceCraft projects now list, open, follow and merge their pull requests, as GitHub projects do. GitLab works through `glab` on the host. The others take a token in the host's environment. You sign in to `glab` from the host menu, as to `gh`. Add project also lists and makes repositories on GitLab. Each forge shows only the actions that it supports.
- **A GitHub stack is one block.** A block under the PR head lists the stack's layers and marks a layer whose base moved. "Merge N" merges every open layer up to this PR in one step, and it says which lower layer holds it back. Rebase moves only this workspace's layer, and "Sync the stack" rebases each layer above the lowest one that needs it, in the workspace that holds it. After a layer below merges, the PR above moves onto the right base. Continue now pushes only a rebase that the duck started, not one that an agent began.
- **Chats start chats.** An agent can start a subchat of any agent and gets its result by itself. You set the limits once in Settings › Subchats: which agents, how many, a dollar limit, and whether subchats may write. By default, a subchat only reads and shares its parent's workspace. A chip over the composer lists a chat's children, and "Archive finished" clears the done ones. With the Subagents lab on, Claude's own subagents also show as subchats that you can open and stop. To turn on a lab, type "Labs" in the command palette.
- **A message goes in at once.** A message that you send while the agent works now goes into the running turn, so it no longer waits for the answer. For the old way, set Messages mid-turn to Queue in Settings › Agents. Stop now ends a chat's background tasks too. An agent, or a command that wants a browser, asks you to open a link with a card in the chat, and nothing opens until you click. A chat switches to its agent's own terminal and back in the same tab. With Keep warm on, the duck renews an idle Claude chat's prompt cache, so the next message does not pay to write the whole chat again.
- **Hosts come in groups.** Kits, vault files, shared variables and MCP servers now go to a host group, not to a list of hosts, and you build groups on the Groups page. Settings › Environment shows one list: what all hosts share on top, each host's own values below. A hub passes the shared settings to its members, also when your Mac is off line. Settings › MCP Relay is one table, and it offers the MCP servers that your agents already have. An agent can add a relay server too, but the duck asks you first.

Also: Settings › Agents › Claude Code picks Claude Code's update channel for all hosts; you sign in to Claude on a remote host with a code from its page; `duckdock host add ssh://user@host:port` adds a host that has no SSH alias; the accounts page groups accounts by agent, and you can hide one; you drag workspaces into your own order; a run script or a terminal program shows its own status word; an opened image, PDF or page shows in the chat's read row; the host service survives your last SSH logout where the system allows it; times and dates follow the interface language; an older app or TUI no longer breaks when a newer host shows a factory step that it does not know; the app shows a short launch animation.

## What to do

- Kits and vault files that went to a list of hosts stay on those hosts, marked "left on hosts", and get no updates. Assign each one to a group again. Update every duckdock that uses the same kit library: an older one shows an "update" error on the Kits and Vault pages.
- A vault secret that went to some hosts now goes to all of them. Before you update, move each secret that must stay off a host into that host's own secrets. A secret marked "not sent" stays unsent until you send or delete it.
- If a host held both a shared secret and its own value of it, its own value now acts.
- A host's own plan mode, live text, mid-turn messages, style and artifact settings are gone. Set them in Settings › Agents for all hosts, or set plan mode, style and artifacts in the project's settings.
- A host whose feed was off, or "this host only", joins the shared feed. Turn the feed off in the project's settings where you do not want it.
- Until now, a chat's start of another chat waited for your Deliver. To keep that, set Settings › Subchats › Start to Ask. To let subchats write, turn on Allow writes there.
- If you moved a hub before this release, its library stayed on the old host. Use Start again on that library one time before you stop the old hub.
- Factory lab: choose the builder and reviewer models again on the Factory settings page. A project's own factory keys, merge rules, roles and auto-pass rules now go in the repository's `.duckdock/settings.toml`.

## What this release does not claim

- The TUI keeps its old look, and it has no split groups or tab drags.
- Bitbucket shows a check's state but not its log, and it cannot run a check again.
- A stack's merge, rebase and sync work on GitHub only. The merge needs the `gh stack` extension on the host, and it cannot bypass the repository's rules.
- "Sync the stack" runs from the app or the TUI that started it. It does not reach a layer on another host, and it stops if you close the window.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
