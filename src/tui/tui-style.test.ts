import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, fresh } = tuiHarness();

// /host: the host's writing style row; enter cycles it (STYLES), saved to the host's settings.
test.skipIf(!Bun.which("tmux"))(
  "the host popup's writing style: askrubberduck by default, enter turns it to none and back",
  async () => {
    await fresh();
    tmux("send-keys", "-t", "tui", "-l", "/host");
    await keys("Enter");
    await until("the style row", (s) => s.includes("Writing style: askrubberduck · Short, plain sentences"));
    tmux("send-keys", "-t", "tui", "-l", "Writing"); // the filter: its row alone
    await keys("Enter");
    await until("none", (s) => s.includes("Writing style: None · The agent's own style"));
    await keys("Escape", "Escape");
    tmux("send-keys", "-t", "tui", "-l", "/host");
    await keys("Enter");
    await until("still none, read back from the host", (s) => s.includes("Writing style: None"));
  },
  30_000,
);
