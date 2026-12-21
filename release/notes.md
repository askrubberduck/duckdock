chats open on a busy mac
With remote access on, macOS filed the duck under background work and gave it scraps of processor time. On a busy Mac, chats then did not open. The duck now asks for the priority of a program that somebody is waiting for. The app also gets up by itself after a failed start, lists stay where you scrolled them, and limits are easier to read. A small release, and mostly an apology.

## What changed

- **Chats open on a busy Mac.** The remote access panel ran as a background task, and everything it started got the same low priority, your agents too. On one Mac, the duck stood still for up to 38 seconds at a time. The panel now runs at normal priority. The price is that macOS no longer holds it back while it idles.
- **The app tries again.** When its own service did not start, the app showed a failure page and left it there for good. It now tries up to five more times and shows the last error. It also waits longer for a locked database, which can happen on a loaded machine.
- **Lists stay where you left them.** In a long list of changes or in the slash menu, a click after a scroll threw you back to the previous item. The list now moves only when the selection does.
- **Limits you can read at a glance.** The limits popup can show this host or all connected hosts, and it marks a host with no sign-in, so empty limits have a reason. Each window shows the time left before its reset, the agent's name stands out, and the percents share one column.

Also: Codex and Gemini models show as a family and a version, such as Sol 6.2, without the GPT and Gemini prefixes.

## What to do

- If you use remote access on a Mac, restart hostd on that Mac once after the update: the host's menu › Restart hostd. One that already runs keeps the low priority until then. Running turns and scripts stop, and chats resume after the restart.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is unsigned: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
