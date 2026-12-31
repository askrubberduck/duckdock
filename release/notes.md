the duck lets you snooze a chat

A chat that waits for you used to wait at you. It sat in Needs you until you dealt with it, also when the answer was "not today". Now you can put it away, and it comes back when there is a reason. The foreman of the Factory reads more before it speaks, and it no longer asks what you already answered. Bots and automations also got the names of what they are.

## What changed

- **Put a chat away.** Snooze hides a chat until a time, until its turn ends or until the checks of its pull request end, and then it is back in Needs you with a clock. Done hides it until it has a new reply. A new question, a failed turn or your own message brings back both kinds, so nothing burns quietly on the shelf. A chat that is put away has no unread mark and sends no notification. The app, the phone and the terminal UI show the same shelf; in the terminal UI, `z` snoozes and `x` marks done. Only you can put a chat away: an agent cannot declare itself finished with you.
- **The foreman does its homework.** Ask the Factory's foreman why a task stands, and it now tells you the reason instead of sending you to the task's card. It remembers its earlier advice on a task and your answer, so it does not ask the same thing at the next stop. For a stopped task it can read the files in that task's folder before it advises, where it used to guess. It only reads there, it runs nothing, and such advice costs a little more.
- **The foreman hands you the button.** In the talk it can now offer to send a stopped task back to the queue, to stop a task or to defer a ticket. The step happens when you press the button, and a task that has moved since then refuses it. It never drops a task from there.
- **Helpers and routines.** A bot has a job, a memory and a conversation of its own, and "bot" sounded like a script that says hello. So bots are now helpers, and automations are routines: a helper is who works, a routine is what starts by a time or an event. Only the words changed, and everything that you set up stays. In the terminal UI the commands are `/helpers` and `/routines`, and the old ones still work.
- **Two keys you kept pressing anyway.** In the app, Esc twice within a second interrupts a chat, and one stray Esc still stops nothing. In the app and the terminal UI, the up arrow in an empty message box takes your newest queued message back, so you can fix it before the agent reads it.

Also: a sandbox checks the path of a file exactly as the agent's file tool reads it; the small model calls that judge other people's text take it strictly as data; helpers and terminals line up with projects in the sidebar.

## What to do

- Update duckdock on your hub, your hosts and your computers together.

## What this release does not claim

- Snooze and Done were tried on demo data, not yet on a real host.
- The terminal UI has no Needs you group: a chat that is back from its snooze has a clock in its row.
- A chat that waits for checks comes back after one day at the latest, also when the checks still run.
- The foreman's advice can quote a file that it read. duckdock hides only the secrets that it knows.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
