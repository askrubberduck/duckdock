import { afterEach, expect, test } from "bun:test";
import { fakeCalls } from "../adapters/fake.ts";
import type { Project, Session, Workspace } from "../protocol.ts";
import { cleanup, client, start, temp, until, waitStatus } from "./hostd-harness.ts";

afterEach(async () => {
  fakeCalls.length = 0;
  await cleanup();
});

test("plan mode: on by default, host setting and project override, configure, and the agent leaving it", async () => {
  const c = await client((await start(await temp())).path);
  const project = await c.call<Project>("project.add", { path: await temp() });
  const ws = await c.call<Workspace>("workspace.create", { project: project.id, mode: "folder" });
  const make = (extra: object = {}) => c.call<Session>("session.create", { workspace: ws.id, agent: "claude", ...extra });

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
