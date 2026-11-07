import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// A ! shell's row: its spinner and age at the right and its output's last lines as they come; stopped, its end.
test.skipIf(!Bun.which("tmux"))("a running ! shell shows its output live, then how it ended", async () => {
  await fresh();
  await keys("C-k"); // an idle chat: a playing turn would scroll the row away
  tmux("send-keys", "-t", "tui", "-l", "Fix the login redirect loop");
  await until("the idle chat in the palette", (s) => /│› .*Fix the login redirect loop/.test(s));
  await keys("Enter");
  await until("the chat", (s) => s.includes("The duck is listening"));
  await keys("Enter"); // from its row: the composer
  await until("its composer", (s) => s.includes("message (enter to send)"));
  tmux("send-keys", "-t", "tui", "-l", "!sleep 30");
  await until("the typed command", (s) => s.includes("│ ! sleep 30"));
  await Bun.sleep(300);
  await keys("Enter");
  const s = await until(
    "the live output",
    (s) => /! sleep 30\s{20,}\S \d+s/.test(s) && /⎿  tick \d+.*\n.*  tick \d+/.test(s),
  );
  expect(s).not.toContain("running");
  await keys("Escape");
  await until("its end", (s) => /! sleep 30\s+✕ killed · \d/.test(s) && !/tick \d/.test(s));
});
