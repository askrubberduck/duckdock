import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The real TUI (mock client) in a terminal of its own: a tmux server on a private socket, never the user's.
const home = mkdtempSync(join(tmpdir(), "dd-tw-"));
const sock = `dd-tw-test-${process.pid}`;
const tmux = (...a: string[]) => Bun.spawnSync(["tmux", "-L", sock, ...a], { stdout: "pipe", stderr: "pipe" });
const screen = () => tmux("capture-pane", "-p", "-t", "tui").stdout.toString();
afterAll(() => (tmux("kill-server"), rmSync(home, { recursive: true, force: true })));
async function until(what: string, ok: (s: string) => boolean, tries = 100) {
  for (let i = 0; i < tries; i++) {
    const s = screen();
    if (ok(s)) return s;
    await Bun.sleep(100);
  }
  throw new Error(`TUI never showed ${what}:\n${screen()}`);
}
const keys = async (...k: string[]) => {
  for (const x of k) tmux("send-keys", "-t", "tui", x), await Bun.sleep(300); // apart: an Esc and the next key are not one alt-key
};

test.skipIf(!Bun.which("tmux"))("n opens the new-chat form on the new workspace: esc leaves it chatless; the message field has the slash menu and keeps lines", async () => {
  const cmd = `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", cmd);
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("Tab"); // the workspaces panel's keys
  await until("the workspaces panel's keys", (s) => s.includes("n new workspace") && s.includes("I import chat"));

  await keys("n");
  await until("the new-chat form on the new workspace", (s) => s.includes("─new chat─") && s.includes("mallard · local") && s.includes("open the workspace without a chat"));
  await keys("Escape"); // no chat: the workspace alone
  await until("the workspace without a chat", (s) => !s.includes("─new chat─") && /›\s+· mallard\s+│/.test(s) && s.includes("0 chats"));

  await keys("n");
  await until("the second workspace's form", (s) => s.includes("─new chat─") && s.includes("teal · local"));
  await keys("/", "r");
  await until("the slash menu in the message field", (s) => /│\/review \[pr\]\s+Review the current changes/.test(s));
  await keys("Escape", "BSpace", "BSpace"); // esc closes the menu only
  expect(screen()).toContain("─new chat─");
  // ↑ goes up a line in the message (not to the field above); tab to the "or" row and shift-tab come back to it.
  await keys("Space", "Space", "o", "n", "e", "M-Enter", "t", "w", "o", "Up", "X");
  await until("the edit on the message's first line", (s) => /› prompt\s+  oXne\s+│[^\n]*\n[^\n]*│\s+two\s/.test(s));
  await keys("Tab");
  await until("the \"or\" row focused", (s) => /│› or\s+open the workspace without a chat/.test(s));
  await keys("BTab");
  await until("the message focused again", (s) => /│› prompt\s+  oXne/.test(s));
  await keys("Enter");
  // Sent as typed: the leading spaces stay.
  const s = await until("the chat started with both lines", (s) => !s.includes("─new chat─") && /❯   oXne\s+│\n│.*││\s+two\s/.test(s));
  expect(s).toMatch(/ 1 \S? ?oXne │/); // one chat, in the new workspace (teal)
  expect(s).toMatch(/· mallard\s+│/); // the first still has none (rows show no branch)
}, 40_000);

// The demo's workspace of #42 (a stack's middle PR) in a fresh TUI, the workspaces panel focused.
let env = ""; // more of the TUI's environment, as VAR=value words
async function onPr42(...k: string[]) {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `${env} DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("Tab", ...k);
}

test.skipIf(!Bun.which("tmux"))("w: the PR header with its checks summary and link", async () => {
  await onPr42("w");
  await until("the PR header", (s) => /PR: #42 Log every request open · checks running/.test(s) && s.includes("https://github.com/me/demo/pull/42"));
}, 20_000);

test.skipIf(!Bun.which("tmux"))("c lists the PR's checks", async () => {
  await onPr42("c");
  const s = await until("the checks list", (s) => s.includes("Checks · #42") && /deploy preview\s+skipped/.test(s));
  expect(s).toMatch(/✓ Validate PR title/);
  expect(s).toMatch(/… test/); // running
}, 20_000);

test.skipIf(!Bun.which("tmux"))("a link (a check's) asks how to open it; with the prefs' openLinks on my browser it opens at once", async () => {
  // The system opener: a stand-in first in PATH. The mock's prefs file: under TMPDIR.
  const bin = join(home, "bin"), opened = join(home, "opened"), prefs = join(home, "t", "duckdock-mock", "prefs.json");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dirname(prefs), { recursive: true });
  for (const n of ["open", "xdg-open"]) writeFileSync(join(bin, n), `#!/bin/sh\nfor u; do :; done\necho "$u" >> "${opened}"\n`, { mode: 0o755 });
  const url = "https://github.com/me/demo/pull/42/checks";
  env = `PATH=${bin}:$PATH TMPDIR=${join(home, "t")}`;
  try {
    await onPr42("c");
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
    await onPr42("c");
    await until("the checks list", (s) => s.includes("Checks · #42"));
    await keys("t", "e", "s", "t", "Enter");
    await until("the link opened", () => existsSync(opened));
    expect(readFileSync(opened, "utf8")).toBe(`${url}\n`);
    expect(screen()).not.toContain(`open ${url}`);
  } finally {
    env = "";
  }
}, 30_000);

test.skipIf(!Bun.which("tmux"))("b in changes switches the diff's base among the app's, asking hostd for that diff", async () => {
  await onPr42("C-d"); // the changes tab
  await until("the branch diff", (s) => s.includes("2 files changed +8 −1 · diff · branch · ↑1"));
  await keys("b");
  await until("the diff against the trunk", (s) => s.includes("2 files changed +8 −1 · diff · branch · vs main"));
  await keys("b"); // this PR's own branch: only what is not pushed, another diff asked
  await until("the diff against the PR's head", (s) => s.includes("1 file changed +2 −1 · diff · branch · vs #42") && /M README\.md\s+\+2 −1 │/.test(s));
  await keys("b");
  await until("the workspace's own base again", (s) => s.includes("2 files changed +8 −1 · diff · branch · ↑1"));
}, 20_000);

test.skipIf(!Bun.which("tmux"))("] in changes steps to what is not committed, then each of the branch's commits, newest first", async () => {
  await onPr42("C-d");
  await until("the branch diff", (s) => s.includes("· diff · branch · ↑1"));
  await keys("]");
  await until("the uncommitted diff", (s) => s.includes("· diff · uncommitted"));
  await keys("]");
  await until("the newest commit", (s) => s.includes("· diff · commit c200000 wire the p")); // the info cut beside the tabs
  await keys("]");
  await until("the one before", (s) => s.includes("· diff · commit c100000 start"));
  await keys("[", "[", "[");
  await until("the whole branch again", (s) => s.includes("· diff · branch · ↑1"));
}, 20_000);

// The changes are a tab beside the chat's: the file list on the left (status, name, dir, +/-), every file's diff on
// the right under its header. An edit mid-turn shows without leaving it.
test.skipIf(!Bun.which("tmux"))("changes: a main-view tab with the file list and the stacked diff; t tree, enter folds; a mid-turn edit refreshes it", async () => {
  await fresh();
  const left = (s: string) => s.split("\n").map((l) => l.slice(0, 44)).join("\n");
  expect(left(screen())).not.toMatch(/changes|scripts/); // the left column: the workspaces only
  tmux("send-keys", "-t", "tui", "-l", "write notes.md");
  await keys("Enter", "C-d"); // sent: ^d (nothing to delete) is the changes tab
  let s = await until("the changes tab", (s) => /│ \+ │ changes \d+ │ scripts/.test(s) && /│ M app\.ts src\s+\+5 −1 │ ▾ M app\.ts src\s+\+5 −1 │/.test(s) && /│ A log\.ts src\s+\+3 −0 │/.test(s));
  expect(s).toMatch(/▾ A log\.ts src\s+\+3 −0 │\n.*1 \+ export function log/);
  expect(s).toContain("enter fold/unfold  t tree/flat");
  await keys("j"); // log.ts, before the turn writes
  s = await until("the file the turn wrote, while it still runs", (s) => /│ A notes\.md\s+\+1 −0 │/.test(s) && s.includes("3 files changed +9 −1"), 60);
  expect(s).not.toContain("echo: write notes.md"); // the turn has not ended (nor is its chat on screen)
  expect(s.indexOf("A notes.md")).toBeLessThan(s.indexOf("M app.ts")); // listed before the file picked
  await keys("Enter"); // still log.ts, by its path
  await until("log.ts folded", (s) => /│ ▸ A log\.ts/.test(s) && /│ ▾ M app\.ts/.test(s) && /│ ▾ A notes\.md/.test(s));
  await keys("t");
  await until("the tree", (s) => /│ src\/\s+│/.test(s) && /│   M app\.ts\s+\+5 −1 │/.test(s) && /│ A notes\.md\s+\+1 −0 │/.test(s));
  await keys("k", "Enter"); // app.ts: above log.ts in the tree
  await until("app.ts folded", (s) => /│ ▸ M app\.ts src\s+\+5 −1 │/.test(s) && /│ ▸ A log\.ts/.test(s));
  await keys("j", "j", "Space"); // notes.md, after the src folder
  await until("all folded", (s) => /│ ▸ M app\.ts/.test(s) && /│ ▸ A log\.ts/.test(s) && /│ ▸ A notes\.md/.test(s));
  await keys("Left"); // the chat's tab again (esc would interrupt the turn)
  await until("the chat again", (s) => s.includes("› message (enter to send)") && !/│ ▸ M app\.ts/.test(s));
}, 40_000);

// The input grows with its wrapped rows, not only its newlines, and shrinks back.
test.skipIf(!Bun.which("tmux"))("the composer and the form's message grow with a wrapping line and shrink when it goes", async () => {
  tmux("kill-session", "-t", "tui");
  const cmd = `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "100", "-y", "40", cmd);
  await until("the chat", (s) => s.includes("› message (enter to send)"));
  const long = "w".repeat(150); // wider than the input: three rows
  tmux("send-keys", "-t", "tui", "-l", "a");
  await keys("M-Enter");
  tmux("send-keys", "-t", "tui", "-l", long);
  // every row shows: the first line was not scrolled away
  await until("the composer grown to four rows", (s) => /│ › a\s+│\n.*│   w{20,}\s*│\n.*│   w{20,}\s*│\n.*│   w+\s*│\n.*└/.test(s));
  await keys("C-c"); // clear: back to one row
  await until("the composer shrunk to one row", (s) => /├─+┤\n(.*│ [◐⧗▶] .*\n)*.*│ › \S/.test(s)); // under the running strip

  await keys("Tab", "n");
  await until("the new-chat form", (s) => s.includes("─new chat─"));
  for (let i = 0; i < 12 && !/│› prompt/.test(screen()); i++) await keys("Tab");
  tmux("send-keys", "-t", "tui", "-l", "a");
  await keys("M-Enter");
  tmux("send-keys", "-t", "tui", "-l", long);
  await until("the form's message grown to its wrapped rows", (s) => /› prompt\s+a\s+│.*\n.*│\s+w{20,}\s*│.*\n.*│\s+w{20,}\s*│.*\n.*│  or /.test(s));
}, 40_000);

// Hover: the pointer (SGR motion, as a terminal with motion tracking sends it) over a button gives it the selection
// tone, over a link brightens it; leaving takes both back.
test.skipIf(!Bun.which("tmux"))("the pointer over a button or a link highlights it until it leaves", async () => {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  const s = await until("the whole demo chat", (s) => s.includes("docs/api/http") && s.includes("e2e suite: 48 passed"), 300); // the demo plays ~20s
  const lines = s.split("\n"), row = (y: number) => tmux("capture-pane", "-p", "-e", "-t", "tui").stdout.toString().split("\n")[y]!;
  const point = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<35;${x + 1};${y + 1}M`);
  const SEL = "48;2;44;44;48", LIT = "38;2;199;217;236"; // C.selBg; C.link halfway to white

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
}, 30_000);

