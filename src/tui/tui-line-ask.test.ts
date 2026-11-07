import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// The demo's "line …" message: the chat asks the human as a factory line's builder does (factory_ask, DD-54).
test.skipIf(!Bun.which("tmux"))(
  "a line builder's question to the human: its card in the chat, the waiting mark, answered from the prompt",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "line ask");
    await keys("Enter");
    const s = await until(
      "the card",
      (s) =>
        s.includes("? asks you") &&
        s.includes("Keep the v1 CSV columns?") &&
        s.includes("untrusted text") &&
        s.includes("your answer to the line's question") &&
        s.includes("echo: line ask"),
    );
    expect(s).not.toContain("factory_ask (MCP)");
    expect(s).toMatch(/ ! add request logging │/); // its tab: the waiting mark
    tmux("send-keys", "-t", "tui", "-l", "Keep them.");
    await keys("Enter");
    const done = await until("the answer on the card", (s) => s.includes("? asked you") && s.includes("⎿  Keep them."));
    expect(done).not.toContain("❯ duckdock factory");
    expect(done).not.toMatch(/ ! add request logging │/);
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "a refused second ask: a failed row; the open question keeps the prompt (? mark) and gets the answer",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "line twice");
    await keys("Enter");
    const s = await until(
      "the card and the refused row",
      (s) => s.includes("? asks you") && s.includes("factory_ask (MCP)") && s.includes("echo: line twice"),
    );
    expect(s.split("? asks you").length - 1).toBe(1);
    expect(s).not.toContain("Or drop them?\n"); // no card of its own
    expect(s).toContain("? your answer to the line's question");
    tmux("send-keys", "-t", "tui", "-l", "Keep them.");
    await keys("Enter");
    await until("the answer on the open card", (s) => s.includes("? asked you") && s.includes("⎿  Keep them."));
  },
  30_000,
);

test.skipIf(!Bun.which("tmux"))(
  "a line question's options: listed numbered; a bare number answers with that option's label",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "line pick");
    await keys("Enter");
    await until(
      "the options",
      (s) =>
        s.includes("1. Keep them — v1 readers go on") &&
        s.includes("2. Drop legacy_id") &&
        s.includes("echo: line pick"),
    );
    tmux("send-keys", "-t", "tui", "-l", "2");
    await keys("Enter");
    await until("option 2's label as the answer", (s) => s.includes("? asked you") && s.includes("⎿  Drop legacy_id"));
  },
  30_000,
);
