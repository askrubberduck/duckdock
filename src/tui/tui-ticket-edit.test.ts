import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, until, keys, onPr42 } = tuiHarness();
// $VISUAL: a script doing what <home>/mode says to the ticket's file; race also changes the ticket in the (mock)
// tracker meanwhile, as someone else would.
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
const mode = (m: string) => writeFileSync(join(home, "mode"), m);
const editor = join(home, "edit.sh");
writeFileSync(
  editor,
  `#!/bin/sh
cp "$1" "${home}/seen"
case $(cat "${home}/mode") in
  save) printf 'Fix the loop, edited\\n\\nNew body\\n' > "$1" ;;
  empty) : > "$1" ;;
  race) printf '{"ENG-142":{"title":"Theirs"}}' > "${home}/duckdock-mock/tracker.json"; printf 'Mine\\n\\nx\\n' > "$1" ;;
esac
`,
);
chmodSync(editor, 0o755);

const HINT = "e edit · m comment · v move · l link · t new ticket";
const onPage = (s: string) => s.includes("ENG-142 · In Progress") && s.includes(HINT);
// The page drawn whole, footer and all. A key in its first CONFIRM_DELAY is ignored, and a page read again may
// replace the one on screen any moment: press sends k again until ok shows (each act here is safe to repeat).
async function page() {
  await until("the tickets list", (s) => s.includes("ENG-142 Fix the login redirect loop"));
  await keys("Right");
  await until("the ticket", onPage);
}
async function press(k: string, what: string, ok: (s: string) => boolean) {
  for (let n = 0; ; n++) {
    await until("the page", onPage);
    await Bun.sleep(450); // CONFIRM_DELAY
    await keys(k);
    try {
      return await until(what, ok, 3000);
    } catch (e) {
      if (n >= 3) throw e;
    }
  }
}

// e (DD-77): the ticket as one file in $VISUAL on the host, the title first; saved, it is written; an empty file
// cancels; a ticket changed in the tracker meanwhile is not written, what changed said. l: a link added.
test.skipIf(!Bun.which("tmux"))(
  "the ticket page edits in $VISUAL: saves, cancels on an empty file, stops on a tracker change; l links",
  async () => {
    mode("empty");
    await onPr42("T", `VISUAL=${editor}`);
    await page();
    await press("e", "the cancel said", (s) => s.includes("Edit canceled: the file was empty"));
    expect(await Bun.file(join(home, "seen")).text()).toStartWith("Fix the login redirect loop\n\nKind: code\n"); // the title, then the description
    mode("save");
    await press("e", "the save said", (s) => s.includes("Saved ENG-142"));
    mode("race");
    await press("e", "the stop said", (s) =>
      s.includes("ENG-142 changed in the tracker since you opened it, nothing was written: title"),
    );
    await press("l", "the links menu", (s) => s.includes("Links of ENG-142") && s.includes("+ blocked by…"));
    await keys("+ blocked", "Enter");
    await until("the key prompt", (s) => s.includes("ENG-142: Blocked by"));
    await keys("ENG-151", "Enter");
    await until("the link said", (s) => s.includes("Saved ENG-142"));
  },
  45_000,
);
