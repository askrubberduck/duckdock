import { expect, test } from "bun:test";
import { join } from "node:path";
import { mapClaudeMessage } from "./claude.ts";
import { mapCodexNotification } from "./codex.ts";
import { mapOpencodeEvent, newState } from "./opencode.ts";
import { mapAgyEvent, newAgyState } from "./antigravity.ts";
import { applyPatch, capDiff, hunk, lineOf, unified } from "../diff.ts";
import type { AdapterEvent, SessionEvent } from "../protocol.ts";
import { nowStep, stepOf } from "../client/steps.ts";

// Each agent's recorded edit (a.txt's "three" to "THREE"; codex also adds b.txt and deletes c.txt, the others write
// b.txt): the call's kind and file, the result's per-file diff, and the row a client makes of them.
const lines = async (name: string) => (await Bun.file(join(import.meta.dir, "fixtures", name)).text()).trim().split("\n").map((l) => JSON.parse(l));
const rows = (es: AdapterEvent[]) => {
  const calls = es.filter((e) => e.type === "tool_call") as Extract<SessionEvent, { type: "tool_call" }>[];
  return calls.map((c) => {
    const r = es.find((e) => e.type === "tool_result" && e.id === c.id) as Extract<SessionEvent, { type: "tool_result" }> | undefined;
    const s = stepOf(c, r);
    return [s.kind, s.title, s.preview, s.change ? `+${s.change.add} -${s.change.del}` : ""];
  });
};
const edit = { oldStart: 1, newStart: 1, lines: [" one", " two", "-three", "+THREE", " four", " five"] };

