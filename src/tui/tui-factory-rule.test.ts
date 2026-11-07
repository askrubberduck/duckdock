// /factory under [factory.merge] and [factory.release] (mock: local's demo project): a pr row's a accepts its sha, an
// escaped one blocking the release settles, the project's Sign off release row signs the candidate; the waits in the rows.
import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, until, keys, screen, launch: start, tuiCmd } = tuiHarness();
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory"] }));
const launch = () => start(tuiCmd(`TMPDIR=${home}`));
const open = async () => {
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
};
const to = async (re: RegExp) => {
  for (let i = 0; i < 30 && !re.test(screen()); i++) await keys("Down");
  await keys("Enter");
};

test.skipIf(!Bun.which("tmux"))(
  "/factory: Accept a pr row's sha, Settle an escaped one, Sign off the release",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Request logging"));
    await open();
    await until(
      "the waits",
      (s) => /ENG-160\s+\S+ .*merge waits for M6/.test(s) && s.includes("Sign off release a81f3c9e5d2b"),
    );
    await to(/› \S+ ENG-160 /);
    await until("its choice", (s) => s.includes("a Accept 7c41d0e2a9b8"));
    await Bun.sleep(700); // a letter right after it opened is ignored
    await keys("a");
    await until("back to the line", (s) => s.includes("palette › Factory"));
    await until("accepted", (s) => /ENG-160\s+\S+ .*accepted at 7c41d0e2a9b8/.test(s));
    await to(/› \S+ ENG-159 /);
    await until("its choice", (s) => s.includes("s Settle"));
    await Bun.sleep(700);
    await keys("s");
    await until("back to the line", (s) => s.includes("palette › Factory"));
    await to(/›\s+Sign off release/);
    await until(
      "signed",
      (s) => !s.includes("Sign off release") && /ENG-158#2\s+\S+ .*release ready at a81f3c9e5d2b/.test(s),
    );
  },
  30_000,
);

// The project's watch and decide, a row under its items; enter on it picks one, then its model (Off, TypeSafe, the loadout's
// claude), as the app's pickers (settings.setLocal).
test.skipIf(!Bun.which("tmux"))(
  "/factory: enter on a project's models row sets its decide model",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Request logging"));
    await open();
    await to(/›\s+watch off \(admitted 9\/10\) · decide off/);
    await until("which", (s) => s.includes("w Watch · d Decide"));
    await Bun.sleep(700); // a letter right after it opened is ignored
    await keys("d");
    await until(
      "the models",
      (s) => s.includes("o Off · t TypeSafe (jev-latest) · 1 claude opus") && !s.includes("2 claude"),
    );
    await Bun.sleep(700);
    await keys("t");
    await until("back to its choice", (s) => s.includes("w Watch · d Decide"));
    await keys("Escape"); // the line
    await until("set", (s) => s.includes("watch off (admitted 9/10) · decide typesafe"));
  },
  30_000,
);
