// File changes as hunks (protocol FileDiff), shared by the adapters (which send them) and the clients (which also
// work them out from an older log's tool input and output): parsed from a unified diff or a codex patch, or diffed
// from an edit's old and new text.
import type { FileDiff, Hunk } from "./protocol.ts";

const CONTEXT = 3;
// old → new as one hunk: common head and tail lines (at most CONTEXT of each kept), an LCS of the rest. at: the file
// line the texts start at; 0 when unknown, and so are the hunk's starts (clients number no line then).
// ponytail: O(n·m) table for the middle; past MAX cells it shows as all - then all +.
const MAX = 1_000_000;
export function hunk(a: string, b: string, at = 0): Hunk {
  const x = a.split("\n"),
    y = b.split("\n");
  let h = 0,
    t = 0;
  while (h < x.length && h < y.length && x[h] === y[h]) h++;
  while (t < x.length - h && t < y.length - h && x[x.length - 1 - t] === y[y.length - 1 - t]) t++;
  const xs = x.slice(h, x.length - t),
    ys = y.slice(h, y.length - t),
    m = xs.length,
    n = ys.length;
  let L: Uint32Array[] | null = null;
  if (m * n <= MAX) {
    L = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--)
      for (let j = n - 1; j >= 0; j--)
        L[i]![j] = xs[i] === ys[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  }
  const from = Math.max(0, h - CONTEXT),
    start = at ? at + from : 0;
  const lines = y.slice(from, h).map((s) => ` ${s}`);
  let i = 0,
    j = 0;
  while (i < m || j < n) {
    if (L && i < m && j < n && xs[i] === ys[j] && L[i]![j] === L[i + 1]![j + 1]! + 1) (lines.push(` ${ys[j++]}`), i++);
    else if (i < m && (j === n || !L || L[i + 1]![j]! >= L[i]![j + 1]!)) lines.push(`-${xs[i++]}`);
    else lines.push(`+${ys[j++]}`);
  }
  lines.push(...y.slice(y.length - t, Math.min(y.length, y.length - t + CONTEXT)).map((s) => ` ${s}`));
  return { oldStart: start, newStart: start, lines };
}

// A whole file's content as one hunk: an added file's lines as +, a deleted one's as -.
export function content(text: string, k: "+" | "-"): Hunk[] {
  const ls = text ? text.replace(/\n$/, "").split("\n") : [];
  return ls.length ? [{ oldStart: k === "+" ? 0 : 1, newStart: k === "+" ? 1 : 0, lines: ls.map((l) => k + l) }] : [];
}

// A unified diff, one file or many: each @@ header's line counts say which lines are its own, so a removed "-- x"
// line is a line and the ---/+++ headers between files never count as -/+ lines. A diff with no headers is one file,
// `path`'s.
export function unified(diff: string, path = ""): FileDiff[] {
  const fs: FileDiff[] = [];
  let ro = 0,
    rn = 0,
    from = "";
  for (const l of diff.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) {
      if (!fs.length) fs.push({ path, hunks: [] });
      (fs.at(-1)!.hunks.push({ oldStart: +h[1]!, newStart: +h[3]!, lines: [] }),
        (ro = +(h[2] ?? 1)),
        (rn = +(h[4] ?? 1)));
    } else if ((ro > 0 || rn > 0) && l[0] !== "\\") {
      fs.at(-1)!.hunks.at(-1)!.lines.push(l);
      if (l[0] !== "+") ro--;
      if (l[0] !== "-") rn--;
    } else if (l.startsWith("--- ")) from = name(l.slice(4));
    else if (l.startsWith("+++ ")) fs.push({ path: name(l.slice(4)) || from, hunks: [] });
  }
  return fs.filter((f) => f.path || f.hunks.length);
}
// A header's file: none for /dev/null; git's a/ and b/ prefixes and a trailing timestamp dropped.
const name = (s: string) => ((s = s.replace(/\t.*$/, "").trim()) === "/dev/null" ? "" : s.replace(/^[ab]\//, ""));

// A codex-style patch (*** Begin Patch, *** Update File: path, @@, -/+ lines), file by file. It numbers no lines.
export function applyPatch(text: string): FileDiff[] {
  const fs: FileDiff[] = [];
  for (const l of text.split("\n")) {
    const f = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(l);
    if (f) fs.push({ path: f[2]!.trim(), ...(f[1] === "Add" && { write: true }), hunks: [] });
    else if (l.startsWith("*** Move to: ") && fs.length) fs.at(-1)!.path = l.slice(13).trim();
    else if (fs.length && l.startsWith("@@")) fs.at(-1)!.hunks.push({ oldStart: 0, newStart: 0, lines: [] });
    else if (fs.length && /^[-+ ]/.test(l) && !l.startsWith("***")) {
      const f = fs.at(-1)!;
      if (!f.hunks.length) f.hunks.push({ oldStart: 0, newStart: 0, lines: [] });
      f.hunks.at(-1)!.lines.push(l);
    }
  }
  return fs;
}

// The file line a hunk's first change is at (past its leading context); undefined when the hunk numbers none.
export function lineOf(h?: Hunk): number | undefined {
  if (!h || (!h.oldStart && !h.newStart)) return undefined;
  const ctx = h.lines.findIndex((l) => l[0] === "+" || l[0] === "-");
  return Math.max(1, h.newStart + Math.max(0, ctx));
}

// What a tool_result carries: whole hunks up to DIFF_LINES lines in all; past that, patchCut the whole diff's +/-
// totals, and each file that lost hunks marked cut. A file none of whose hunks fit stays, hunkless, so its path
// still shows.
export const DIFF_LINES = 400;
export function capDiff(all: FileDiff[]): { diff?: FileDiff[]; patchCut?: { add: number; del: number } } {
  if (!all.length) return {};
  let left = DIFF_LINES,
    cut = false;
  const diff = all.map((f): FileDiff => {
    const hunks = f.hunks.filter((h) => (left -= h.lines.length) >= 0);
    return hunks.length < f.hunks.length ? ((cut = true), { ...f, cut: true, hunks }) : f;
  });
  if (!cut) return { diff };
  const n = (k: string) =>
    all.reduce((s, f) => s + f.hunks.reduce((s, h) => s + h.lines.filter((l) => l[0] === k).length, 0), 0);
  return { diff, patchCut: { add: n("+"), del: n("-") } };
}
