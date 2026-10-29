import { expect, test } from "bun:test";
import { claudeAcc } from "./turn-usage.ts";
import { mapClaudeMessage } from "./claude.ts";

const msg = (id: string, model: string, i: number, o: number, r = 0, w = 0) =>
  ({ type: "assistant", message: { id, model, content: [], usage: { input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w } } });

test("one message repeated per content block counts once; models apart; take resets", () => {
  const a = claudeAcc();
  a.add(msg("m1", "claude-opus-5-5", 2, 10, 100, 50));
  a.add(msg("m1", "claude-opus-5-5", 2, 30, 100, 50)); // same message, later block: final usage
  a.add(msg("m2", "claude-haiku-5-5", 5, 5));
  a.add(msg("m3", "<synthetic>", 9, 9));
  expect(a.take()).toEqual([
    { model: "claude-opus-5-5", tokens: { in: 2, out: 30, cacheRead: 100, cacheWrite: 50 } },
    { model: "claude-haiku-5-5", tokens: { in: 5, out: 5, cacheRead: 0, cacheWrite: 0 } },
  ]);
  expect(a.take()).toEqual([]);
});

test("claude's turn_complete carries the turn's usage, subagent messages included", () => {
  const cost: any = { total: 0, inTurn: true };
  mapClaudeMessage({ ...msg("m1", "claude-opus-5-5", 1, 2), parent_tool_use_id: null } as any, cost);
  mapClaudeMessage({ ...msg("s1", "claude-haiku-5-5", 3, 4), parent_tool_use_id: "toolu_1" } as any, cost);
  const out = mapClaudeMessage({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1, modelUsage: {}, result: "" } as any, cost);
  const end = out.find((e) => e.type === "turn_complete") as any;
  expect(end.usage.map((u: any) => u.model).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
});
