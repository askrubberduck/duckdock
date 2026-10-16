import { expect, test } from "bun:test";
import { SyntaxStyle, type TextChunk } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import { act, useMemo } from "react";
import { diffText, mdNode, tableText } from "./md.ts";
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

// Through MarkdownRenderable itself: a routing change in OpenTUI (codeBlockOnly, which tokens reach renderNode,
// block spacing) shows here.
test("MarkdownRenderable routes tables and diff fences to the node, one blank row between blocks", async () => {
  const md = "## Head\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```diff\n+x\n-y\n```\n\nafter";
  const node = mdNode(C, () => md);
  const M = () => {
    const r = useRenderer();
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r]);
    return <markdown content={md} syntaxStyle={st} renderNode={node} />;
  };
  const s = await testRender(<M />, { width: 30, height: 16 });
  await act(async () => { await s.renderOnce(); await Bun.sleep(1500); await s.renderOnce(); });
  const frame = s.captureCharFrame().split("\n").map((l) => l.trimEnd());
  s.renderer.destroy();
  expect(frame.slice(0, 13)).toEqual(["Head", "", "┌───┬───┐", "│ a │ b │", "├───┼───┤", "│ 1 │ 2 │", "└───┴───┘", "", "+x", "-y", "", "after", ""]);
});
