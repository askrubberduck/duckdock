import { expect, test } from "bun:test";
import type { HostStatus } from "../protocol.ts";
import type { ClientUpdate } from "../client/types.ts";
import { canSeed, loadout, needsSeed, nextEffort, optionItems, outside, seedLoadout, setLoadout, switchBy, syncLoadout, unavailable, type Slot } from "./models.tsx";
import { prefs, setPrefs } from "./settings.tsx";

test("seedLoadout: each host's model per agent, local first, deduplicated, at most 8, with the host's effort", () => {
  expect(seedLoadout([{ name: "local", settings: { agents: { claude: { model: "opus" } } } }])).toEqual([{ agent: "claude", model: "opus" }]);
  const h = (claude: string, codex: string, opencode: string) => ({ agents: { claude: { model: claude }, codex: { model: codex }, opencode: { model: opencode } } });
  const r = seedLoadout([
    { name: "server-1", settings: h("opus", "gpt-6-astra", "e/f") },
    { name: "local", settings: { agents: { codex: { model: "gpt-6.1-sol", effort: "high" }, claude: { model: "opus" }, opencode: { model: "a/b" } } } },
    { name: "server-2", settings: h("haiku", "x", "y/z") },
  ]);
  expect(r).toEqual([
    { agent: "claude", model: "opus" }, { agent: "codex", model: "gpt-6.1-sol", effort: "high" }, { agent: "opencode", model: "a/b" },
    { agent: "codex", model: "gpt-6-astra" }, { agent: "opencode", model: "e/f" },
    { agent: "claude", model: "haiku" }, { agent: "codex", model: "x" }, { agent: "opencode", model: "y/z" },
  ]); // server-1's opus is a duplicate; eight fit
  expect(seedLoadout([{ name: "local", settings: {} }])).toEqual([]);
});

test("unavailable: not installed, not signed in, not offered; unknown counts as available", () => {
  const st = (codex: boolean, auth: "ok" | "missing" = "ok") => ({
    tools: { git: null, tmux: null, gh: null, claude: { path: "/c", version: "1" }, codex: codex ? { path: "/x", version: "1" } : null, opencode: null },
    agents: { claude: { auth, detail: "" }, codex: { auth: "ok", detail: "" }, opencode: { auth: "unknown", detail: "" } },
  }) as HostStatus;
  const list = { models: [{ id: "opus", name: "Opus", efforts: [] }], fetchedAt: 0 };
  expect(unavailable({ agent: "codex", model: "gpt" }, "server-1", st(false), undefined)).toBe("codex not installed on server-1");
  expect(unavailable({ agent: "claude", model: "opus" }, "server-1", st(true, "missing"), list)).toBe("claude not signed in on server-1");
  expect(unavailable({ agent: "claude", model: "sonnet" }, "server-1", st(true), list)).toBe("not offered on server-1");
  expect(unavailable({ agent: "claude", model: "opus" }, "server-1", st(true), list)).toBeNull();
  expect(unavailable({ agent: "claude", model: "sonnet" }, "h", undefined, null)).toBeNull();
  expect(unavailable({ agent: "claude", model: "sonnet" }, "h", st(true), { ...list, error: "boom" })).toBeNull();
});

test("nextEffort cycles the model's levels, then back to the default", () => {
  expect(nextEffort(["low", "high"], "")).toBe("low");
  expect(nextEffort(["low", "high"], "low")).toBe("high");
  expect(nextEffort(["low", "high"], "high")).toBe("");
  expect(nextEffort(["low", "high"], "gone")).toBe("");
});

test("canSeed: local when it has a row, else any connected host", () => {
  const h = (name: string, connected: boolean) => ({ name, connected });
  expect(canSeed([])).toBe(false);
  expect(canSeed([h("local", false), h("server-1", true)])).toBe(false);
  expect(canSeed([h("local", true), h("server-1", false)])).toBe(true);
  expect(canSeed([h("server-1", true)])).toBe(true);
  expect(canSeed([h("server-1", false)])).toBe(false);
});

test("outside: a slot dragged off the slots row; an edge pixel counts as left", () => {
  const r = { left: 10, right: 110, top: 20, bottom: 60 };
  expect(outside(r, 50, 40)).toBe(false);
  expect(outside(r, 10, 20)).toBe(false);
  expect(outside(r, 110, 40)).toBe(true);
  expect(outside(r, 50, 19)).toBe(true);
  expect(outside(r, 0, 0)).toBe(true);
});

