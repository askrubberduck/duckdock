import { expect, test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { until, keys, onPr42 } = tuiHarness();

// T lists the project's tickets; → reads one (its page: meta, description, comments), esc goes back to the list. t on a branch
// that names no ticket says so.
test.skipIf(!Bun.which("tmux"))(
  "→ in the tickets list reads the ticket; t without a ticket key says so",
  async () => {
    await onPr42("t");
    await until("the no-ticket notice", (s) => s.includes("This branch names no ticket."));
    await keys("T");
    await until(
      "the tickets list",
      (s) => s.includes("New workspace from a ticket") && s.includes("ENG-142 Fix the login redirect loop"),
    );
    await keys("Right");
    const s = await until(
      "the ticket",
      (s) => s.includes("ENG-142 · In Progress") && s.includes("Seen on Safari too."),
    );
    expect(s).toContain("priority High");
    expect(s).toContain("o open");
    await keys("Escape");
    await until(
      "back to the list",
      (s) => s.includes("New workspace from a ticket") && !s.includes("Seen on Safari too."),
    );
  },
  30_000,
);

// The ticket page's own acts (DD-62): m a comment, v a move to one of the tracker's statuses (a menu, every one), t a new
// ticket (title, description, epic: this one by default); each said on the notice line.
test.skipIf(!Bun.which("tmux"))(
  "the ticket page comments, moves and creates",
  async () => {
    await onPr42("T");
    await until("the tickets list", (s) => s.includes("ENG-142 Fix the login redirect loop"));
    await keys("Right");
    const page = await until("the ticket", (s) => s.includes("ENG-142 · In Progress"));
    expect(page).toContain("e edit · m comment · v move · l link · t new ticket");
    await Bun.sleep(450); // CONFIRM_DELAY
    await keys("m");
    await until("the comment prompt", (s) => s.includes("Comment on ENG-142"));
    await keys("on it");
    await keys("Enter");
    await until("the comment said", (s) => s.includes("Commented on ENG-142"));
    await until("the page again", (s) => s.includes("ENG-142 · In Progress"));
    await Bun.sleep(450);
    await keys("v");
    const menu = await until(
      "the statuses",
      (s) => s.includes("Move ENG-142 to") && s.includes("Todo") && s.includes("Done"),
    );
    expect(menu).not.toMatch(/In Progress\s+started/); // the current one not offered
    await keys("Done"); // a menu: every status reachable by typing, none cut off
    await keys("Enter");
    await until("the move said", (s) => s.includes("ENG-142 → Done"));
    await until("the page again", (s) => s.includes("ENG-142 · In Progress")); // the mock's view stays
    await Bun.sleep(450);
    await keys("t");
    await until("the title prompt", (s) => s.includes("New ticket: title"));
    await keys("Follow-up");
    await keys("Enter");
    await until("the description prompt", (s) => s.includes("New ticket: description"));
    await keys("Enter");
    const parent = await until("the epic prompt", (s) => s.includes("New ticket: epic"));
    expect(parent).toContain("ENG-142"); // this one unless changed
    await keys("Enter");
    await until("the new ticket said", (s) => /Created ENG-2\d\d/.test(s));
  },
  30_000,
);
