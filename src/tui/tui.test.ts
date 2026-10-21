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
  await keys("Escape", "Escape"); // the composer, then the panel's keys
  await until("the workspaces panel's keys", (s) => s.includes("n new workspace") && s.includes("I import chat"));

  await keys("n");
  await until("the new-chat form on the new workspace", (s) => s.includes("new session") && s.includes("[0] mallard · local") && s.includes("open the workspace without a chat"));
  await keys("Escape"); // no chat: the workspace alone
  await until("the workspace without a chat", (s) => !s.includes("new session") && /›\s+· mallard\s+│/.test(s) && s.includes("0 chats"));

  await keys("n");
  await until("the second workspace's form", (s) => s.includes("new session") && s.includes("[0] teal · local"));
  await keys("/", "r");
  await until("the slash menu in the message field", (s) => /│\/review \[pr\]\s+Review the current changes/.test(s));
  await keys("Escape", "BSpace", "BSpace"); // esc closes the menu only
  expect(screen()).toContain("new session");
  // ↑ goes up a line in the message (not to the field above); tab to the "or" row and shift-tab come back to it.
  await keys("Space", "Space", "o", "n", "e", "M-Enter", "t", "w", "o", "Up", "X");
  await until("the edit on the message's first line", (s) => /› prompt\s+  oXne\s+│[^\n]*\n[^\n]*│\s+two\s/.test(s));
  await keys("Tab");
  await until("the \"or\" row focused", (s) => /│› or\s+open the workspace without a chat/.test(s));
  await keys("BTab");
  await until("the message focused again", (s) => /│› prompt\s+  oXne/.test(s));
  await keys("Enter");
  // Sent as typed: the leading spaces stay.
  const s = await until("the chat started with both lines", (s) => !s.includes("new session") && /❯   oXne\s+│\n│.*││\s+two\s/.test(s));
  expect(s).toMatch(/\[0\] 1 \S? ?oXne │/); // one chat, in the new workspace (teal)
  expect(s).toMatch(/· mallard\s+│/); // the first still has none (rows show no branch)
}, 40_000);

// The demo's workspace of #42 (a stack's middle PR) in a fresh TUI, the workspaces panel's keys on.
let env = ""; // more of the TUI's environment, as VAR=value words
async function onPr42(...k: string[]) {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `${env} DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("Escape", "Escape", ...k);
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
  await onPr42("2");
  await until("the branch diff", (s) => /diff · branch · src\/app\.ts/.test(s));
  await keys("b");
  await until("the diff against the trunk", (s) => /diff · branch · vs main · src\/app\.ts/.test(s));
  await keys("b"); // this PR's own branch: only what is not pushed, another diff asked
  await until("the diff against the PR's head", (s) => /diff · branch · vs #42 · README\.md/.test(s) && /changes · vs #42/.test(s));
  await keys("b");
  await until("the workspace's own base again", (s) => /diff · branch · src\/app\.ts/.test(s));
}, 20_000);

// The input grows with its wrapped rows, not only its newlines, and shrinks back.
test.skipIf(!Bun.which("tmux"))("the composer and the form's message grow with a wrapping line and shrink when it goes", async () => {
  tmux("kill-session", "-t", "tui");
  const cmd = `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`;
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "100", "-y", "40", cmd);
  await until("the chat", (s) => s.includes("type a message"));
  const long = "w".repeat(150); // wider than the input: three rows
  tmux("send-keys", "-t", "tui", "-l", "a");
  await keys("M-Enter");
  tmux("send-keys", "-t", "tui", "-l", long);
  // every row shows: the first line was not scrolled away
  await until("the composer grown to four rows", (s) => /│ › a\s+│\n.*│   w{20,}\s*│\n.*│   w{20,}\s*│\n.*│   w+\s*│\n.*└/.test(s));
  await keys("C-u", "C-u", "C-k"); // clear: back to one row
  await until("the composer shrunk to one row", (s) => /├─+┤\n.*│ › \S/.test(s));

  await keys("Escape", "Escape", "n");
  await until("the new-chat form", (s) => s.includes("new session"));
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
  const SEL = "48;2;49;50;68", LIT = "38;2;196;218;253"; // C.selBg; C.accent halfway to white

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
  const SEL = "48;2;49;50;68";

  tmux("send-keys", "-t", "tui", "-l", "/");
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
  await until("its chat open", (s) => /» \[0\] 1\s+\S?\s*Fix the login redirect loop │/.test(s) && /│›\s+Fix the login redirect loop/.test(s));
}, 30_000);

// A popup owns the mouse: a click on a row behind it neither selects that row nor presses the popup's enter
// (the new-chat form, its host choice focused, would send itself).
test.skipIf(!Bun.which("tmux"))("a click behind the new-chat form leaves the form and the selection alone", async () => {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
  await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
  const click = (x: number, y: number) => tmux("send-keys", "-t", "tui", "-l", `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
  await keys("C-n");
  const f = await until("the new-chat form", (s) => s.includes("new session") && /│\s+host\s/.test(s));
  click(65, f.split("\n").findIndex((l) => /│\s+host\s/.test(l)));
  const h = await until("its host choice focused", (s) => /›\s+host\s/.test(s));
  const y = h.split("\n").findIndex((l) => l.includes("Fix the login redirect loop"));
  click(h.split("\n")[y]!.indexOf("Fix") + 2, y);
  await Bun.sleep(1000);
  const s = screen();
  expect(s).toContain("new session"); // not sent
  expect(s).not.toMatch(/│›\s+Fix the login redirect loop/); // not selected
  await keys("Escape", "Escape", "@");
  expect(await until("the activity log", (s) => /log/i.test(s) && s.includes("local "))).not.toContain("session.create");
}, 30_000);
