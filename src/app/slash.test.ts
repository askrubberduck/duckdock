import { expect, test } from "bun:test";
import { slashMatches } from "./slash.tsx";

test("slash popup: prefix matches before substring ones, first of a name wins, closed once a space is typed", () => {
  const c = (name: string, description = "") => ({ name, description });
  const cmds = [c("review"), c("compact", "ours"), c("pr-comments"), c("compact", "agent's"), c("init")];
  expect(slashMatches(cmds, "/")?.map((x) => x.name)).toEqual(["review", "compact", "pr-comments", "init"]);
  expect(slashMatches(cmds, "/Co")).toEqual([c("compact", "ours"), c("pr-comments")]);
  expect(slashMatches(cmds, "/zz")).toEqual([]);
  expect(slashMatches(cmds, "/compact ")).toBeNull();
  expect(slashMatches(cmds, "hi /co")).toBeNull();
});
