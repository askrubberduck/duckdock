import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, screen, until, keys, launch, tuiCmd, onPr42, fresh } = tuiHarness();
// The pointer, by SGR mouse reports; a row with its colours; C.selBg.
const row = (y: number) => tmux("capture-pane", "-p", "-e", "-t", "tui").stdout.toString().split("\n")[y]!;
const point = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<35;${x + 1};${y + 1}M`);
const click = (x: number, y: number) =>
  tmux("send-keys", "-t", "tui", "-l", `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
const SEL = "48;2;45;45;47"; // C.selBg

test.skipIf(!Bun.which("tmux"))(
  "n opens the new-chat form on the new workspace: esc leaves it chatless; the message field has the slash menu and keeps lines",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("Tab"); // the workspaces panel's keys
    await until("the workspaces panel's keys", (s) => s.includes("n new workspace") && s.includes("I import chat"));

    await keys("n");
    await until(
      "the new-chat form on the new workspace",
      (s) =>
        s.includes("─new chat─") && s.includes("mallard · local") && s.includes("open the workspace without a chat"),
    );
    await keys("Escape"); // no chat: the workspace alone
    await until(
      "the workspace without a chat",
      (s) => !s.includes("─new chat─") && /›\s+· mallard\s+│/.test(s) && s.includes("0 chats"),
    );

    await keys("n");
    await until("the second workspace's form", (s) => s.includes("─new chat─") && s.includes("teal · local"));
    await keys("/", "r");
    await until(
      "the slash menu in the message field",
      (s) => /│─+ 1\/\d+│/.test(s) && /│› \/review \[pr\]\s+Review the current changes/.test(s),
    );
    await keys("Escape", "BSpace", "BSpace"); // esc closes the menu only
    expect(screen()).toContain("─new chat─");
    // ↑ goes up a line in the message (not to the field above); tab to the "or" row and shift-tab come back to it.
    await keys("Space", "Space", "o", "n", "e", "M-Enter", "t", "w", "o", "Up", "X");
    await until("the edit on the message's first line", (s) => /› prompt\s+  oXne\s+│[^\n]*\n[^\n]*│\s+two\s/.test(s));
    await keys("Tab");
    await until('the "or" row focused', (s) => /│› or\s+open the workspace without a chat/.test(s));
    await keys("BTab");
    await until("the message focused again", (s) => /│› prompt\s+  oXne/.test(s));
    await keys("Enter");
    // Sent as typed: the leading spaces stay.
    const s = await until(
      "the chat started with both lines",
      (s) => !s.includes("─new chat─") && /❯   oXne\s+│\n│.*││\s+two\s/.test(s),
    );
    expect(s).toMatch(/ 1 \S? ?oXne │/); // one chat, in the new workspace (teal)
    expect(s).toMatch(/· mallard\s+│/); // the first still has none (rows show no branch)
  },
  40_000,
);

test.skipIf(!Bun.which("tmux"))(
  "w: the PR header with its checks summary and link",
  async () => {
    await onPr42("w");
    await until(
      "the PR header",
      (s) =>
        /PR: #42 Log every request open · checks running/.test(s) && s.includes("https://github.com/me/demo/pull/42"),
    );
  },
  20_000,
);

test.skipIf(!Bun.which("tmux"))(
  "c lists the PR's checks",
  async () => {
    await onPr42("c");
    const s = await until("the checks list", (s) => s.includes("Checks · #42") && /deploy preview\s+skipped/.test(s));
    expect(s).toMatch(/✓ Validate PR title/);
    expect(s).toMatch(/… test/); // running
  },
  20_000,
);

