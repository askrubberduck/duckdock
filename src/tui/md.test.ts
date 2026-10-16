import { expect, test } from "bun:test";
import type { TextChunk } from "@opentui/core";
import { diffText, tableText } from "./md.ts";
import { C } from "./views.tsx";

const cell = (text: string) => [{ __isChunk: true, text } as TextChunk];
const plain = (cs: TextChunk[]) => cs.map((c) => c.text).join("");

test("a table is padded, one line per row, ruled under the header only", () => {
  const rows = [["тип", "n"], ["a", "1"], ["bb", "22"]].map((r) => r.map(cell));
  expect(plain(tableText(rows, [null, "right"], C)).split("\n")).toEqual([
    "┌─────┬────┐",
    "│ тип │  n │",
    "├─────┼────┤",
    "│ a   │  1 │",
    "│ bb  │ 22 │",
    "└─────┴────┘",
  ]);
});

test("a diff fence colours + and - lines but not the file headers", () => {
  const cs = diffText("--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same", C);
  expect(cs.filter((c) => c.bg).map((c) => c.text)).toEqual(["-old", "+new"]);
  expect(plain(cs)).toBe("--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same");
});
