import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { join } from "node:path";
import type { SharedState, StateSet } from "../client/prefs.ts";

// shared.ts, the store and the prefs are one per process and these tests leave them changed: they run in a process of
// their own, so the other app tests start clean.
if (!process.env.DD_SHARED_TEST) {
  test("shared state (in its own process)", async () => {
    const p = Bun.spawn(["bun", "test", "--timeout", "15000", import.meta.path], { cwd: join(import.meta.dir, "../.."), env: { ...process.env, DD_SHARED_TEST: "1" }, stdout: "inherit", stderr: "inherit" });
    expect(await p.exited).toBe(0);
  }, 60_000);
} else {
  // This browser's storage, holding what a build before 0.2.51 kept: seen seqs and drafts the file does not all have.
  const stored = new Map<string, string>();
  const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) } as Storage;
  globalThis.localStorage = globalThis.sessionStorage = storage;
  stored.set("duckdock.seen", JSON.stringify({ "local/old": 7, "local/both": 2 }));
  stored.set("duckdock.draft", JSON.stringify({ text: "", all: { "local/b": "browser only", "local/c": "browser's" } }));
  const { flushDrafts, seenStore, shelfOp, syncShared } = await import("./shared.ts");
  const { useDrafts } = await import("./drafts.ts");
  const { prefs } = await import("./settings.tsx");
  const { state } = await import("../client/store.ts");

  // serve as the app sees it: states pushed; setState taken, or refused while offline.
  const listeners = new Set<(u: any) => void>();
  let offline = false;
  const sent: (StateSet & { ifAbsent?: boolean })[] = [];
  const client = {
    on: (fn: (u: any) => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    setState: async (s: StateSet, ifAbsent?: boolean) => {
      if (offline) throw new Error("serve is disconnected");
      sent.push({ ...s, ...(ifAbsent && { ifAbsent }) });
    },
  };
  const push = (s: SharedState) => act(async () => listeners.forEach((fn) => fn({ type: "state", ...s })));
  const SEEN = { "local/both": 5, "local/file": 1, "local/old": 7 };

  let shown = new Map<string, string>();
  let setDrafts: ReturnType<typeof useDrafts>[1];
  function App() {
    const [d, set] = useDrafts(undefined);
    shown = d;
    setDrafts = set;
    return <text>.</text>;
  }
  const r = await testRender(<App />, { width: 4, height: 1 });
  const settle = (ms = 30) => act(async () => { await Bun.sleep(ms); await r.renderOnce(); });
  syncShared(client, () => {});

  test("migration: the browser's seen seqs and drafts the file lacks are merged in key by key, the old keys dropped once serve has them", async () => {
    await push({ seen: { "local/both": 5, "local/file": 1 }, drafts: { "local/a": "file only", "local/c": "file's" } });
    await settle();
    expect(Object.fromEntries(shown)).toEqual({ "local/a": "file only", "local/b": "browser only", "local/c": "file's\n\nbrowser's" });
    expect(seenStore.load()).toEqual({ "local/both": 5, "local/file": 1, "local/old": 7 });
    expect(sent).toContainEqual({ seen: { "local/old": 7, "local/both": 2 } });
    expect(stored.has("duckdock.seen")).toBe(false);
    await settle(550); // the drafts' flush
    expect(sent.at(-1)).toEqual({ drafts: { "local/b": "browser only", "local/c": "file's\n\nbrowser's" } });
    expect(stored.has("duckdock.draft.merged")).toBe(false); // not in the file yet: merged again on a reload
    await push({ seen: SEEN, drafts: Object.fromEntries(shown) }); // serve's answer
    await settle();
    expect(stored.get("duckdock.draft.merged")).toBe("1");
  });

  test("offline: a draft edit not taken by serve stays and is sent again on reconnect; the reconnect's older state does not undo it", async () => {
    const before = { "local/a": "file only", "local/b": "browser only", "local/c": "file's\n\nbrowser's" };
    offline = true;
    await act(async () => setDrafts((m) => new Map(m).set("local/a", "edited offline")));
    await settle(550); // the flush fails
    offline = false;
    const n = sent.length;
    const { "local/b": _, ...tuiDropped } = before; // meanwhile the TUI sent b
    await push({ seen: SEEN, drafts: tuiDropped });
    await settle();
    expect(Object.fromEntries(shown)).toEqual({ "local/a": "edited offline", "local/c": "file's\n\nbrowser's" }); // b: clean here, so taken
    await settle(550);
    expect(sent.slice(n)).toContainEqual({ drafts: { "local/a": "edited offline" } });
    state.seen.set("local/read-offline", 9); // a seen save lost the same way
    await push({ seen: SEEN, drafts: { ...tuiDropped, "local/a": "edited offline" } });
    expect(sent.at(-1)).toEqual({ seen: { "local/read-offline": 9 } });
    flushDrafts();
  });

  test("shelf: an op not taken yet stays over the file's shelf (a TUI move in it) and is sent again", async () => {
    await push({ seen: { ...SEEN, "local/read-offline": 9 }, drafts: {}, shelf: { groups: [], pins: ["from/w1"] } });
    expect(prefs().pins).toEqual(["from/w1"]);
    offline = true;
    shelfOp({ op: "place", k: "local/w2", to: "pin" });
    expect(prefs().pins).toEqual(["from/w1", "local/w2"]);
    await settle();
    offline = false;
    await push({ seen: { ...SEEN, "local/read-offline": 9 }, drafts: {}, shelf: { groups: [], pins: ["to/w9"] } }); // the TUI's rekey
    expect(prefs().pins).toEqual(["to/w9", "local/w2"]);
    await settle();
    expect(sent.at(-1)).toEqual({ ops: [{ op: "place", k: "local/w2", to: "pin" }] });
    r.renderer.destroy();
  });
}
