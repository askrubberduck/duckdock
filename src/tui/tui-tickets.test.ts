import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { until, keys, onPr42 } = tuiHarness();

// T lists the project's tickets; → reads one (its page: meta, description, comments), esc goes back to the list. t on a branch
// that names no ticket says so.
test.skipIf(!Bun.which("tmux"))("→ in the tickets list reads the ticket; t without a ticket key says so", async () => {
  await onPr42("t");
  await until("the no-ticket notice", (s) => s.includes("This branch names no ticket."));
  await keys("T");
  await until("the tickets list", (s) => s.includes("New workspace from a ticket") && s.includes("ENG-142 Fix the login redirect loop"));
  await keys("Right");
  const s = await until("the ticket", (s) => s.includes("ENG-142 · In Progress") && s.includes("Seen on Safari too."));
  expect(s).toContain("priority High");
  expect(s).toContain("o open");
  await keys("Escape");
  await until("back to the list", (s) => s.includes("New workspace from a ticket") && !s.includes("Seen on Safari too."));
}, 30_000);
