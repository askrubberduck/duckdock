# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: a solo developer who runs many coding agents at once, across several projects and their own SSH hosts.
They watch, approve, steer and hand off chats, often from a laptop that comes and goes.
Secondary: a small team that shares a hub, a vault, the factory and the feed.

## Product Purpose

duckdock is one dock for every agent you let loose. It runs Claude Code, Codex, opencode, Antigravity and Grok
sessions on the human's own hosts and shows them in one place. Success: the human knows at a glance which chat
waits for them, acts in one step, and loses no work when the client closes.

## Positioning

- Own SSH hosts: hostd lives on each host and keeps sessions, secrets and logins there. Close the client; work goes on.
- Many agents: five agents in one dock, with handoff between them.
- Factory with a human in the loop: agents take a ticket from the human's go to its PR and the merge, and the human
  decides what the line cannot.
- Three clients, one contract: TUI, desktop app and web UI follow `src/protocol.ts`.

## Operating Context

Long sessions beside an editor and terminals. Many chats in parallel; approvals arrive at any time.
Workspaces are git worktrees on duck-named branches. PRs, CI checks, changes, run scripts and usage
limits sit next to the chat. The desktop app is a Tauri wrapper over the web UI; the TUI is a peer client.

## Capabilities and Constraints

- Clients: TUI (`src/tui`), web and desktop app (`src/app`); shared client rules in `src/client`.
- Status words and colours have one owner (`src/client/look.ts`); both frontends only render.
- Copy is English and Russian (`src/i18n/en.ts`, `ru.ts`); app and TUI share the keys.
- Copy follows Simplified Technical English; the human is "you", in the third person "the human".
- Keyboard first: TUI letters act in the focused list; `^k` opens the palette; the app has the same commands.

## Brand Commitments

- Name: `duckdock by askrubberduck`, lowercase, one word each. The endorsement goes on the about or settings screen.
- Voice: sharp, dry, technically credible. No emoji, no exclamation marks.
- Banned words: AI, smart, magical, powerful, supercharge, unleash, delightful, "excited to announce". "Agent" stays.
- Duck mark (`assets/logo.svg`): never redrawn, recoloured or cropped.
- The design system lives outside this repo, in the OpenDesign design system `duckdock` (its `DESIGN.md`).
  It is the visual authority. Do not create a `DESIGN.md` here; read and update the OpenDesign one.

## Evidence on Hand

README (en, ru), the shipped app and TUI, the logo in `assets/`. No testimonials, customer names, benchmarks or
pricing exist; do not invent them.

## Product Principles

1. The work stays where it runs; the client is a window, not the owner.
2. The human decides; agents act within rules the human set.
3. Show what waits for the human first; everything else stays quiet.
4. One rule, one owner: app and TUI say the same thing with the same words.
5. Plain words over clever ones.

## Accessibility & Inclusion

No product-specific standard. Baseline: readable contrast and full keyboard use.
