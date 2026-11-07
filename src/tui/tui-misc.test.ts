import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, screen, until, keys, tuiCmd, launch, fresh, stalled } = tuiHarness();

// What runs in the open chat shows above its composer (the demo's background shell and agent, then a run script started
// from the scripts panel); ↓ in the empty composer opens /tasks, and enter on the script there shows its log.
test.skipIf(!Bun.which("tmux"))(
  "the running strip above the composer opens the tasks popup with ↓",
  async () => {
    launch(tuiCmd("DUCKDOCK_MOCK_SPEED=10"));
    await until("the strip", (s) =>
      /│ ◐ Run the slow suite · .*↓ to view\s+│\n.*│ ⧗ bun run dev --watch · \d+m \d+s\s+│\n.*│ › /.test(s),
    );
    await until("the background agent's latest step", (s) =>
      s.includes("◐ Run the slow suite · 4 tool uses · Bash bun test e2e"),
    );
    await keys("C-s");
    await until(
      "the scripts' list, loaded as it shows",
      (s) => s.includes("space run/stop") && /│ › setup\s/.test(s) && s.includes("Dev server"),
    );
    await keys("Down", "Space", "Tab", "Enter"); // run dev; the workspaces, enter: the composer
    await until("the running script in the strip", (s) => /│ ▶ Dev server\s+│\n.*│ › /.test(s));
    await keys("Down");
    const s = await until(
      "the tasks popup",
      (s) => s.includes("Background tasks") && /▶ script\s+Dev server\s+running/.test(s),
    );
    expect(s).toMatch(/⧗ agent\s+Run the slow suite/);
    await keys("Down", "Down", "Down", "Enter");
    await until(
      "the script's log",
      (s) => s.includes("scripts · a3f9") && s.includes("· Dev server") && s.includes("listening on http://localhost"),
    );
  },
  60_000,
);

