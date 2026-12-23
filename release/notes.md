phone reaches the duck directly

Remote access used to need a Tailscale node that the duck carried inside itself, with a sign-in and moods of its own. Now you scan a QR code, and your phone talks to your computer directly. The Factory got a foreman, who reads a stopped ticket before you do and says which button to press. You still press it, unless you tell the foreman otherwise. Your devices need pairing once more, and the duck is sorry about that.

## What changed

- **Your phone connects directly.** Turn on Settings › Remote access, scan the QR code, and the phone reaches your computer over the local network or your own VPN. The page comes from `app.duckdock.dev`, but your chats do not pass through it. If you have a domain with an HTTPS proxy or a tunnel, set it on the same page and connect from any network. The page now holds what you need: a switch, a code and your devices. A device names itself, you can rename it, and a mistyped code no longer burns. Long chats also load faster, because the duck compresses them on the way.
- **The Factory has a foreman.** With the Factory lab on, a model reads each ticket that waits for you: at the gate, after a failed review, on a builder's question or a dispute. It advises one act, says why, and drafts the answer. You can ask it "why" on the same card. It is on by default, only advises, and spends up to 5 dollars a day in a project. In the project's Factory tab you choose who decides each kind of stop. There you can also let it send failed work back by itself. Merge and release never become the foreman's.
- **A ticket tells its whole story.** The plan, the questions, each review round, the disputes and your own words stand on the ticket's page, in order. What waits for you is the last card. Write to the builder or a reviewer from there, without a search for the right chat. The Factory opens on a feed that asks one plain question at a time, and shows below it what got done without you.
- **Reviews know when to stop.** Some tickets went round for fifteen reviews over one inexact word. After six failed rounds a ticket now stops for you, and late rounds fail only on something serious. If the criterion itself is wrong, you change its words on the stopped ticket. A ticket without a kind or criteria no longer bounces: the foreman writes them, and you confirm the criteria. No ticket is built twice in a race any more.
- **The Factory shows its numbers.** See how long a ticket takes from go to merge, where it waits longest, and which review models let defects through. The duck also looks for later commits that repair landed work, and asks you whether that was a defect.
- **Folder sync notices your Mac again.** macOS sometimes restarts the part that reports file changes, and then says nothing about it. Your edits stayed on the Mac until something else changed. The duck now notices the restart, and checks both sides in full every ten minutes, because trust has limits.
- **A stuck host gets up by itself.** When the duck's service on a host hangs for a minute, it ends and starts again, and the log says what it was doing. Running turns stop, as after a restart by hand. A host behind a hub also opens faster, because its connections share one sign-in.

Also: dialogs open over a screen and no longer close it; the limits popup opens on a click; one Grok or Antigravity subscription shows as one account on all hosts; a subchat's workspace no longer stands nameless in the sidebar; Jira no longer refuses the duck for asking too fast; the macOS app keeps one signature between updates, so macOS has less reason to ask for its permissions again.

## What to do

- Pair your devices again: Settings › Remote access › Add a device. Devices paired through Tailscale before this release are removed.
- To connect from outside your network, install Tailscale or another VPN on the phone and on the computer, or set your own domain.
- Remove the old `duckdock-<user>` device in the Tailscale console.
- Update duckdock on your hub, your hosts and your computers together.
- If you set `[factory.product]`, its questions now come to you. To let an agent answer a step, set `ask = "role:<name>"` on it.
- If a decision model settles matters in your Factory, run `duckdock factory decide-eval <project>` again. Until then it decides nothing alone.

## What this release does not claim

- Remote access opens UDP port 7787 on every network of the computer. A stranger who finds it can read the computer's name and the duckdock version, and try a pairing code. Only a code or a paired device gets in.
- With your own domain, anyone who knows it sees the pairing page. A service that ends HTTPS for you, such as Cloudflare or ngrok, can read the traffic.
- The phone page keeps one computer at a time.

## Assets

- `duckdock-macos-arm64.app.zip`: the desktop app for Apple Silicon. It is not notarized by Apple: `brew install --cask askrubberduck/tap/duckdock` removes the quarantine flag; after unzipping by hand, run `xattr -dr com.apple.quarantine duckdock.app`.
- `duckdock-darwin-arm64`: the CLI, TUI and the host service for macOS (Apple Silicon), the same binary the app bundles.
- `duckdock-linux-x64.gz`, `duckdock-linux-arm64.gz`: the host service and the CLI for Linux hosts.
- `SHA256SUMS`: checksums of the four files above.
