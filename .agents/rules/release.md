---
paths:
  - "release/**"
  - "scripts/release.sh"
  - "scripts/brew-release.sh"
  - ".github/workflows/brew.yml"
  - ".github/workflows/page.yml"
  - "scripts/page*"
---
# Release

## Run it

1. Read the changes since the last tag. Compare them with the diagrams of `docs/architecture.md`. If a diagram is out of
   date, fix it on `main` first, with a `docs` PR.
2. Run one `bun run test:all` on `main`.
3. Install every platform's packages: `bun install --os='*' --cpu='*'`.
4. Run `scripts/release.sh X.Y.Z <notes>`. Put `--dry-run` first, before the version, to print the commands only.

`release.sh` refuses in these conditions:
- outside the main checkout (the first entry of `git worktree list`);
- on a dirty tree (a dirty tree stamps `-dirty` into the build id);
- when `HEAD` is not the latest `origin/main`;
- without a certificate that signs the app (`desktop/README.md`, "Signature");
- with only release commits since the last tag (only when it runs with no arguments);
- without the notes file;
- with a linked media file that it cannot find, or that breaks the rules of "Media".

With no arguments, the script is the `[factory.release]` recipe (`.duckdock/settings.toml`). hostd runs it in its own
detached worktree at `origin/main`. It bumps the newest tag and installs the packages itself.

The notes are `release/notes.md`, with the media beside it. Land them on `main` first, with a `docs(release): …` PR.
The release commit (`chore(release): X.Y.Z`) removes `release/`.

## Version

The commit subjects since the last tag set the version:
- Before 1.0, a `!` bumps the minor (`0.4.3` to `0.5.0`).
- Any other subject bumps the patch, a `feat` too.
- A major is the human's decision. The human gives it by hand.

## Title

The first line of the notes file is the title phrase alone. The release title is `vX.Y.Z — <phrase>`.

The title phrase is lowercase, with at most 8 words and one idea. It tells the main change as the human sees it,
as in the skills repo: `v3.24.0 — the duck gets its own folder`. Do not put a type, a zone or a code name in it.

## Public notes

The notes are public. `scripts/brew-release.sh` copies them to the tap's release. The changelog of duckdock.dev reads
them from there. Their reader does not know the repo. So the notes contain:
- no refs (`#n`, `DD-n`) and no "your decision";
- nothing about how duckdock itself is made: gate, review, test counts, CI, release recipe, version rules,
  AGENTS.md, repo scripts, the repo's own factory line.

## Story (the human, 2026-11-24)

The notes tell the release as a story for a person who never saw the code.
- One topic is one thing that the human can do now, or no longer suffers from.
- A feature and the fixes that it got before the release are one topic, never a bullet each.
- Write a lead and 3 to 6 topics. Put small fixes that nobody felt into one closing `Also: …` line, or remove them.
- Do not split by kind: no feature, fix, improvement or experimental groups, no `(Labs)` tag. A Labs feature tells
  in its text how to turn it on ("turn on the Factory lab in Settings").
- Do not show the insides. No process or module names (hostd, serve, a tick, a pass). No setting keys that the human
  does not type. No query counts. Tell what the human sees, where, and why it is important to them.
- A behaviour change is a sentence in its topic. It says what the human gets now, and what to do for the old way. Do
  not write a "Behaviour change." label.
- Use the duck's voice: dry, a little tired, technically exact. The duck tells what
  bothered it and what it did about it.
- The lead gives the punchline first and ends with something true.
- Use one aside a topic at most. The joke is on tools, never on people.
- Nothing celebrates: the duck is mildly relieved. "The duck" is duckdock, "you" is the human.

The notes keep plain words but not the 20-word and one-idea limits. Their sentences can join with "and", "but", "so".

Before: `**Faster host status.** A tool's version is asked once per binary and kept until the binary
changes. A CLI that takes over 3 seconds to answer --version no longer holds the page.`

After: `**Host status stops waiting.** Some CLIs take their time to say which version they are. The
duck now asks once and remembers, and a CLI that thinks for more than 3 seconds shows no version
instead of holding the page.`

## Media

Use an image or a video to show a visible change. Put the file beside the notes file. Link it by the tap release's URL:
`![what it shows](https://github.com/askrubberduck/homebrew-tap/releases/download/duckdock-X.Y.Z/<file>)`.
`release.sh` attaches it, and `brew-release.sh` copies it to the tap. Formats: png, jpg, gif, webp, mp4, webm.
A file name must not start with `duckdock-`.

## Body

The release body covers the changes since the last tag, in this order:
1. A lead paragraph: what changed for the human.
2. `## What changed`: one bold topic a bullet, as above, with an image where it helps.
3. `## What to do`: only when the human must act.
4. `## What this release does not claim`: only the limits that the human meets, such as a feature the TUI does not
   have. Remove it when there are none.
5. `## Assets`: the files and how to install them.

## Publish

1. `release.sh` publishes the release (not a prerelease). This starts `.github/workflows/brew.yml`
   (`scripts/brew-release.sh`) and `.github/workflows/page.yml` (`scripts/page-apps.sh`, the page on
   `app.duckdock.dev` for direct devices).
2. Watch both runs. Make sure that `https://app.duckdock.dev/versions.json` starts with the new version.
3. Make sure that the tap's `Casks/duckdock.rb` has the new version.
4. To run them again: `gh workflow run brew -f tag=vX.Y.Z`, `gh workflow run page`.

After the tap release and the cask's push, the script calls `SITE_DEPLOY_HOOK`. duckdock.dev builds its changelog
and the update check's `/latest.json` again.
`SITE_DEPLOY_HOOK` is a repo secret: anyone who has the address can start a build of the site. For a local run, it is
an environment variable in duckdock's settings.
