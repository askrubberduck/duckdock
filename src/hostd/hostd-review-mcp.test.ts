// A chat's own review over MCP (protocol.ts session.review, session.review_read): the review button's round, its task
// the chat's current turn. Scripted agents (the reviewer held).
import { afterEach, expect, test } from "bun:test";
import type { Result, Review, Session, Workspace } from "../protocol.ts";
import { agent, cleanup, client, fakeGh, moveRig, start, temp, until, waitStatus } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

test("session.review: the caller's chat reviewed on its current turn's task, once at a time; session.review_read its verdict", async () => {
  const a = agent("commit");
  const c = await client((await start(await temp(), a.factory)).path);
  const p = await c.call("project.add", { path: (await moveRig()).src });
  const w = await c.call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  const chat = await c.call<Session>("session.create", {
    workspace: w.id,
    agent: "claude",
    permission: "bypass",
    prompt: "fix the login",
  });
  await waitStatus(c, chat.id, "idle");
  await c.call("session.send", {
    session: chat.id,
    text: "now the signup\n\n## Acceptance criteria\n- the signup works",
  });
  await waitStatus(c, chat.id, "idle");
  const token = a.tokens.at(-1)!;
  expect(await c.call("session.review_read", { token })).toBeNull();

  const r = await c.call<Result<"session.review">>("session.review", { token });
  expect(r.round).toBe(1);
  const i = await until(() => (a.insp[0]?.sends.length ? a.insp[0]! : null), 10_000, "the reviewer's prompt");
  expect(i.sends[0]).toContain("now the signup");
  expect(i.sends[0]).not.toContain("fix the login");
  await expect(c.call("session.review", { token })).rejects.toThrow("review r1 of this chat is running");
  await expect(c.call("session.review", { token: "nope" })).rejects.toThrow("invalid token");

  const ids = [...i.sends[0]!.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!);
  await c.call("factory.verdict", {
    token: i.token,
    criteria: ids.map((id) => ({ id, pass: true, evidence: `read ${id}` })),
  });
  const v = await c.call<Review>("session.review_read", { token });
  expect([v.session, v.rounds[0]!.reviewer, v.rounds[0]!.pass]).toEqual([chat.id, r.reviewer, true]);
});
