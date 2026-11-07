import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh, launch } = tuiHarness();

// Kitty's keyboard protocol (alternate keys on) sends alt+shift+1 as codepoint 1 with ! as its shifted key: M-!,
// never M-1 (chat tab 1): the approval waiting elsewhere, and with none waiting shell mode.
test.skipIf(!Bun.which("tmux"))(
  "kitty's M-! answers the approval waiting elsewhere, then is shell mode; never chat tab 1",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "\x1b[49:33;4u");
    await until("the approval on the notice line", (s) => s.includes("enter open chat") && s.includes("esc back"));
    await Bun.sleep(450); // CONFIRM_DELAY
    await keys("y");
    await until("answered, none waiting", (s) => !s.includes("enter open chat") && !s.includes("M-! answers it"));
    tmux("send-keys", "-t", "tui", "-l", "\x1b[49:33;4u"); // none waiting, the composer empty: shell mode
    await until("shell mode", (s) => s.includes("command (enter to run)"));
  },
  30_000,
);

// The ticket page loads (tickets.view, factory.list) after its row in ? ran and closed the keys' list: it still opens
// under that list; esc goes back to it. A pick on the page (m: a comment) goes back to it too, and the page reloads there.
test.skipIf(!Bun.which("tmux"))(
  "a popup opened after its load keeps its parent; a pick in it goes back one",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Fix the login redirect loop"));
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "Fix the login redirect loop");
    await until("the workspace row", (s) => /│› +demo › Fix the login redirect loop\s+workspace/.test(s));
    await keys("Enter", "?");
    await until("the workspaces' keys", (s) => s.includes("keys · workspaces"));
    tmux("send-keys", "-t", "tui", "-l", "description, comments");
    await keys("Enter");
    await until(
      "the ticket page, under the keys",
      (s) => s.includes("keys · workspaces › ENG-142") && s.includes("ENG-142 · In Progress"),
    );
    await keys("Escape");
    await until(
      "the keys again, not closed",
      (s) => s.includes("keys · workspaces") && !s.includes("ENG-142 · In Progress"),
    );
    await Bun.sleep(1100); // not an esc esc
    await keys("Enter");
    await until("the page again", (s) => s.includes("ENG-142 · In Progress"));
    await Bun.sleep(450); // CONFIRM_DELAY
    await keys("m");
    await until(
      "the comment prompt, under the page",
      (s) => s.includes("Comment on ENG-142") && s.includes("keys · workspaces › ENG-142 ›"),
    );
    await keys("Escape");
    await until(
      "the page, the prompt canceled",
      (s) => s.includes("ENG-142 · In Progress") && !s.includes("Comment on ENG-142"),
    );
    await Bun.sleep(1100); // not an esc esc
    await keys("m");
    await until("the comment prompt again", (s) => s.includes("Comment on ENG-142"));
    await keys("on it", "Enter");
    await until(
      "the page again, under the keys",
      (s) => s.includes("Commented on ENG-142") && s.includes("keys · workspaces › ENG-142"),
    );
    await keys("Escape");
    await until("back to the keys", (s) => s.includes("keys · workspaces") && !s.includes("ENG-142 · In Progress"));
  },
  30_000,
);

// workspace.diff and script.list run when their tab shows, not for each workspace picked (the activity log has each call).
test.skipIf(!Bun.which("tmux"))(
  "diff and scripts load when their tab shows",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("Tab", "j", "j", "k"); // through rows
    await Bun.sleep(800); // past LOAD_DELAY
    const log = async () => {
      await keys("C-k");
      tmux("send-keys", "-t", "tui", "-l", "activity");
      await keys("Enter");
      const s = await until("the activity log", (s) => s.includes("palette › activity"));
      await keys("Escape", "Escape");
      return s;
    };
    let s = await log();
    expect(s).not.toContain("workspace.diff");
    expect(s).not.toMatch(/script\.list(?! ✕)/);
    await keys("C-d");
    await until("the changes tab", (s) => /│ changes \d+ │/.test(s) || s.includes("no changes"));
    s = await log();
    expect(s).toContain("workspace.diff");
    await keys("C-s");
    await Bun.sleep(800);
    s = await log();
    expect(s).toContain("script.list");
  },
  30_000,
);

// "clean build dir" is a workspace and its chat, which waits for an approval: the chat, the one that needs you, first.
test.skipIf(!Bun.which("tmux"))(
  "a query ranks a waiting chat above its workspace of the same name",
  async () => {
    await fresh();
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "clean build dir");
    const s = await until(
      "both rows",
      (s) => s.includes("│/ clean build dir ") && /app › clean build dir\s+workspace/.test(s),
    );
    expect(s.search(/app › clean build dir\s+claude/)).toBeGreaterThan(-1);
    expect(s.search(/app › clean build dir\s+claude/)).toBeLessThan(s.search(/app › clean build dir\s+workspace/));
  },
  30_000,
);
