import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent, Session, SessionEvent } from "../protocol.ts";
import { RunningStrip } from "./agents.tsx";

// The strip's hooks run in OpenTUI's test renderer (as dock.test's); its tree is read, and its lines pressed, without
// a DOM. document: the popover's outside-press listener only.
(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} };
const calls: string[] = [];
const client = { call: async (_h: string, m: string) => (calls.push(m), m === "session.taskOutput" ? { text: "listening on :3000" } : {}) } as never;
const es = ([{ type: "tool_call", id: "ag1", name: "Agent", input: { description: "Check handlers" } }, { type: "progress", text: "Grep fetch", tools: 2, parent: "ag1" }] as AgentEvent[])
  .map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: Date.now() }) as SessionEvent);
const session = { id: "s", status: "working", tasks: [{ id: "b1", kind: "bash", description: "bun run dev", status: "running", startedAt: Date.now() - 60_000 }] } as Session;

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out));
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out));
  return out;
}

test("the running strip lists what runs above the composer; a line opens the tasks popover at it", async () => {
  let el: ReactNode, shown = 0;
  function Host() {
    el = RunningStrip({ client, host: "local", session, events: es, scripts: ["dev"], showRun: () => shown++ });
    return <text>strip</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  const frame = () => act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  await frame();
  const html = () => renderToStaticMarkup(el as ReactElement);
  expect(html()).toContain("⧗ bun run dev · 1m 0s");
  expect(html()).toContain("◐ Check handlers · 2 tool uses · Grep fetch");
  expect(html()).toContain("▶ dev");
  expect(html()).toContain("click to view");
  expect(html()).not.toContain('role="dialog"');

  await act(async () => all(el).find((e) => e.props.className === "run-line bash")!.props.onClick());
  await frame();
  expect(html()).toContain('role="dialog"');
  expect(html()).toContain("Background tasks");
  expect(calls).toContain("session.taskOutput");
  // its running script: the dock's Run tab
  await act(async () => all(el).find((e) => e.key === "script dev")!.props.onClick());
  await frame();
  expect(shown).toBe(1);
  expect(html()).not.toContain('role="dialog"');
  s.renderer.destroy();
});

test("nothing runs: no strip", async () => {
  let el: ReactNode = "unset";
  function Host() {
    el = RunningStrip({ client, host: "local", session: { ...session, status: "idle", tasks: [] }, events: [], scripts: [], showRun: () => {} });
    return <text>strip</text>;
  }
  const s = await testRender(<Host />, { width: 20, height: 2 });
  await act(async () => { await Bun.sleep(0); await s.renderOnce(); });
  expect(el).toBeNull();
  s.renderer.destroy();
});
