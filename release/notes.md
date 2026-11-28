the duck prepares the server itself
A fresh server no longer needs an evening in a terminal before duckdock can use it. The duck now makes the key, writes your ssh config, checks what the login may do and sets the server up in one window. The same release makes the chat quieter while an agent works, lets you talk to a busy agent without breaking its turn, waits out usage limits, carries the feed across hosts, and teaches antigravity to respect plan mode. Servers still have to exist first, and the duck cannot help with that.

## What changed

- **A new server goes from bare to ready in one window.** Add host can now create an ssh key for the new server. When the server does not know the key yet, the check opens a terminal in the dialog for one password login and puts the key in place. "Write to ~/.ssh/config" adds the host to your ssh config in a marked block, so a plain `ssh` in a terminal reaches it too. The check now also sees whether the login is root, can sudo without a password, or has no admin rights at all. After the check, "Prepare server…" offers four parts to tick: a work user, sudo for it, Tailscale and a kit of tools to install. One terminal session asks for your sudo password once and does the rest. The kit lands in your library, assigned to this host. duckdock keeps no password and no Tailscale key. For a host you added before, open Settings › host › Advanced.
- **The chat stops narrating every step.** Back-to-back tool calls now fold into one row, and each state has one mark. A running turn shows one timer, the files it touched and its diff as it grows. Running background tasks sit on one line, grouped. A finished answer stays where you read it instead of jumping below the fold.
- **You can talk to a busy agent.** A message you send while an agent works now waits in a queue above the composer, not as a dim bubble in the transcript. Delete it, edit it, or "send now" where the agent can take it mid-turn. `/btw <question>` asks a side question in a hidden copy of the chat, and the answer shows as a card that never enters the chat. An ask card has "Deny and stop" (key `s`), which refuses and ends the turn so the agent does not try another way. The two Always answers are now one Always menu: in the app, `a` opens it, and the TUI's `A` key is gone.
- **A usage limit no longer ends the work.** A chat that hits its provider's limit can wait for the reset and go on in the same context. Manual continuation is the default; each host can change it per agent. An API key, which has no plan limits, now shows what it spent in the last 30 days and 24 hours, in the chat's limits and on the accounts page.
- **The feed reaches every host of a project.** A post on one host now reaches the chats of the same repository on your other hosts, wakes the chats it tags there and brings replies back. The feed page has All projects, one timeline with each project's colour. You can turn the feed off for a host, a project, a workspace or a single chat, or keep a host's feed to that host only.
- **antigravity behaves like the other agents.** Plan mode now stops its edits and gives you a plan to approve, and approvals ask you before it runs a command. It takes images, shows its plan limits, credits and API key spend, and a quota stop reads as a usage limit. It also starts only when a chat needs it.

Also: export a whole chat to Markdown from the palette or the chat tab's menu, or with `/export` in the TUI; pick the fields of the TUI's status line with `/statusline`; host settings split into three tabs; cleanup and checkpoints can be set for all hosts or per host; on a phone, the chat comes first and the sidebar is a drawer; a chat's failed MCP servers show on one line with a restart; the update check asks duckdock.dev first.

## What this release does not claim

- The TUI has no Add host, so it cannot prepare a server. Use the app.
- Prepare server handles Linux hosts only.
- `/btw` on claude and opencode: after Dismiss, the side chat stays in the agent's own history.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
