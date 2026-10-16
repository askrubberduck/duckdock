import { expect, test } from "bun:test";
import { changeOf, readLines, toolArg, toolLabel } from "./tools.ts";

const show = (ls: { k: string; n: number; s: string }[]) => ls.map((l) => `${l.n || ""}${l.k}${l.s}`);

test("an MCP tool reads as server - tool (MCP) with its arguments", () => {
  expect(toolLabel("mcp__github__get_pull_request")).toBe("github - get_pull_request (MCP)");
  expect(toolLabel("Bash")).toBe("Bash");
  expect(toolArg("mcp__gh__x", { repo: "d", n: 1 })).toBe('repo: "d", n: 1');
  expect(toolArg("Bash", { command: "ls" })).toBe("ls");
});

test("an Edit diffs old_string against new_string by line, numbered from a cat -n result", () => {
  const ch = changeOf("Edit", { file_path: "a.ts", old_string: "a\n\nb", new_string: "a\nx\n\nc" }, "    10\ta\n    11\tx")!;
  expect([ch.path, ch.add, ch.del]).toEqual(["a.ts", 2, 1]);
  expect(show(ch.lines)).toEqual(["10 a", "11+x", "12 ", "12-b", "13+c"]);
  expect(show(changeOf("Edit", { old_string: "a\nb", new_string: "a\nc" })!.lines)).toEqual([" a", "-b", "+c"]);
});

test("MultiEdit, Write and codex's unified diff; other tools have no change", () => {
  expect(changeOf("MultiEdit", { edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "" }] })!.lines.map((l) => l.k).join("")).toBe("-+-+");
  expect(show(changeOf("Write", { file_path: "w", content: "x\ny\n" })!.lines)).toEqual(["1 x", "2 y"]);
  const cx = changeOf("Edit", { changes: [{ path: "p.ts", kind: "update" }] }, "--- a/p.ts\n+++ b/p.ts\n@@ -4,2 +4,2 @@\n k\n-o\n+n")!;
  expect([cx.path, show(cx.lines)]).toEqual(["p.ts", ["4 k", "5-o", "5+n"]]);
  expect(changeOf("Bash", { command: "ls" })).toBeNull();
});

test("Read counts numbered lines", () => {
  expect(readLines("     1→a\n     2→b\n<system-reminder>x</system-reminder>")).toBe(2);
  expect(readLines("plain\ntext\n")).toBe(2);
});
