import { expect, test } from "bun:test";
import { PRICES, priceOf } from "./prices.ts";
import codexModels from "../adapters/fixtures/codex-models.json";

const t = (i: number, o: number, r = 0, w = 0) => ({ in: i, out: o, cacheRead: r, cacheWrite: w });

test("prices per million tokens, cache read and write apart", () => {
  expect(priceOf("claude-sonnet-5-5", t(1_000_000, 0))).toBeCloseTo(PRICES["claude-sonnet-5-5"]!.in);
  expect(priceOf("claude-sonnet-5-5", t(0, 0, 1_000_000, 0))).toBeCloseTo(PRICES["claude-sonnet-5-5"]!.cacheRead);
});

test("a dated or suffixed id takes its family's price; an unknown model has none", () => {
  expect(priceOf("claude-haiku-5-5-20261001", t(1000, 1000))).toBe(priceOf("claude-haiku-5-5", t(1000, 1000)));
  expect(priceOf("claude-opus-5-5[1m]", t(1000, 0))).toBe(priceOf("claude-opus-5-5", t(1000, 0)));
  expect(priceOf("totally-new-model", t(1000, 0))).toBeNull();
});

test("every Claude model and every codex fixture model has a price", () => {
  const claude = [
    "fable-5-1",
    "mythos-5-1",
    "fable-5",
    "mythos-5",
    "opus-5-5",
    "opus-5",
    "opus-4-8",
    "opus-4-7",
    "opus-4-6",
    "sonnet-5-5",
    "sonnet-5",
    "sonnet-4-6",
    "haiku-5-5",
    "haiku-4-5",
  ].map((m) => `claude-${m}`);
  const codex = (codexModels as { data: { id: string }[] }[]).flatMap((p) => p.data.map((m) => m.id));
  expect(codex.length).toBeGreaterThan(0);
  for (const id of [...claude, ...codex]) expect(typeof priceOf(id, t(1000, 1000))).toBe("number");
});
