import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, until, keys, launch: start, tuiCmd } = tuiHarness();
// Factory's and Views' labs on, in this file's own mock prefs (under TMPDIR).
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory", "views"] }));

// The mock's demo has two views: ENG-160's row shows their builds; v in a row's popup chooses between them.
test.skipIf(!Bun.which("tmux"))(
  "views: a row's glyphs; v with several views a chooser, its keys",
  async () => {
    start(tuiCmd(`TMPDIR=${home}`));
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "factory");
    await until("the palette row", (s) => s.includes("/factory"));
    await keys("Enter");
    await until("ENG-160's views", (s) => /ENG-160 .*◆ floorplan  ◌ graphify/.test(s));
    await keys("Down", "Enter"); // past the project's row: ENG-161, no view built yet
    await until("its popup", (s) => s.includes("v view"));
    await Bun.sleep(700); // a letter right after it opened is ignored
    await keys("v");
    await until(
      "the chooser",
      (s) =>
        s.includes("ENG-161 · views") &&
        /› floorplan\s+no build/.test(s) &&
        /graphify\s+no build/.test(s) &&
        s.includes("enter open · R rebuild · esc close"),
    );
    await keys("Escape");
    await until("the chooser closed", (s) => !s.includes("ENG-161 · views"));
  },
  30_000,
);
