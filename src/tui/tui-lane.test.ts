import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// A ticket's chat (mock: f00e builds ENG-166, which asks the human): the pin as an inverted line with its needs-you;
// ^a opens the answer, and once answered the pin no longer asks.
test.skipIf(!Bun.which("tmux"))(
  "the ticket pin in a chat; ^a answers its needs-you",
  async () => {
    await fresh();
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "Review the session cookie flags");
    await until("the chat in the palette", (s) =>
      /›   demo › Fix the login redirect loop › Review the session/.test(s),
    );
    await keys("Enter");
    await until("the pin", (s) => /ENG-166 fix it\s+●◉○○○○○○\s+needs you: a question to you {2}\^a/.test(s));
    await keys("C-a");
    await until("the answer field", (s) => s.includes("ENG-166: Should the export keep the v1 CSV columns"));
    tmux("send-keys", "-t", "tui", "-l", "Drop legacy_id.");
    await keys("Enter");
    await until(
      "the pin without needs-you",
      (s) => /ENG-166 fix it\s+●◉○○○○○○/.test(s) && !s.includes("needs you: a question to you"),
    );
  },
  30_000,
);

// ^a on a dispute (mock: f00f builds ENG-167) gives /factory's block (views.tsx Dispute): its criterion, the builder's
// why and the inspector's evidence, then keep or drop.
test.skipIf(!Bun.which("tmux"))(
  "^a on a builder's dispute: /factory's dispute block, its evidence too",
  async () => {
    await fresh();
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "CSV speed");
    await until("the chat in the palette", (s) => /›   demo › Fix the login redirect loop › CSV speed/.test(s));
    await keys("Enter");
    await until("the pin", (s) => /ENG-167 .*needs you: .*\^a/.test(s));
    await keys("C-a");
    await until(
      "the dispute's block",
      (s) =>
        s.includes("│ ⚖ The builder disputes c2") &&
        s.includes("speed is another ticket") &&
        s.includes("timed 1.8 s on the fixture") &&
        s.includes("k Keep · d Drop the criterion"),
    );
  },
  30_000,
);
