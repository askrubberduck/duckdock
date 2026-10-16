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
export interface Change { path: string; write: boolean; add: number; del: number; lines: DiffLine[] }

const CONTEXT = 3;
// old → new as a line diff (LCS), at most CONTEXT unchanged lines kept at either end.
// ponytail: O(n·m) table; past MAX cells everything shows as -/+.
const MAX = 1_000_000;
function hunk(a: string, b: string, at: number): DiffLine[] {
  const x = a.split("\n"), y = b.split("\n"), m = x.length, n = y.length;
  const L = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  if (m * n <= MAX)
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const num = (i: number) => (at ? at + i : 0);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && x[i] === y[j] && L[i]![j] === L[i + 1]![j + 1]! + 1) out.push({ k: " ", n: num(j), s: y[j++]! }), i++;
    else if (i < m && (j === n || L[i + 1]![j]! >= L[i]![j + 1]!)) out.push({ k: "-", n: num(i), s: x[i++]! });
    else out.push({ k: "+", n: num(j), s: y[j++]! });
  }
  const first = out.findIndex((l) => l.k !== " "), last = out.findLastIndex((l) => l.k !== " ");
  return first < 0 ? out.slice(0, CONTEXT) : out.slice(Math.max(0, first - CONTEXT), last + 1 + CONTEXT);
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

// A unified diff (codex's fileChange result) as hunks; its ---/+++ file headers dropped.
// ponytail: a removed line reading "-- x" looks like a header and is dropped too.
function unified(diff: string): DiffLine[] {
  const hs: Hunk[] = [];
  for (const l of diff.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (h) hs.push({ oldStart: +h[1]!, newStart: +h[2]!, lines: [] });
    else if (!/^(\+\+\+|---) /.test(l)) hs.at(-1)?.lines.push(l);
  }
  return walk(hs);
}

// Edit/MultiEdit/Write: claude's patch when the result carries one (real line numbers); else Claude's
// old_string/new_string, codex's changes with a unified diff as the result, or a new file's content as context
// lines (write: "Wrote N lines").
export function changeOf(name: string, input: unknown, output = "", patch?: Hunk[]): Change | null {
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
  return { path, write, add: write ? lines.length : lines.filter((l) => l.k === "+").length, del: lines.filter((l) => l.k === "-").length, lines };
}

// Read's result numbers its lines ("    12→text"); the count of those, else of all lines.
export const readLines = (out: string) => {
  const ls = out.replace(/\n$/, "").split("\n");
  return ls.filter((l) => /^\s*\d+[\t→]/.test(l)).length || ls.length;
};
