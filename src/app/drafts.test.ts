import { expect, test } from "bun:test";
import { loadDrafts, putDraft, saveDrafts } from "./drafts.ts";

test("each chat keeps its own draft, and they survive a reload", () => {
  let m = new Map<string, string>();
  m = putDraft(m, "h/a", "for a");
  m = putDraft(m, "h/b", "for b");
  expect(m.get("h/a")).toBe("for a");
  expect(putDraft(m, "h/a", "for a")).toBe(m); // unchanged: same map
  m = putDraft(m, "h/b", "");
  expect(m.has("h/b")).toBe(false);
  const raw = saveDrafts(m, "h/a");
  expect(JSON.parse(raw).text).toBe("for a"); // what main.rs's error page shows
  expect([...loadDrafts(raw)]).toEqual([["h/a", "for a"]]);
});

test("an older build's single draft and garbage both load", () => {
  expect([...loadDrafts(JSON.stringify({ k: "h/a", text: "old" }))]).toEqual([["h/a", "old"]]);
  expect(loadDrafts("{nope").size).toBe(0);
  expect(loadDrafts(null).size).toBe(0);
});
