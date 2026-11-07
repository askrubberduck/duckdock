/** @jsxImportSource react */
// One component per fact, the same markup in the chat timeline and on the Factory's screens (DD-55): the inspector's
// verdict, a dispute, an approval request (AskCard), the state pip and cost and turns. The question is line-ask.test's.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { createMockClient, mockTickets } from "../client/mock.ts";
import { state } from "../client/store.ts";
import { ApprovalStrip, Chat } from "./chat.tsx";
import { html, mount } from "./factory-harness.tsx";

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent);
const call = (id: string, name: string, input: unknown, isError = false): AgentEvent[] => [
  { type: "user", text: "go" },
  { type: "turn_start", turn: 1 },
  { type: "tool_call", id, name, input },
  { type: "tool_result", id, output: isError ? "refused" : "{}", isError },
  { type: "turn_end", turn: 1 },
];
const chat = (events: SessionEvent[], status: "idle" | "needs-approval" = "idle") =>
  renderToString(
    createElement(Chat, {
      k: "h/s",
      agent: "claude",
      status,
      ws: "w",
      dir: "/w",
      approve: () => {},
      changes: () => {},
      link: () => ({ title: "" }),
      image: () => new Promise<never>(() => {}),
      events,
    }),
  ).replaceAll("<!-- -->", ""); // React's text separators
const factory = async () => {
  const mock = createMockClient();
  state.hosts = mock.hosts();
  return mount({ tickets: mockTickets(), call: mock.call } as never);
};

test("the verdict: in the inspector's chat (its factory_verdict) and in Needs you, one component, criteria marked alike", async () => {
  const c = chat(
    evs(
      ...call("v1", "mcp__duckdock__factory_verdict", {
        criteria: [
          { id: "c1", pass: true, evidence: "12 pass" },
          { id: "c2", pass: false, evidence: "1.8 s" },
        ],
        notes: "slow",
      }),
    ),
  );
  expect(c).toContain('class="fac-verdict" data-verdict="1/2" data-pass="false" open=""');
  expect(c).toContain('<b class="ok">✓</b> c1<pre>12 pass</pre>');
  expect(c).toContain('<b class="err">✗</b> c2<pre>1.8 s</pre>');
  expect(c).not.toContain("factory_verdict (MCP)");
  // refused by hostd: its tool row, no verdict
  expect(
    chat(evs(...call("v1", "mcp__duckdock__factory_verdict", { criteria: [{ id: "c1", pass: true }] }, true))),
  ).not.toContain("fac-verdict");
  // no criteria: no verdict to show, its tool row
  expect(chat(evs(...call("v1", "mcp__duckdock__factory_verdict", { criteria: [] })))).not.toContain("fac-verdict");
  // awaiting its approval: the approval card, not the verdict
  const asking = chat(
    evs(
      { type: "user", text: "go" },
      { type: "turn_start", turn: 1 },
      {
        type: "tool_call",
        id: "v1",
        name: "mcp__duckdock__factory_verdict",
        input: { criteria: [{ id: "c1", pass: true, evidence: "x" }] },
      },
      { type: "approval_request", id: "v1", tool: "mcp__duckdock__factory_verdict", input: { criteria: [] } },
    ),
    "needs-approval",
  );
  expect(asking).not.toContain("fac-verdict");
  expect(asking).toContain('<div class="ask" role="region"');
  const m = await factory();
  await m.view("needs");
  await m.pick("need:ENG-161");
  const card = html(m.find((e) => e.props["data-need"] === "ENG-161")!);
  expect(card).toContain('class="fac-verdict" data-verdict="4/5" data-pass="false" open=""');
  expect(card).toContain('<b class="err">✗</b> the export runs under 1 s for 10k rows');
  m.done();
});

test("the dispute: in the builder's chat (its factory_dispute) and in Needs you, one card; Needs you's with the evidence and live", async () => {
  const c = chat(
    evs(...call("d1", "mcp__duckdock__factory_dispute", { criterion: "c2", why: "speed is another ticket" })),
  );
  expect(c).toContain('class="ask fac-dispute done" role="region" aria-label="disputes c2"');
  expect(c).toContain("⚖ disputes c2");
  expect(c).toContain("speed is another ticket");
  expect(c).toContain("The builder&#x27;s reason: untrusted text.");
  const m = await factory();
  await m.view("needs");
  await m.pick("need:ENG-167");
  const h = html(m.find((e) => e.props["data-need"] === "ENG-167")!);
  expect(h).toContain('class="ask fac-dispute" role="region" aria-label="disputes c2"');
  expect(h).toContain("⚖ The builder disputes c2");
  expect(h).toContain("The builder&#x27;s reason: untrusted text.");
  expect(h).toContain("timed 1.8 s on the fixture");
  m.done();
});

test("an approval request: the chat's tool approval and Needs you's document and decision are one card (AskCard)", async () => {
  const ask = {
    type: "approval_request",
    id: "a1",
    tool: "Bash",
    input: { command: "ls" },
    session: "s",
    seq: 1,
    ts: 1,
  } as Extract<SessionEvent, { type: "approval_request" }>;
  const strip = renderToString(createElement(ApprovalStrip, { ask, approve: () => {} })).replaceAll("<!-- -->", "");
  expect(strip).toMatch(
    /^<div class="ask strip" role="region" aria-label="[^"]+"><div class="ask-q"><span class="grow">/,
  );
  expect(strip).toContain('<div class="ask-foot"><div class="actions">');
  const m = await factory();
  await m.view("needs");
  await m.pick("need:ENG-164");
  const doc = html(m.find((e) => e.props["data-need"] === "ENG-164")!);
  expect(doc).toContain(
    '<div class="ask fac-doc-card" role="region" aria-label="why are logins slow?"><div class="ask-q"><span class="grow">why are logins slow?</span>',
  ); // its title: the h3 says why it waits
  expect(doc).toContain(
    `<span class="fac-untrusted">Document by the line&#x27;s agent: untrusted text, shown, never run.</span><div class="fac-doc">`,
  ); // DocCard's: the chat lane's and the ticket page's (lane.test, work.test)
  expect(doc).toContain("Cache the lookup per request.");
  expect(doc).toContain('<div class="ask-foot"><input');
  const row = m.find((e) => e.props["data-row"]?.startsWith("decision:"))!.props["data-row"] as string;
  await m.pick(row);
  const dec = html(m.find((e) => e.props["data-decision"] === +row.slice(9))!);
  expect(dec).toMatch(/<div class="ask" role="region" aria-label="[^"]*"><div class="ask-q"><span class="grow">/);
  expect(dec).toContain(">Confirm</button>");
  m.done();
});

test("the state pip and cost and turns: look.ts's glyph, role and words on the Line's queue row, the Gate and Needs you", async () => {
  const m = await factory();
  const card = html(m.card("ENG-161"));
  expect(card).toContain('<span class="badge fac-state warn" data-state="waiting-human">! needs you</span>');
  expect(card).toContain('<span class="spent">12 turns · $3.10</span>'); // the queue row's $ column
  expect(html(m.card("ENG-158"))).toContain(
    '<span class="badge fac-state gh-label gh-done" data-state="merged">✓ merged</span>',
  );
  await m.view("gate");
  expect(html(m.v.el)).toContain('data-state="proposed">◇ proposed</span>');
  await m.view("needs");
  await m.pick("need:ENG-161");
  const det = html(m.find((e) => e.props["data-need"] === "ENG-161")!);
  expect(det).toContain('data-state="waiting-human">! needs you</span>');
  expect(det).toContain("12 turns · $3.10");
  m.done();
});
