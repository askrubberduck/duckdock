import { expect, test } from "bun:test";
import { MouseButton, SyntaxStyle } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { useRenderer } from "@opentui/react";
import { act, useMemo, useState } from "react";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { report } from "../client/store.ts";
import { C, Entry, tree } from "./views.tsx";

test("transcript tree: results under their own call, subagent steps under their Agent call, a background end apart", () => {
  const es = ([
    { type: "tool_call", id: "a", name: "Grep", input: {} },
    { type: "tool_call", id: "b", name: "Read", input: {} },
    { type: "tool_result", id: "b", output: "B", isError: false },
    { type: "tool_call", id: "ag", name: "Agent", input: {} },
    { type: "tool_call", id: "s", name: "Glob", input: {}, parent: "ag" },
    { type: "tool_result", id: "a", output: "A", isError: true },
    { type: "tool_result", id: "s", output: "S", isError: false, parent: "ag" },
    { type: "tool_result", id: "ag", output: "launched", isError: false },
    { type: "tool_result", id: "ag", output: "finished", isError: false }, // a background agent's end: an entry of its own
    { type: "tool_result", id: "gone", output: "?", isError: false },
  ] as AgentEvent[]).map((e, i): SessionEvent => ({ ...e, session: "x", seq: i + 1, ts: 0 }));
  const top = tree(es);
  expect(top.map((n) => [n.e.seq, n.res?.output, n.size, n.of?.e.seq])).toEqual([[1, "A", 2, undefined], [2, "B", 2, undefined], [4, "launched", 4, undefined], [9, undefined, 1, 4], [10, undefined, 1, undefined]]);
  expect(top[2]!.kids.map((n) => [n.e.seq, n.res?.output])).toEqual([[5, "S"]]);
});

test("Agent hand-back frame is dropped, the report dedented", () => {
  expect(report("[Subagent hand-back] The text below … The report follows:\n  ## Done\n  \n  all good")).toBe("## Done\n\nall good");
  expect(report("plain output")).toBe("plain output");
});

async function pendingFrame(tool: string, input: unknown, hidden?: number) {
  const [n] = tree([{ type: "approval_request", id: "1", tool, input, hidden, session: "x", seq: 1, ts: 0 }]);
  const E = () => {
    const r = useRenderer();
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r]);
    return <Entry n={n!} pending open={false} syntax={st} width={60} />;
  };
  const s = await testRender(<E />, { width: 60, height: 20 });
  await act(async () => { await s.renderOnce(); });
  const f = s.captureCharFrame().split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n");
  s.renderer.destroy();
  return f;
}

test("a pending approval's change with no diff still shows its path", async () => {
  const f = await pendingFrame("Edit", { changes: [{ path: "big.ts", kind: "update", diff: "@@ -1 +1 @@\n-a\n+b" }, { path: "keys", kind: "add", diff: "" }] });
  expect(f).toContain("big.ts");
  expect(f).toContain("keys");
  expect(f).toContain("its diff is not shown");
  expect(await pendingFrame("Edit", { changes: [{ path: "k2", kind: "add", diff: "…" }] })).not.toContain("its diff is not shown"); // a file that is just "…"
});

test("a pending approval cut for transport says how much is hidden", async () => {
  expect(await pendingFrame("Bash", { command: "ls" }, 1234)).toContain("1234 more characters of this request are not shown");
  expect(await pendingFrame("Bash", { command: "ls" })).not.toContain("not shown");
});

test("a pending approval shows what it would do in full: every command line, an edit's diff, codex's diff and root", async () => {
  const bash = await pendingFrame("Bash", { command: "npm test\nrm -rf ~/x", cwd: "/w" });
  expect(bash).toContain("npm test");
  expect(bash).toContain("rm -rf ~/x");
  expect(bash).toContain("/w");
  const edit = await pendingFrame("Edit", { file_path: "a.ts", old_string: "let a = 1", new_string: "let a = 2" });
  expect(edit).toMatch(/- let a = 1/);
  expect(edit).toMatch(/\+ let a = 2/);
  const codex = await pendingFrame("Edit", { itemId: "i", diff: "--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-old\n+new", grantRoot: "/srv" });
  expect(codex).toContain("b.ts");
  expect(codex).toMatch(/\+ new/);
  expect(codex).toContain("/srv");
  const changes = await pendingFrame("Edit", { changes: [
    { path: "x.ts", kind: "update", diff: "@@ -1 +1 @@\n-a\n+b" },
    { path: "y.ts", kind: "update", diff: "@@ -3 +3 @@\n-c\n+d" },
  ], grantRoot: "/repo", reason: "tidy" });
  for (const x of ["x.ts", "+ b", "y.ts", "+ d", "/repo", "tidy"]) expect(changes).toContain(x);
  const addDel = await pendingFrame("Edit", { changes: [
    { path: "new.ts", kind: "add", diff: "one\ntwo\n" },
    { path: "old.ts", kind: { type: "delete" }, diff: "gone\n" },
  ] });
  expect(addDel).toContain("new.ts with 2 additions");
  expect(addDel).toMatch(/1 \+ one/);
  expect(addDel).toMatch(/2 \+ two/);
  expect(addDel).toMatch(/1 - gone/);
  expect(addDel).not.toContain("+0 -0");
});

