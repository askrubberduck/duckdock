the duck tidied its nest

The duck spent this release putting things where a visitor would look for them. Hundreds of files moved into rooms with names on the doors, copies went away, and none of it should show on your screen, which is the best that can be said about tidying. Two things do show: a stack of pull requests now stands in its true order, and the cards in a chat no longer lose both ends on a phone.

## What changed

- **A PR stack stands in order.** The stack used to show your own merged layer above the layers that lie on it, and only a colour told you why a layer waited. Now the layers stand on one line down to the trunk, each in its place, and under each title you read what holds it and which workspace has it. A folded stack is a strip with one segment for each layer, and it says something only when something is stuck. The app and the TUI use the same order and the same words.
- **Chat cards fit a phone.** A card of a factory task was centred on one line, so a phone cut off its beginning and its end, which are the two parts people read. Its title now starts at the left and wraps, and so do long answers and the output of a failed check. Tables in a chat no longer centre their columns, on any screen, because a wide centred column loses its text the same way.
- **The nest is tidy.** The code of each part now lies in a folder of its own, with a map for whoever comes to read it. duckdock is open source, and the duck would like visitors to find the kitchen. The code that served versions before 0.16 is gone too.

## What to do

- Update duckdock on your hub, your hosts and your computers together. A host older than 0.16 no longer gets a part of your automations, and duckdock no longer reminds you there to update.

## What this release does not claim

- The PR stack and the chat cards were checked in a browser at a phone's size, not on a real phone.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
