import { expect, test } from "bun:test";
import { en } from "../i18n/en.ts";
import { ru } from "../i18n/ru.ts";
import { usd } from "../i18n/index.ts";
import { recall } from "../client/store.ts";
import { answer, burst, parentDir, pathParts, CONFIRM_DELAY, cut, dispatch, fit, forCtx, keyId, KEYS, layout, matches, SEP, shownKeys, SIDES, statusSegs, windowStart, type Ctx } from "./keys.ts";

const k = (name: string, o: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; sequence: string }> = {}) =>
  ({ name, ctrl: false, meta: false, shift: false, sequence: name.length === 1 ? name : "", ...o });

test("keyId names printable keys by what they type", () => {
  expect(keyId(k("j"))).toBe("j");
  expect(keyId(k("j", { shift: true, sequence: "J" }))).toBe("J");
  expect(keyId(k("/", { shift: true, sequence: "?" }))).toBe("?");
  expect(keyId(k("x", { ctrl: true, sequence: "\x18" }))).toBe("ctrl+x");
  expect(keyId(k("tab", { shift: true, sequence: "\x1b[Z" }))).toBe("shift+tab");
  expect(keyId(k("space", { sequence: " " }))).toBe("space");
  expect(keyId(k("return", { sequence: "\r" }))).toBe("return");
});

test("every binding has a label in en and ru, and no key means two things in one context", () => {
  for (const b of KEYS) expect([b.id, en[b.label] && ru[b.label] ? "ok" : "missing"]).toEqual([b.id, "ok"]);
  const ctxs: Ctx[] = [...SIDES, "main", "trust"];
  for (const c of ctxs) {
    const seen = new Map<string, string>();
    for (const b of KEYS.filter((b) => b.ctx.includes(c))) for (const key of b.keys) {
      const prev = seen.get(key);
      if (prev) throw new Error(`${c}: ${key} is ${prev} and ${b.id}`);
      seen.set(key, b.id);
    }
  }
});

test("dispatch: the context first, then global; ctrl aliases from anywhere; a passing action falls through", () => {
  const ran: string[] = [];
  const run = (pass: string[]) => (b: { id: string }) => (ran.push(b.id), !pass.includes(b.id));
  expect(dispatch(KEYS, "chats", "y", run(["allow"]))).toBe(false);
  expect(ran).toEqual(["allow"]);
  expect(matches(KEYS, "chats", "n").map((b) => b.id)).toEqual(["newChat"]);
  expect(matches(KEYS, "main", "x").map((b) => b.id)).toEqual(["deny"]);
  expect(matches(KEYS, "ws", "ctrl+x").map((b) => b.id)).toEqual(["removeWs", "removeChat"]); // ^x on a workspace: archive or remove
  expect(matches(KEYS, "scripts", "d")).toEqual([]);
  expect(matches(KEYS, "ws", "r").map((b) => b.id)).toEqual(["restoreWs"]); // its confirm wants a y
  expect(matches(KEYS, "scripts", "r").map((b) => b.id)).toEqual(["restart"]);
  expect(matches(KEYS, "chats", "r")).toEqual([]); // a typed r there starts a message
  expect(matches(KEYS, "changes", "1").map((b) => b.id)).toEqual(["focus.ws"]);
  expect(matches(KEYS, "ws", "return").map((b) => b.id)).toEqual(["open"]);
  expect(dispatch(KEYS, "main", "y", () => false)).toBe(false);
});

test("every footer key is in the ? list of its context", () => {
  for (const c of [...SIDES, "main", "trust"] as Ctx[]) {
    const help = forCtx(KEYS, c);
    for (const b of KEYS.filter((b) => b.footer && b.ctx.includes(c))) expect(help).toContain(b);
  }
  expect(shownKeys(KEYS.find((b) => b.id === "removeChat")!)).toBe("d");
  expect(shownKeys(KEYS.find((b) => b.id === "down")!)).toBe("↓ j");
  expect(shownKeys(KEYS.find((b) => b.id === "find")!)).toBe("^k");
});

