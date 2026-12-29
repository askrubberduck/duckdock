your bots have a mind of their own

A bot used to be a chat with a name: it waited, politely, until you had an idea. Now you tell it once what you care about, and it looks at your projects by itself, forms a view, makes a plan and starts on it. You still merge, because somebody should. The Factory's foreman also moved into one conversation for all your hosts, so you no longer have to know which project to ask. The duck has read both of their plans and finds them longer than its own.

## What changed

- **Bots work without being asked.** Turn on Bots in Settings › Labs and tell a new bot in your own words what it is for. It picks its name, goal, projects and rhythm. Then it looks at what changed, each hour unless you say otherwise, decides what is worth doing and starts a task in a worktree of its own. When nothing changed, the look costs nothing, and once a day it takes stock of its plan. It can also write to a chat of yours in its projects, in the feed, where you see it. Its page shows its view, its plans and when it looks next. More rights, more money or another job wait for your yes, and merges and releases stay yours.
- **Each bot has one conversation.** Its questions used to be spread over chats in your projects. Now you write to the bot in one place, with the files, the model and the rights of any chat, and its longer work goes on in tasks that you can open beside it. Type `@` and a bot's name in any chat, and the bot reads that chat and answers there. One messenger connection now serves all the bots of a host.
- **One foreman for all your hosts.** The foreman has a page of its own, first in the group Bots, with one conversation about every project and every host. Its questions are cards there, and `@` calls it in a chat too. You can tell it to remember something for one project or for all of them. The Factory screen now opens on the Floor, and its Foreman tab is gone.
- **Two Jiras, if life went that way.** You can add several trackers of one kind and give each a name, and a repository lists tickets only from the trackers that you choose for it. Before, a repository without a choice took tickets from everywhere, and one project showed another account's work. If two trackers both have an `ENG-1`, those are now two tickets with two cards.
- **Automations are always there.** They are out of beta, and the common switch is gone. Each automation keeps its own switch.
- **A phone finds the relay when its network is slow.** A phone that had just woken up, or stood on a slow mobile network, could give up on Access from anywhere before the network was ready. Now it asks again and waits longer, and it says its own address first, which turned out to be good manners and also necessary.
- **The chat stays where you put it.** After you send a message, the chat follows the reply to its end, and "Jump to latest" no longer appears for no reason. If you scroll up, it leaves you there. "Show in chat" on a subagent now goes to its card.

## What to do

- Update duckdock on your hub, your hosts and your computers together. If you connected a messenger bot in 0.15, update to 0.16 first: this release no longer moves such a bot.
- Choose a tracker for each repository in Settings › Trackers. A repository that had "All trackers" lists no tickets until you do.
- If Bots is on in Labs, the bots that you already have begin to look at their projects after the update. A bot without a limit of its own starts nothing by itself after $5 in a day. To keep a bot quiet, turn off "Works by itself" on its page.
- Look through your automations. One that is on now also runs on a host where the common switch was off. Turn off each one that you do not want.
- You can no longer start a chat in a project in a bot's name. Write to the bot, or call it with `@`.
- The earlier talk with the foreman is deleted at the update. If you need something from it, copy it first. The foreman's notes, rules and proposals stay.

## What this release does not claim

- The bots and the foreman were not yet tried in a real Slack, Discord or Telegram. In a messenger, the foreman knows only its own host.
- One foreman over several hosts and several trackers of one kind were tried on demo data, not yet on two real hosts or with two real Jiras.
- A look sends the bot's model the titles and the last words of your chats in its projects. A title can come from a stranger's issue. The bot gets it as a record and not as an order, but its model still reads it.
- A project without a git origin has no place to choose a tracker, so it lists no tickets.
- The fixes for the phone were tested in a browser with a slowed network, not on a real iPhone.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
