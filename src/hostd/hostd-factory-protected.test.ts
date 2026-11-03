// Protected paths (factory.ts touched): a claimed item whose branch touches one goes to the human before any
// inspector or PR. Scripted agents and a fake gh.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterFactory } from "../protocol.ts";
import { git } from "./git.ts";
import { cleanup, commit, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);

const { ghCalls, ghReset } = fakeGh();

test.each([["inspected", { inspector: {} }], ["not inspected", {}]])("a commit under .github/ (%s): waiting-human with the path, no inspector, no PR", async (_, factory) => {
  ghReset();
  const cwds: string[] = [];
  const { c, p, a, reach } = await line("held", factory, undefined, (f): AdapterFactory => async (o) => (cwds.push(o.cwd), f(o)));
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "touch ci" });
  const emit = await until(() => a.emits[0] ?? null, 10_000, "the builder's turn");
  mkdirSync(join(cwds[0]!, ".github", "workflows"), { recursive: true });
  writeFileSync(join(cwds[0]!, ".github", "workflows", "ci.yml"), "on: push\n");
  writeFileSync(join(cwds[0]!, "ok.txt"), "x\n");
  await git(cwds[0]!, ["add", "."]);
  await commit(cwds[0]!, "ci");
  emit({ type: "turn_complete", costUsd: 0.1 });
  const it = await reach("ENG-1", "waiting-human");
  expect(it.reason).toBe("protected paths changed: .github/workflows/ci.yml");
  await Bun.sleep(300);
  expect([it.inspector, a.insp.length, ghCalls().filter((l) => l.startsWith("pr "))]).toEqual([null, 0, []]);
});

test("a commit outside protected paths: the inspector starts", async () => {
  const { c, p, a, item } = await line("commit", { inspector: {} });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2", prompt: "x" });
  await until(() => (a.insp[0]?.sends.length ? true : null), 10_000, "the inspector's prompt");
  expect((await item("ENG-2")).state).toBe("inspecting");
});
