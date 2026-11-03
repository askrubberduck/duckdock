import { test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tuiHarness } from "./tui-harness.ts";

const { home, tmux, until, keys, launch: start, tuiCmd } = tuiHarness();
// Factory's lab on, in this file's own mock prefs (under TMPDIR).
mkdirSync(join(home, "duckdock-mock"), { recursive: true });
writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory"] }));
const launch = () => start(tuiCmd(`TMPDIR=${home}`));

// The demo's line (mock: local's demo project): /factory lists it by project; its waiting item asks the human.
test.skipIf(!Bun.which("tmux"))("/factory: the line by project; a waiting item queued again", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the line", (s) => /── demo · local[^─]* ──\s+Halt/.test(s) && /ENG-161\s+needs you\s+12 \$3\.10 4\/5\s+no commits after 2 retries/.test(s) && /ENG-169\s+inspecting\s+7 \$1\.60 4\/5/.test(s) && s.includes("ENG-160") && s.includes("draft PR") && /ENG-158#2\s+merged/.test(s));
  await keys("Down", "Down", "Enter"); // past the project's row and ENG-160
  await until("its question", (s) => s.includes("ENG-161: no commits after 2 retries") && s.includes("q Queue again · p To PR · d Drop"));
  await Bun.sleep(700); // a letter right after it opened is ignored
  await keys("q");
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("queued", (s) => /ENG-161\s+queued\s+12 \$3\.10 4\/5\s+by the user/.test(s));
  // a running item shows its question; s stops it
  await until("its ask", (s) => /ENG-163\s+working\s+3 .*\? Keep the old \/login/.test(s));
  await keys("Down", "Down", "Down", "Down", "Down", "Enter");
  await until("its stop", (s) => s.includes("ENG-163: ? Keep the old") && s.includes("s Stop"));
  await Bun.sleep(700);
  await keys("s");
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("stopped", (s) => /ENG-163\s+needs you\s+3 .*stopped by the user/.test(s));
}, 30_000);

// The gate: a proposal's row shows its source and why it waits; g on it lets it go.
test.skipIf(!Bun.which("tmux"))("/factory: a proposed item's row; g lets it go", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  const open = async () => {
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "factory");
    await until("the palette row", (s) => s.includes("/factory"));
    await keys("Enter");
  };
  await open();
  await until("the proposal", (s) => /FP-1\s+proposed\s+0 \$0\.00\s+from ENG-163 · no auto rule matches/.test(s));
  await keys("Down", "Down", "Down", "Down", "Down", "Down", "Down", "Enter"); // past the project's row and six items
  await until("its verdicts", (s) => s.includes("FP-1: Extract the session store") && s.includes("g Go · k Kill"));
  await Bun.sleep(700); // a letter right after it opened is ignored
  await keys("g");
  await open();
  await until("queued", (s) => /FP-1\s+queued\s+0 \$0\.00/.test(s));
}, 30_000);

// A delivered document: its row shows its kind; enter shows the whole document; a accepts it.
test.skipIf(!Bun.which("tmux"))("/factory: a delivered research item's row; a accepts it", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  const open = async () => {
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "factory");
    await until("the palette row", (s) => s.includes("/factory"));
    await keys("Enter");
  };
  await open();
  await until("the document", (s) => /ENG-164\s+delivered\s+2 \$0\.90 research/.test(s));
  await keys("Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Enter"); // past the project's row and seven items
  await until("its document and verdicts", (s) => s.includes("ENG-164: Document delivered") && s.includes("Cache the lookup per request.") && s.includes("p95 login: 840 ms") && s.includes("a Accept · r Reject"));
  await Bun.sleep(700); // a letter right after it opened is ignored
  await keys("a");
  await open();
  await until("accepted", (s) => /ENG-164\s+accepted\s+2 \$0\.90 research/.test(s));
}, 30_000);

