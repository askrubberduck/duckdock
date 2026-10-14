import { expect, test } from "bun:test";
import { merge } from "../hostd/settings.ts";
import { diffPatch, prune } from "./settings.tsx";

test("diffPatch + prune: the patch merges the old settings into the edited ones", () => {
  const old = { env: { A: "1", B: "2" }, scripts: { setup: "x", run: { dev: { command: "d", default: true } } }, files: ["a"] };
  const edited = { env: { A: "1", C: "" , D: "4" }, scripts: { setup: "", run: { dev: { command: "d2" } } }, files: ["b"], prompt: "" };
  const p = diffPatch(prune(old), prune(edited));
  expect(p).toEqual({ env: { B: null, D: "4" }, scripts: { setup: null, run: { dev: { command: "d2", default: null } } }, files: ["b"] });
  expect(merge(old, p)).toEqual({ env: { A: "1", D: "4" }, scripts: { run: { dev: { command: "d2" } } }, files: ["b"] });
  expect(diffPatch({}, {})).toEqual({});
});
