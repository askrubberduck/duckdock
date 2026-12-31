your terminals get rooms of their own

A terminal used to sit where it was born. It had no neighbours, it could not move, and if you started it in the wrong place, you ended it and typed everything again. Now terminals share rooms, side by side, from any of your hosts, and they move with their programs still running. Agents can knock and come in, if you let them. The duck also taught bots to answer your chats and to hand code to the Factory, and it made "deny" mean deny.

## What changed

- **Terminals live in spaces.** A row in Terminals is now a space with splits, tabs and a name, and its terminals can be on different hosts. Drag a tab to another row, or drag a terminal into a workspace and back: the program does not notice. Zoom shows one terminal alone, and ⌃`opens a quick one over any page. When a program waits for you, is done or fails, its tab says so and you get a notification. The terminal UI lists the same spaces under`/terminals`.
- **An agent can use your workspace's terminals.** It can start a dev server where you see it and answer a program that waits. It types only in the terminals that it opened or that you gave it, and your first key takes a terminal back. This is off until you allow it for each host in Settings › Permissions. In a chat with a container or a sandbox, its terminals open inside.
- **Tell a bot what it is for.** Bots are still in Settings › Labs. You write what you want in your own words, and the bot answers with one card: its name, its job, when it looks, what it may do and what it asks you about. It begins after your yes. If you let it, it answers a waiting chat from what it finds in the project, and the chat shows whose answer that was. It can set itself a reminder and use the calendar or the mail that your agent already has. Its conversation starts afresh each day, because yesterday's context was getting expensive.
- **Small changes can merge without you.** A bot can now give a change of code to the Factory, where another agent reviews it. One rule in the project's Factory settings says what merges without you: nothing, small changes, or small and usual ones. Big changes, protected files and code near something that was undone lately always wait for you. If two merges of one size in a row are undone, that size waits for you for a week. At first, nothing merges without you.
- **Deny means deny.** A deny rule now holds in every permission mode, `bypass` too, and for subagents. The duck had assumed that it already did. An agent in a sandbox no longer has a shell on your host: its commands run in the sandbox, and git goes through a tool with a short list of what it may do. duckdock also no longer reads `bunfig.toml` and `.env` from the folder where it starts, so a project's files cannot change how duckdock itself runs. That one alone is a reason to update.
- **The pool knows when to stay home.** A busy host used to send a command to any free one, also when that one took three minutes for a job of nine seconds. Now a command waits for a place at home if that ends sooner. A host that gives nothing to the pool gets none of its commands, and its images stay while they are in use.
- **A task looks the same everywhere.** The Factory, the chat and the ticket page had three forms for one question, and a stopped task had three different main buttons. Now there is one of each, and a note that you did not send is still there when you come back.

Also: report a bug or suggest an idea from Settings › General, the command palette or the terminal UI; links in terminals follow your link setting; a link to a removed chat shows its name; the agent's suggested next message survives a restart; Gradle plugins load in a sandbox; moving the panel no longer asks phones for a new link while Access from anywhere is on.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If your project's Factory settings have `signoff` under `[factory.merge]`, replace it with `alone`: `"none"`, `"small"` or `"usual"`. Then approve the settings file again. Without `alone`, each merge waits for you.
- Look through your deny rules. They now hold for the Factory and the reviews too, so a deny on `git push` stops a builder's push.
- If you use Grok, Antigravity or an agent of your own in a sandbox, pick another agent or another place for the commands. These cannot work without their own shell, so a sandbox refuses them.
- A chat where you named the hosts for its commands now uses the pool. Without a pool, its commands run on the chat's own host.
- If you have bots, look at each one after the update. A bot that asks nothing now does so in its tasks only: in its conversation, a tool that writes can ask you first.

## What this release does not claim

- Terminals of two real hosts side by side and the keys on Linux and Windows were not tried. The terminal UI shows one terminal at a time.
- A deny rule sees the text of a command, not what a script does. Antigravity and agents of your own give duckdock only the calls that they ask about, so a deny can miss the others. In opencode, an "always" that you saved in its own terminal UI passes a deny.
- Agents were tried without their shell and with the git tool, but not with a full piece of work in a sandbox.
- A bot's task was not yet followed through the Factory from its start to a merge, and the bots were not tried in a real Slack, Discord or Telegram.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