// Menus and lists by mouse: hovered rows take the selection tone; a click is selecting the row and its key (a slash
// command: tab, inserting it; a workspace row: enter, opening its chat).
test.skipIf(!Bun.which("tmux"))("a slash command and a workspace row highlight under the pointer and act on a click", async () => {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
  const row = (y: number) => tmux("capture-pane", "-p", "-e", "-t", "tui").stdout.toString().split("\n")[y]!;
  const at = (s: string, what: string) => { const y = s.split("\n").findIndex((l) => l.includes(what)); return [s.split("\n")[y]!.indexOf(what) + 2, y] as const; };
  const point = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<35;${x + 1};${y + 1}M`);
  const click = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
  const SEL = "48;2;44;44;48";

  tmux("send-keys", "-t", "tui", "-l", "/i"); // /import first: the agent's commands come after duckdock's own
  const [sx, sy] = at(await until("the slash menu", (s) => s.includes("/init  Write")), "/init  Write");
  expect(row(sy)).not.toContain(SEL); // the first command is the picked one
  point(sx, sy);
  await until("/init highlighted", () => row(sy).includes(SEL));
  click(sx, sy);
  await until("/init in the composer", (s) => /› \/init\s/.test(s) && !s.includes("/init  Write"));

  const [wx, wy] = at(screen(), "Fix the login redirect loop");
  expect(row(wy)).not.toContain(SEL);
  point(wx, wy);
  await until("the workspace row highlighted", () => row(wy).includes(SEL));
  click(wx, wy);
  await until("its chat open", (s) => /»\s+1\s+\S?\s*Fix the login redirect loop │/.test(s) && /│›\s+Fix the login redirect loop/.test(s));
}, 30_000);

// A popup owns the mouse: a click on a row behind it neither selects that row nor presses the popup's enter
// (the new-chat form, its host choice focused, would send itself).
test.skipIf(!Bun.which("tmux"))("a click behind the new-chat form leaves the form and the selection alone", async () => {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
  const click = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
  tmux("send-keys", "-t", "tui", "-l", "/new");
  await keys("Enter");
  const f = await until("the new-chat form", (s) => s.includes("─new chat─") && /│\s+host\s/.test(s));
  click(65, f.split("\n").findIndex((l) => /│\s+host\s/.test(l)));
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
  expect(await until("the activity log", (s) => /activity/.test(s) && s.includes("local "))).not.toContain("session.create");
}, 30_000);

// The keys after the 0.2.26 UX report (§3.4 steps 1-7), each in a fresh TUI. The demo's server-1 chat "clean build
// dir" asks to run rm -rf build; the TUI opens on another chat.
async function fresh() {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  return until("the other chat's approval", (s) => s.includes("clean build dir: Claude wants to run: rm -rf build — M-! answers it"));
}
// The waiting chat, opened as its ask line says; its prompt then takes the keys.
async function toApproval() {
  await fresh();
  await keys("C-k", "Enter");
  const s = await until("the approval prompt", (s) => / 1 ! clean build dir │/.test(s) && s.includes("1 yes"));
  await Bun.sleep(400); // a key right after the prompt shows is ignored (CONFIRM_DELAY)
  return s;
}
const count = (s: string, x: string) => s.split(x).length - 1;

test.skipIf(!Bun.which("tmux"))("1: ^k enter (as the ask line says) opens the chat waiting for approval, not shell mode; its keys show once", async () => {
  const s = await toApproval();
  expect(s).not.toContain("! shell");
  expect(s).toContain("! allow Bash?"); // the transcript's line, without keys
  expect(count(s, "always")).toBe(1); // the prompt alone: no ask line, no footer keys
}, 30_000);

test.skipIf(!Bun.which("tmux"))("2: a on the approval confirms always with its scope named, as the app; y grants it", async () => {
  await toApproval();
  await keys("a");
  await until("the confirm", (s) => s.includes("Always allow Bash commands starting with rm -rf?") && s.includes("covers run without asking."));
  expect(screen()).not.toContain("⎿  always allowed");
  await Bun.sleep(400); // CONFIRM_DELAY
  await keys("y");
  await until("always allowed", (s) => s.includes("⎿  always allowed"));
  await until("the turn on", (s) => s.includes("Build dir removed and rebuilt."));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("3: duckdock's own commands in the / menu run from the composer", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "/mo");
  await until("/model in the menu", (s) => /\/model\s+model/.test(s));
  await keys("BSpace", "BSpace");
  tmux("send-keys", "-t", "tui", "-l", "usage");
  await keys("Enter");
  await until("the usage popup", (s) => s.includes("usage · claude · local"));
  await keys("Escape");
  expect(await until("the composer empty again", (s) => s.includes("› message (enter to send)"))).not.toContain("❯ /usage"); // not sent
}, 30_000);

test.skipIf(!Bun.which("tmux"))("/fork, /fork-ws, /reset are in the / menu; on a working chat they refuse with the busy hint", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "/fork");
  await until("the fork commands", (s) => /\/fork\s+fork the chat at a turn into a new tab/.test(s) && s.includes("/fork-ws"));
  await keys("Enter");
  expect(await until("the busy hint", (s) => s.includes("✕ finish or interrupt the turn first"))).not.toContain("Fork to new tab"); // no picker
}, 30_000);

test.skipIf(!Bun.which("tmux"))("4: ? on an empty draft opens the keys: a 2-line header, no key that does nothing on the row", async () => {
  await fresh();
  await keys("?");
  let s = await until("the keys of the chat", (s) => s.includes("keys · chat view"));
  expect(s).not.toContain("› ?");
  await keys("Escape", "Tab", "?"); // the workspaces panel, on a workspace neither archived nor on an outdated host
  s = await until("the keys of the workspaces", (s) => s.includes("keys · workspaces"));
  expect(s).toMatch(/│[› ] n {7}new workspace/);
  expect(s).not.toMatch(/│[› ] r {7}restore/);
  expect(s).not.toMatch(/│[› ] R {7}restart hostd/);
  const ls = s.split("\n"), title = ls.findIndex((l) => l.includes("keys · workspaces"));
  const first = ls.findIndex((l, i) => i > title + 1 && /│[› ] \S+ {2,}\S/.test(l)); // the first key; above it the filter, the versions and the header
  expect(s).toMatch(/duckdock \S+\+\S+/); // full build ids
  expect(s).toMatch(/hostd \S+\+\S+\s+local/);
  expect(first - title - 2).toBeLessThanOrEqual(4);
  await keys("Escape", "Enter"); // the composer (enter opens the row); a draft: ? types
  tmux("send-keys", "-t", "tui", "-l", "why?");
  await until("the ? typed", (s) => s.includes("› why?"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("5: a Russian layout's punctuation keys act as their US keys", async () => {
  await fresh();
  await keys("Tab"); // the workspaces panel
  tmux("send-keys", "-t", "tui", "-l", ","); // ? on that key
  await until("the keys", (s) => s.includes("keys · workspaces"));
  await keys("Escape");
  tmux("send-keys", "-t", "tui", "-l", "."); // /
  await until("the workspaces filter", (s) => s.includes("filter · workspaces / "));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("6: ^c clears a draft on screen from the workspaces panel before it arms quit", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "hello");
  await until("the draft", (s) => s.includes("› hello"));
  await keys("Tab", "C-c");
  const s = await until("the draft cleared", (s) => s.includes("› type a message"));
  expect(s).not.toContain("press ^c again to quit");
  await keys("C-c");
  await until("quit armed", (s) => s.includes("press ^c again to quit"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: the approval is a prompt in the composer's place: ↑↓ enter answer, then the composer is back", async () => {
  await toApproval();
  const s = screen();
  expect(s).toMatch(/1 yes\s+2 always: Bash commands starting with rm -rf\s+3 no/);
  expect(s).not.toContain("type a message");
  await keys("Down", "Down", "Enter"); // 3: no
  await until("denied", (s) => s.includes("⎿  denied") && s.includes("OK, leaving the build dir alone."));
  await until("the composer back", (s) => s.includes("› message (enter to send)") && !s.includes("1 yes"));
}, 30_000);

// The prompt's keys in one burst (one write: they run before the next render).
const burst = (...k: string[]) => tmux("send-keys", "-t", "tui", ...k);

test.skipIf(!Bun.which("tmux"))("7: ↓ ↓ enter in one burst answers the highlighted no", async () => {
  await toApproval();
  burst("Down", "Down", "Enter");
  const s = await until("denied", (s) => s.includes("⎿  denied"));
  expect(s).not.toContain("⎿  allowed");
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: another chat opened from the finder in the same burst as y gets no answer, nor does the prompt's chat", async () => {
  await toApproval();
  await keys("C-k");
  await until("the palette", (s) => s.includes("chats · workspaces · actions"));
  tmux("send-keys", "-t", "tui", "-l", "add req");
  await Bun.sleep(300);
  burst("Enter", "y");
  await until("the other chat open", (s) => / 1 \S? ?add request logging │/.test(s));
  await Bun.sleep(1000);
  expect(screen()).toContain("clean build dir: Claude wants to run: rm -rf build — M-! answers it"); // still waiting
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: slow typing from the moment the prompt shows answers nothing (its a included)", async () => {
  await fresh();
  await keys("C-k", "Enter");
  await until("the approval prompt", (s) => s.includes("1 yes"));
  for (const c of "data") tmux("send-keys", "-t", "tui", "-l", c), await Bun.sleep(250);
  await Bun.sleep(1000);
  const s = screen();
  expect(s).toContain("1 yes");
  expect(s).not.toMatch(/⎿  (always allowed|allowed|denied)/);
}, 30_000);

test.skipIf(!Bun.which("tmux"))("3: /checks lists the open chat's workspace PR checks", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "/checks");
  await keys("Enter");
  await until("the checks list", (s) => s.includes("Checks · #42"));
}, 30_000);

// Only a deliberate key answers: neither a bare or held enter nor a paste.
const unanswered = async () => {
  await Bun.sleep(1000);
  const s = screen();
  expect(s).toContain("1 yes");
  expect(s).not.toMatch(/⎿  (always allowed|allowed|denied)/);
};

test.skipIf(!Bun.which("tmux"))("7: a bare enter on the prompt answers nothing", async () => {
  await toApproval();
  await keys("Enter");
  await unanswered();
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: a paste, then enter, answers nothing and leaves no draft", async () => {
  await toApproval();
  tmux("send-keys", "-t", "tui", "-l", "\x1b[200~hello world\x1b[201~");
  await Bun.sleep(100);
  burst("Enter");
  await unanswered();
  await keys("Tab"); // the composer under the workspaces panel: the paste is not in it
  expect(await until("the composer", (s) => s.includes("› type a message"))).not.toContain("hello world");
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: a held key (kitty's repeat flag) answers nothing, enter or y", async () => {
  await toApproval();
  tmux("send-keys", "-t", "tui", "-l", "\x1b[13;1:2u");
  await Bun.sleep(600);
  tmux("send-keys", "-t", "tui", "-l", "\x1b[121;1:2u");
  await unanswered();
}, 30_000);

test.skipIf(!Bun.which("tmux"))("7: ↓ then enter answers the highlighted one", async () => {
  await toApproval();
  await keys("Down", "Enter");
  await until("always' confirm", (s) => s.includes("Always allow Bash commands starting with rm -rf?"));
  await Bun.sleep(400);
  await keys("y");
  await until("always allowed", (s) => s.includes("⎿  always allowed"));
}, 30_000);

// The steps after (§3.4 steps 8-10).
test.skipIf(!Bun.which("tmux"))("8: ^k is one palette, from the composer too: a chat, a workspace, an action, the activity log", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "hi");
  await keys("C-k"); // not the composer's kill-line
  await until("the palette, the waiting chat first", (s) => s.includes("chats · workspaces · actions") && /│› ! app › clean build dir\s/.test(s));
  await keys("Escape");
  await until("the draft kept", (s) => s.includes("› hi"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "usage");
  await until("the usage action first", (s) => /│› context window and plan limits\s+\/usage│/.test(s));
  await keys("Enter");
  await until("the usage popup", (s) => s.includes("usage · claude · local"));
  await keys("Escape", "Escape", "C-k"); // back to the palette, then closed
  tmux("send-keys", "-t", "tui", "-l", "long refactor");
  await until("the workspace row", (s) => /│› +app › Long refactor\s+workspace/.test(s));
  await keys("Escape", "C-k");
  tmux("send-keys", "-t", "tui", "-l", "activity");
  await keys("Enter");
  await until("the activity log", (s) => /─palette › activity─/.test(s) && s.includes("local agent.usage"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("popups stack: palette → host shows its path, esc goes back with the query kept, esc on the first closes, esc esc all; the keys show once", async () => {
  await fresh();
  const toHost = async () => {
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "/host");
    await keys("Enter");
    return until("the host popup from the palette", (s) => s.includes("palette › host · local") && /│› log in claude\s/.test(s));
  };
  const s = await toHost();
  expect(count(s, "enter run")).toBe(1); // the frame's, not the status line's too
  await keys("Escape");
  await until("the palette again, its query kept", (s) => s.includes("chats · workspaces · actions") && s.includes("│/ /host") && !s.includes("host · local"));
  await Bun.sleep(1100); // not an esc esc
  await keys("Escape");
  await until("closed", (s) => !s.includes("chats · workspaces · actions") && s.includes("› message (enter to send)"));
  await toHost();
  await keys("Escape", "Escape");
  await until("all closed", (s) => !s.includes("chats · workspaces · actions") && !s.includes("host · local") && s.includes("› message (enter to send)"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("10: panel digits, + _ q and the ctrl aliases are gone (^s freezes nothing); keys from the workspaces panel type", async () => {
  await fresh();
  await keys("Tab"); // the workspaces panel
  await keys("C-q", "C-p", "C-x", "?"); // ^p was trust, ^x remove
  await until("the workspaces' keys, nothing else opened", (s) => s.includes("keys · workspaces") && !s.includes("confirm"));
  await keys("Escape", "q"); // was quit
  await until("q typed", (s) => s.includes("› q"));
  for (const k of ["+", "2", "0"]) await keys("Tab", k); // were enlarge, the changes panel, the chat
  await until("all typed", (s) => s.includes("› q+20") && s.includes("┌─workspaces"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("10: the host, usage and trust popups are lists: ↑↓ enter, typing filters", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "/host");
  await keys("Enter");
  await until("the host's rows", (s) => s.includes("host · local") && /│› log in claude\s/.test(s) && /│  log in GitHub\s/.test(s) && s.includes("hostd  "));
  await keys("1"); // was: log in claude
  await until("a filter", (s) => s.includes("│/ 1") && !s.includes("where should its page open"));
  await keys("Escape");
  tmux("send-keys", "-t", "tui", "-l", "/usage");
  await keys("Enter");
  await until("the usage rows", (s) => s.includes("usage · claude · local") && /│  compact the conversation\s+\/compact│/.test(s));
  tmux("send-keys", "-t", "tui", "-l", "compact the"); // not the context row's "until compact"
  await keys("Enter");
  await until("the compact row run (the chat works: refused)", (s) => s.includes("The agent summarizes") || s.includes("Compact once the turn is over"));
  await keys("Escape");
  tmux("send-keys", "-t", "tui", "-l", "/trust");
  await keys("Enter");
  await until("the trust rows", (s) => s.includes("trust · demo") && /│[› ] trusted\s/.test(s) && /│  approve file\s/.test(s));
  tmux("send-keys", "-t", "tui", "-l", "unsafe");
  await keys("Enter");
  await until("the unsafe confirm", (s) => s.includes("ignore demo's project file entirely?"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("9: no command mode: the composer types the old verbs, one esc interrupts, esc esc clears, tab to a list's letters", async () => {
  await fresh(); // the open chat is mid-turn
  tmux("send-keys", "-t", "tui", "-l", "mudcovt?");
  await until("all typed", (s) => s.includes("› mudcovt?") && !s.includes("keys · ")); // u: no usage, ?: a draft
  await keys("Escape"); // one esc: the turn, the draft and the focus stay
  await until("interrupted", (s) => s.includes("interrupted by user") && s.includes("› mudcovt?"));
  await keys("Escape", "Escape");
  await until("the draft cleared", (s) => s.includes("› message (enter to send)"));
  await keys("?");
  await until("the composer's keys", (s) => s.includes("keys · chat view") && /│[› ] \^k {6}palette/.test(s) && /│[› ] esc esc clear the draft/.test(s));
  await keys("Escape", "Tab", "n"); // the workspaces list: n is a new workspace
  await until("its new-chat form", (s) => s.includes("─new chat─"));
  await keys("Escape", "Up", "Enter"); // the form (the workspace left without a chat), then the chat's row: its composer
  await until("the composer focused", (s) => s.includes("› message (enter to send)") && !s.includes("»workspaces") && !s.includes("» workspaces"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("review: tab tab y in one burst leaves the prompt; the y answers nothing", async () => {
  await toApproval();
  burst("Tab", "Tab", "y");
  await Bun.sleep(1500);
  // Still waiting: its prompt (the y typed into the composer brings it back) or, from a list, the ask line.
  const s = screen();
  expect(s.includes("1 yes") || s.includes("clean build dir: Claude wants to run: rm -rf build")).toBe(true);
}, 30_000);

test.skipIf(!Bun.which("tmux"))("review: esc, typing, esc keeps the draft; only two esc in a row clear it", async () => {
  await fresh();
  await keys("Escape"); // the running turn
  await until("interrupted", (s) => s.includes("interrupted by user"));
  tmux("send-keys", "-t", "tui", "-l", "draft");
  await keys("Escape");
  tmux("send-keys", "-t", "tui", "-l", "NEW");
  await keys("Escape");
  await Bun.sleep(300);
  expect(screen()).toContain("› draftNEW");
  await keys("Escape");
  await until("cleared by esc esc", (s) => s.includes("› message (enter to send)"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("review: the palette's top / latest move the transcript; it lists no composer key it cannot run", async () => {
  await fresh();
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "send");
  await until("the filtered palette", (s) => s.includes("│/ send"));
  expect(screen()).not.toMatch(/│[› ] send\s+enter│/);
  await keys("Escape", "C-k");
  tmux("send-keys", "-t", "tui", "-l", "many turns");
  await keys("Enter");
  await until("the long chat", (s) => / 1\s+Long refactor, many turns │/.test(s));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "/top");
  await keys("Enter");
  await until("its top", (s) => /─ top ─┤/.test(s));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "/latest");
  await keys("Enter");
  await until("its end again", (s) => !/─ top ─┤/.test(s) && !/─ \d+% ─┤/.test(s));
}, 30_000);

// One burst: open another chat from the palette, then run a chat action from it at once.
async function burstFrom(action: string) {
  await fresh();
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "clean build dir");
  await until("the waiting chat in the palette", (s) => /│› ! app › clean build dir/.test(s));
  burst("Enter", "C-k", ...[...action].map((c) => (c === " " ? "Space" : c)), "Enter");
}

test.skipIf(!Bun.which("tmux"))("review: a burst opening a chat, then /remote from the palette, turns on the chat it opened", async () => {
  await burstFrom("remote");
  await until("Remote Control on the opened chat", (s) => / 1 \S? ?clean build dir │/.test(s) && s.includes("Remote Control:"));
  await keys("C-k"); // back to the chat the TUI opened on: its remote stayed off
  tmux("send-keys", "-t", "tui", "-l", "add request logging");
  await keys("Enter");
  expect(await until("the first chat", (s) => / 1 \S? ?add request logging │/.test(s))).not.toContain("Remote Control:");
}, 30_000);

test.skipIf(!Bun.which("tmux"))("review: the same burst with remove asks to remove the chat it opened", async () => {
  await burstFrom("remove chat");
  const s = await until("the remove confirm", (s) => s.includes("confirm") && /Remove chat \w+ \(/.test(s));
  expect(s).toMatch(/Remove chat \w+ \(clean build dir\)\?/);
}, 30_000);

test.skipIf(!Bun.which("tmux"))("review: during a turn the lists' hint says esc interrupts", async () => {
  await fresh(); // mid-turn
  await keys("Tab");
  await until("the hint", (s) => s.trimEnd().split("\n").at(-1)!.startsWith("esc interrupt  ! approve  enter open"));
}, 30_000);

// A stalled TUI (DUCKDOCK_TEST_STALL, F12) still quits on ^c ^c; the shell after it shows the exit code and the tty.
// What runs in the open chat shows above its composer (the demo's background shell and agent, then a run script started
// from the scripts panel); ↓ in the empty composer opens /tasks, and enter on the script there shows its log.
test.skipIf(!Bun.which("tmux"))("the running strip above the composer opens the tasks popup with ↓", async () => {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the strip", (s) => /│ ◐ Run the slow suite · .*↓ to view\s+│\n.*│ ⧗ bun run dev --watch · \d+m \d+s\s+│\n.*│ › /.test(s), 300);
  await until("the background agent's latest step", (s) => s.includes("◐ Run the slow suite · 4 tool uses · Bash bun test e2e"), 300);
  await keys("C-s", "Down", "Space", "Tab", "Enter"); // the scripts tab: run dev; the workspaces, enter: the composer
  await until("the running script in the strip", (s) => /│ ▶ Dev server\s+│\n.*│ › /.test(s));
  await keys("Down");
  const s = await until("the tasks popup", (s) => s.includes("Background tasks") && /▶ script\s+Dev server\s+running/.test(s));
  expect(s).toMatch(/⧗ agent\s+Run the slow suite/);
  await keys("Down", "Down", "Down", "Enter");
  await until("the script's log", (s) => s.includes("scripts · a3f9") && s.includes("· Dev server") && s.includes("listening on http://localhost"));
}, 60_000);

async function stalled(how: "queue" | "loop" | "away") {
  tmux("kill-session", "-t", "tui");
  const tui = `DUCKDOCK_TEST_STALL=${how} DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `sh -c '${tui}; echo EXIT=$?; stty -a; sleep 60'`);
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("F12");
}

