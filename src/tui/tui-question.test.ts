import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// The demo's "ask …" message: three questions (one choice, several, one with a typed answer), one at a time.
async function ask() {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "ask away");
  await keys("Enter");
  await until("the first question", (s) => s.includes("? Target: Which build to clean?  1/3") && s.includes("› debug"));
  await Bun.sleep(400); // CONFIRM_DELAY
}

test.skipIf(!Bun.which("tmux"))("↑↓ enter picks, space toggles, Other… takes the composer's text; the last answer sends them all", async () => {
  await ask();
  await keys("Down", "Enter");
  await until("the second question", (s) => s.includes("? What runs after?  2/3") && s.includes("[ ] lint"));
  await Bun.sleep(400);
  await keys("Space", "Down", "Space", "Enter");
  await until("the third question", (s) => s.includes("? Output dir?  3/3") && s.includes("Other…"));
  await Bun.sleep(400);
  await keys("Up", "Enter");
  await until("the composer for the answer", (s) => s.includes("enter answer  esc back to the options"));
  tmux("send-keys", "-t", "tui", "-l", "secret-ish");
  await keys("Escape"); // back to the options: what was typed is gone, not left as the chat's draft
  await until("the options again", (s) => s.includes("Other…") && !s.includes("secret-ish"));
  await Bun.sleep(400);
  await keys("Enter");
  await until("an empty composer for the answer", (s) => s.includes("enter answer  esc back to the options") && !s.includes("secret-ish"));
  tmux("send-keys", "-t", "tui", "-l", "ot");
  await keys("Left", "Left", "Right"); // the field's cursor, not the chat tabs
  tmux("send-keys", "-t", "tui", "-l", "u");
  await keys("Enter");
  const s = await until("the answers", (s) => s.includes("⎿  release · lint, test · out") && s.includes("Going with release; lint, test; out."));
  expect(s).not.toContain("❯ out"); // not sent as a message
  await until("the composer back, empty", (s) => s.includes("› message (enter to send)"));
}, 30_000);

test.skipIf(!Bun.which("tmux"))("esc declines the questions (it does not interrupt)", async () => {
  await ask();
  await keys("Escape");
  const s = await until("declined", (s) => s.includes("⎿  declined") && s.includes("OK, I won't ask."));
  expect(s).not.toContain("interrupted by user");
}, 30_000);
