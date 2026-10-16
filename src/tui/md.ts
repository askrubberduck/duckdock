import { RGBA, StyledText, TextRenderable, TextTableRenderable, type MarkdownOptions, type TextChunk } from "@opentui/core";
import type { Tokens } from "marked";

// MarkdownRenderable's own table rules every row and has no cell padding; ```diff has no grammar. Both are drawn
// here as one text block: a table Claude Code style (padded cells, a rule under the bold header only), a diff
// fence with +/- lines coloured.
export interface MdColors { text: string; dim: string; ok: string; err: string; accent: string; diffAdd: string; diffDel: string }

const chunk = (text: string, fg: string, bg?: string): TextChunk => ({ __isChunk: true, text, fg: RGBA.fromHex(fg), ...(bg && { bg: RGBA.fromHex(bg) }) });
const width = (cs: TextChunk[]) => Bun.stringWidth(cs.map((c) => c.text).join(""));

const lines = (ls: TextChunk[][], c: MdColors) => ls.flatMap((l, i) => (i ? [chunk("\n", c.text), ...l] : l));

export function tableText(cells: TextChunk[][][], align: (string | null)[], c: MdColors): TextChunk[] {
  const w = cells[0]!.map((_, j) => Math.max(...cells.map((r) => width(r[j] ?? []))));
  const rule = (l: string, m: string, r: string) => [chunk(`${l}${w.map((n) => "─".repeat(n + 2)).join(m)}${r}`, c.dim)];
  const row = (r: TextChunk[][]) => r.flatMap((cs, j) => {
    const gap = w[j]! - width(cs), left = align[j] === "right" ? gap : align[j] === "center" ? gap >> 1 : 0;
    return [chunk(j ? " │ " : "│ ", c.dim), chunk(" ".repeat(left), c.text), ...cs, chunk(" ".repeat(gap - left), c.text)];
  }).concat(chunk(" │", c.dim));
  return lines([rule("┌", "┬", "┐"), row(cells[0]!), rule("├", "┼", "┤"), ...cells.slice(1).map(row), rule("└", "┴", "┘")], c);
}

export function diffText(code: string, c: MdColors): TextChunk[] {
  return lines(code.split("\n").map((l) => [
    l.startsWith("+") && !l.startsWith("+++") ? chunk(l, c.ok, c.diffAdd)
    : l.startsWith("-") && !l.startsWith("---") ? chunk(l, c.err, c.diffDel)
    : l.startsWith("@@") ? chunk(l, c.accent) : chunk(l, c.text),
  ]), c);
}

// The markdown renderNode: tables and diff/patch fences drawn here, the rest left to MarkdownRenderable. Keep
// it stable (setting a new renderNode makes MarkdownRenderable re-parse everything); text() reads the current
// content. A custom block gets no inter-block margin from MarkdownRenderable (0.6.3, coalesced mode), so it
// keeps a blank row after itself unless it ends the text.
export function mdNode(c: MdColors, text: () => string): MarkdownOptions["renderNode"] {
  const node: NonNullable<MarkdownOptions["renderNode"]> & { codeBlockOnly?: boolean } = (token, ctx) => {
    if (token.type !== "table" && !(token.type === "code" && /^(diff|patch)\b/.test((token as Tokens.Code).lang ?? ""))) return undefined;
    const def = ctx.defaultRender();
    if (!def) return undefined;
    const content = token.type === "code" ? diffText((token as Tokens.Code).text, c)
      : def instanceof TextTableRenderable ? tableText(def.content.map((r) => r.map((cs) => cs ?? [])), (token as Tokens.Table).align, c) : null;
    if (!content) return def;
    const last = text().trimEnd().endsWith(token.raw.trimEnd());
    // ponytail: a table wider than the pane is clipped (wrapMode none), not refitted like TextTable does.
    return new TextRenderable(def.ctx, { content: new StyledText(content), wrapMode: token.type === "table" ? "none" : "char", fg: c.text, flexShrink: 0, marginBottom: last ? 0 : 1 });
  };
  // @opentui/core 0.6.3: a codeBlockOnly renderNode keeps ordinary blocks coalesced yet still gets tables and code
  // (any other renderNode renders each token alone with its trailing blank lines). md.test.tsx renders through it.
  node.codeBlockOnly = true;
  return node;
}
