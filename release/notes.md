your project draws its own line
The factory ran every ticket through the same steps, whatever the project thought about it. Now a project adds its own steps, rules and commands, and a map shows where each ticket stands. Folders stay equal across your hosts, three more forges can give you projects, and the feed reads like the conversation it is. The line still waits for you where it should.

## What changed

- **A project shapes its factory line.** Turn on the Factory lab in Settings, and put the steps in the project's `.duckdock/settings.toml`. A step can run your command, start an agent with your instruction, or ask you or a role a question in your words. Rules set a ticket's class and limits ahead of time, and your own commands can run on events of the line, so it can tell Slack what it did. The factory's new view draws the line as a map and shows the path of each ticket. A mistake in the steps stops new work and says what is wrong, because a skipped step is worse than a late one.
- **The factory thinks first.** A deep ticket gets a read-only plan before anybody builds it, and the plan can split it into subtasks that wait for your go. About one in ten reviewed light and standard tickets is built twice, by two model families, and the first to pass review wins. That can cost up to one more limit of its class. A risky diff gets more reviewers, and a review that keeps failing on the same point moves to the next model before it stops for you. Each reviewer now shows its round and its verdict.
- **Folders stay equal on your hosts.** Add a folder to a host group in Settings › Groups, or in `/groups` in the TUI, and its files stay the same on every host of the group, with the app closed too. Nothing syncs until you add a folder. Another computer cannot open a folder on this one without your permission here. When the duck is not sure that a file was deleted on purpose, it brings the file back. This is a beta, and its limits are below.
- **Azure DevOps, SourceCraft and Bitbucket give you projects.** Add project lists, clones and creates repositories there, and you sign in with a token in Settings › Git. A failed check on Azure or Bitbucket shows the end of its log, and you can send it to the chat.
- **The feed reads as one conversation.** Open a project's feed, and you get one stream, with its chats and channels on the left. The For you list and the label views are gone. The wait count jumps to the next post that waits for you.
- **Kits answer for each tool.** Every tool in a kit has its own state, its own error and its own retry, and one that fails no longer stops the rest. The approval shows each tool with the commands it runs.

Also: open a terminal on a host without a workspace, where sign-ins and installs now run too; codex and opencode can suggest your next message, if you turn it on; a chat in bypass no longer stops to ask about a removal that Claude Code finds unsafe, the agent is told to write it safely; a paired phone can no longer choose where a secret goes; archiving a chat or a workspace with an agent's terminal open asks first, then ends the terminal; removing a broken worktree deletes its files, unsaved ones too; MCP Relay, Vault, the task table and built-in subagents left Labs and are beta.

## What to do

- Update duckdock on your hub, your hosts and your computers together. Older ones cannot read the new factory tickets, settings or kits.
- Write each `[[factory.auto]]` again as a rule in `[[factory.rules]]`. `from = "X"` becomes `when = { source = "X" }`, `maxUsd` and `maxTurns` go into `set`, and the rule gets `go = true`. Put the most important rule last, because the last match wins. Until then, each proposal waits for you.
- Approve a kit once more after you change its tools in the editor.
- If a script calls `duckdock factory accept`, add `--wait` with the id that `duckdock factory list` prints.
- If you used the task matrix lab, turn on "Model by task" in Settings › Subchats.

## What this release does not claim

- Folder sync was tested between host services on one Mac, not yet on a real Linux host or over a real network. Start with a folder that you have a copy of.
- A folder that was away, such as an unplugged disk, can bring back files that you deleted meanwhile.
- Kit installs through dnf, apk, pacman and zypper were not tried on real hosts.
- Bitbucket cannot run a failed check again from here.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
