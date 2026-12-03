grok build joins the pond
duckdock now runs Grok Build, so the pond holds five agents. Left to itself, it edits files without asking, so the duck makes it ask. Pull requests now open in the app, terminals outlive a restart, a paired phone can open one, and kits take skills and plugins from marketplaces. An agent that asks first is easier to live with.

## What changed

- **Grok Build runs here.** Start a chat with it as with any other agent. Grok reads Claude's settings and took "auto" from them, so it edited files unasked. The duck keeps it from reading those settings, which means it does not see their deny rules either. If an edit still comes unasked, the duck stops the turn and holds the chat's queue. In a plan chat, you answer each edit that Grok asks for.
- **A pull request opens in a tab.** It shows the description, commits, checks, changed files and review threads, and you can reply, resolve and merge there. Review threads also sit on their lines in All changes. A button sends a requested change, a thread or a failed check's log to the agent. When you click another PR in a stack, it opens in the tab instead of switching your workspace.
- **Files are for reading and marking up.** Code in an open file is highlighted, and you can comment on its lines. The comments wait in your draft as chips until you send. A file path in a chat opens the file, also outside the workspace. PDFs, pages and images show too.
- **Terminals stay.** A workspace's terminals come back as tabs after a restart, with their history and search, and the TUI has a pane for them. The × now ends a terminal for every device, and it asks first while a program runs. In the TUI, `/shell` opens that pane, and `ctrl+]` leaves it. A workspace also lists the ports it listens on, and a remote one opens in your browser.
- **Your phone gets further.** Remote access left Labs and is a beta page that everyone sees. A paired phone can open a workspace's terminals once you allow that device in Settings › Remote access. A push now says which chat needs you and why. Its text can show on the lock screen.
- **Kits get one editor.** Prepare server and Settings › Kits now open the same one, and it picks skills and plugins from marketplaces. An agent can make a kit for you, and nothing it saves reaches a host until you approve it. You see an install's progress, and a kit installs on a fresh host without root.

Also: a plan's hand-off opens the new-chat form, where you pick any agent, and no work starts until you send; a hand-off to another host starts from a clean workspace; `@chat`, `#TICKET` and `@file` in a message give the agent a short summary of each; a project's settings sit in five tabs; you can turn off step groups in Settings › Agents; chats can publish documents for you to comment on, if you turn on the artifacts lab in Settings › Labs.

## What this release does not claim

- Grok Build has no slash commands, plan limits, plugins or session import here yet.
- The duck cannot undo a Grok edit that already ran, and it does not watch Grok's shell commands.
- The PR tab is in the app only.
- Nobody has tried the phone's terminal on a real iPhone yet.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
