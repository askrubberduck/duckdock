import { expect, test } from "bun:test";
import { bodyOf, changedSince, parseFile, saveTicket, splitBody, type EditOps } from "./ticket-edit.ts";
import type { Ticket, TicketView } from "../tickets.ts";

const tk = (key: string, extra: Partial<Ticket> = {}) =>
  ({
    key,
    title: `${key} title`,
    state: "Todo",
    category: "todo",
    url: "",
    tracker: "jira",
    updatedAt: "",
    ...extra,
  }) as Ticket;
const BODY =
  "Intro line.\n\nKind: code\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Acceptance criteria\n- [ ] first\n- second\n\n## Notes\nkept too";
const view = (over: Partial<TicketView> = {}): TicketView => ({
  ticket: tk("ENG-1", { title: "Old" }),
  body: BODY,
  comments: [],
  blockedBy: [tk("ENG-2")],
  related: [tk("ENG-3")],
  fetchedAt: 1,
  ...over,
});

test("the description splits into its Kind, its criteria and the rest; fenced code is the rest's", () => {
  const s = splitBody(BODY);
  expect(s.kind).toBe("code");
  expect(s.crits).toEqual(["first", "second"]);
  expect(s.rest).toBe(
    "Intro line.\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Notes\nkept too",
  );
});

test("saving rewrites only the Kind line and the criteria: every other line as it was, unchanged parts leave the body alone", () => {
  const s = splitBody(BODY);
  expect(bodyOf(BODY, s.kind, s.crits, s.rest)).toBe(BODY); // nothing changed: the tracker's text, byte for byte
  // a change: Kind first, the criteria a closing "## Acceptance criteria" list, every other line between as it was
  expect(bodyOf(BODY, "research", s.crits, s.rest)).toBe(
    `Kind: research\n\n${s.rest}\n\n## Acceptance criteria\n- [ ] first\n- second`,
  );
  expect(bodyOf(BODY, "code", [...s.crits, " third ", ""], s.rest)).toBe(
    `Kind: code\n\n${s.rest}\n\n## Acceptance criteria\n- first\n- second\n- third`,
  );
  // hard breaks, blank-line runs, trailing spaces and unchanged criteria's own lines (a continuation) stay
  const odd =
    "Paragraph with hard break.  \nnext\n\n\n\nKind: code\n\n## Acceptance criteria\n- one\n  continued here\n- two\n\n## Notes\nkept  \n";
  expect(splitBody(odd).rest).toBe("Paragraph with hard break.  \nnext\n\n\n\n## Notes\nkept  ");
  expect(bodyOf(odd, "research", splitBody(odd).crits, splitBody(odd).rest)).toBe(
    "Kind: research\n\nParagraph with hard break.  \nnext\n\n\n\n## Notes\nkept  \n\n## Acceptance criteria\n- one\n  continued here\n- two\n",
  );
  // a bold label heading becomes the closing "## Acceptance criteria"
  const bold = "Intro\n\n**Acceptance criteria:**\n- a\n\nNotes";
  expect(bodyOf(bold, "", ["b"], splitBody(bold).rest)).toBe("Intro\n\nNotes\n\n## Acceptance criteria\n- b");
  // none there: Kind first, criteria last; emptied: removed with their blank line
  expect(bodyOf("Just text.", "code", ["a"], "Just text.")).toBe(
    "Kind: code\n\nJust text.\n\n## Acceptance criteria\n- a",
  );
  expect(bodyOf("Kind: code\n\nText.\n\n## Acceptance criteria\n- a", "", [], "Text.")).toBe("Text.");
  // the rest edited: written anew, the rest as typed
  expect(bodyOf(BODY, "research", ["x"], "New text.  ")).toBe(
    "Kind: research\n\nNew text.  \n\n## Acceptance criteria\n- x",
  );
});