test.skipIf(!Bun.which("tmux"))("^c ^c quits while the key queue is stuck", async () => {
  await stalled("queue");
  await keys("C-c", "C-c");
  await until("the TUI gone", (s) => s.includes("EXIT=0"), 30);
}, 30_000);

test.skipIf(!Bun.which("tmux"))("^c ^c quits while the JS loop is blocked: the watchdog kills it and gives the terminal back cooked", async () => {
  await stalled("loop");
  await Bun.sleep(2500); // the heartbeat missed for 2 s
  await keys("C-c", "C-c");
  const s = await until("the TUI killed", (s) => s.includes("EXIT=137"), 30); // well before the 10 s stall ends
  expect(s).toMatch(/(^|\s)icanon/);
  expect(s).not.toContain("Request logging"); // off the alternate screen
}, 30_000);

test.skipIf(!Bun.which("tmux"))("the watchdog leaves the terminal to a child: a stall while suspended is not killed", async () => {
  await stalled("away");
  await Bun.sleep(2500);
  await keys("C-c", "C-c"); // the TUI reads them once it resumes: a normal quit, not the watchdog's kill
  const s = await until("the TUI quit", (s) => s.includes("EXIT="), 100);
  expect(s).toContain("EXIT=0");
}, 30_000);

// N1: the oldest approval waiting anywhere, answered on the notice line; its chat never opens.
test.skipIf(!Bun.which("tmux"))("! answers the approval on the notice line without opening its chat, then gives the focus back", async () => {
  await fresh();
  await keys("Tab", "!"); // from the workspaces list
  const s = await until("the approval on the notice line", (s) => s.includes(" ! clean build dir · Claude wants to run: rm -rf build")
    && s.includes("y allow  a always: Bash commands starting with rm -rf  n deny  enter open chat  esc back"));
  expect(s).toMatch(/ 1 \S? ?add request logging │/); // the chat on screen stays
  await Bun.sleep(400); // CONFIRM_DELAY
  await keys("y");
  await until("answered, the list focused again", (s) => !s.includes("clean build dir · Claude") && !s.includes("answers it") && s.includes("» workspaces")
    && / 1 \S? ?add request logging │/.test(s));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "clean build dir");
  await keys("Enter");
  await until("allowed in its chat", (s) => s.includes("⎿  allowed") && !s.includes("1 yes"));
}, 30_000);

