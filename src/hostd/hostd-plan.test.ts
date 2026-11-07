import { afterEach, expect, test } from "bun:test";
import { fakeCalls } from "../adapters/fake.ts";
import type { Project, Session, SessionEvent, Workspace } from "../protocol.ts";
import { chat, cleanup, client, start, temp, until, waitStatus } from "./hostd-harness.ts";

afterEach(async () => {
  fakeCalls.length = 0;
  await cleanup();
});

test("plan mode: on by default, host setting and project override, configure, and the agent leaving it", async () => {
  const c = await client((await start(await temp())).path);
  const project = await c.call<Project>("project.add", { path: await temp() });
  const ws = await c.call<Workspace>("workspace.create", { project: project.id, mode: "folder" });
  const make = (extra: object = {}) =>
    c.call<Session>("session.create", { workspace: ws.id, agent: "claude", ...extra });

  const s = await make();
  expect(s.plan).toBe(true);
  expect((await make({ plan: false })).plan).toBeUndefined();
  expect((await make({ agent: "antigravity" })).plan).toBeUndefined();
  await expect(make({ agent: "antigravity", plan: true })).rejects.toThrow("antigravity has no plan mode");
  await expect(make({ plan: "yes" })).rejects.toThrow("plan");

  await c.call("settings.setHost", { patch: { plan: false } });
  expect((await make()).plan).toBeUndefined();
  await c.call("settings.setLocal", { project: project.id, patch: { plan: true } });
  expect((await make()).plan).toBe(true);

  await c.call("session.send", { session: s.id, text: "a" });
  await waitStatus(c, s.id, "idle");
  expect(fakeCalls[0]).toEqual({ call: "start", plan: true });
  expect((await c.call<Session>("session.configure", { session: s.id, plan: false })).plan).toBeUndefined();
  expect(fakeCalls.at(-1)).toEqual({ call: "configure" });
  expect((await c.call<Session>("session.configure", { session: s.id, plan: true })).plan).toBe(true);
  expect(fakeCalls.at(-1)).toEqual({ call: "configure", plan: true });

  await c.call("session.send", { session: s.id, text: "!planned" }); // the agent's plan approved
  await until(async () => !(await c.call<Session[]>("session.list")).find((x) => x.id === s.id)!.plan);
  c.close();
});

test("session.approve with a message: the agent gets it and the chat shows it as the user's", async () => {
  const c = await client((await start(await temp())).path);
  const s = await chat(c, await temp(), "folder", { permission: "ask" });
  await c.call("session.send", { session: s.id, text: "one" });
  await waitStatus(c, s.id, "needs-approval");
  const req = (await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).find(
    (e) => e.type === "approval_request",
  ) as { id: string };
  await expect(c.call("session.approve", { session: s.id, id: req.id, decision: "deny", message: 1 })).rejects.toThrow(
    "message must be a string",
  );
  await c.call("session.approve", { session: s.id, id: req.id, decision: "deny", message: "use sqlite" });
  await waitStatus(c, s.id, "idle");
  const evs = await c.call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  const at = evs.findIndex((e) => e.type === "approval_resolved");
  expect(evs[at + 1]).toMatchObject({ type: "user", text: "use sqlite" });
  expect(evs.find((e) => e.type === "tool_result")).toMatchObject({ output: "denied: use sqlite" });
  c.close();
});