function ops(now: TicketView) {
  const calls: unknown[][] = [];
  const o: EditOps = {
    view: async (...a) => (calls.push(["view", ...a]), now),
    edit: async (...a) => void calls.push(["edit", ...a]),
    move: async (...a) => void calls.push(["move", ...a]),
    link: async (...a) => void calls.push(["link", ...a]),
  };
  return { o, calls };
}

test("save: one edit for title and description, a move, a link per change; nothing for unchanged parts", async () => {
  const v = view(),
    { o, calls } = ops(view({ fetchedAt: 2 }));
  const r = await saveTicket(
    o,
    v,
    {
      title: " New ",
      body: "b",
      status: "s3",
      links: { blockedBy: ["ENG-2", "eng-9"], related: [], blocks: ["ENG-7"] },
    },
    "git@x",
  );
  expect(r).toEqual({ wrote: ["edit", "move", "unlink ENG-3", "blockedBy ENG-9", "blocks ENG-7"] });
  expect(calls).toEqual([
    ["view", "ENG-1", "git@x", true],
    ["edit", "ENG-1", { title: "New", body: "b" }, "git@x", { title: "Old", body: BODY }],
    ["move", "ENG-1", "s3", "git@x"],
    ["link", "ENG-1", { blockedBy: [], relates: [], unlink: ["ENG-3"] }, "git@x"],
    ["link", "ENG-1", { blockedBy: ["ENG-9"], relates: [], unlink: [] }, "git@x"],
    ["link", "ENG-7", { blockedBy: ["ENG-1"], relates: [], unlink: [] }, "git@x"], // it blocks ENG-7: ENG-7 is blocked by it
  ]);
  const same = ops(view());
  expect(await saveTicket(same.o, v, { title: "Old", body: BODY })).toEqual({ wrote: [] });
  expect(same.calls.map((c) => c[0])).toEqual(["view"]);
});

test("removing one of two relations to a ticket keeps the other: unlink takes both, the kept one is made again", async () => {
  const v = view({ blockedBy: [tk("ENG-2")], related: [tk("ENG-2")] }),
    { o, calls } = ops(v);
  expect(
    await saveTicket(o, v, { title: "Old", body: BODY, links: { blockedBy: [], related: ["ENG-2"], blocks: [] } }),
  ).toEqual({ wrote: ["unlink ENG-2", "related ENG-2"] });
  expect(calls.slice(1)).toEqual([
    ["link", "ENG-1", { blockedBy: [], relates: [], unlink: ["ENG-2"] }, undefined],
    ["link", "ENG-1", { blockedBy: [], relates: ["ENG-2"], unlink: [] }, undefined],
  ]);
});

test("save on a ticket changed in the tracker since it was read writes nothing and says what changed", async () => {
  const v = view(),
    now = view({ ticket: tk("ENG-1", { title: "Theirs", state: "Done" }), related: [] });
  const { o, calls } = ops(now);
  expect(await saveTicket(o, v, { title: "Mine", body: "x", status: "s1" })).toEqual({
    changed: [
      { field: "title", was: "Old", now: "Theirs" },
      { field: "state", was: "Todo", now: "Done" },
      { field: "links", was: "~ ENG-3, ⊘ ENG-2", now: "⊘ ENG-2" },
    ],
  });
  expect(calls.map((c) => c[0])).toEqual(["view"]);
  expect(changedSince(v, { ...v, fetchedAt: 9 })).toEqual([]); // a later read alone is no change
});

test("the TUI's file: the first line the title, the rest the description; empty cancels; the editor's newline is no change", () => {
  expect(parseFile("  \n\n", "b")).toBeNull();
  expect(parseFile("T\n\nbody\n", "body")).toEqual({ title: "T", body: "body" });
  expect(parseFile("T2\n\nnew body\n", "body")).toEqual({ title: "T2", body: "new body\n" });
  expect(parseFile("only a title", "x")).toEqual({ title: "only a title", body: "" });
});
