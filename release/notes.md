you can text the duck now

You are on a train, you remember a bug, and the laptop is at home. Now you write one message to your own bot, and a chat starts on your host. The bot answers in Slack, Discord or Telegram, and asks there when it needs a yes. The duck also lets in agents it has never met, and sends slow tests to whichever of your hosts ends them first. It still cannot hold a phone, but that no longer matters.

## What changed

- **Your bot takes tasks from a messenger.** Connect a bot in Settings › Automations and add an automation that starts from its messages. You write the task, the bot starts a chat in your project, and one message shows how it goes, with a Stop button. Answer in the thread, or reply to the bot, and the same chat goes on, also in the app. When the agent wants permission, you see the whole act and press Allow, or answer its question with a button. You can keep approvals out of the messenger. The bot listens to one account, which you link with a code. Your host calls the messenger itself, so no port opens.
- **Bring any agent that speaks ACP.** Settings › Agents has a catalog of agents such as Gemini CLI, Copilot, Kimi and Qwen Code, and one press installs one. If yours is not there, give the duck its command. These agents get chats, models, sign-in and updates, and they start only in projects you trust. This is a beta: automations, reviews and the Factory still use the built-in agents, because the duck likes to know who reviews.
- **Tests run where they end first.** Turn on Settings › Containers, and a chat can choose "Auto" for its commands. The duck times each test and check, and when another host has been clearly faster, it runs the next one there. If that host is not ready, nothing waits for it. Commands that change files stay at home. The menu names the hosts that can receive your code and `.env`. An automation can now also run its commands on another host that you pick.
- **You settle folder conflicts in the duck.** When two hosts change one file of a synced folder, the folder now names the file and shows each version with its size and time. Compare them and press "Keep this one". The others are moved aside on their own hosts, not deleted, because the duck has met people who press buttons quickly. A file that cannot sync says why.
- **The Factory asks why it failed twice.** When two tasks fail review for the same reason, you get a card with one proposed check or rule. Say yes, and it becomes an ordinary task. The new Causes tab then shows whether the change helped. It replaces lessons, which went into every builder's prompt and changed nothing that the duck could measure. A ticket whose `Kind:` the project does not know now stays off the line, and the card says what to change.
- **The keyboard reaches further.** Move projects, workspaces and tabs without a mouse, open a right-click menu with ⇧F10, and search all changes with ⌘F. Queued messages can be reordered, resumed or cleared at once. A terminal that ended has a Restart button. On a phone, details and terminals open one at a time, each at full height.
- **A turn keeps its files.** After a merge, a squash or a rebase, a finished turn often said that it had changed nothing, which was unfair to it. Its files now stay. A pull request also shows the same state of its checks everywhere.

Also: containers and agents over ACP are betas with no lab, and the feed and MCP Relay are out of beta; "Open screen" stands in the workspace's menu; a new computer no longer turns off the labs of your hosts; a link copied from the iPhone share menu pastes into a chat; an Antigravity or Grok that says nothing for 60 seconds at its start now fails instead of hanging.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If a script calls `duckdock factory lessons` or `lesson`, use `duckdock factory causes`. If a lesson still matters to you, write it into the project as a rule or a check.

## What this release does not claim

- The bots were tested against stand-ins, not yet in a real Slack, Discord or Telegram.
- Whoever gets into your linked messenger account can start chats and approve commands on that host. To prevent the approvals, turn them off for the messenger in the automation. The messenger also sees the agent's answers and questions, and in a channel, so does everyone there.
- One bot has one automation on one host, and you connect it in the app, not in the TUI. A mention on a Discord server is lost if the host was restarting at that moment.
- "Auto" was tested with containers on test hosts, not yet over days of real work. Codex uses it only with full access.
- Of the agents over ACP, a real sign-in and a chat with Cursor were not tried.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
