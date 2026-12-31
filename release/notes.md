the duck stops cooking your laptop

A few agents, a test suite each, and the laptop became a hob. The duck had a queue for exactly this, and the agents kept walking past it: a test run in a folder next door did not count, and neither did a shell inside a shell. Now they all stand in line. The duck also stopped measuring the heat so often, which was part of the heat. And an agent that waits for CI no longer stares at it.

## What changed

- **Heavy commands wait their turn.** Tests, type checks and builds that an agent starts in a folder outside its workspace now join the same queue as the rest, and so do those from a nested shell or after a changed `PATH`. A command from outside the workspace can wait up to two minutes, and it always runs on the chat's own host. duckdock itself eats less too: a Claude Code chat no longer starts a separate process for each of duckdock's own tool servers, and the load of a host is measured slowly until you open a screen that shows it.
- **A chat can sleep until CI is done.** An agent used to wait for checks by asking every few seconds, at the price of a model call each time. Now it can end its turn, and duckdock wakes the chat when the checks end, when one fails, when the branch gets a conflict, or at a time that the agent set. Until then the chat counts as waiting, not as done, so you get no early "finished". The wait outlives a restart of duckdock, and your Stop ends it.
- **A sandbox chat stays in its folder.** In a sandbox, the agent's own file tools now read and write only in the chat's folder, and they write into no git folder there. Its git tool refuses files from outside, and it asks you before it uses a program that the repository's own settings name. The agent still reads its skills, its plugins and its plans. If it needs a file from elsewhere, copy the file into the folder.
- **A deny rule reads more.** It now finds the command inside brackets, `$(…)`, loops, `find -exec` and a shell's `-c` line, and behind git's own options. Text stays text: a commit message about `git push` is not a push. If you have a rule that asks about or denies `gh` or `glab`, the git tool's `api` calls that change something ask you too.
- **Bots ask before the risky step.** A bot with `bypass` now starts its tasks in `auto`, because its mail and its issues are full of other people's words. You can still give one task `bypass` by hand. A model without a known price used to cost zero dollars, which made it a very good deal and every limit useless. Such a turn now counts at the highest price that duckdock knows, and a turn that reports no tokens counts as $0.25.
- **A terminal's tab tells you more and catches better.** A mark on the tab says that the program waits for you, failed or has something new, and it now works for Claude Code in a terminal. A program that only sits there no longer looks busy. You can drop a terminal anywhere on a tab row, not just on a tab's name, and drag one from the Terminals list into a project on the same host.

Also: a subagent's report folds into the steps beside it, and the agent's last answer stays in view; four hints name the right keys on Linux and Windows; a change with a submodule or a very long line waits for you instead of merging by itself; the public relay has a limit of traffic for a day, and the panel says so when it is reached.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If you use opencode in a sandbox, update opencode to 2.4.4 or newer. With an older one such a chat does not start.
- In a sandbox, the git tool now leaves submodules alone: it does not fetch them, push them or check them out. Do that yourself in a terminal.

## What this release does not claim

- A sandbox limits the agent's commands and its own file tools. The tools of your other MCP servers still work as before, so give a sandbox chat only those that you trust with it.
- A deny rule still sees the text of a command, not what a script or an alias does.
- With Codex, the queue still depends on `PATH`, so a command after a changed `PATH` can pass it by. So can a program that is called by its full path, with any agent.
- Claude Code in a container shows no mark on its terminal's tab. Dragging terminals was tried in a browser, not in the Mac app.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