test("fit never wraps and keeps the last part", () => {
  const parts = ["enter type", "n new chat", "d remove chat", "c interrupt", "o native", "t shell"];
  for (const w of [20, 40, 80, 120]) {
    const s = fit(parts, w, "? keys");
    expect(s.length).toBeLessThanOrEqual(w);
    expect(s.endsWith("? keys")).toBe(true);
  }
  expect(fit(parts, 200, "? keys")).toBe(`${parts.join("  ")}  ? keys`);
  expect(cut("abcdef", 4)).toBe("abc…");
  expect(cut("abc", 4)).toBe("abc");
});

test("layout: accordion below 100 columns, side width, + modes, short terminals", () => {
  const wide = layout(120, 40, 0, "chats");
  expect(wide).toMatchObject({ side: 40, accordion: false });
  expect(wide.heights.reduce((a, b) => a + b, 0)).toBe(40 - 1);
  expect(Math.min(...wide.heights)).toBeGreaterThanOrEqual(3);
  const narrow = layout(80, 24, 0, "ws");
  expect(narrow).toMatchObject({ side: 28, accordion: true });
  expect(narrow.heights).toEqual([20, 1, 1, 1]);
  expect(layout(80, 24, 0, "scripts").heights).toEqual([1, 1, 1, 20]);
  expect(layout(200, 50, 0, "ws").side).toBe(44);
  expect(layout(120, 40, 1, "ws").side).toBe(24);
  expect(layout(120, 40, 2, "ws").side).toBe(0);
  expect(layout(120, 12, 0, "ws")).toMatchObject({ accordion: true, heights: [8, 1, 1, 1] });
});

test("windowStart keeps the selection in view", () => {
  expect(windowStart(0, 50, 10)).toBe(0);
  expect(windowStart(25, 50, 10)).toBe(20);
  expect(windowStart(49, 50, 10)).toBe(40);
  expect(windowStart(3, 5, 10)).toBe(0);
  for (let i = 0; i < 50; i++) {
    const s = windowStart(i, 50, 7);
    expect(i >= s && i < s + 7).toBe(true);
  }
});

test("burst: a lone bound key is a verb; a word, or a key no verb takes, is typing", () => {
  expect(burst("d", "chats")).toBe("dispatch");
  expect(burst("n", "chats")).toBe("dispatch");
  expect(burst("j", "trust")).toBe("dispatch"); // matches global; the trust popup filters to its own keys
  for (const w of ["deploy", "dy", "yes", "nd", "ad"]) for (const c of [...SIDES, "main"] as Ctx[]) expect([w, c, burst(w, c)]).toEqual([w, c, "compose"]);
  expect(burst("z", "chats")).toBe("compose");
  expect(burst("e", "scripts")).toBe("compose");
  expect(burst("e", "ws")).toBe("dispatch");
  expect(burst(" ", "scripts")).toBe("dispatch");
  expect(burst(" ", "chats")).toBe("compose");
  // A held j or K moves; a held d or y does not repeat its verb.
  expect(burst("jjj", "chats")).toBe("dispatch");
  expect(burst("KK", "main")).toBe("dispatch");
  expect(burst("dd", "chats")).toBe("compose");
  expect(burst("yy", "main")).toBe("compose");
});

test("answer: only a lone y after CONFIRM_DELAY says yes; any other key cancels", () => {
  expect(answer("y", 1000 + CONFIRM_DELAY, 1000)).toBe("yes");
  expect(answer("y", 1000 + CONFIRM_DELAY - 1, 1000)).toBe("wait");
  for (const b of ["deploy", "yy", "Y", "e", "n", "p"]) expect([b, answer(b, 5000, 1000)]).toEqual([b, "no"]);
  // "deploy" at human speed: d opened the confirm, each later key arrives alone. e cancels; y never confirms.
  const slow = (keys: string, gap: number) => {
    let open = true, yes = false;
    [...keys].forEach((c, i) => {
      if (!open) return;
      const r = answer(c, 1000 + (i + 1) * gap, 1000);
      if (r !== "wait") open = false;
      if (r === "yes") yes = true;
    });
    return { open, yes };
  };
  for (const gap of [100, 250]) expect(slow("eploy", gap)).toEqual({ open: false, yes: false });
  expect(slow("y", 500)).toEqual({ open: false, yes: true });
  expect(slow("y", 100)).toEqual({ open: true, yes: false });
});

