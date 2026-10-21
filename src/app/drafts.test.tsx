import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useEffect } from "react";
import { loadDrafts, putDraft, saveDrafts, useDrafts } from "./drafts.ts";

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

// The app's storage, of the test's own: localStorage kept across a quit, sessionStorage not.
const fake = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
};
globalThis.localStorage = fake();

// The composer's draft for chat h/a, typed once mounted when given.
function App({ typed }: { typed?: string }) {
  const [drafts, setDrafts] = useDrafts("h/a");
  useEffect(() => void (typed && setDrafts((m) => putDraft(m, "h/a", typed))), []);
  return <text>{drafts.get("h/a") ?? "none"}</text>;
}
async function show(typed?: string) {
  const s = await testRender(<App typed={typed} />, { width: 20, height: 1 });
  for (let i = 0; i < 2; i++) await act(async () => { await Bun.sleep(20); await s.renderOnce(); });
  const shown = s.captureCharFrame().trim();
  s.renderer.destroy();
  return shown;
}

test("an unsent draft is back after the app quits and starts again", async () => {
  globalThis.sessionStorage = fake();
  expect(await show("half a thought")).toBe("half a thought");
  globalThis.sessionStorage = fake(); // the quit: sessionStorage gone
  expect(await show()).toBe("half a thought");
});

test("a draft from a build that kept it in sessionStorage survives the reload into this one", async () => {
  globalThis.localStorage = fake();
  globalThis.sessionStorage = fake();
  sessionStorage.setItem("duckdock.draft", saveDrafts(new Map([["h/a", "from before"]]), "h/a"));
  expect(await show()).toBe("from before");
});
