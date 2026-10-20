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
