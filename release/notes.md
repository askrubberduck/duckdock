the settings finally say what they do

The duck walked through its own settings and got lost. One page was a long list, another showed rules that did not apply in the mode that you were in, and the search for "Git" opened General. So it put up signs. There is also a dmg now, for those who do not keep Homebrew, and one hungry command on a Linux host no longer takes every chat down with it.

## What changed

- **Permissions tell the whole truth.** The page showed your rules and the reviewer, but not the mode of new chats, and in `bypass`, which is the default, most of that page does nothing. Now it starts with the mode of each agent and says what `bypass` turns off: the agent asks nobody, and only the deny rules hold. It also names the agents that do not show duckdock every call, where a deny rule can miss one.
- **You can see where a setting comes from.** A value now names its source in full: the repository, the project file or one host by name. The pages of Git, Subchats, Screen and Permissions show what each host has of its own, so you do not open every host to find the odd one. General, Subchats and Archive have sections. No setting changed its value.
- **The settings search finds the thing.** A match in the title comes first, so "Git" opens Git. A result leads to the right section or the right host, and the arrow keys keep it in view.
- **Install it without Homebrew.** Each release now has a dmg: open it and drag duckdock to Applications. If you installed the app this way, the update offer gives you a download button instead of a `brew` command that cannot work.
- **One command out of memory ends alone.** On a Linux host, the system could answer one greedy command by stopping duckdock and every chat of the host. Now only that command ends. This needs a recent systemd; with an older one it stays as it was.
- **The way back to your chat.** In the chats layout, a file, a terminal or a screen that you opened over a chat left no clear way back. The chat now has a tab of its own beside them, and a chat alone has no tab row at all.
- **The duck speaks up where it is empty.** Empty screens have its voice now. Buttons, permissions and warnings stay plain, because that is no place for jokes. The group of your helpers is called Flock, and `/flock` opens it in the terminal UI. The old commands still work.
- **The Factory listens while a pull request is open.** If you turned on the Factory in Labs, you can write to the builder of an open pull request: nothing merges until it is done, and its new commit goes through the review to the same pull request. A merge test that runs out of time no longer sends good work back; the pull request waits, and a button runs the test again. A task leaves the line right after its merge, and its workspace goes to the archive if nothing is left in it.

Also: many small fixes of the layout on phones, tablets and in the sidebar; a container's network no longer stays behind when two processes remove the container at once; a factory chat on a host with an older duckdock says why it shows no question.

## What to do

- Update duckdock on your hub, your hosts and your computers together.

If you use the Factory and its merge test needs more than 20 minutes, set `minutes` under `[factory.merge]` in the project's file and approve the file again.

## What this release does not claim

- The app is not notarized by Apple. macOS blocks a copy that you download by hand until you run the command under Assets.
- The settings and the layout fixes were checked on demo data, mostly in Chrome.
- A host gets the protection from a command out of memory only after duckdock's service there starts again.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-macos-arm64.dmg`: the same app to install by hand. Drag it to Applications, then run `xattr -dr com.apple.quarantine /Applications/duckdock.app` before the first start.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
