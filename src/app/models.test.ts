import { expect, test } from "bun:test";
import { groupModels, modelPatch } from "./models.tsx";

test("groupModels: favorites first in their order (unlisted: unavailable), then providers in listing order", () => {
  const m = (id: string, provider?: string) => ({ id, name: id.toUpperCase(), provider, efforts: [] });
  const { favs, groups } = groupModels([m("a/1", "A"), m("b/1", "B"), m("a/2", "A"), m("x")], ["a/2", "gone"]);
  expect(favs).toEqual([m("a/2", "A"), { id: "gone", name: "gone", efforts: [], unavailable: true }]);
  expect(groups).toEqual([["A", [m("a/1", "A")]], ["B", [m("b/1", "B")]], ["", [m("x")]]]);
  expect(groupModels([], undefined)).toEqual({ favs: [], groups: [] });
});

test("modelPatch: drops an effort the model that will run lacks; \"\" means the default model", () => {
  const ms = [{ id: "big", name: "Big", efforts: ["low", "high"] }, { id: "small", name: "Small", efforts: [] }];
  expect(modelPatch(ms, "small", "big", "high")).toEqual({ model: "small", effort: "" });
  expect(modelPatch(ms, "big", "small", "high")).toEqual({ model: "big" });
  expect(modelPatch(ms, "", "small", "high")).toEqual({ model: "", effort: "" }); // back to a default without efforts
  expect(modelPatch(ms, "", "big", "high")).toEqual({ model: "" });
  expect(modelPatch(ms, "small", "big", "")).toEqual({ model: "small" });
  expect(modelPatch(undefined, "small", undefined, "high")).toEqual({ model: "small" }); // not listed: kept
  expect(modelPatch(ms, "custom/x", "big", "high")).toEqual({ model: "custom/x" });
});
