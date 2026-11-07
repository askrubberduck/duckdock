import { expect, test } from "bun:test";
import { enc, gen, ocBill, ocUser, stepAt } from "./usage-fixtures.ts";
import { parseAgy, parseOpencode, pb } from "./usage-scan.ts";

const oc = (m: { type: string; data: object }) => ({ type: m.type, data: JSON.stringify(m.data) });

test("opencode: a turn per user message, billed per provider/model with opencode's cost; synthetic and compaction rows are not turns; subagents join their turn", () => {
  const sonnet = { id: "sonnet", providerID: "anthropic" };
  const p = parseOpencode(
    { id: "ses_1", directory: "/r/duck" },
    [
      oc(ocUser(1000)),
      oc(ocBill(1001, 10, 0.1)),
      oc(ocBill(1002, 5, 0.2)),
      oc(ocBill(1003, 1, 0.3, sonnet)),
      { type: "compaction", data: JSON.stringify({ status: "completed", summary: "…" }) },
      { type: "synthetic", data: JSON.stringify({ text: "Continue", time: { created: 1004 } }) },
      oc(ocUser(2000)),
      oc(ocBill(2001, 7, 0)),
      { type: "assistant", data: "{bad" },
    ],
    [[oc(ocBill(1500, 100, 1, sonnet))]],
  );
  expect([p.agentSession, p.cwd, p.turns.map((t) => [t.turn, t.ts])]).toEqual([
    "ses_1",
    "/r/duck",
    [
      [1, 1000],
      [2, 2000],
    ],
  ]);
  expect(p.turns[0]!.usage).toEqual([
    { model: "openrouter/x", costUsd: 0.30000000000000004, tokens: { in: 15, out: 4, cacheRead: 0, cacheWrite: 0 } },
    { model: "anthropic/sonnet", costUsd: 1.3, tokens: { in: 101, out: 4, cacheRead: 0, cacheWrite: 0 } },
  ]);
  expect(p.turns[1]!.usage).toEqual([
    { model: "openrouter/x", costUsd: 0, tokens: { in: 7, out: 2, cacheRead: 0, cacheWrite: 0 } },
  ]);
});

test("pb: varints past 32 bits, nested messages, fixed fields skipped", () => {
  const m = pb(
    new Uint8Array([
      ...enc([
        [1, 2 ** 40],
        [2, enc([[1, "x"]])],
      ]),
      0x1d,
      1,
      2,
      3,
      4,
      0x21,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      ...enc([[5, 9]]),
    ]),
  );
  expect([
    m.get(1),
    new TextDecoder().decode(pb(m.get(2)![0] as Uint8Array).get(1)![0] as Uint8Array),
    m.get(5),
    m.has(3),
    m.has(4),
  ]).toEqual([[2 ** 40], "x", [9], false, false]);
});

test("agy: a turn per user_input step at its time, each generation to the turn of the step it followed, cwd from the trajectory", () => {
  const traj = enc([[1, enc([[1, "file:///r/my%20duck"]])]]);
  const p = parseAgy("conv", {
    trajectory: traj,
    steps: [
      { idx: 0, step_type: 14, metadata: stepAt(1_793_000_000_123) },
      { idx: 1, step_type: 15, metadata: stepAt(1_793_000_001_000) },
      { idx: 2, step_type: 14, metadata: stepAt(1_793_000_009_000) },
      { idx: 3, step_type: 15, metadata: null },
    ],
    gens: [
      gen(0, "claude-sonnet-5-5-low", 100, 10, 50),
      gen(1, "claude-sonnet-5-5-low", 20, 2, 5),
      gen(2, "gemini-4-argon", 7, 1, 0),
      gen(3, "gemini-4-argon", 0, 0, 0),
    ],
  });
  expect([p.agentSession, p.cwd, p.turns.map((t) => [t.turn, t.ts])]).toEqual([
    "conv",
    "/r/my duck",
    [
      [1, 1_793_000_000_123],
      [2, 1_793_000_009_000],
    ],
  ]);
  expect(p.turns.map((t) => t.usage)).toEqual([
    [{ model: "claude-sonnet-5-5-low", tokens: { in: 120, out: 12, cacheRead: 55, cacheWrite: 0 } }],
    [{ model: "gemini-4-argon", tokens: { in: 7, out: 1, cacheRead: 0, cacheWrite: 0 } }],
  ]);
});
