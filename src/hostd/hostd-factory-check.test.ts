// The factory line's check ([factory] check, factory.ts check): run in the worktree as a code item enters inspecting,
// before the inspector. Scripted agents (the inspector held) and a fake gh.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";
import { limits } from "./limits.ts";

afterEach(cleanup);
fakeGh();

test("a failing check goes back to the builder with its output's tail, no inspector; past the retries the human's", async () => {
  const { c, p, a, reach, list } = await line("commit", {
    inspector: {},
    retries: 1,
    check: "echo early; echo boom-tail >&2; exit 3",
  });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  const msg = await until(() => a.sends[1] ?? null, 10_000, "the builder told");
  expect(msg).toContain("failed on your work (exit 3)");
  expect(msg).toContain("early\nboom-tail");
  const done = await reach("ENG-1", "waiting-human");
  expect(done.reason).toBe("check failed: exit 3");
  expect(a.insp).toEqual([]);
  expect((await list()).log.map((l) => l.to)).toEqual([
    "proposed",
    "queued",
    "working",
    "claimed",
    "inspecting",
    "working",
    "claimed",
    "inspecting",
    "waiting-human",
  ]);
});

test("a passing check starts the inspector with its output's tail in the prompt", async () => {
  const { c, p, a } = await line("commit", { inspector: {}, check: "echo all-green-42" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2" });
  const i = await until(() => (a.insp[0]?.sends.length ? a.insp[0]! : null), 10_000, "the inspector's prompt");
  expect(i.sends[0]).toContain("The project's check passed; its output's end:\n\n---\nall-green-42\n---");
  expect(a.sends.length).toBe(1);
});

test("a check past its cap counts as a failure", async () => {
  const was = limits.factoryCheckMs;
  limits.factoryCheckMs = 300;
  try {
    const { c, p, a, reach } = await line("commit", { inspector: {}, retries: 0, check: "sleep 5" });
    await c.call("factory.enqueue", { project: p.id, key: "ENG-3" });
    expect((await reach("ENG-3", "waiting-human")).reason).toBe("check failed: timed out after 0.3 s");
    expect(a.insp).toEqual([]);
  } finally {
    limits.factoryCheckMs = was;
  }
});