test("claude: Edit's structuredPatch and Write's created file, matched to their calls", async () => {
  const cost = { total: 0 };
  const es = (await lines("claude-edit.jsonl")).flatMap((m) => mapClaudeMessage(m, cost));
  expect(es.filter((e) => e.type === "tool_result" && e.diff)).toMatchObject([
    { diff: [{ path: "/tmp/proj/a.txt", hunks: [edit] }] },
    { diff: [{ path: "/tmp/proj/b.txt", write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello", "+world"] }] }] },
  ]);
  expect(rows(es)).toEqual([
    ["read", "Read", "/tmp/proj/a.txt", ""],
    ["edit", "Update", "/tmp/proj/a.txt:3", "+1 -1"],
    ["edit", "Write", "/tmp/proj/b.txt:1", "+2 -0"],
  ]);
});

test("codex: a fileChange's update, add and delete, each its own file", async () => {
  const started = new Set<string>();
  const es = (await lines("codex-edit.jsonl")).flatMap((m) => mapCodexNotification(m.method, m.params, started));
  expect(es.find((e) => e.type === "tool_call")).toMatchObject({ kind: "edit", locations: [{ path: "/tmp/proj/a.txt" }, { path: "/tmp/proj/b.txt" }, { path: "/tmp/proj/c.txt" }] });
  expect(es.find((e) => e.type === "tool_result")).toMatchObject({ diff: [
    { path: "/tmp/proj/a.txt", hunks: [{ oldStart: 2, newStart: 2, lines: [" two", "-three", "+THREE", " four"] }] },
    { path: "/tmp/proj/b.txt", write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello", "+world"] }] },
    { path: "/tmp/proj/c.txt", hunks: [{ oldStart: 1, newStart: 0, lines: ["-gone"] }] },
  ] });
  expect(rows(es)).toEqual([["edit", "Update", "/tmp/proj/a.txt:3, /tmp/proj/b.txt:1, /tmp/proj/c.txt:1", "+3 -2"]]);
  // while it runs, the working line names its files
  const call = es.find((e) => e.type === "tool_call")!;
  expect(nowStep([{ type: "turn_start", turn: 1 }, call].map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: i }) as SessionEvent))?.text).toBe("Edit /tmp/proj/a.txt, /tmp/proj/b.txt, /tmp/proj/c.txt");
});

test("codex: two updated files keep their own diffs and lines, on the wire and in the row", () => {
  const item = { type: "fileChange", id: "f", status: "completed", changes: [
    { path: "/p/a.ts", kind: { type: "update", move_path: null }, diff: "@@ -2,2 +2,2 @@\n k\n-a\n+b\n" },
    { path: "/p/b.ts", kind: { type: "update", move_path: null }, diff: "@@ -50 +50 @@\n-c\n+d\n" },
  ] };
  const es = mapCodexNotification("item/completed", { item });
  const [c, r] = es as [Extract<SessionEvent, { type: "tool_call" }>, Extract<SessionEvent, { type: "tool_result" }>];
  const s = stepOf(c, r);
  expect(s.preview).toBe("/p/a.ts:3, /p/b.ts:50");
  expect(s.change?.files?.map((f) => [f.path, f.line, f.add, f.del, f.lines.map((l) => `${l.n}${l.k}${l.s}`)])).toEqual([
    ["/p/a.ts", 3, 1, 1, ["2 k", "3-a", "3+b"]],
    ["/p/b.ts", 50, 1, 1, ["50-c", "50+d"]],
  ]);
});

test("opencode: edit's metadata.files patch, write's content", async () => {
  const evs = await lines("opencode-v2-edit.jsonl");
  const st = newState(evs.find((e) => e.type === "session.execution.started")!.data.sessionID);
  const es = evs.flatMap((e) => mapOpencodeEvent(e, st));
  expect(es.filter((e) => e.type === "tool_result" && e.diff)).toMatchObject([
    { diff: [{ path: "/tmp/proj/b.txt", write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello", "+world"] }] }] },
    { diff: [{ path: "/tmp/proj/a.txt", hunks: [edit] }] },
  ]);
  expect(rows(es)).toEqual([
    ["read", "read", "/tmp/proj/a.txt", ""],
    ["edit", "Update", "/tmp/proj/a.txt:3", "+1 -1"],
    ["edit", "Write", "/tmp/proj/b.txt:1", "+2 -0"],
  ]);
});

test("antigravity: edit_file and write_file name only their file: the diff is its text before (git's) against after", async () => {
  // as recorded, the edit's ACTIVE and DONE came together: the file read at either is already edited
  const now: Record<string, string> = { "/tmp/proj/a.txt": "one\ntwo\nTHREE\nfour\nfive\n", "/tmp/proj/b.txt": "hello\nworld\n" };
  const st = newAgyState((p) => now[p] ?? null, (p) => (p === "/tmp/proj/a.txt" ? "one\ntwo\nthree\nfour\nfive\n" : undefined));
  const es = (await lines("antigravity-edit.jsonl")).flatMap((m) => mapAgyEvent(m, st));
  expect(es.filter((e) => e.type === "tool_result")).toMatchObject([
    { diff: [{ path: "/tmp/proj/a.txt", hunks: [edit] }] },
    { diff: [{ path: "/tmp/proj/b.txt", write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ["+hello", "+world"] }] }] },
  ]);
  expect(rows(es)).toEqual([["edit", "Update", "/tmp/proj/a.txt:3", "+1 -1"], ["edit", "Write", "/tmp/proj/b.txt:1", "+2 -0"]]);
  // a second edit of the same file diffs against what the first left
  const step = (i: number, state: string) => ({ event: "step_update", step_update: { conversation_id: "c", step_index: i, state, step_type: "tool", tool_info: { name: "edit_file", parameters: { Path: "/tmp/proj/a.txt" } } } });
  now["/tmp/proj/a.txt"] = "one\nTWO\nTHREE\nfour\nfive\n";
  expect(mapAgyEvent(step(9, "ACTIVE"), st).concat(mapAgyEvent(step(9, "DONE"), st))[1]).toMatchObject({ diff: [{ hunks: [{ oldStart: 1, lines: [" one", "-two", "+TWO", " THREE", " four", " five"] }] }] });
});

test("antigravity: its steps' files; a diff only when the output holds one", async () => {
  const st = newAgyState(() => null, () => undefined);
  const es = (await lines("antigravity-turn.jsonl")).flatMap((m) => mapAgyEvent(m, st));
  expect(rows(es)).toEqual([["read", "read_file", "/tmp/agy-probe/a.txt", ""], ["edit", "write_file", "/tmp/agy-probe/b.txt", ""]]);
  const step = (output: string) => ({ event: "step_update", step_update: { conversation_id: "c", step_index: 9, state: "DONE", step_type: "tool", tool_info: { name: "replace_file_content", parameters: { TargetFile: "/p/x.ts" }, output } } });
  expect(mapAgyEvent(step("@@ -4,2 +4,2 @@\n k\n-a\n+b\n"), newAgyState(() => null, () => undefined))[1]).toMatchObject({ diff: [{ path: "/p/x.ts", hunks: [{ oldStart: 4, newStart: 4, lines: [" k", "-a", "+b"] }] }] });
});

test("diff.ts: unified files and headers, codex patches, an edit's hunk, the first change's line, the cap", () => {
  const two = "diff --git a/p.sql b/p.sql\n--- a/p.sql\n+++ b/p.sql\n@@ -1,2 +1,1 @@\n--- comment\n k\n\\ No newline at end of file\n--- /dev/null\n+++ b/q\n@@ -0,0 +1 @@\n+n";
  expect(unified(two)).toEqual([
    { path: "p.sql", hunks: [{ oldStart: 1, newStart: 1, lines: ["--- comment", " k"] }] }, // a removed "-- x" line is a line
    { path: "q", hunks: [{ oldStart: 0, newStart: 1, lines: ["+n"] }] },
  ]);
  expect(unified("@@ -3 +3 @@\n-o\n+n", "x")).toEqual([{ path: "x", hunks: [{ oldStart: 3, newStart: 3, lines: ["-o", "+n"] }] }]);
  expect(applyPatch("*** Begin Patch\n*** Update File: a\n@@\n-o\n+n\n*** Add File: b\n+x\n*** End Patch")).toEqual([
    { path: "a", hunks: [{ oldStart: 0, newStart: 0, lines: ["-o", "+n"] }] }, { path: "b", write: true, hunks: [{ oldStart: 0, newStart: 0, lines: ["+x"] }] },
  ]);
  expect(hunk("a\nb", "a\nc", 10)).toEqual({ oldStart: 10, newStart: 10, lines: [" a", "-b", "+c"] });
  expect([lineOf(edit), lineOf({ oldStart: 0, newStart: 0, lines: ["+x"] }), lineOf({ oldStart: 0, newStart: 1, lines: ["+x"] })]).toEqual([3, undefined, 1]);
  const big = { oldStart: 1, newStart: 1, lines: Array(300).fill("+x") };
  expect(capDiff([{ path: "a", hunks: [big] }, { path: "b", hunks: [big] }])).toMatchObject({ diff: [{ path: "a", hunks: [big] }, { path: "b", hunks: [] }], patchCut: { add: 600, del: 0 } });
  expect(capDiff([])).toEqual({});
});
