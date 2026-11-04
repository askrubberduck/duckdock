import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, screen, until, keys, launch: start, tuiCmd } = tuiHarness();
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory"] }));

// → on a /factory row opens its ticket page; the builder's question to the human is the needs-you bar, a answers it in
// place, and the bar goes once the line has the answer.
test.skipIf(!Bun.which("tmux"))("the ticket page: the needs-you bar answered in place, gone after the answer", async () => {
  start(tuiCmd(`TMPDIR=${home}`));
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the line", (s) => s.includes("ENG-166"));
  for (let n = 0; n < 30 && !/› ENG-166/.test(screen()); n++) await keys("Down");
  await until("its row picked", (s) => /› ENG-166/.test(s));
  await keys("Right");
  await until("its page", (s) => s.includes("▌needs you  The builder asks you: Should the export keep") && s.includes("a Answer") && s.includes("EXECUTION") && s.includes("◌ Check"));
  await Bun.sleep(700); // a letter right after it opened is ignored
  await keys("a");
  await until("the answer line", (s) => s.includes("Question"));
  tmux("send-keys", "-t", "tui", "-l", "keep them");
  await keys("Enter");
  await until("the page without the bar", (s) => s.includes("EXECUTION") && s.includes("ENG-166") && !s.includes("▌needs you"));
}, 30_000);
