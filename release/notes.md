the duck finds your local models

If you run a model on your own machine, opencode knew about it and the duck did not. It asked opencode for the list once, a little too early, got the cloud models and went away satisfied. Now it waits until the list is whole. The Factory, which is still an experiment in Labs, was taken apart and came back as one page that asks you much less.

## What changed

- **Local models show up.** Models of Ollama, LM Studio or vLLM that you set up in opencode are now in the model menu. A chat's first message also waits until opencode knows its model, so it no longer fails with "Model unavailable" and no longer goes to a cloud model when your opencode settings name a local one. There is a [guide to local models](https://github.com/askrubberduck/duckdock/blob/main/docs/local-models.md), with the limits that cost the most time.
- **The chat stops jumping.** The live output of a running command came and went under its closed row, and everything below moved with it. The duck found that hard to read too. A closed row now keeps its height and shows the title and the timer; open it to watch the output. Your own `!` command still shows its output at once.
- **The Factory gets on with it.** If you turned on the Factory in Labs, a ticket now goes to work without asking for your go: the answer was nearly always yes. Work that fails goes back to its builder, then once to another one, and then opens a pull request that says what is not met. You still decide on a merge over a failed review, on protected files, on a change of a CI file and on what you stopped yourself.
- **The Factory is one page.** The floor, the board, the line map, the numbers and the foreman's page are one page now, and it answers one question: does it need you? One field takes a ticket, a task in your own words or a question to the foreman. Below it are the things that wait for you, then the work, the queue, what was put off and what got done. The phone and `/factory` in the terminal UI show the same.
- **Small things on small screens.** Long names and paths end with "…" instead of a cut letter, the background tasks window fits a phone, the turn line wraps without a stray dot, and two buttons of the foreman no longer fight for one tap.

## What to do

- Update duckdock on your hub, your hosts and your computers together.

If you use the Factory, do this before you update:

- Look at the limit for a week, `weekUsd`. It holds the cost of work that starts without your press. It is $20 if you never set it, and `false` means no limit at all.
- If the Factory takes tickets from a status of your tracker, they now start by themselves. It takes only those with an assignee, so assign the ones that it must take.
- Remove `levels` and `facts` under `factory.foreman` from duckdock's settings. They do nothing now.
- `duckdock factory resolve` takes `requeue`, `accept` or `drop`. The commands `factory dispute`, `factory causes` and `factory cause` are gone.

## What this release does not claim

- Local models were tried with a stand-in for an Ollama server, not with a strong graphics card. A server that answers slowly can still be missing from the menu, and a chat on the default model can then go to the cloud one. Pick the model by hand if that matters to you.
- The Factory's new page was tried on demo data, not yet on real tickets.
- The layout fixes were checked in Chrome, not in Safari or the Mac app.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
