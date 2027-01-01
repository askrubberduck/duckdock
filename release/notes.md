the duck lets you watch commands run

A command that runs for four minutes and a command that hung four minutes ago used to look the same: a timer, counting. The duck has stared at that timer too. Now a running Claude command shows its last lines, so you can tell slow from stuck. The rest of this release is about processes that nobody asked for, and about agents that are too old for the model that you picked.

## What changed

- **See what a command says while it runs.** The row of a running Claude command shows the last lines of its output until the result comes, in the app and in the terminal UI. A closed group of steps shows them too, for each command that the turn waits for. Known secrets are hidden, as in the result. Claude Code keeps this output in a file of its own and promises nothing about it, so if the file moves one day, you are back to the timer and nothing breaks.
- **One copy of a tool server is enough.** If MCP Relay gives a server to your chats and Claude Code has the same one in its own settings, each chat used to start a second copy and then use that one. Now the chat uses the shared server alone. Your agent's settings do not change, and outside duckdock it works as before.
- **Turn off the servers that you do not need here.** Settings › MCP Relay now lists the servers from your agents' own settings, each with a switch. One that is off does not start in new duckdock chats on that host, and your own terminal still has it. This works for Claude Code, Codex and opencode.
- **Every project gets the shared servers.** A server for all repos skipped plain folders, repositories without a remote and your conversations with helpers, which is a strange way to read "all". Now it serves these too. So a helper's agent can use those servers, and the same rules answer its calls.
- **An old agent says so.** When an agent on a host is too old for the chat's model, the chat used to show you the raw refusal. Now it names the model and the agent, and if an update helps, a button updates the agent on that host. Then send your message again. If the agent runs from a place that duckdock does not update, the chat tells you where that is.
- **The feed starts with the news.** An agent that reads the project's feed now gets the newest posts first, in a portion that it can read. Before, a new chat began with posts from weeks ago, and a long feed did not reach the agent at all.

Also: a sign-in to an agent that you cut off halfway no longer leaves a process that waits for its code for days.

## What to do

- Update duckdock on your hub, your hosts and your computers together. This release works with 0.17 and newer, and support for older ones is gone.

## What this release does not claim

- Live output is for Claude Code's commands. The other agents show their output as they did before.
- The live lines were not yet looked at on a real screen with real work, and the button that updates an agent was tried on demo data only.
- Antigravity, Grok and agents of your own start all their servers: they have no way to leave one out. A chat that you hand over to the agent's own terminal UI starts all of them too.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
