// One renderer per fact in the TUI's chat and /factory (DD-55): the verdict and the dispute blocks in the transcript
// (their calls); /factory's popups draw the same blocks (tui-factory.test) and its rows the state pip of look.ts.
import { expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { useRenderer } from "@opentui/react";
import { act, useMemo, type ReactNode } from "react";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { FACTORY_LOOK } from "../client/look.ts";
import { C, Dispute, Entry, statePip, tree, Verdict } from "./views.tsx";
import { CardLine } from "./lane.tsx";

async function draw(el: ReactNode) {
  const s = await testRender(<box flexDirection="column">{el}</box>, { width: 70, height: 20 });
  await act(async () => { await s.renderOnce(); });
  const f = s.captureCharFrame().split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n");
  s.renderer.destroy();
  return f;
}
const entries = (es: AgentEvent[]) => {
  const nodes = tree(es.map((e, i): SessionEvent => ({ ...e, session: "x", seq: i + 1, ts: (i + 1) * 1000 })));
  return function E() {
    const r = useRenderer();
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r]);
    return <>{nodes.map((n) => <Entry key={n.e.seq} n={n} pending={false} open={false} syntax={st} width={70} />)}</>;
  };
};
const call = (id: string, name: string, input: unknown): AgentEvent[] => [{ type: "tool_call", id, name, input }, { type: "tool_result", id, output: "{}", isError: false }];
const criteria = [{ id: "c1", pass: true, evidence: "12 pass" }, { id: "c2", pass: false, evidence: "1.8 s" }];

test("the verdict: its block in the inspector's chat is /factory's, criteria marked ✓ and ✗ with their evidence", async () => {
  const E = entries(call("v", "mcp__duckdock__factory_verdict", { criteria, notes: "slow" }));
  const chat = await draw(<E />);
  expect(chat).toContain("✗ verdict 1/2");
  expect(chat).toMatch(/ {2}✓ c1\n {4}12 pass\n {2}✗ c2\n {4}1\.8 s\n {2}slow/);
  expect(chat).not.toContain("factory_verdict (MCP)");
  const fac = await draw(<Verdict criteria={criteria} notes="slow" />);
  expect(chat).toBe(fac);
});

test("the dispute: its block in the builder's chat is /factory's, which adds the criterion's text and the evidence", async () => {
  const E = entries(call("d", "mcp__duckdock__factory_dispute", { criterion: "c2", why: "speed is another ticket" }));
  const chat = await draw(<E />);
  expect(chat).toContain("⚖ disputes c2");
  expect(chat).toContain("The builder's reason: untrusted text.");
  expect(chat).toContain("speed is another ticket");
  expect(chat).toBe(await draw(<Dispute criterion="c2" why="speed is another ticket" />));
  const fac = await draw(<Dispute criterion="c2" text="runs under 1 s" why="speed is another ticket" evidence="1.8 s" live />);
  expect(fac).toContain("⚖ The builder disputes c2: “runs under 1 s”");
  expect(fac).toContain("The inspector's evidence");
});

test("the state pip: look.ts's glyph in the palette's colour of its role", () => {
  expect(statePip("waiting-human")).toEqual(["!", C.warn]);
  expect(statePip("merged")).toEqual(["✓", C["gh-done"]]);
  for (const [s, l] of Object.entries(FACTORY_LOOK)) expect(statePip(s as keyof typeof FACTORY_LOOK)).toEqual([l.glyph, C[l.role]]);
});

test("the chat's inspect card (DD-41's lane): a failed one opens on the same verdict block", async () => {
  const v = { run: 1, round: 1, sha: "9c41d02", pass: false, notes: "slow", ts: 1, criteria: [{ id: "c1", text: "c1", pass: true, evidence: "12 pass" }, { id: "c2", text: "c2", pass: false, evidence: "1.8 s" }] };
  const card = await draw(<CardLine c={{ k: "inspect", ts: 1, pass: false, why: null, v }} width={70} />);
  const block = await draw(<Verdict criteria={v.criteria} notes={v.notes} />);
  expect(card).toContain(block.split("\n").map((l) => `  ${l}`).join("\n"));
});
