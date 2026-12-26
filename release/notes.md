the duck works while you sleep

Somebody has to look at the failed checks at three in the morning. Now you write down once when, where and what, and the duck starts the chat itself, with your laptop closed. It also learned to look at a page or a phone screen beside you, to run untrusted code in a box, and to carry a chat from one agent to another. The Factory lost the parts that hardly anybody used, and nobody has missed them yet. The duck does not sleep, but it does envy you.

## What changed

- **Automations start work without you.** Turn them on in Settings › Automations, where they are in beta. One can start on a schedule, when something happens in duckdock, or when GitHub or GitLab has a new pull request, a failed check or an issue. It opens a chat, runs a command, writes to a chat you have, or files a ticket. The app can be closed, because the host watches the clock itself. A host that slept catches up once, not once for each night. Ask an agent for something regular, and it leaves a draft that does nothing until you accept it. A stranger's pull request never gets its code run by itself. After three failures in a row the automation stops there and waits for you, which is more restraint than most cron jobs show.
- **You and the agent look at one screen.** Turn on the Screen lab in Settings, and a workspace gets a tab with a page from the Chrome on your host. The agent sees the same page, clicks and types there, and reads its console. You can take control at any moment, or pin a comment to a button instead of describing where it is. Android devices work the same way, and so do iOS simulators that already run on a Mac host. The agent acts with the logins of that Chrome, so think before you sign in to a bank.
- **A chat is no longer married to its agent.** Pick a model of another agent, and the chat goes on: the new agent gets a digest of what was said. You can change a chat's permission while it works, and set the default for all hosts at once. With Claude, the context popup shows what fills the context, and `/compact` takes your words about what to keep. Messages from other chats, service lines and lone thoughts take much less room.
- **Commands get a box of their own.** Turn on the lab "Commands in a container", and each Claude Code or Codex chat can choose where its commands run. A sandbox keeps code you do not trust away from the host's files, logins and network. Another host lends its processor and memory, while the keys, git and the network stay where the chat lives. It needs Docker, and a sandbox on Linux also needs gVisor, which the duck installs when you ask.
- **More things move between hosts.** A task moves whole, with its chats and the uncommitted files of every repository. A chat in a project's folder moves too, and a project moves all of them in one go. What cannot move stays, and the dialog says why. A task also shows what each turn changed across its repositories, and its chats can start subchats that write.
- **Hosts update their own tools.** In Settings › Hosts you choose when: while no chat works, or between two times of the day. It is off until you choose. If you still prefer to press buttons, there is now one that updates everything on a host. The host's load also shows disks, disk activity and network, so a full disk is no longer a surprise.
- **The Factory got smaller.** The planner, roles, rules, hooks and the separate decision model are gone: they had many settings and hardly any users. What is left goes on its own more often. The foreman sends a failed review back by itself, unless you set "Failed review" to another level in the project's Factory tab. A pull request that is ready no longer waits behind one that is stuck. A change to protected files opens its pull request first and waits for you at the merge. "Queue all" puts on the line the blockers that nobody queued.

Also: an HTML file can load in full with its styles and scripts, when you ask; host groups stand under the hosts list; the sidebar says Projects where it said Workspaces; remote access, the archive and kits are out of beta; a Codex reviewer gives its verdict again; an Antigravity chat does not start in an untrusted repository that has its own agent folder, because Antigravity runs the commands in there without a question.

## What to do

- Update duckdock on your hub, your hosts and your computers together.
- If you use the Factory, remove these from each project's settings: `[roles]`; `rules`, `hooks`, `decide` and `accept` in `[factory]`; `[factory.steps.plan]`; `skip` in `[factory.steps.review]`; and every step with `ask` or `agent`. Such a step stops the line with an error. If `dock.json` has the same steps, remove them there too.
- If a rule held your merges, set `signoff = "always"` in `[factory.merge]`.
- If a step of yours has `after = "plan"`, write `before = "build"` instead.
- The Views lab is gone. Remove `[views.*]` from your settings. You can delete the `views` folder in duckdock's home.
- Put each kit and vault file that a host needs into a group. One that is in no group can leave the hosts, but the library keeps it.

## What this release does not claim

- Commands on another host, and the move of a folder's chat, were not tried between two real machines.
- Starts from GitHub and GitLab were checked in parts, not from a real pull request to the end.
- The iOS simulator must already run: the duck does not start or stop it.
- Only Claude Code and Codex can run commands in a container, and only Claude tells what fills its context.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `THIRD_PARTY_NOTICES.md`: the licenses of the packages that the files above include.
- `SHA256SUMS`: checksums of the files above.
