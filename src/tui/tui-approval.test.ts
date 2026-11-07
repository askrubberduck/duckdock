import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, screen, until, keys, fresh, toApproval, count, burst, unanswered } = tuiHarness();

// The keys after the 0.2.26 UX report (§3.4 steps 1-7), each in a fresh TUI. The demo's server-1 chat "clean build
// dir" asks to run rm -rf build; the TUI opens on another chat.

test.skipIf(!Bun.which("tmux"))(
  "1: ^k enter (as the ask line says) opens the chat waiting for approval, not shell mode; its keys show once",
  async () => {
    const s = await toApproval();
    expect(s).not.toContain("! shell");
    expect(s).toContain("│ ! Run this command?"); // the transcript's block (views.tsx Approval), without keys
    expect(count(s, "always")).toBe(1); // the prompt alone: no ask line, no footer keys
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "2: a on the approval confirms always with its scope named, as the app; y grants it",
  async () => {
    await toApproval();
    await keys("a");
    await until(
      "the confirm",
      (s) => s.includes("Always allow Bash commands starting with rm -rf?") && s.includes("covers run without asking."),
    );
    expect(screen()).not.toContain("⎿  always allowed");
    await Bun.sleep(400); // CONFIRM_DELAY
    await keys("y");
    await until("always allowed", (s) => s.includes("⎿  always allowed"));
    await until("the turn on", (s) => s.includes("Build dir removed and rebuilt."));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "3: duckdock's own commands in the / menu run from the composer",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "/mo");
    await until("/model in the menu", (s) => /\/model\s+model/.test(s));
    await keys("BSpace", "BSpace");
    tmux("send-keys", "-t", "tui", "-l", "usage");
    await keys("Enter");
    await until("the usage popup", (s) => s.includes("usage · claude · local"));
    await keys("Escape");
    expect(await until("the composer empty again", (s) => s.includes("› message (enter to send)"))).not.toContain(
      "❯ /usage",
    ); // not sent
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "/fork, /fork-ws, /reset are in the / menu; on a working chat they refuse with the busy hint",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "/fork");
    await until(
      "the fork commands",
      (s) => /\/fork\s+fork the chat at a turn into a new tab/.test(s) && s.includes("/fork-ws"),
    );
    await keys("Enter");
    expect(await until("the busy hint", (s) => s.includes("✕ finish or interrupt the turn first"))).not.toContain(
      "Fork to new tab",
    ); // no picker
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "4: ? on an empty draft opens the keys: a 2-line header, no key that does nothing on the row",
  async () => {
    await fresh();
    await keys("?");
    let s = await until("the keys of the chat", (s) => s.includes("keys · chat view"));
    expect(s).not.toContain("› ?");
    await keys("Escape", "Tab", "?"); // the workspaces panel, on a workspace not archived, its host connected
    s = await until("the keys of the workspaces", (s) => s.includes("keys · workspaces"));
    expect(s).toMatch(/│[› ] n {7}new workspace/);
    expect(s).not.toMatch(/│[› ] r {7}restore/);
    expect(s).toMatch(/│[› ] R {7}restart hostd/); // any connected host: a forced reinstall (#88)
    const ls = s.split("\n"),
      title = ls.findIndex((l) => l.includes("keys · workspaces"));
    const first = ls.findIndex((l, i) => i > title + 1 && /│[› ] \S+ {2,}\S/.test(l)); // the first key; above it the filter, the versions and the header
    expect(s).toMatch(/duckdock \S+\+\S+/); // full build ids
    expect(s).toMatch(/hostd \S+\+\S+\s+local/);
    expect(first - title - 2).toBeLessThanOrEqual(4);
    await keys("Escape", "Enter"); // the composer (enter opens the row); a draft: ? types
    tmux("send-keys", "-t", "tui", "-l", "why?");
    await until("the ? typed", (s) => s.includes("› why?"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "5: a Russian layout's punctuation keys act as their US keys",
  async () => {
    await fresh();
    await keys("Tab"); // the workspaces panel
    tmux("send-keys", "-t", "tui", "-l", ","); // ? on that key
    await until("the keys", (s) => s.includes("keys · workspaces"));
    await keys("Escape");
    tmux("send-keys", "-t", "tui", "-l", "."); // /
    await until("the workspaces filter", (s) => s.includes("filter · workspaces / "));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "6: ^c clears a draft on screen from the workspaces panel before it arms quit",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "hello");
    await until("the draft", (s) => s.includes("› hello"));
    await keys("Tab", "C-c");
    const s = await until("the draft cleared", (s) => s.includes("› type a message"));
    expect(s).not.toContain("press ^c again to quit");
    await keys("C-c");
    await until("quit armed", (s) => s.includes("press ^c again to quit"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: the approval is a prompt in the composer's place: ↑↓ enter answer, then the composer is back",
  async () => {
    await toApproval();
    const s = screen();
    expect(s).toMatch(/1 yes\s+2 always: Bash commands starting with rm -rf\s+3 no\s+4 never \(this session\)/);
    expect(s).not.toContain("type a message");
    await keys("Down", "Down", "Enter"); // 3: no
    await until("denied", (s) => s.includes("⎿  denied") && s.includes("OK, leaving the build dir alone."));
    await until("the composer back", (s) => s.includes("› message (enter to send)") && !s.includes("1 yes"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: N answers never, where always names its scope",
  async () => {
    await toApproval();
    tmux("send-keys", "-t", "tui", "-l", "N");
    await until(
      "never",
      (s) => s.includes("⎿  never allowed this session") && s.includes("OK, leaving the build dir alone."),
    );
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: ↓ ↓ enter in one burst answers the highlighted no",
  async () => {
    await toApproval();
    burst("Down", "Down", "Enter");
    const s = await until("denied", (s) => s.includes("⎿  denied"));
    expect(s).not.toContain("⎿  allowed");
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: another chat opened from the finder in the same burst as y gets no answer, nor does the prompt's chat",
  async () => {
    await toApproval();
    await keys("C-k");
    await until("the palette", (s) => s.includes("chats · workspaces · actions"));
    tmux("send-keys", "-t", "tui", "-l", "add req");
    await Bun.sleep(300);
    burst("Enter", "y");
    await until("the other chat open", (s) => / 1 \S? ?add request logging │/.test(s));
    await Bun.sleep(1000);
    expect(screen()).toContain("clean build dir: Claude wants to run: rm -rf build — M-! answers it"); // still waiting
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: slow typing from the moment the prompt shows answers nothing (its a included)",
  async () => {
    await fresh();
    await keys("C-k", "Enter");
    await until("the approval prompt", (s) => s.includes("1 yes"));
    for (const c of "data") (tmux("send-keys", "-t", "tui", "-l", c), await Bun.sleep(250));
    await unanswered();
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "3: /checks lists the open chat's workspace PR checks",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "/checks");
    await keys("Enter");
    await until("the checks list", (s) => s.includes("Checks · #42"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: a bare enter on the prompt answers nothing",
  async () => {
    await toApproval();
    await keys("Enter");
    await unanswered();
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: a paste, then enter, answers nothing and leaves no draft",
  async () => {
    await toApproval();
    tmux("send-keys", "-t", "tui", "-l", "\x1b[200~hello world\x1b[201~");
    await Bun.sleep(100);
    burst("Enter");
    await unanswered();
    await keys("Tab"); // the composer under the workspaces panel: the paste is not in it
    expect(await until("the composer", (s) => s.includes("› type a message"))).not.toContain("hello world");
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: a held key (kitty's repeat flag) answers nothing, enter or y",
  async () => {
    await toApproval();
    tmux("send-keys", "-t", "tui", "-l", "\x1b[13;1:2u");
    await Bun.sleep(600);
    tmux("send-keys", "-t", "tui", "-l", "\x1b[121;1:2u");
    await unanswered();
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "7: ↓ then enter answers the highlighted one",
  async () => {
    await toApproval();
    await keys("Down", "Enter");
    await until("always' confirm", (s) => s.includes("Always allow Bash commands starting with rm -rf?"));
    await Bun.sleep(400);
    await keys("y");
    await until("always allowed", (s) => s.includes("⎿  always allowed"));
  },
  30_000,
);
