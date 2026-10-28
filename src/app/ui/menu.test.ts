import { expect, test } from "bun:test";
import { ranked } from "./menu.tsx";

test("a pick list ranks a prefix over a word start over fuzzy, moving whole groups", () => {
  const items = [
    { id: "c", group: "chats", label: "add request logging" }, // fuzzy s-e-t
    { id: "a1", group: "actions", label: "Show / hide the dock" }, // fuzzy
    { id: "a2", group: "actions", label: "Settings" }, // prefix
    { id: "p", group: "projects", label: "Project settings: demo" }, // a word starts with it
  ];
  expect(ranked(items, "set").map((x) => x.id)).toEqual(["a2", "a1", "p", "c"]);
  expect(ranked(items, "")).toBe(items);
});
