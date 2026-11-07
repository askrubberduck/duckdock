import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { until, keys, onPr42 } = tuiHarness();

// The mock's branch is 2 behind its upstream; P pulls them in, level with it.
test.skipIf(!Bun.which("tmux"))(
  "sync: a branch behind its upstream shows ↓N, P pulls it level",
  async () => {
    await onPr42("w");
    await until("the sync line", (s) => /sync: ↑0 ↓2 2 to pull · fetched 5m/.test(s) && s.includes("→ origin/"));
    await keys("P");
    await until("the branch level with its upstream", (s) => /sync: ↑0 ↓0 up to date/.test(s));
  },
  30_000,
);
