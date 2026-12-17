the app gets a new floor plan
The app has a new layout and a new look. Tabs sit in groups that you split and drag, and each chat is a pane of its own. Below that, the duck moved a lot of furniture: settings now belong to groups of hosts, pull requests work on four more forges, and a chat can start its own subchats. Some of your old settings did not survive the move, so read What to do before you update.

## What changed

- **Arrange the window your way.** The main area is a set of tab groups. Split a group right or down, drag a tab into another group, or fold a group away. Each chat is its own pane, so two chats stand side by side, and the right panel and the terminal dock are groups too. Each workspace keeps its layout after a reload. The whole app now follows one design: one type scale, flat corners, and one accent colour used sparingly.
- **Start work from one screen.** New workspace and New chat are no longer dialogs. Pick a place in the main pane: the project folder, a new branch, a branch, a PR, a ticket or a running workspace. Then type your first message. Send it empty, and you get the workspace alone.
- **Pull requests beyond GitHub.** GitLab, Bitbucket Cloud, Azure DevOps and SourceCraft now open, follow and merge pull requests the way GitHub does, and the factory runs on GitLab too. You can sign in to each forge's CLI on a host from the app. A GitHub stack shows under the PR head. Sync it, and each layer rebases in its own workspace, from the bottom up. A conflict stops the sync on that layer and names it.
- **Hosts share their settings.** Kits, secrets, environment variables and MCP servers now go to groups of hosts. Every host starts in the group Main. A host's own chat behaviour, artifact settings and feed switch are gone: you set them for all hosts or in a project. Through a hub, the hosts of one fleet share these settings. Permission rules work for all hosts at once. The factory settings page shrank from about 35 keys to three blocks.
- **A chat can delegate.** Within limits that you set once, an agent starts subchats with any agent and gets their results by itself. A subchat only reads unless you allow writes, and a dollar limit can cap it. The agent's built-in subagents now show as subchats too, with their tokens.
- **A busy agent hears you.** A message that you send during a turn now goes into that turn, where the agent can take it. Set "Messages mid-turn" in Settings › Agents back to the queue for the old way. An agent can also ask you to open a link as a card in the chat, and nothing opens until you click it. Keep warm renews an idle Claude chat's prompt cache, so your next message does not pay to cache the chat again.

Also: a chat switches to the agent's own terminal view and back in the same tab; you pick Claude Code's update channel in Settings › Agents; a terminal program or a script can show its own status; drag workspaces to reorder them; add a host by its ssh URL; on a phone, the answers, the plan's buttons and Always and Never fit the screen.

## What to do

Do these before you update:
- If a vault secret must stay off some hosts, move it into that host's own secrets. A secret that went to some hosts now goes to all of them.
- If a hub was set up before this release, use Start again on its library once before you stop the hub. If `kits.json` holds a `pending` line, delete that line.

Then, after the update:
- Assign again the kits and vault files that went to a list of hosts. They stay on those hosts as "left on hosts" and get no updates until you assign them to a group.
- Update every duckdock that reads your kits. An older one shows an "update" error on the Kits and Vault pages.
- Set plan mode, live text, messages mid-turn and style in Settings › Agents, or plan mode and style in a project. A host's own values are gone.
- Set artifact settings for all hosts or in a project.
- Turn the feed off in a project's settings where you do not want it. A host whose feed was off or "this host only" now joins the shared feed.
- Choose the factory's builder and reviewer models again, in the Code and Review rows of the Tasks table.
- Put per-project factory keys, merge rules, roles and auto-pass rules in the repo's `.duckdock/settings.toml`.
- If a host had both a shared secret and its own value, its own value now wins. Check that it is the one you want.
- A chat's started task no longer waits for your Deliver. To keep that confirmation, set Permissions & runtime › Agent starts › Start to Ask. To let subchats write, turn on Allow writes.

## What this release does not claim

- On GitLab, the duck does not update a branch or merge past the project's rules.
- A stack sync runs from the app or the TUI. It does not reach layers on other hosts, and closing the window stops it.
- The TUI has no tab groups.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
