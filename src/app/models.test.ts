import { expect, test } from "bun:test";
import type { HostStatus } from "../protocol.ts";
import { canSeed, nextEffort, outside, seedLoadout, switchBy, unavailable } from "./models.tsx";

test("seedLoadout: model then favorites per agent, local first, deduplicated, at most 5, with the host's effort", () => {
  expect(seedLoadout([{ name: "local", settings: { agents: { claude: { model: "opus", favorites: ["sonnet"] } } } }]))
    .toEqual([{ agent: "claude", model: "opus" }, { agent: "claude", model: "sonnet" }]);
  const r = seedLoadout([
    { name: "server-1", settings: { agents: { claude: { model: "haiku", favorites: ["opus"] } } } },
    { name: "local", settings: { agents: { codex: { model: "gpt-6.1-sol", effort: "high" }, claude: { favorites: ["opus", "fable"] }, opencode: { favorites: ["a/b", "c/d"] } } } },
  ]);
  expect(r).toEqual([
    { agent: "claude", model: "opus" }, { agent: "claude", model: "fable" }, { agent: "codex", model: "gpt-6.1-sol", effort: "high" },
    { agent: "opencode", model: "a/b" }, { agent: "opencode", model: "c/d" },
  ]); // server-1's haiku is the sixth: cut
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
