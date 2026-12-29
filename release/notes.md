your hosts work as one flock

You add a server, and then you have to remember that you have it. The duck got tired of remembering too. Now all your hosts work as one: a slow test or an untrusted script goes to the one with room, and you do not choose. The duck also has bots with a job and a memory, a foreman that asks before it wastes your evening, and a way to your chats from any network with no VPN. Most of the big things are off until you turn them on, because a duck that surprises people gets no bread.

## What changed

- **Your hosts share the work.** Turn on Settings › Containers, and all the hosts that you have in duckdock become one pool. The duck measures how much each test and check needs, and runs it on the host that ends it first and has room for it. If no host has room, the command waits, and the chat says why. A new server joins by itself and gets its images ahead of time. It works for every agent, and it replaces "Auto" and the choice of a host by name. A build can leave home too, once the project names the folders that it makes. You can keep a host or a project out of the pool. A Mac with macOS 26 and Apple's `container` uses that in place of Docker, and gets its memory back when nothing runs.
- **A sandbox opens only what it needs.** Code in a sandbox could send your repository anywhere on the internet, which made it a sandbox with a door. Now it reaches package registries and nothing else. When a command asks for a closed site, the step names the site and has a button that opens it for the project. You can also open everything or close everything in the project's settings. A sandbox can now run on any host of the pool, and it goes on elsewhere with the same files if its host goes away.
- **Bots with a job and a memory.** Turn on Bots in Settings › Labs. You give a bot a name, an instruction, a model, its rights, its projects and its dollars for a day. Start a chat or an automation in its name, and it remembers what you decided, so you say it once. You can read, edit and remove each note. Slack, Discord or Telegram is now an optional part of a bot's page: you write to one bot there, and call the others by name.
- **Automations remember past runs.** A new automation keeps your decisions and what it learned, and the next run starts from there. The ones that you already have start with it off: turn on "Remember past runs" in the form. A run that somebody else's issue or pull request started can read the notes, but leaves none.
- **The Factory's foreman thinks before it asks.** It sees the whole line: when one task holds up five, you get one question, not five. It asks before a task that needs your account or your signature goes to a builder. It remembers your answers, proposes rules and tasks when something repeats, and has a talk of its own about the line. For a few kinds of stop you can let it act alone, and a list shows what it did without you. Merges, releases and removed tasks stay yours.
- **Your phone connects from any network.** Turn on Settings › Remote access › Connection › Access from anywhere, and a paired phone reaches your computer with no VPN. This is a beta, and it is off at first. At home the phone still connects directly. Elsewhere the connection goes through a relay, which sees your IP address but not your chats, and which you can run yourself. The phone also opens straight on your last chat and reconnects after a sleep, where it used to hang and say nothing about it.
- **Messages arrive when you send them.** Grok now reads a message in the middle of its turn. Antigravity and the agents over ACP cannot do that, so their queue has "Interrupt and send". The chat and the feed also move to their end when you send something, so that you can see it.

Also: a phone can open an HTML file in full, with its styles and scripts, if you turn that on; one repository can use several issue trackers; a long turn no longer makes the chat jump; a terminal no longer stops in the middle of a large output; the feed, the Factory and the menus fit a phone's screen.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If you use a bot in Slack, Discord or Telegram, turn on Bots in Settings › Labs. Until then it does not answer. It keeps its name, projects and messenger. A bot that worked in a sandbox, on another host or in plan mode now asks before it acts.
- If you have Settings › Containers on, new chats use the pool. The code and the `.env` files of their projects can go to each host in it. Sandboxes get no `.env`. To keep a project at home, turn off Pool in its settings. To keep a host out, turn off "Give power to the pool" there.
- If your sandboxes need Playwright, Electron or dependencies from GitHub, open those sites in the project's settings.

## What this release does not claim

- The bots and the foreman's questions were tested against stand-ins, not yet in a real Slack, Discord or Telegram.
- Access from anywhere and the reconnect were not tried in full on a real iPhone. The relay has a limit of 5 GB a day for a computer and a shared limit for the month. When one is used up, the phone says when access comes back.
- The sandbox's network was tested with npm and Go, not with Maven, Gradle or Playwright. duckdock does not read encrypted traffic, so an open site on a shared network can still lead to another site there.
- The pool was tested on a few hosts, not on a large number. A server that is already busy adds little.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
