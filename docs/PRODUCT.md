# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: a solo developer who runs many coding agents at once, across several projects and their own SSH hosts.
They watch, approve, steer and hand off chats, often from a laptop that is not always connected.
Secondary: a small team that shares a hub, a vault, the factory and the feed.

## Product Purpose

duckdock is one dock for every agent you let loose. It runs Claude Code, Codex, opencode, Antigravity and Grok
sessions on the human's own hosts. It shows them in one place.

Success has three signs. The human knows at a glance which chat waits for them. They act in one step. They lose no
work when the client closes.

## Positioning

- Own SSH hosts: hostd runs on each host and keeps sessions, secrets and logins there. When the client closes, the
  work continues.
- Many agents: five agents in one dock, with handoff between them.
- Factory with a human in the loop: after the human's go, agents take a ticket to its PR and the merge. The human
  decides what the line cannot.
- Three clients, one contract: TUI, desktop app and web UI follow `src/protocol.ts`.

## Operating Context

Sessions are long and run beside an editor and terminals. Many chats run in parallel. Approvals arrive at any time.
A workspace is a git worktree on a duck-named branch, a plain folder, or a task folder with several repositories. PRs,
CI checks, changes, run scripts and usage limits sit next to the chat.

The desktop app is a Tauri wrapper over the web UI. The TUI is a peer client.

## Capabilities and Constraints

- Clients: TUI (`src/tui`), web and desktop app (`src/app`). The shared client rules are in `src/client`.
- Status words and colours have one owner (`src/client/look.ts`). Both frontends only render.
- Copy is English and Russian (`src/i18n/en.ts`, `ru.ts`). The app and the TUI share the keys.
- Copy follows Simplified Technical English. The human is "you", in the third person "the human".
- Keyboard first: TUI letters act in the focused list. `^k` opens the palette. The app has the same commands.

## Brand Commitments

- Name: `duckdock by askrubberduck`, lowercase, one word each. The endorsement goes on the about or settings screen.
- Voice: sharp, dry, technically credible. No emoji, no exclamation marks.
- Banned words: AI, smart, magical, powerful, supercharge, unleash, delightful, "excited to announce". "Agent" stays.
- Duck mark (`assets/logo.svg`): never redraw, recolour or crop it.
- The design system is [DESIGN.md](DESIGN.md). It describes what the code does. The code is its source of truth.

## Evidence on Hand

The evidence is the README (en, ru), the shipped app and TUI, and the logo in `assets/`. No testimonials, customer
names, benchmarks or pricing exist. Do not invent them.

## Product Principles

1. The work stays where it runs. The client is a window, not the owner.
2. The human decides. Agents act within the rules that the human set.
3. Show what waits for the human first. Everything else stays quiet.
4. One rule has one owner. The app and the TUI say the same thing with the same words.
5. Use plain words, not clever ones.

## Accessibility & Inclusion

The product has no accessibility standard of its own. The baseline is readable contrast and full keyboard use.
