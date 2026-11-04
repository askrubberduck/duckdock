import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// The demo's "line …" message: the chat asks the human as a factory line's builder does (factory_ask, DD-54).
test.skipIf(!Bun.which("tmux"))("a line builder's question to the human: its card in the chat, the waiting mark, answered from the prompt", async () => {
  await fresh();
  tmux("send-keys", "-t", "tui", "-l", "line ask");
  await keys("Enter");
  const s = await until("the card", (s) => s.includes("? asks you") && s.includes("Keep the v1 CSV columns?") && s.includes("untrusted text") && s.includes("your answer to the line's question") && s.includes("echo: line ask"));
  expect(s).not.toContain("factory_ask (MCP)");
  expect(s).toMatch(/ ! add request logging │/); // its tab: the waiting mark
  tmux("send-keys", "-t", "tui", "-l", "Keep them.");
  await keys("Enter");
  const done = await until("the answer on the card", (s) => s.includes("? asked you") && s.includes("⎿  Keep them."));
  expect(done).not.toContain("❯ duckdock factory");
  expect(done).not.toMatch(/ ! add request logging │/);
}, 30_000);
