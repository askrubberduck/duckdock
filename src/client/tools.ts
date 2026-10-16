// Claude Code's tool rows: an MCP tool's display name, and a file change's lines.
import type { Hunk } from "../protocol.ts";
import { summary } from "./store.ts";

// mcp__server__tool → "server - tool (MCP)".
export const toolLabel = (name: string) => {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[1]} - ${m[2]} (MCP)` : name;
};

// An MCP call's arguments as Claude Code shows them: key: value, ….
export const toolArg = (name: string, input: unknown) =>
  name.startsWith("mcp__") && input && typeof input === "object"
    ? Object.entries(input).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ").replace(/^(.{60}).+/s, "$1…")
    : summary(input);

// n: the file's line number (the new one for + and context, the old one for -), 0 when unknown.
export interface DiffLine { k: "+" | "-" | " "; n: number; s: string }
// capped: lines is the start of a longer patch (add/del still count all of it).
export interface Change { path: string; write: boolean; capped: boolean; add: number; del: number; lines: DiffLine[] }

const CONTEXT = 3;
// old → new as a line diff: common head and tail lines (at most CONTEXT of each kept), an LCS of the rest.
// ponytail: O(n·m) table for the middle; past MAX cells it shows as all - then all +.
const MAX = 1_000_000;
function hunk(a: string, b: string, at: number): DiffLine[] {
  const x = a.split("\n"), y = b.split("\n");
  let h = 0, t = 0;
  while (h < x.length && h < y.length && x[h] === y[h]) h++;
  while (t < x.length - h && t < y.length - h && x[x.length - 1 - t] === y[y.length - 1 - t]) t++;
  const xs = x.slice(h, x.length - t), ys = y.slice(h, y.length - t), m = xs.length, n = ys.length;
  let L: Uint32Array[] | null = null;
  if (m * n <= MAX) {
    L = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i]![j] = xs[i] === ys[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  }
  const num = (i: number) => (at ? at + i : 0);
  const ctx = (from: number, to: number) => y.slice(from, to).map((s, k): DiffLine => ({ k: " ", n: num(from + k), s }));
  const out = ctx(Math.max(0, h - CONTEXT), h);
  let i = 0, j = 0;
  while (i < m || j < n) {
    if (L && i < m && j < n && xs[i] === ys[j] && L[i]![j] === L[i + 1]![j + 1]! + 1) out.push({ k: " ", n: num(h + j), s: ys[j++]! }), i++;
    else if (i < m && (j === n || !L || L[i + 1]![j]! >= L[i]![j + 1]!)) out.push({ k: "-", n: num(h + i), s: xs[i++]! });
    else out.push({ k: "+", n: num(h + j), s: ys[j++]! });
  }
  return out.concat(ctx(y.length - t, Math.min(y.length, y.length - t + CONTEXT)));
}

// An older Edit result quotes the edited file with `cat -n`: the line holding the new text's first line.
function lineOf(out: string, first: string) {
  for (const l of out.split("\n")) {
    const m = /^\s*(\d+)[\t→](.*)$/.exec(l);
    if (m && m[2] === first) return +m[1]!;
  }
  return 0;
}

// Hunks' +/-/context lines, numbered from their starts.
const walk = (hs: Hunk[]): DiffLine[] => hs.flatMap((h) => {
  let o = h.oldStart, n = h.newStart;
  return h.lines.flatMap((l): DiffLine[] => {
    const s = l.slice(1);
    return l[0] === "+" ? [{ k: "+", n: n++, s }] : l[0] === "-" ? [{ k: "-", n: o++, s }] : l[0] === " " ? [{ k: " ", n: (o++, n++), s }] : [];
  });
});

// A unified diff (codex's fileChange result, one or more files) as hunks: each @@ header's line counts say
// which lines are its own, so the ---/+++ headers between files never count as -/+ lines.
function unified(diff: string): DiffLine[] {
  const hs: Hunk[] = [];
  let ro = 0, rn = 0;
  for (const l of diff.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) hs.push({ oldStart: +h[1]!, newStart: +h[3]!, lines: [] }), (ro = +(h[2] ?? 1)), (rn = +(h[4] ?? 1));
    else if ((ro > 0 || rn > 0) && l[0] !== "\\") {
      hs.at(-1)!.lines.push(l);
      if (l[0] !== "+") ro--;
      if (l[0] !== "-") rn--;
    }
  }
  return walk(hs);
}

// Edit/MultiEdit/Write: claude's patch when the result carries one (real line numbers); else Claude's
// old_string/new_string, codex's changes with a unified diff as the result, or a new file's content as context
// lines (write: "Wrote N lines").
export function changeOf(name: string, input: unknown, output = "", patch?: Hunk[], cut?: { add: number; del: number }): Change | null {
  const o = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const path = str(o.file_path) ?? str(o.path) ?? str((o.changes as { path?: unknown }[] | undefined)?.[0]?.path) ?? "";
  let lines: DiffLine[];
  const write = name === "Write" && !patch?.length;
  if (patch?.length && /^(Edit|MultiEdit|Write)$/.test(name)) lines = walk(patch);
  else if (write && str(o.content) !== undefined) lines = str(o.content)!.replace(/\n$/, "").split("\n").map((s, i) => ({ k: " ", n: i + 1, s }));
  else if (name === "Edit" && str(o.old_string) !== undefined) lines = hunk(str(o.old_string)!, str(o.new_string) ?? "", lineOf(output, (str(o.new_string) ?? "").split("\n")[0]!));
  else if (name === "MultiEdit" && Array.isArray(o.edits)) lines = (o.edits as Record<string, unknown>[]).flatMap((e) => hunk(str(e.old_string) ?? "", str(e.new_string) ?? "", 0));
  else if (name === "Edit" && Array.isArray(o.changes)) lines = unified(output);
  else return null;
  const capped = !!(cut && patch?.length && lines.length);
  return { path, write, capped, add: capped ? cut!.add : write ? lines.length : lines.filter((l) => l.k === "+").length, del: capped ? cut!.del : lines.filter((l) => l.k === "-").length, lines };
}

// Read's result numbers its lines ("    12→text"); the count of those, else of all lines.
export const readLines = (out: string) => {
  if (!out) return 0;
  const ls = out.replace(/\n$/, "").split("\n");
  return ls.filter((l) => /^\s*\d+[\t→]/.test(l)).length || ls.length;
};
