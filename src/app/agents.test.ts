import { expect, test } from "bun:test";
import { defaultModel } from "./agents.tsx";

// Settings › Agents names where an agent's default model comes from: the loadout's slot, else the host override,
// else the CLI's own default; the effort picker offers the shown model's efforts.
test("defaultModel: loadout slot, then host override, then the CLI's default", () => {
  const list = { models: [
    { id: "opus", name: "Opus 5.5", provider: "", efforts: ["low", "high"], isDefault: true },
    { id: "sonnet", name: "Sonnet 5.5", provider: "", efforts: [] },
  ], fetchedAt: 0 } as never;
  expect(defaultModel(list, { agent: "claude", model: "sonnet", effort: "low" }, { model: "opus", effort: "high" }))
    .toEqual({ src: "loadout", name: "Sonnet 5.5", effort: "low", efforts: [] });
  expect(defaultModel(list, undefined, { model: "sonnet", effort: "high" })).toEqual({ src: "host", name: "Sonnet 5.5", effort: "high", efforts: [] });
  expect(defaultModel(list, undefined, { effort: "low" })).toEqual({ src: "cli", name: "Opus 5.5", effort: "low", efforts: ["low", "high"] });
  expect(defaultModel(undefined, undefined, {})).toEqual({ src: "cli", name: undefined, effort: undefined, efforts: [] });
});