// Links: a waiting item's row says what it waits for (its reason); one whose blockers cleared, what it came after.
test.skipIf(!Bun.which("tmux"))("/factory: a blocked item's row, and one after its blocker", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the links", (s) => /ENG-162\s+queued\s+0 \$0\.00\s+after ENG-157/.test(s) && /ENG-165\s+queued\s+0 \$0\.00\s+waits for ENG-160 \(pr\)/.test(s));
}, 30_000);

// A builder's question: its row says whom it asks.
test.skipIf(!Bun.which("tmux"))("/factory: an asking item's row", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the asking row", (s) => /ENG-166\s+working\s+4 \$0\.80\s+asks you/.test(s));
}, 30_000);

// A builder's dispute and a role's acceptance under role+report: each row says so.
test.skipIf(!Bun.which("tmux"))("/factory: a disputing item's row and a role-accepted one's", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the dispute and report rows", (s) => /ENG-167\s+working\s+5 \$1\.10\s+disputes c2/.test(s) && /ENG-168\s+accepted\s+3 \$0\.70 plan\s+accepted by architect/.test(s));
  // the dispute's choice: its criterion, the builder's why and the inspector's evidence, before keep or drop
  await keys(...Array(11).fill("Down"), "Enter"); // past the project's row and ten items
  await until("the dispute's facts", (s) => s.includes("The builder disputes c2") && s.includes("the export runs under 1 s for 10k rows") && s.includes("untrusted")
    && s.includes("speed is another ticket") && s.includes("timed 1.8 s on the fixture") && s.includes("k Keep · d Drop the criterion"));
}, 30_000);

// The product's decision on a proposal: its row's reason says so (a blocked one names the watch); y confirms it (factory.confirm).
test.skipIf(!Bun.which("tmux"))("/factory: a proposal's row with the product's decision; y confirms it", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  const open = async () => {
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "factory");
    await until("the palette row", (s) => s.includes("/factory"));
    await keys("Enter");
  };
  await open();
  await until("the decisions", (s) => /FP-2\s+proposed\s+0 \$0\.00\s+from ENG-163 · product suggests go/.test(s) && s.includes("product go blocked by the watch (journal)"));
  await keys(...Array(13).fill("Down"), "Enter"); // past the project's row and twelve items
  await until("its verdicts", (s) => s.includes("FP-2: Extract the cookie parser") && s.includes("y Confirm · n No · g Go · k Kill"));
  await Bun.sleep(700); // a letter right after it opened is ignored
  await keys("y");
  await open();
  await until("confirmed", (s) => s.includes("by the user (product:pm)")); // a go as the human's own
}, 30_000);

// The watch's admission on the project's row: admitted k/n (the demo's 9/10 eval).
test.skipIf(!Bun.which("tmux"))("/factory: the project's row shows its watch's admission", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the admission", (s) => /── demo · local · watch admitted 9\/10 ──\s+Halt/.test(s));
}, 30_000);

// Its lab turned off elsewhere (the app writes the same prefs file): the open line, and a popup it opened, close.
test.skipIf(!Bun.which("tmux"))("/factory closes once its lab is turned off elsewhere", async () => {
  launch();
  await until("the workspaces", (s) => s.includes("Request logging"));
  await keys("C-k");
  tmux("send-keys", "-t", "tui", "-l", "factory");
  await until("the palette row", (s) => s.includes("/factory"));
  await keys("Enter");
  await until("the line", (s) => /── demo · local[^─]* ──\s+Halt/.test(s));
  await keys("Down", "Down", "Enter");
  await until("its question", (s) => s.includes("q Queue again · p To PR · d Drop"));
  writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: [] }));
  try {
    await until("closed", (s) => !s.includes("q Queue again") && !/── demo · local[^─]* ──\s+Halt/.test(s));
  } finally {
    writeFileSync(join(home, "duckdock-mock", "prefs.json"), JSON.stringify({ labs: ["factory"] }));
  }
}, 30_000);
