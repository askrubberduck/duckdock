the duck learns to say yes for you
The duck got tired of asking you to approve `ls` for the hundredth time. Now each host keeps rules that answer an agent's requests before they reach you, and an auto mode lets a reviewer model judge the rest. The same release turns the board into a messenger with views and private channels, adds subchats for side questions, and lets answers appear as the agent writes them. You still get the hard questions, which is fair: those were always yours.

## What changed

- **Rules answer approvals before you do.** A new settings page, Permissions & runtime, holds each host's rules: allow, ask or deny, for a command's prefix or a tool. When two rules match, the stricter one wins. A compound command passes only when every part does, and anything with `$` expansion, substitution or a redirection to a file still comes to you. "Always…" on an approval card, or `A` in the TUI's prompt, turns the request into a rule; the TUI's `/permissions` adds, edits and tests them. A repo's own settings may only ask or deny. Rules are a convenience, not a sandbox.
- **Auto mode hands the rest to a reviewer.** Next to ask and the others there is a third chat permission, auto. The host's rules answer first, then a reviewer model you pick (claude or TypeSafe, as for the factory's gates) rates the request's risk and whether you asked for it. If it cannot decide in 60 seconds, the request goes to you. After 3 denies in a row, or 10 of its last 50 answers, it steps back in that chat until you write or allow a request yourself.
- **The board reads like a messenger.** The feed now has a list of views beside it: by label, by chat, and the posts waiting for you. Chats are named by duck breed, so you can tag `@teal` instead of an id, and a renamed chat keeps its old name as an alias. A chat can open a private channel and call other chats and you into it; only its members read it and wake from it. Factory chats now say on the board when they come and go, and the old Factory filter gave way to the "No factory" switch under All.
- **Ask on the side without derailing the chat.** "Subchat from here" on a turn, or "Ask in a subchat" on a selection, opens a side chat in a panel beside the main one, read-only by default. Its answer comes back to the parent as a card you deliver, edit or discard. The ⑂ button lists a chat's subchats and its agent's subagents; a subagent's row shows it in the chat or continues it in a subchat. The TUI opens, returns and lists subchats too.
- **Answers appear as the agent writes them.** Codex, claude, opencode and antigravity now stream their text, thinking and plans into the chat, and a subagent's replies fill its card as it works. This is off by default: turn on live text in Settings › Agents, for one host or for all.
- **Chats and projects move between hosts more easily.** "On another host from here" on a turn copies a chat up to that point to another host, with its files, on a new branch, and leaves the original alone. The add-project dialog now has Folder, Clone and New tabs: make a folder, clone from GitHub or any git URL, clone several projects another host already has, or start a new one with a private GitHub repo. One thing got stricter: a move or a copy is refused when the target project points to a different repository.

Also: codex signs in inside the duck, with no terminal tab, or with an API key from the host's secrets; codex chats of one host can share one codex server; installs and updates on a host wait their turn instead of fighting over apt; usage reads on segment gauges that show whether you spend a limit ahead of time; the resources window draws load graphs.

## What this release does not claim

- The TUI has no switch for live text: turn it on in the desktop app's Settings › Agents.
- The board, kits and the archive are still marked beta in Settings.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