test.skipIf(!Bun.which("tmux"))(
  "a link (a check's) asks how to open it; with the prefs' openLinks on my browser it opens at once",
  async () => {
    // The system opener: a stand-in first in PATH. The mock's prefs file: under TMPDIR.
    const bin = join(home, "bin"),
      opened = join(home, "opened"),
      prefs = join(home, "t", "duckdock-mock", "prefs.json");
    mkdirSync(bin, { recursive: true });
    mkdirSync(dirname(prefs), { recursive: true });
    for (const n of ["open", "xdg-open"])
      writeFileSync(join(bin, n), `#!/bin/sh\nfor u; do :; done\necho "$u" >> "${opened}"\n`, { mode: 0o755 });
    const url = "https://github.com/me/demo/pull/42/checks";
    const env = `PATH=${bin}:$PATH TMPDIR=${join(home, "t")}`;
    await onPr42("c", env);
    await until("the checks list", (s) => s.includes("Checks · #42"));
    await keys("t", "e", "s", "t", "Enter");
    await until("the ask", (s) => s.includes(`open ${url}`) && s.includes("b my browser  c copy link  esc cancel"));
    expect(existsSync(opened)).toBe(false);
    await Bun.sleep(400); // a letter right after a choice opens is a typo, not the pick (CONFIRM_DELAY)
    await keys("b");
    await until("the link opened", () => existsSync(opened));
    expect(readFileSync(opened, "utf8")).toBe(`${url}\n`);

    rmSync(opened);
    writeFileSync(prefs, JSON.stringify({ ...JSON.parse(readFileSync(prefs, "utf8")), openLinks: "system" }));
    await onPr42("c", env);
    await until("the checks list", (s) => s.includes("Checks · #42"));
    await keys("t", "e", "s", "t", "Enter");
    await until("the link opened", () => existsSync(opened));
    expect(readFileSync(opened, "utf8")).toBe(`${url}\n`);
    await Bun.sleep(300);
    expect(screen()).not.toContain(`open ${url}`);
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "b in changes switches the diff's base among the app's, asking hostd for that diff",
  async () => {
    await onPr42("C-d"); // the changes tab
    await until("the branch diff", (s) => s.includes("2 files changed +8 −1 · diff · branch · ↑1"));
    await keys("b");
    await until("the diff against the trunk", (s) => s.includes("2 files changed +8 −1 · diff · branch · vs main"));
    await keys("b"); // this PR's own branch: only what is not pushed, another diff asked
    await until(
      "the diff against the PR's head",
      (s) => s.includes("1 file changed +2 −1 · diff · branch · vs #42") && /M README\.md\s+\+2 −1 │/.test(s),
    );
    await keys("b");
    await until("the workspace's own base again", (s) => s.includes("2 files changed +8 −1 · diff · branch · ↑1"));
  },
  20_000,
);

test.skipIf(!Bun.which("tmux"))(
  "] in changes steps to what is not committed, then each of the branch's commits, newest first",
  async () => {
    await onPr42("C-d");
    await until("the branch diff", (s) => s.includes("· diff · branch · ↑1"));
    await keys("]");
    await until("the uncommitted diff", (s) => s.includes("· diff · uncommitted"));
    await keys("]");
    await until("the newest commit", (s) => s.includes("· diff · commit c200000 wire the p")); // the info cut beside the tabs
    await keys("]");
    await until("the one before", (s) => s.includes("· diff · commit c100000 start"));
    await keys("[");
    await until("the newest commit again", (s) => s.includes("· diff · commit c200000"));
    await keys("[");
    await until("the uncommitted diff again", (s) => s.includes("· diff · uncommitted"));
    await keys("[");
    await until("the whole branch again", (s) => s.includes("· diff · branch · ↑1"));
  },
  20_000,
);

// The changes are a tab beside the chat's: the file list on the left (status, name, dir, +/-), every file's diff on
// the right under its header. An edit mid-turn shows without leaving it.
test.skipIf(!Bun.which("tmux"))(
  "changes: a main-view tab with the file list and the stacked diff; t tree, enter folds; a mid-turn edit refreshes it",
  async () => {
    await fresh();
    const left = (s: string) =>
      s
        .split("\n")
        .map((l) => l.slice(0, 44))
        .join("\n");
    expect(left(screen())).not.toMatch(/changes|scripts/); // the left column: the workspaces only
    tmux("send-keys", "-t", "tui", "-l", "write notes.md");
    await keys("Enter", "C-d"); // sent: ^d (nothing to delete) is the changes tab
    let s = await until(
      "the changes tab",
      (s) =>
        /│ \+ │ changes \d+ │ scripts/.test(s) &&
        /│ M app\.ts src\s+\+5 −1 │ ▾ M app\.ts src\s+\+5 −1 │/.test(s) &&
        /│ A log\.ts src\s+\+3 −0 │/.test(s),
    );
    expect(s).toMatch(/▾ A log\.ts src\s+\+3 −0 │\n.*1 \+ export function log/);
    expect(s).toContain("enter fold/unfold  t tree/flat");
    await keys("j"); // log.ts, before the turn writes
    s = await until(
      "the file the turn wrote, while it still runs",
      (s) => /│ A notes\.md\s+\+1 −0 │/.test(s) && s.includes("3 files changed +9 −1"),
      6000,
    );
    expect(s).not.toContain("echo: write notes.md"); // the turn has not ended (nor is its chat on screen)
    expect(s.indexOf("A notes.md")).toBeLessThan(s.indexOf("M app.ts")); // listed before the file picked
    await keys("Enter"); // still log.ts, by its path
    await until(
      "log.ts folded",
      (s) => /│ ▸ A log\.ts/.test(s) && /│ ▾ M app\.ts/.test(s) && /│ ▾ A notes\.md/.test(s),
    );
    await keys("t");
    await until(
      "the tree",
      (s) => /│ src\/\s+│/.test(s) && /│   M app\.ts\s+\+5 −1 │/.test(s) && /│ A notes\.md\s+\+1 −0 │/.test(s),
    );
    await keys("k", "Enter"); // app.ts: above log.ts in the tree
    await until("app.ts folded", (s) => /│ ▸ M app\.ts src\s+\+5 −1 │/.test(s) && /│ ▸ A log\.ts/.test(s));
    await keys("j", "j", "Space"); // notes.md, after the src folder
    await until("all folded", (s) => /│ ▸ M app\.ts/.test(s) && /│ ▸ A log\.ts/.test(s) && /│ ▸ A notes\.md/.test(s));
    await keys("Left"); // the chat's tab again (esc would interrupt the turn)
    await until("the chat again", (s) => s.includes("› message (enter to send)") && !/│ ▸ M app\.ts/.test(s));
  },
  40_000,
);

// The input grows with its wrapped rows, not only its newlines, and shrinks back.
test.skipIf(!Bun.which("tmux"))(
  "the composer and the form's message grow with a wrapping line and shrink when it goes",
  async () => {
    launch(undefined, 100);
    await until("the chat", (s) => s.includes("› message (enter to send)"));
    const long = "w".repeat(150); // wider than the input: three rows
    tmux("send-keys", "-t", "tui", "-l", "a");
    await keys("M-Enter");
    tmux("send-keys", "-t", "tui", "-l", long);
    // every row shows: the first line was not scrolled away
    await until("the composer grown to four rows", (s) =>
      /│ › a\s+│\n.*│   w{20,}\s*│\n.*│   w{20,}\s*│\n.*│   w+\s*│\n.*└/.test(s),
    );
    await keys("C-c"); // clear: back to one row
    await until("the composer shrunk to one row", (s) => /├─+┤\n(.*│ [◐⧗▶] .*\n)*.*│ › \S/.test(s)); // under the running strip

    await keys("Tab", "n");
    await until("the new-chat form", (s) => s.includes("─new chat─"));
    for (let i = 0; i < 12 && !/│› prompt/.test(screen()); i++) await keys("Tab");
    tmux("send-keys", "-t", "tui", "-l", "a");
    await keys("M-Enter");
    tmux("send-keys", "-t", "tui", "-l", long);
    await until("the form's message grown to its wrapped rows", (s) =>
      /› prompt\s+a\s+│.*\n.*│\s+w{20,}\s*│.*\n.*│\s+w{20,}\s*│.*\n.*│  or /.test(s),
    );
  },
  40_000,
);

// Hover: the pointer (SGR motion, as a terminal with motion tracking sends it) over a button gives it the selection
// tone, over a link brightens it; leaving takes both back.
test.skipIf(!Bun.which("tmux"))(
  "the pointer over a button or a link highlights it until it leaves",
  async () => {
    launch(tuiCmd("DUCKDOCK_MOCK_SPEED=10"));
    const s = await until(
      "the whole demo chat",
      (s) => s.includes("docs/api/http") && s.includes("e2e suite: 48 passed"),
    );
    const lines = s.split("\n"),
      LIT = "38;2;247;181;149"; // C.link halfway to white

    point(lines[0]!.indexOf("│ + ") + 2, 0); // the tabs' +
    await until("the + highlighted", () => row(0).includes(SEL));
    point(70, 3);
    await until("the + plain again", () => !row(0).includes(SEL));

    const y = lines.findIndex((l) => l.includes("docs/api/http"));
    expect(row(y)).not.toContain(LIT);
    point(lines[y]!.indexOf("https") + 3, y);
    await until("the link brightened", () => row(y).includes(LIT));
    point(70, 3);
    await until("the link plain again", () => !row(y).includes(LIT));
  },
  30_000,
);

// Menus and lists by mouse: hovered rows take the selection tone; a click is selecting the row and its key (a slash
// command: tab, inserting it; a workspace row: enter, opening its chat).
test.skipIf(!Bun.which("tmux"))(
  "a slash command and a workspace row highlight under the pointer and act on a click",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
    const at = (s: string, what: string) => {
      const y = s.split("\n").findIndex((l) => l.includes(what));
      return [s.split("\n")[y]!.indexOf(what) + 2, y] as const;
    };

    tmux("send-keys", "-t", "tui", "-l", "/i"); // /import first: the agent's commands come after duckdock's own
    const [sx, sy] = at(await until("the slash menu", (s) => /\/init\s+Write/.test(s)), "/init");
    expect(row(sy)).not.toContain(SEL); // the first command is the picked one
    point(sx, sy);
    await until("/init highlighted", () => row(sy).includes(SEL));
    click(sx, sy);
    await until("/init in the composer", (s) => /› \/init\s/.test(s) && !/\/init\s+Write/.test(s));

    const [wx, wy] = at(screen(), "Fix the login redirect loop");
    expect(row(wy)).not.toContain(SEL);
    point(wx, wy);
    await until("the workspace row highlighted", () => row(wy).includes(SEL));
    click(wx, wy);
    await until(
      "its chat open",
      (s) => /»\s+1\s+\S?\s*Fix the login redirect loop │/.test(s) && /│›\s+Fix the login redirect loop/.test(s),
    );
  },
  30_000,
);