// A held y (a terminal without repeat flags sends plain keys) keeps restarting the wait, so it never answers.
test.skipIf(!Bun.which("tmux"))("! ignores a held y on the notice line; a lone y after the pause answers", async () => {
  await fresh();
  await keys("Tab", "!");
  await until("the approval on the notice line", (s) => s.includes(" ! clean build dir · Claude wants to run: rm -rf build"));
  for (const end = Date.now() + 1000; Date.now() < end;) await keys("y"); // ~1 s of y, back to back
  expect(screen()).toContain(" ! clean build dir · Claude wants to run: rm -rf build");
  await Bun.sleep(400);
  await keys("y");
  await until("answered", (s) => !s.includes("clean build dir · Claude") && !s.includes("answers it"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("M-! from the composer: esc leaves it waiting; enter opens the chat at its prompt", async () => {
  await fresh();
  await keys("M-!");
  await until("the approval on the notice line", (s) => s.includes(" ! clean build dir · "));
  await keys("Escape");
  await until("still waiting", (s) => s.includes("rm -rf build — M-! answers it") && s.includes("› message (enter to send)"));
  await keys("M-!", "Enter");
  await until("the chat's prompt", (s) => / 1 ! clean build dir │/.test(s) && s.includes("1 yes"));
}, 30_000);

// N2: two zones, tab between them; the main view keeps its tab.
test.skipIf(!Bun.which("tmux"))("tab cycles the workspaces list and the main view's tab; ^d ^s open changes and scripts", async () => {
  await fresh();
  await keys("Tab");
  await until("the workspaces focused", (s) => s.includes("» workspaces"));
  await keys("Tab");
  await until("the composer", (s) => !s.includes("» workspaces") && s.includes("› message (enter to send)"));
  await keys("C-d");
  await until("the changes' list", (s) => s.includes("enter fold/unfold"));
  await keys("Tab");
  await until("the workspaces, the changes still shown", (s) => s.includes("» workspaces") && s.includes("enter open") && /▾ M app\.ts/.test(s));
  await keys("Tab");
  await until("the changes' list again", (s) => !s.includes("» workspaces") && s.includes("enter fold/unfold"));
  await keys("C-s");
  await until("the scripts' list and log", (s) => s.includes("space run/stop") && /│ › setup\s+ok │/.test(s) && s.includes("no output"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("the scripts tab shows ✕ when a script failed (the setup), without opening it", async () => {
  await fresh();
  expect(screen()).toMatch(/│ scripts ─/); // nothing failed nor running here
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "clean build dir");
  await keys("Enter");
  await until("its workspace's tabs", (s) => / 1 ! clean build dir │ \+ │ changes( \d+)? │ scripts ✕ /.test(s));
  await keys("C-s");
  await until("the failed setup in the list", (s) => /│ › setup\s+failed/.test(s));
}, 30_000);
