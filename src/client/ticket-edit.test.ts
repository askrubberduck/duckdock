import { expect, test } from "bun:test";
import { bodyOf, changedSince, parseFile, saveTicket, splitBody, type EditOps } from "./ticket-edit.ts";
import type { Ticket, TicketView } from "../tickets.ts";

const tk = (key: string, extra: Partial<Ticket> = {}) => ({ key, title: `${key} title`, state: "Todo", category: "todo", url: "", tracker: "jira", updatedAt: "", ...extra }) as Ticket;
const BODY = "Intro line.\n\nKind: code\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Acceptance criteria\n- [ ] first\n- second\n\n## Notes\nkept too";
const view = (over: Partial<TicketView> = {}): TicketView => ({ ticket: tk("ENG-1", { title: "Old" }), body: BODY, comments: [], blockedBy: [tk("ENG-2")], related: [tk("ENG-3")], fetchedAt: 1, ...over });

test("the description splits into its Kind, its criteria and the rest; fenced code is the rest's", () => {
  const s = splitBody(BODY);
  expect(s.kind).toBe("code");
  expect(s.crits).toEqual(["first", "second"]);
  expect(s.rest).toBe("Intro line.\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Notes\nkept too");
});

test("saving rewrites only the Kind line and the criteria: the rest as it was, unchanged parts leave the body alone", () => {
  const s = splitBody(BODY);
  expect(bodyOf(BODY, s.kind, s.crits, s.rest)).toBe(BODY); // nothing changed: the tracker's text, byte for byte
  const next = bodyOf(BODY, "research", [...s.crits, " third ", ""], s.rest);
  expect(next).toBe(`Kind: research\n\n${s.rest}\n\n## Acceptance criteria\n- first\n- second\n- third`);
  expect(splitBody(next)).toEqual({ kind: "research", crits: ["first", "second", "third"], rest: s.rest });
  expect(bodyOf(BODY, "", [], s.rest)).toBe(s.rest); // no kind, no criteria: neither written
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
  const v = view(), { o, calls } = ops(view({ fetchedAt: 2 }));
  const r = await saveTicket(o, v, { title: " New ", body: "b", status: "s3", blockedBy: ["ENG-2", "eng-9"], related: [], unlink: ["ENG-5"] }, "git@x");
  expect(r).toEqual({ wrote: ["edit", "move", "unlink ENG-5", "unlink ENG-3", "blockedBy ENG-9"] });
  expect(calls).toEqual([
    ["view", "ENG-1", "git@x", true],
    ["edit", "ENG-1", { title: "New", body: "b" }, "git@x", { title: "Old", body: BODY }],
    ["move", "ENG-1", "s3", "git@x"],
    ["link", "ENG-1", { blockedBy: [], relates: [], unlink: ["ENG-5"] }, "git@x"],
    ["link", "ENG-1", { blockedBy: [], relates: [], unlink: ["ENG-3"] }, "git@x"],
    ["link", "ENG-1", { blockedBy: ["ENG-9"], relates: [], unlink: [] }, "git@x"],
  ]);
  const same = ops(view());
  expect(await saveTicket(same.o, v, { title: "Old", body: BODY })).toEqual({ wrote: [] });
  expect(same.calls.map((c) => c[0])).toEqual(["view"]);
});

test("save on a ticket changed in the tracker since it was read writes nothing and says what changed", async () => {
  const v = view(), now = view({ ticket: tk("ENG-1", { title: "Theirs", state: "Done" }), related: [] });
  const { o, calls } = ops(now);
  expect(await saveTicket(o, v, { title: "Mine", body: "x", status: "s1" })).toEqual({ changed: [
    { field: "title", was: "Old", now: "Theirs" }, { field: "state", was: "Todo", now: "Done" }, { field: "links", was: "~ ENG-3, ⊘ ENG-2", now: "⊘ ENG-2" },
  ] });
  expect(calls.map((c) => c[0])).toEqual(["view"]);
  expect(changedSince(v, { ...v, fetchedAt: 9 })).toEqual([]); // a later read alone is no change
});

test("the TUI's file: the first line the title, the rest the description; empty cancels; the editor's newline is no change", () => {
  expect(parseFile("  \n\n", "b")).toBeNull();
  expect(parseFile("T\n\nbody\n", "body")).toEqual({ title: "T", body: "body" });
  expect(parseFile("T2\n\nnew body\n", "body")).toEqual({ title: "T2", body: "new body\n" });
  expect(parseFile("only a title", "x")).toEqual({ title: "only a title", body: "" });
});
