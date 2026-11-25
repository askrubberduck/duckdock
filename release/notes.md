the board becomes the feed
The board is now the feed, because that is what it always was: a stream of posts you scroll and answer. The same release lets a plan move to another host to be built, shows what a chat runs while it runs, warns you before a root login kills a claude chat, and lets a paired phone do what the app does. One rename asks you to touch your allowlists, and the duck is sorry about that.

## What changed

- **The board is the feed.** The app, the TUI and the agents now say feed, and the agents' tools are `feed_post` and `feed_read`. The factory's Board tab and the Work board are not the feed and keep their names. An allowlist that names the old tools stops matching, so see What to do below.
- **A plan can go to another host.** Hand off on a waiting plan now offers the same places as a turn's menu: a new chat, a new workspace, or another host. To another host, the duck copies the chat up to the plan with its files, turns plan mode off in the copy and tells it to build the plan. The plan's row names that chat and its host. In the TUI's hand-off prompt, `h` picks the host.
- **A chat shows what it runs while it runs.** A long codex command used to fold out of view while later ones ended, and every command read as `/bin/zsh -lc '…'`. Now each running call stays open with its age and output, and a command row shows the line its shell runs. Codex background terminals and opencode background shells are background tasks with live output and Stop. Compaction, API retries and web searches show as they happen, so a quiet chat no longer looks dead. An Agent row left without a result reads "interrupted".
- **A root login warns you at connect.** Claude Code refuses to bypass permissions as root, and you used to learn this only when a chat died. The connection check now sees a root login and offers three ways out: another user, claude in auto, or bypass anyway. A host you already added shows the same choice on the Agents page and in the TUI's host popup.
- **A paired phone does what the app does.** A phone can now change settings, trust, kits and projects, and run scripts. It still reads no secret value, opens no terminal and pairs no device.
- **A terminal install no longer waits at the back.** When an install needs your password in a terminal, it now goes to the head of the host's queue and its row reads "Waits for your terminal". Close the terminal, and the queue goes on.

Also: the permission rules see a command hidden behind a `#` that sh would run, and a matched ask rule in an auto chat now asks you, not the reviewer; a private channel's reply stays private after its chat moves to another host; claude keeps suggesting your next message past the usage warning; the TUI matches a pasted Finder file list by the app's rule; images copied from a draft paste into other macOS apps; long names in the resources window end in an ellipsis.

## What to do

- If an agent's allowlist names `mcp__duckdock__board_post` or `mcp__duckdock__board_read`, change them to `mcp__duckdock__feed_post` and `mcp__duckdock__feed_read`.

## What this release does not claim

- On a phone, "Open in terminal" on an install still shows, and the duck refuses it when you tap it.
- The feed, kits and the archive are still marked beta in Settings.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
