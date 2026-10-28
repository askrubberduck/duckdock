import { expect, test } from "bun:test";
import { putDraft } from "./drafts.ts";

test("each chat keeps its own draft", () => {
  let m = new Map<string, string>();
  m = putDraft(m, "h/a", "for a");
  m = putDraft(m, "h/b", "for b");
  expect(m.get("h/a")).toBe("for a");
  expect(putDraft(m, "h/a", "for a")).toBe(m); // unchanged: same map
  m = putDraft(m, "h/b", "");
  expect(m.has("h/b")).toBe(false);
});
