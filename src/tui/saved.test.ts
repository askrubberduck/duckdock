import { expect, test } from "bun:test";
import { draftMap } from "./saved.ts";

// drafts.json as a map of the test's own; patches counted.
const store = (file: Record<string, string>) => {
  const patches: Record<string, string>[] = [];
  return { file, patches, load: () => ({ ...file }), patch: (p: Record<string, string>) => void (patches.push(p), Object.assign(file, p)) };
};

test("starting up writes nothing: an app edit right after it stays", async () => {
  const s = store({ "local/a": "stale", "local/b": "kept" });
  const { drafts } = draftMap(s, () => {});
  expect([...drafts]).toEqual([["local/a", "stale"], ["local/b", "kept"]]);
  s.file["local/a"] = "the app's"; // within the old 500 ms window
  await Bun.sleep(600);
  expect(s.patches).toEqual([]);
});

test("another client's changes are taken in (no write back); a draft typed here and the open composer's stay", async () => {
  const s = store({ "local/a": "a", "local/b": "b", "local/c": "c" });
  const { drafts, flush } = draftMap(s, () => {});
  drafts.set("local/a", "typed here");
  drafts.take({ "local/a": "app", "local/b": "app's b", "local/c": "app's c", "local/d": "new" }, "local/c");
  expect(Object.fromEntries(drafts)).toEqual({ "local/a": "typed here", "local/b": "app's b", "local/c": "c", "local/d": "new" });
  drafts.take({ "local/a": "app" }); // b, c and d gone there
  expect([...drafts.keys()]).toEqual(["local/a"]);
  drafts.take(undefined); // unreadable: nothing dropped
  expect(drafts.size).toBe(1);
  flush();
  expect(s.patches).toEqual([{ "local/a": "typed here" }]);
});
