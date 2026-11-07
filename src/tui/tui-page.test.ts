import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, screen, until, keys, launch: start, tuiCmd } = tuiHarness();
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory"] }));

// → on a /factory row opens its ticket page; the builder's question to the human is the needs-you bar, a answers it in
// place, and the bar goes once the line has the answer.
test.skipIf(!Bun.which("tmux"))(
  "the ticket page: the needs-you bar answered in place, gone after the answer",
  async () => {
    start(tuiCmd(`TMPDIR=${home}`));
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "factory");
    await until("the palette row", (s) => s.includes("/factory"));
    await keys("Enter");
    await until("the line", (s) => s.includes("ENG-166"));
    // one row at a time, each move seen before the next (a burst overshoots under load)
    const picked = (s: string) => /› (?:[^\s─] )?((?:ENG|FP)-\d+|── )/.exec(s)?.[1]; // past its state pip
    for (let n = 0; n < 30 && picked(screen()) !== "ENG-166"; n++) {
      const was = picked(screen());
      await keys("Down");
      await until("the next row picked", (s) => picked(s) !== was);
    }
    await until("its row picked", (s) => picked(s) === "ENG-166");
    await keys("Right");
    await until(
      "its page",
      (s) =>
        s.includes("▌needs you  The builder asks you: Should the export keep") &&
        s.includes("a Answer") &&
        s.includes("EXECUTION") &&
        s.includes("◌ Check"),
    );
    await Bun.sleep(700); // a letter right after it opened is ignored
    await keys("a");
    await until("the answer line", (s) => s.includes("drop `legacy_id`?─") && s.includes("enter save")); // its title: the path to it, cut from the left
    tmux("send-keys", "-t", "tui", "-l", "keep them");
    await keys("Enter");
    await until(
      "the page without the bar",
      (s) => s.includes("EXECUTION") && s.includes("ENG-166") && !s.includes("▌needs you"),
    );
  },
  30_000,
);
