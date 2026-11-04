// A builder's factory_ask in its own chat (DD-54): the chat's Session carries the item's open question (asking) while
// it is open, and the answer the builder gets next reads back as the line's (lineReplyOf), the human's or a role's.
import { afterEach, expect, test } from "bun:test";
import type { Session } from "../protocol.ts";
import { lineReplyOf } from "../client/tools.ts";
import { cleanup, line, until } from "./hostd-harness.ts";

afterEach(cleanup);

async function asking(roles?: object) {
  const l = await line("held");
  if (roles) await l.c.call("settings.setLocal", { project: l.p.id, patch: { roles } });
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1", prompt: "ENG-1: split the router" });
  await l.reach("ENG-1", "working");
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent");
  const id = (await l.item("ENG-1")).session!;
  const chat = async () => (await l.c.call<Session[]>("session.list")).find((s) => s.id === id)!;
  const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`);
  return { ...l, token, chat, sent, ask: (to: string, question: string) => l.c.call("factory.ask", { token, to, question }) };
}

test("to the human: the builder's chat carries the question; factory.answer clears it and the answer reads back as the human's", async () => {
  const { c, p, a, chat, sent, ask } = await asking();
  expect((await chat()).asking).toBeUndefined();
  await ask("human", "Keep the v1 columns?");
  expect((await chat()).asking).toMatchObject({ project: p.id, key: "ENG-1", to: "human", question: "Keep the v1 columns?" });
  a.emits[0]!({ type: "turn_complete" });
  await c.call("factory.answer", { project: p.id, key: "ENG-1", text: "Keep them." });
  expect(lineReplyOf(await sent(1))).toEqual({ by: "human", text: "Keep them." });
  await until(async () => ((await chat()).asking ? null : true), 10_000, "the question gone from the chat");
}, 30_000);

test("to a role: the chat carries it as the role's; the role's answer reads back as its", async () => {
  const { c, a, chat, sent, ask } = await asking({ architect: { agent: "claude", brief: "You own the module boundaries." } });
  await ask("architect", "Where does the store live?");
  expect((await chat()).asking).toMatchObject({ to: "architect", question: "Where does the store live?" });
  const r = await until(() => a.roles[0]?.sends.length ? a.roles[0] : null, 10_000, "the role's chat");
  a.emits[0]!({ type: "turn_complete" });
  await c.call("factory.role_answer", { token: r.token, text: "In src/store." });
  r.emits.at(-1)!({ type: "turn_complete" });
  expect(lineReplyOf(await sent(1))).toEqual({ by: "architect", text: "In src/store." });
  await until(async () => ((await chat()).asking ? null : true), 10_000, "the question gone from the chat");
}, 30_000);