// A popup owns the mouse: a click on a row behind it neither selects that row nor presses the popup's enter
// (the new-chat form, its host choice focused, would send itself).
test.skipIf(!Bun.which("tmux"))(
  "a click behind the new-chat form leaves the form and the selection alone",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
    tmux("send-keys", "-t", "tui", "-l", "/new");
    await keys("Enter");
    const f = await until("the new-chat form", (s) => s.includes("─new chat─") && /│\s+host\s/.test(s));
    click(
      65,
      f.split("\n").findIndex((l) => /│\s+host\s/.test(l)),
    );
    const h = await until("its host choice focused", (s) => /›\s+host\s/.test(s));
    const y = h.split("\n").findIndex((l) => l.includes("Fix the login redirect loop"));
    click(h.split("\n")[y]!.indexOf("Fix") + 2, y);
    await Bun.sleep(1000);
    const s = screen();
    expect(s).toContain("─new chat─"); // not sent
    expect(s).not.toMatch(/│›\s+Fix the login redirect loop/); // not selected
    await keys("Escape", "C-k");
    tmux("send-keys", "-t", "tui", "-l", "activity");
    await keys("Enter");
    expect(
      await until("the activity log", (s) => /─palette › activity─/.test(s) && s.includes("local ")),
    ).not.toContain("session.create");
  },
  30_000,
);
