import { expect, test } from "bun:test";
import { en } from "../i18n/en.ts";
import { ru } from "../i18n/ru.ts";
import { answer, burst, CONFIRM_DELAY, cut, dispatch, fit, forCtx, keyId, KEYS, layout, matches, shownKeys, SIDES, windowStart, type Ctx } from "./keys.ts";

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
  expect(matches(KEYS, "ws", "ctrl+x").map((b) => b.id)).toEqual(["removeChat"]);
  expect(matches(KEYS, "scripts", "d")).toEqual([]);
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
  expect(wide).toMatchObject({ side: 40, accordion: false, composer: 3 });
  expect(wide.heights.reduce((a, b) => a + b, 0)).toBe(40 - 3 - 1);
  expect(Math.min(...wide.heights)).toBeGreaterThanOrEqual(3);
  const narrow = layout(80, 24, 0, "ws");
  expect(narrow).toMatchObject({ side: 28, accordion: true, composer: 3 });
  expect(narrow.heights).toEqual([17, 1, 1, 1]);
  expect(layout(80, 24, 0, "scripts").heights).toEqual([1, 1, 1, 17]);
  expect(layout(200, 50, 0, "ws").side).toBe(44);
  expect(layout(120, 40, 1, "ws").side).toBe(24);
  expect(layout(120, 40, 2, "ws").side).toBe(0);
  expect(layout(80, 20, 0, "ws").composer).toBe(1);
  expect(layout(120, 12, 0, "ws")).toMatchObject({ accordion: true, heights: [7, 1, 1, 1] });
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
  expect(burst("e", "ws")).toBe("compose");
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