test("codex approval extras: a rename shows both paths, a network ask its URL", async () => {
  const mv = await pendingFrame("Edit", { changes: [{ path: "a.ts", kind: { type: "update", move_path: "b.ts" }, diff: "@@ -1 +1 @@\n-x\n+y" }] });
  expect(mv).toContain("a.ts → b.ts");
  const net = await pendingFrame("Bash", { command: "curl x", network: { host: "example.com", protocol: "https" } });
  expect(net).toContain("Network access to https://example.com");
});

async function frame(es: AgentEvent[], open = false, width = 70, toggle?: (seq: number) => void) {
  const nodes = tree(es.map((e, i): SessionEvent => ({ ...e, session: "x", seq: i + 1, ts: (i + 1) * 1000 })));
  const E = () => {
    const r = useRenderer();
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r]);
    return <box flexDirection="column">{nodes.map((n) => <Entry key={n.e.seq} n={n} pending={false} open={open} syntax={st} width={width} toggle={toggle} />)}</box>;
  };
  const s = await testRender(<E />, { width, height: 30 });
  await act(async () => { await s.renderOnce(); });
  const f = s.captureCharFrame().split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n");
  return { f, s };
}

test("steps: one row each (kind, title, preview, +/- or the error), thinking one line; open shows today's full view; a turn's duration", async () => {
  const es: AgentEvent[] = [
    { type: "turn_start", turn: 1 },
    { type: "thinking", text: "I should check the rules.\nThen more." },
    { type: "tool_call", id: "b", name: "Bash", input: { command: "gh stack --help", description: "Check gh-stack" } },
    { type: "tool_result", id: "b", output: "Exit code 128\nStacked PRs", isError: true },
    { type: "tool_call", id: "e", name: "Edit", input: { file_path: "a.ts", old_string: "x", new_string: "y\nz" } },
    { type: "tool_result", id: "e", output: "ok", isError: false },
    { type: "turn_end", turn: 1 },
  ];
  const clicked: number[] = [];
  const { f, s } = await frame(es, false, 70, (seq) => clicked.push(seq));
  const y = s.captureCharFrame().split("\n").findIndex((l) => l.startsWith("$ Check"));
  await act(async () => { await s.mockMouse.click(30, y); await s.renderOnce(); });
  const y2 = s.captureCharFrame().split("\n").findIndex((l) => l.startsWith("✎ Update")), y0 = s.captureCharFrame().split("\n").findIndex((l) => l.startsWith("✻"));
  await act(async () => { await s.mockMouse.click(30, y2, MouseButton.RIGHT); await s.mockMouse.click(5, y0, MouseButton.MIDDLE); await s.renderOnce(); });
  s.renderer.destroy();
  expect(clicked).toEqual([3]); // the Bash call's row opens it alone; other buttons open nothing
  expect(f.split("\n")).toEqual([
    "✻ Thinking  I should check the rules.",
    "$ Check gh-stack  gh stack --help                        Exit code 128",
    "✎ Update  a.ts                                                   +2 -1",
    "── turn 1 done · 6s",
  ]);
  const open = await frame(es, true);
  open.s.renderer.destroy();
  expect(open.f).toContain("Then more.");
  expect(open.f).toContain("● Bash(gh stack --help)");
  expect(open.f).toContain("Stacked PRs");
  expect(open.f).toMatch(/- x\n.*\+ y\n.*\+ z/);
});

test("a step opened in place lays out at its full height (no row left at one line)", async () => {
  const [n] = tree(([
    { type: "tool_call", id: "b", name: "Bash", input: { command: "ls" } },
    { type: "tool_result", id: "b", output: "a\nb\nc", isError: false },
  ] as AgentEvent[]).map((e, i): SessionEvent => ({ ...e, session: "x", seq: i + 1, ts: 0 })));
  let flip = () => {};
  const E = () => {
    const r = useRenderer();
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r]);
    const [open, setOpen] = useState(false);
    flip = () => setOpen(true);
    return <box flexDirection="column"><Entry n={n!} pending={false} open={open} syntax={st} width={40} /><text>after</text></box>;
  };
  const s = await testRender(<E />, { width: 40, height: 12 });
  await act(async () => { await s.renderOnce(); });
  await act(async () => { flip(); });
  await act(async () => { await s.renderOnce(); });
  const f = s.captureCharFrame().split("\n").map((l) => l.trimEnd()).filter(Boolean);
  s.renderer.destroy();
  expect(f).toEqual(["● Bash(ls)", "  ⎿  a", "     b", "     c", "after"]);
});

test("a title or preview with \\r or control characters stays one row", async () => {
  const { f, s } = await frame([
    { type: "tool_call", id: "b", name: "Bash", input: { command: "ls\r-la\x1b[2J", description: "List\rfiles\x07 here\r\nmore" } },
    { type: "tool_result", id: "b", output: "ok", isError: false },
    { type: "thinking", text: "first\rsecond" },
  ]);
  s.renderer.destroy();
  expect(f.split("\n")).toEqual(["$ List  ls", "✻ Thinking  first"]);
});
