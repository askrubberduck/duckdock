one task, several repositories

A change that needs the API and the web app used to be two workspaces, two chats and a human in the middle who carried messages between them. That was you. Now it is one task: one folder, one branch name, one chat that sees both sides. The duck also learned to read GitHub and GitLab issues, and to leave your phone alone while you sit at the computer.

## What changed

- **One task spans several repositories.** Add a plain folder with Git repositories in it as a project, press New workspace and pick the repositories. The task gets a folder with a worktree of each one, all on the same branch name, and its chats work across them. The side panel lists the repositories with their changes, PRs and checks, and a click opens the usual panel of one of them. The sidebar says how many of the PRs are merged. You archive, restore and remove the task as a whole. If somebody cloned one more repository into its folder, the removal stops and names it, because nobody else keeps a copy. The TUI has all of it too: press `n` in such a folder.
- **GitHub and GitLab issues are tickets.** They stand beside Linear and Jira in Settings › Trackers, on github.com, gitlab.com or your own server. Sign in with the `gh` or `glab` login that a host already has, or with a token. A project lists the open issues of its repository that are yours or nobody's, and a chat can start from one. An issue knows only open and closed, so the label "in progress" says that work started. When the Factory opens a PR for an issue, the merge closes the issue.
- **Your phone stays quiet while you work.** The phone used to repeat everything that the computer had already told you. Now pushes wait while you are at a computer with duckdock open. When you leave, each chat that still wants something sends one push. An approval or a question sounds every time, and the rest replace each other in silence. The switches on the device's own Notifications page now decide what it gets.
- **The terminal works on a phone.** Scroll it with a finger. The key row has ⇧Tab, ^C and Paste, and Ctrl works with the arrows. A pencil opens a plain field, where you can dictate, fix a word and send several lines at once. The keyboard no longer squeezes the terminal: the screen moves up to the cursor instead. Emoji keep to their columns, and pale text on a pale background got some contrast.
- **The archive empties itself, if you ask.** Settings › Archive has an age after which archived workspaces go, with their chats, checkpoints and the branches that the duck made, merged or not. This cannot be undone, so it is off until you turn it on.
- **Remote Control is Claude's own again.** A Claude chat now talks to claude.ai through Claude Code itself, and the duck no longer reads that login. Chats of other agents are not mirrored to claude.ai any more, because that was never their address.

Also: two workspaces made at once in one repository no longer trip over each other; a Git hook that fails while a workspace is made leaves no stray branch; the tablet lost its bottom bar and got the space back; Settings fill a narrow screen; duckdock has the MIT license, and its packages list the licenses of what they include.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If you followed a Codex, opencode, Antigravity or Grok chat on claude.ai, open it through Settings › Remote access instead.
- With Remote Control on, claude.ai gets what Claude Code itself sends. The duck masks secrets only in the title now, not in the messages. If that does not suit a chat, turn Remote Control off there.

## What this release does not claim

- A task does not move to another host, shows no changes per turn and cannot start subchats that write.
- The phone terminal was checked in a desktop browser that plays a phone, and the new pushes on no phone at all.
- Reading GitHub issues was checked on a real repository. Writing to one, and GitLab as a whole, was not.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