// A yes/no question is a choice with the lone option y: esc and n go back to the palette, the chat kept; y removes it.
test.skipIf(!Bun.which("tmux"))(
  "remove chat asks y: esc and n cancel, y removes",
  async () => {
    await fresh();
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "remove chat");
    const ask = async () => {
      await keys("Enter");
      await until(
        "the question",
        (s) => s.includes("Remove chat a3f9 (add request logging)?") && s.includes("y yes  n/esc no"),
      );
      await Bun.sleep(400); // a letter right after it opened is ignored (CONFIRM_DELAY)
    };
    for (const no of ["Escape", "n"]) {
      await ask();
      await keys(no);
      await until(
        `back to the palette by ${no}, the chat kept`,
        (s) => !s.includes("Remove chat") && s.includes("› remove this chat") && s.includes("add request logging │"),
      );
    }
    await ask();
    await keys("y");
    await until("the chat removed", (s) => !s.includes("Remove chat") && !s.includes("add request logging │"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "^c ^c quits while the key queue is stuck",
  async () => {
    await stalled("queue");
    await keys("C-c", "C-c");
    await until("the TUI gone", (s) => s.includes("EXIT=0"), 3000);
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "^c ^c quits while the JS loop is blocked: the watchdog kills it and gives the terminal back cooked",
  async () => {
    await stalled("loop");
    // From when the block began (the TUI may take F12 late under load), not from when F12 was sent.
    for (
      const end = Date.now() + 12_000;
      tmux("display-message", "-p", "-t", "tui", "#{pane_title}").stdout.toString().trim() !== "stalled";
      await Bun.sleep(20)
    ) {
      if (Date.now() > end) throw new Error("the TUI never took F12");
    }
    await Bun.sleep(2500); // the heartbeat missed for 2 s
    await keys("C-c", "C-c");
    // well before the 10 s stall ends; then stty -a, printed after EXIT
    const s = await until(
      "the TUI killed and stty's modes",
      (s) => s.includes("EXIT=137") && /(^|\s)-?icanon/.test(s),
      6000,
    );
    expect(s).toMatch(/(^|\s)icanon/);
    expect(s).not.toContain("Request logging"); // off the alternate screen
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "the watchdog leaves the terminal to a child: a stall while suspended is not killed",
  async () => {
    await stalled("away");
    await Bun.sleep(2500);
    await keys("C-c", "C-c"); // the TUI reads them once it resumes: a normal quit, not the watchdog's kill
    const s = await until("the TUI quit", (s) => s.includes("EXIT="), 10_000);
    expect(s).toContain("EXIT=0");
  },
  30_000,
);

// N1: the oldest approval waiting anywhere, answered on the notice line; its chat never opens.
test.skipIf(!Bun.which("tmux"))(
  "! answers the approval on the notice line without opening its chat, then gives the focus back",
  async () => {
    await fresh();
    await keys("Tab", "!"); // from the workspaces list
    const s = await until(
      "the approval on the notice line",
      (s) =>
        s.includes(" ! clean build dir · Claude wants to run: rm -rf build") &&
        s.includes(
          "y allow  a always: Bash commands starting with rm -rf  n deny  N never (this session)  enter open chat  esc back",
        ),
    );
    expect(s).toMatch(/ 1 \S? ?add request logging │/); // the chat on screen stays
    await Bun.sleep(400); // CONFIRM_DELAY
    await keys("y");
    await until(
      "answered, the list focused again",
      (s) =>
        !s.includes("clean build dir · Claude") &&
        !s.includes("answers it") &&
        s.includes("» workspaces") &&
        / 1 \S? ?add request logging │/.test(s),
    );
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "clean build dir");
    await keys("Enter");
    await until("allowed in its chat", (s) => s.includes("⎿  allowed") && !s.includes("1 yes"));
  },
  30_000,
);

// A held y (a terminal without repeat flags sends plain keys) keeps restarting the wait, so it never answers.
test.skipIf(!Bun.which("tmux"))(
  "! ignores a held y on the notice line; a lone y after the pause answers",
  async () => {
    await fresh();
    await keys("Tab", "!");
    await until("the approval on the notice line", (s) =>
      s.includes(" ! clean build dir · Claude wants to run: rm -rf build"),
    );
    for (const end = Date.now() + 1000; Date.now() < end;) await keys("y"); // ~1 s of y, back to back
    expect(screen()).toContain(" ! clean build dir · Claude wants to run: rm -rf build");
    await Bun.sleep(400);
    await keys("y");
    await until("answered", (s) => !s.includes("clean build dir · Claude") && !s.includes("answers it"));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "M-! from the composer: esc leaves it waiting; enter opens the chat at its prompt",
  async () => {
    await fresh();
    await keys("M-!");
    await until("the approval on the notice line", (s) => s.includes(" ! clean build dir · "));
    await keys("Escape");
    await until(
      "still waiting",
      (s) => s.includes("rm -rf build — M-! answers it") && s.includes("› message (enter to send)"),
    );
    await keys("M-!", "Enter");
    await until("the chat's prompt", (s) => / 1 ! clean build dir │/.test(s) && s.includes("1 yes"));
  },
  30_000,
);

// N2: two zones, tab between them; the main view keeps its tab.
test.skipIf(!Bun.which("tmux"))(
  "tab cycles the workspaces list and the main view's tab; ^d ^s open changes and scripts",
  async () => {
    await fresh();
    await keys("Tab");
    await until("the workspaces focused", (s) => s.includes("» workspaces"));
    await keys("Tab");
    await until("the composer", (s) => !s.includes("» workspaces") && s.includes("› message (enter to send)"));
    await keys("C-d");
    await until("the changes' list", (s) => s.includes("enter fold/unfold"));
    await keys("Tab");
    await until(
      "the workspaces, the changes still shown",
      (s) => s.includes("» workspaces") && s.includes("enter open") && /▾ M app\.ts/.test(s),
    );
    await keys("Tab");
    await until("the changes' list again", (s) => !s.includes("» workspaces") && s.includes("enter fold/unfold"));
    await keys("C-s");
    await until(
      "the scripts' list and log",
      (s) => s.includes("space run/stop") && /│ › setup\s+ok │/.test(s) && s.includes("no output"),
    );
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "the scripts tab shows ✕ when a script failed (the setup), without opening it",
  async () => {
    await fresh();
    expect(screen()).toMatch(/│ scripts ─/); // nothing failed nor running here
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "clean build dir");
    await keys("Enter");
    await until("its workspace's tabs", (s) => / 1 ! clean build dir │ \+ │ changes( \d+)? │ scripts ✕ /.test(s));
    await keys("C-s");
    await until("the failed setup in the list", (s) => /│ › setup\s+failed/.test(s));
  },
  30_000,
);