test("switchBy: own agent in place even mid-turn; another agent hands off, refused mid-turn", () => {
  const codex = { agent: "codex", model: "gpt" } as const;
  expect(switchBy("claude", "working", { agent: "claude", model: "opus" })).toBe("configure");
  expect(switchBy("claude", "idle", codex)).toBe("handoff");
  expect(switchBy("claude", "error", codex)).toBe("handoff");
  expect(switchBy("claude", "working", codex)).toBe("busy");
  expect(switchBy("claude", "needs-approval", codex)).toBe("busy");
});

test("syncLoadout: serve's file wins; a valid browser loadout seeds it once; edits go to serve", () => {
  const ls = new Map<string, string>();
  globalThis.localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v) } as Storage;
  let emit = (_: ClientUpdate) => {};
  const saved: [Slot[], boolean | undefined][] = [];
  syncLoadout({ on: (fn) => ((emit = fn), () => true), setLoadout: async (l, ifAbsent) => void saved.push([l, ifAbsent]) });
  const old = [{ agent: "claude" as const, model: "opus" }];
  setPrefs({ loadout: old });
  emit({ type: "loadout" }); // the file has none, this browser has one: seed the file with it
  expect(saved).toEqual([[old, true]]);
  expect(loadout()).toEqual(old);
  expect(prefs().loadout).toBeUndefined();
  expect(ls.get("duckdock.loadout.migrated")).toBe("1");
  setPrefs({ loadout: old }); // an older tab writes it back: the flag keeps it from migrating again
  emit({ type: "loadout" });
  expect(saved.length).toBe(1);
  expect(needsSeed()).toBe(true);
  emit({ type: "loadout", loadout: [{ agent: "codex", model: "gpt" }] }); // a TUI edit
  expect(loadout()).toEqual([{ agent: "codex", model: "gpt" }]);
  setLoadout([{ agent: "claude", model: "fable" }]);
  expect(saved.at(-1)).toEqual([[{ agent: "claude", model: "fable" }], false]);

  ls.clear(); // a browser whose legacy loadout is garbage: dropped, and the hosts seed instead
  setPrefs({ loadout: [{ agent: "vim", model: "" }] as never });
  emit({ type: "loadout" });
  expect(saved.length).toBe(2);
  expect(prefs().loadout).toBeUndefined();
  expect(needsSeed()).toBe(true);
  delete (globalThis as { localStorage?: Storage }).localStorage;
});

test("loadStatus: a refresh asks hostd to look again and keeps the known status until it answers (no flicker)", async () => {
  const { loadStatus, peekStatus } = await import("./models.tsx");
  const asked: unknown[] = [];
  let answer = (_: unknown) => {};
  const call = ((_h: string, _m: string, p: unknown) => (asked.push(p), new Promise((r) => (answer = r)))) as never;
  loadStatus(call, "stale-box");
  expect(peekStatus("stale-box")).toBeNull(); // never loaded: unknown
  answer({ tools: {}, agents: {} }); // claude missing
  await Bun.sleep(0);
  loadStatus(call, "stale-box", true); // reconnected, or the window came back
  expect(peekStatus("stale-box")).toEqual({ tools: {}, agents: {} } as never);
  answer({ tools: { claude: { path: "/bin/claude" } }, agents: {} });
  await Bun.sleep(0);
  expect(peekStatus("stale-box")?.tools.claude).toBeTruthy();
  expect(asked).toEqual([{}, { refresh: true }]); // re-reads the login PATH: a fresh install is found
});

test("optionItems: the default first (named where the agent says), then the values; a pick sets the id, the default null", () => {
  const got: (string | null)[] = [];
  const o = { id: "outputStyle", name: "Output style", values: [{ id: "default", name: "default" }, { id: "Learning", name: "Learning", description: "Teaches" }], default: "default" };
  const items = optionItems(o, "Learning", (v) => void got.push(v));
  expect(items.map((x) => [x!.label, !!x!.checked, x!.title])).toEqual([["default (default)", false, undefined], ["default", false, undefined], ["Learning", true, "Teaches"]]);
  items[0]!.act!();
  items[2]!.act!();
  expect(got).toEqual([null, "Learning"]);
  expect(optionItems({ ...o, default: undefined }, "", () => {})[0]).toMatchObject({ label: "default", checked: true });
});
