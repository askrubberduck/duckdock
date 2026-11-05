/** @jsxImportSource react */
// Messages a chat gets that are not its user's words: the factory's, another chat's once delivered; and its own to
// another chat.
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { AgentEvent, SessionEvent } from "../protocol.ts";
import { Chat } from "./chat.tsx";

const evs = (...es: AgentEvent[]) => es.map((e, i) => ({ ...e, session: "s", seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent);
const chat = (...es: AgentEvent[]) => renderToString(createElement(Chat, {
  k: "h/s", agent: "claude", status: "idle", ws: "w", dir: "/w", approve: () => {}, changes: () => {}, link: () => ({ title: "" }), image: () => new Promise<never>(() => {}),
  events: evs(...es),
}));

test("a factory message: its card without the prefix, not the user's bubble; a defect's card marked bad", () => {
  const h = chat({ type: "user", text: "duckdock factory: the human keeps criterion c1: HTTPS enabled. Carry on with your task: meet it." });
  expect(h).toContain("msg-sys");
  expect(h).toContain("the human keeps criterion c1");
  expect(h).not.toContain("duckdock factory:");
  expect(h).not.toContain("bubble");
  expect(h).not.toContain("msg-sys bad");
  expect(chat({ type: "user", text: "duckdock factory: the project's check `bun test` failed." })).toContain("msg-sys bad");
});

test("a delivered message: one card with its words, no frame and no resolved line; a discarded one: its line", () => {
  const msg: AgentEvent = { type: "message", id: "m1", from: "o", fromTitle: "Other", workspace: "app", text: "rebase on main" };
  const h = chat(msg, { type: "user", text: "Message from chat \"Other\" …\n\n<duckdock-message from=\"Other\" workspace=\"app\">\nrebase on main\n</duckdock-message>", relay: "m1" },
    { type: "message_resolved", id: "m1", delivered: true });
  expect(h).toContain("msg-sys");
  expect(h).toContain("from chat");
  expect(h.split("rebase on main").length - 1).toBe(1); // once: the message row gives way to its relay
  expect(h).not.toContain("duckdock-message");
  expect(h).not.toContain("Relayed message");
  const d = chat(msg, { type: "message_resolved", id: "m1", delivered: false });
  expect(d).toContain("discarded");
  expect(d).not.toContain("msg-sys");
});

test("sent to another chat: its words and state on one card; the session_message call shows no row", () => {
  const sent: AgentEvent[] = [
    { type: "turn_start", turn: 1 },
    { type: "tool_call", id: "c1", name: "mcp__duckdock__session_message", input: { session: "o", text: "is build/ needed?" } },
    { type: "message_sent", id: "m1", to: "o", toTitle: "Other", text: "is build/ needed?" },
    { type: "tool_result", id: "c1", output: "Queued", isError: false },
  ];
  const h = chat(...sent);
  expect(h).toContain("msg-out");
  expect(h).toContain("is build/ needed?");
  expect(h).toContain("waiting for the user");
  expect(h).not.toContain("session_message");
  expect(chat(...sent, { type: "message_resolved", id: "m1", delivered: true })).toContain("pill ok");
});

test("a lane card that came during a turn sits among its items by time, not under the whole turn", () => {
  const h = renderToString(createElement(Chat, {
    k: "h/s", agent: "claude", status: "working", ws: "w", dir: "/w", approve: () => {}, changes: () => {}, link: () => ({ title: "" }), image: () => new Promise<never>(() => {}),
    events: evs({ type: "user", text: "go" }, { type: "turn_start", turn: 1 }, { type: "assistant_text", text: "before merge" }, { type: "user", text: "steer" }, { type: "assistant_text", text: "after merge" }),
    lane: { cards: [{ ts: 3500, key: "m", node: createElement("div", null, "MERGED-CARD") }] },
  }));
  expect(h.indexOf("MERGED-CARD")).toBeGreaterThan(h.indexOf("before merge"));
  expect(h.indexOf("MERGED-CARD")).toBeLessThan(h.indexOf("after merge"));
});
