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
writeFileSync(editor, `#!/bin/sh
cp "$1" "${home}/seen"
case $(cat "${home}/mode") in
  save) printf 'Fix the loop, edited\\n\\nNew body\\n' > "$1" ;;
  empty) : > "$1" ;;
  race) printf '{"ENG-142":{"title":"Theirs"}}' > "${home}/duckdock-mock/tracker.json"; printf 'Mine\\n\\nx\\n' > "$1" ;;
esac
`);
chmodSync(editor, 0o755);

async function page() {
  await until("the tickets list", (s) => s.includes("ENG-142 Fix the login redirect loop"));
  await keys("Right");
  const s = await until("the ticket", (s) => s.includes("ENG-142 · In Progress"));
  await Bun.sleep(450); // CONFIRM_DELAY
  return s;
}

// e (DD-77): the ticket as one file in $VISUAL on the host, the title first; saved, it is written; an empty file
// cancels; a ticket changed in the tracker meanwhile is not written, what changed said. l: a link added.
test.skipIf(!Bun.which("tmux"))("the ticket page edits in $VISUAL: saves, cancels on an empty file, stops on a tracker change; l links", async () => {
  mode("empty");
  await onPr42("T", `VISUAL=${editor}`);
  expect(await page()).toContain("e edit · m comment · v move · l link · t new ticket");
  await keys("e");
  await until("the cancel said", (s) => s.includes("Edit canceled: the file was empty"));
  expect(await Bun.file(join(home, "seen")).text()).toStartWith("Fix the login redirect loop\n\nKind: code\n"); // the title, then the description

  // each act reads the page again: the next one on it
  const again = async () => (await until("the page again", (s) => s.includes("ENG-142 · In Progress")), await Bun.sleep(450));
  await again();
  mode("save");
  await keys("e");
  await until("the save said", (s) => s.includes("Saved ENG-142"));
  await again();
  mode("race");
  await keys("e");
  await until("the stop said", (s) => s.includes("ENG-142 changed in the tracker since you opened it, nothing was written: title"));
  await again();
  await keys("l");
  await until("the links menu", (s) => s.includes("Links of ENG-142") && s.includes("+ blocked by…"));
  await keys("+ blocked", "Enter");
  await until("the key prompt", (s) => s.includes("ENG-142: Blocked by"));
  await keys("ENG-151", "Enter");
  await until("the link said", (s) => s.includes("Saved ENG-142"));
}, 45_000);
