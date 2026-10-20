import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real TUI (mock client) in a terminal of its own: a tmux server on a private socket, never the user's.
const home = mkdtempSync(join(tmpdir(), "dd-tw-"));
const sock = `dd-tw-test-${process.pid}`;
const tmux = (...a: string[]) => Bun.spawnSync(["tmux", "-L", sock, ...a], { stdout: "pipe", stderr: "pipe" });
const screen = () => tmux("capture-pane", "-p", "-t", "tui").stdout.toString();
afterAll(() => (tmux("kill-server"), rmSync(home, { recursive: true, force: true })));
async function until(what: string, ok: (s: string) => boolean) {
  for (let i = 0; i < 100; i++) {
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
  await until("the workspace without a chat", (s) => !s.includes("new session") && /›\s+· mallard dd\/mallard/.test(s) && s.includes("0 chats"));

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
  expect(s).toMatch(/· mallard dd\/mallard/); // the first still has none
}, 40_000);

// The demo's workspace of #42 (a stack's middle PR) in a fresh TUI, the workspaces panel's keys on.
async function onPr42(...k: string[]) {
  tmux("kill-session", "-t", "tui");
  tmux("-f", "/dev/null", "new-session", "-d", "-s", "tui", "-x", "160", "-y", "40", `DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, "main.tsx")}`);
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
