the duck shows what a kit brings
A kit now tells you what it installs before it installs it, and then shows each tool go in. The server window from the last release got the rest of its screens, links open where you said they should, and the app stops redrawing itself for every streamed word. Nothing here asks you to change a setting, and the duck finds that restful.

## What changed

- **A kit shows what it brings.** A kit in your library now lists its tools, on the Kits page, in the TUI and in Prepare server. In Prepare server, a setup item that a ticked kit already brings reads "from" that kit, so you do not tick it twice. An install shows each tool as queued, running, done or failed, with its time, and Retry installs the failed tools again. Prepare server's setup kit stays the host's own unless you tick "Save for other hosts".
- **Prepare server finishes what it starts.** The run shows its steps as they go, with a spinner and each step's time, and Tailscale has its own row with how long its login waits. Stop ends the run, Retry goes on past the steps that are done, and you can continue without Tailscale. A new work user can take the login's key, another key from `~/.ssh` or a new one. A root login that stays asks how Claude runs there. The run ends on a result screen with the host's ssh block, Sign in to agents and Open host. The kit steps now wait for the install itself, so a failed tool holds the steps after it until you retry or stop.
- **A message mid-turn can go straight in.** Settings › Agents has a "New chats by default" block. One of its rows sends your message into the running turn when the agent can take it. The default is still the queue. A plan comment's attachments now reach the turn too.
- **Links open where you told them.** PRs, CI checks and tickets have their own setting: Settings › Open git and ticket links. They open through their own item's host, not the open workspace's. Seven links in the factory, the feed and usage did nothing in the desktop app, and now they open. In the TUI, a dev server's view follows Open links, so with "my browser" a remote view opens on this machine.
- **The app keeps up with a fast agent.** The app and the CLI now ship production React, and a streamed chunk of an agent's answer redraws only the answer, not the whole window.
- **An offline host still has a page.** Disable host, Remove host and Prepare server work while the host is down, and only the settings that come from the host turn read-only. The page says when it has no data, and each tool on the host shows its own state.

Also: Settings › Appearance has a Zoom row for the desktop window, and ⌘= ⌘− ⌘0 change it; a pull or an abort in a busy workspace asks to run anyway instead of failing; a hand-off or a fork to a new workspace starts from the project's base branch, without the source chat's files; codex names its own chats; chat rows on a phone stay on one line; the app checks for updates each hour.

## What this release does not claim

- Zoom is in the desktop app only. A browser keeps its own zoom, and the TUI uses the terminal's font size.
- A kit's install script is not in the list of what it brings: only its tools are.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
