// The readiness card (factory.ready): the facts enqueue checks, read from the ticket now; an epic's open children, each
// with theirs; the brief shown is the prompt the builder gets. Scripted agents, the tracker as a relaying client has it.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryReady, Project } from "../protocol.ts";
import { cleanup, fakeGh, line, temp, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

const rig = async (factory: object = {}) => {
  const l = await line("hang", factory);
  l.tk.strict = true;
  const ready = (key: string) => l.c.call<FactoryReady>("factory.ready", { project: l.p.id, key });
  return { ...l, ready };
};
const facts = (r: FactoryReady["rows"][number]) => Object.fromEntries(r.facts.map((f) => [f.id, [f.ok, f.detail]]));

test("1: facts from the ticket: criteria, kind, blockers, the line; each red one with its detail", async () => {
  const { ready, tk, enqueue, c, p } = await rig();
  tk.put("ENG-1", "Do it.", { kind: "research" });
  tk.put("ENG-2", "Just do it.", { criteria: null, kind: null });
  tk.put("ENG-3", "Wait.", { blockedBy: [{ key: "ENG-9", state: "In Progress", category: "started" }, { key: "ENG-8", state: "Done", category: "done" }, { key: "ENG-7", state: "Canceled", category: "canceled" }] });
  tk.put("ENG-4", "Old.", { category: "done", state: "Done" });
  tk.put("ENG-5", "Odd.", { kind: "chore" });
  const one = await ready("ENG-1");
  expect(one).toMatchObject({ key: "ENG-1", epic: false, line: { agent: "claude", inspector: false, maxTurns: 30, maxUsd: 10, wip: 1, queued: 0, gate: null, halted: false } });
  expect(facts(one.rows[0]!)).toEqual({ open: [true, "Todo"], criteria: [true, "1"], kind: [true, "research"], blockers: [true, ""], line: [true, ""], epic: [true, "0"] });
  expect(one.judgments.map((j) => [j.id, j.answer, j.shadow])).toEqual(["one_task", "clear", "fits", "injected", "duplicate"].map((id) => [id, null, true])); // no model admitted: shadow
  expect(one.rows[0]!.ready).toBe(true);
  expect(facts((await ready("ENG-2")).rows[0]!)).toMatchObject({ criteria: [false, "0"], kind: [false, ""] });
  const three = (await ready("ENG-3")).rows[0]!;
  expect([facts(three).blockers, three.ready]).toEqual([[false, "ENG-9 In Progress"], true]); // a done or canceled blocker is cleared; an open one: it waits on the line
  expect(facts((await ready("ENG-4")).rows[0]!).open).toEqual([false, "Done"]);
  expect(facts((await ready("ENG-5")).rows[0]!).kind).toEqual([false, "chore"]); // no kind of this project
  await enqueue("ENG-1", "Do it.", { kind: "research" });
  const on = facts((await ready("ENG-1")).rows[0]!).line!;
  expect([on[0], ["queued", "working"].includes(on[1] as string)]).toEqual([false, true]);
  await expect(c.call("factory.ready", { project: p.id, key: "ENG-404" })).rejects.toThrow("ENG-404 is no ticket of this repo's mapped tracker");
}, 30_000);

test("2: the brief shown is the prompt the builder gets as its run starts", async () => {
  const { ready, tk, c, p, a, item, reach } = await rig();
  tk.put("ENG-1", "One, as the card read it.", { title: "first" });
  const brief = (await ready("ENG-1")).rows[0]!.brief;
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  await reach("ENG-1", "working");
  expect((await item("ENG-1")).prompt).toBe(brief);
  await until(async () => a.sends.find((x) => x.includes(brief)) ?? null, 10_000, "the brief sent");
}, 30_000);

test("3: an epic lists its open children, each with its facts; the protected paths its briefs name", async () => {
  const { ready, tk } = await rig();
  tk.put("ENG-11", "Touch `.github/workflows/ci.yml` and src/a.ts.", { title: "ready kid" });
  tk.put("ENG-12", "Something.", { title: "vague kid", criteria: null });
  tk.put("ENG-10", "All of it.", { title: "epic", children: ["ENG-11", "ENG-12", { key: "ENG-13", category: "done", state: "Done" }] });
  const e = await ready("ENG-10");
  expect(e).toMatchObject({ key: "ENG-10", title: "epic", epic: true });
  expect(e.rows.map((r) => [r.key, r.ready])).toEqual([["ENG-11", true], ["ENG-12", false]]);
  expect(facts(e.rows[1]!).criteria).toEqual([false, "0"]);
  expect(e.rows[0]!.protected).toEqual([".github/workflows/ci.yml"]);
}, 30_000);

test("4: E8: no trusted [factory], or a folder that is no git repo, refuses the card itself", async () => {
  const { ready, tk, c, p, src } = await rig();
  tk.put("ENG-1", "Do it.");
  expect((await ready("ENG-1")).rows[0]!.ready).toBe(true);
  await c.call("settings.setLocal", { project: p.id, patch: { factory: null } });
  mkdirSync(join(src, ".duckdock"), { recursive: true });
  writeFileSync(join(src, ".duckdock/settings.toml"), "[factory]\nwip = 1\n"); // the project file's, never trusted here
  await expect(ready("ENG-1")).rejects.toThrow("has no factory settings ([factory] in its settings)");
  const folder = await c.call<Project>("project.add", { path: await temp() });
  await expect(c.call("factory.ready", { project: folder.id, key: "ENG-1" })).rejects.toThrow("is not a git repo");
}, 30_000);
