import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { until, keys, onPr42 } = tuiHarness();

// The mock's branch is 1 ahead and 2 behind its upstream: diverged; P pulls the 2 in, leaving 1 to push.
test.skipIf(!Bun.which("tmux"))("sync: a branch behind its upstream shows ↓N, P pulls it level", async () => {
  await onPr42("w");
  await until("the sync line", (s) => /sync: ↑1 ↓2 diverged: 1 to push, 2 to pull · fetched 5m/.test(s) && s.includes("→ origin/"));
  await keys("U");
  await until("push refused while diverged", (s) => s.includes("Diverged: pull first"));
  await keys("P");
  await until("the branch level with its upstream", (s) => /sync: ↑1 ↓0 1 to push/.test(s));
}, 30_000);
