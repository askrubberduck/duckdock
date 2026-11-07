import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

test.skipIf(!Bun.which("tmux"))(
  "the model menu cycles the chat's agent options in place: values, then back to the default",
  async () => {
    await fresh();
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "model");
    await until("the model action", (s) => s.includes("/model│"));
    await keys("Enter");
    await until(
      "the option rows",
      (s) => s.includes("Agent: default") && s.includes("Output style: default (default)"),
    );
    await keys("Down", "Down", "Down", "Enter");
    await until("the first agent", (s) => s.includes("Agent: code-reviewer"));
    await keys("Enter");
    await until("the next one", (s) => s.includes("Agent: Explore"));
    await keys("Enter");
    await until("back to the default", (s) => s.includes("Agent: default"));
  },
  30_000,
);