test("status line: model, context, limits, age; drops segments right to left to fit", () => {
  const now = 1e12;
  const o = {
    model: "claude-opus-5-5", effort: "high", now, createdAt: now - 37 * 60e3,
    windows: [{ label: "5h", usedPercent: 3, resetsAt: now + 226 * 60e3 }, { label: "week", usedPercent: 89, resetsAt: now + 1016 * 60e3 }, { label: "week:Fable", usedPercent: 19, resetsAt: null }],
    context: { used: 693_000, window: 1_000_000 },
  };
  const line = (w: number) => statusSegs(o, w).map((s) => s.text).join(SEP);
  expect(line(120)).toBe("claude-opus-5-5 · high │ ctx ▕███░░▏69% │ 5h ▕░░░░░▏3% 3h46m │ wk ▕████░▏89% 16h56m │ 37m");
  expect(statusSegs(o, 120).map((s) => s.level)).toEqual(["", "", "", "warn", ""]);
  expect(line(80)).toBe("claude-opus-5-5 · high │ ctx ▕███░░▏69% │ 5h ▕░░░░░▏3% 3h46m");
  expect(line(48)).toBe("claude-opus-5-5 · high │ ctx ▕███░░▏69%");
  expect(line(80).length).toBeLessThanOrEqual(80);
  expect(line(20)).toBe("claude-opus-5-5 · h…");
  const full = { ...o, context: { used: 196_000, window: 200_000 }, windows: [] };
  expect(statusSegs(full, 120).map((s) => [s.text, s.level])[1]).toEqual(["ctx ▕█████▏98%", "err"]);
  expect(statusSegs({ ...o, windows: [], cost: 1.5 }, 120).map((s) => s.text).slice(-2)).toEqual([usd(1.5), "37m"]);
});

test("pathParts: the directory fs.list lists and the part that filters it", () => {
  expect(pathParts("~/")).toEqual({ dir: "~/", tail: "" });
  expect(pathParts("~/co")).toEqual({ dir: "~/", tail: "co" });
  expect(pathParts("~/code/app")).toEqual({ dir: "~/code/", tail: "app" });
  expect(pathParts("/srv/")).toEqual({ dir: "/srv/", tail: "" });
  expect(pathParts("~")).toEqual({ dir: "~", tail: "" });
  expect(pathParts("code")).toEqual({ dir: "~/", tail: "code" });
});

test("m on a workspace moves it; on a chat it still picks the model", () => {
  expect(matches(KEYS, "ws", "m").map((b) => b.id)).toEqual(["moveWs"]);
  expect(matches(KEYS, "chats", "m").map((b) => b.id)).toEqual(["model"]);
});

test("parentDir: one level up, none above the root", () => {
  expect(parentDir("/Users/vk/code")).toBe("/Users/vk/");
  expect(parentDir("/Users/vk/code/")).toBe("/Users/vk/");
  expect(parentDir("/Users")).toBe("/");
  expect(parentDir("/")).toBeUndefined();
  expect(parentDir("/Users/vk/code/x", "/Users/vk")).toBe("~/code/");
  expect(parentDir("/Users/vk/code", "/Users/vk")).toBe("~/");
  expect(parentDir("/Users/vk", "/Users/vk")).toBe("/Users/");
  expect(parentDir("/Users/vkx/a", "/Users/vk")).toBe("/Users/vkx/");
});

test("composer history: up from the first line goes back, down from the last comes forward to the draft", () => {
  expect(recall(2, -1, true, 0, 1)).toBe(0); // draft -> newest
  expect(recall(2, 0, true, 0, 1)).toBe(1);
  expect(recall(2, 1, true, 0, 1)).toBeNull(); // oldest: nothing further
  expect(recall(2, 1, false, 0, 1)).toBe(0);
  expect(recall(2, 0, false, 0, 1)).toBe(-1); // back to the draft
  expect(recall(2, -1, false, 0, 1)).toBeNull();
  expect(recall(2, -1, true, 1, 3)).toBeNull(); // multi-line: arrows move between lines first
  expect(recall(2, 0, false, 1, 3)).toBeNull();
  expect(recall(2, 0, false, 2, 3)).toBe(-1);
  expect(recall(0, -1, true, 0, 1)).toBeNull(); // nothing sent yet
});
