import { expect, test } from "bun:test";
import { defaultModel } from "./agents.tsx";

// Settings › Agents' row names an agent's default model: the loadout's slot, else the host's setting, else the CLI's own.
test("defaultModel: loadout slot, then host setting, then the CLI's default", () => {
  const list = { models: [
    { id: "opus", name: "Opus 5.5", provider: "", efforts: ["low", "high"], isDefault: true },
    { id: "sonnet", name: "Sonnet 5.5", provider: "", efforts: [] },
  ], fetchedAt: 0 } as never;
  expect(defaultModel(list, { agent: "claude", model: "sonnet", effort: "low" }, { model: "opus" })).toBe("Sonnet 5.5");
  expect(defaultModel(list, undefined, { model: "sonnet" })).toBe("Sonnet 5.5");
  expect(defaultModel(list, undefined, {})).toBe("Opus 5.5");
  expect(defaultModel(undefined, undefined, { model: "x" })).toBe("x");
  expect(defaultModel(undefined, undefined, {})).toBeUndefined();
});
