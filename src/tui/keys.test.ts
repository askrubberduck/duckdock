import { expect, test } from "bun:test";
import { en } from "../i18n/en.ts";
import { ru } from "../i18n/ru.ts";
import { usd } from "../i18n/index.ts";
import { recall } from "../client/store.ts";
import { anchorOf, answer, asks, attention, barW, edgeTop, footBorder, scrollPct, tabBorder, thumb, ESC_AGAIN, parentDir, QUIT_AGAIN, reopen, route, SLASH, type Mode, pathParts, CONFIRM_DELAY, cut, dispatch, fit, forCtx, helpKeys, keyId, KEYS, layout, matches, neighbour, newBelow, restoreTop, SEP, shortModel, shownKeys, SIDES, caret, slashAt, statusSegs, TAB_MAX, TAB_MIN, tabBar, tabW, width, windowStart, type Ctx } from "./keys.ts";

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

test("a Russian layout's letter is the Latin key it sits on: bindings and y answer there too", () => {
  expect(keyId(k("н", { sequence: "н" }))).toBe("y");
  expect(keyId(k("Т", { shift: true, sequence: "Т" }))).toBe("N");
  expect(keyId(k("х", { sequence: "х" }))).toBe("["); // its punctuation keys too, shifted ones included
  expect(["ъ", "Х", "Ъ", "ж", "э", "б", "ю", "ё", ".", ",", "\""].map((c) => keyId(k(c, { sequence: c })))).toEqual(["]", "{", "}", ";", "'", ",", ".", "`", "/", "?", "@"]);
  expect(answer("н", CONFIRM_DELAY, 0)).toBe("yes");
  expect(answer("т", CONFIRM_DELAY, 0)).toBe("no");
});

test("every binding has a label in en and ru, and no key means two things in one context", () => {
  for (const b of KEYS) expect([b.id, en[b.label] && ru[b.label] ? "ok" : "missing"]).toEqual([b.id, "ok"]);
  const ctxs: Ctx[] = [...SIDES, "chats", "main", "trust"];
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
  expect(dispatch(KEYS, "chats", "m", run(["model"]))).toBe(false);
  expect(ran).toEqual(["model"]);
  expect(matches(KEYS, "chats", "n").map((b) => b.id)).toEqual(["newChat"]);
  expect(matches(KEYS, "main", "u").map((b) => b.id)).toEqual(["usage"]);
  expect(matches(KEYS, "chats", "y")).toEqual([]); // approvals are the prompt's (main.tsx)
  expect(matches(KEYS, "ws", "ctrl+x").map((b) => b.id)).toEqual(["removeWs", "removeChat"]); // ^x on a workspace: archive or remove
  expect(matches(KEYS, "scripts", "d")).toEqual([]);
  expect(matches(KEYS, "ws", "r").map((b) => b.id)).toEqual(["restoreWs"]); // its confirm wants a y
  expect(matches(KEYS, "scripts", "r").map((b) => b.id)).toEqual(["restart"]);
  expect(matches(KEYS, "chats", "r")).toEqual([]); // a typed r there starts a message
  expect(matches(KEYS, "changes", "1").map((b) => b.id)).toEqual(["focus.ws"]);
  expect(matches(KEYS, "scripts", "2").map((b) => b.id)).toEqual(["focus.changes"]); // panels renumbered: no chats panel
  expect(matches(KEYS, "ws", "return").map((b) => b.id)).toEqual(["open"]);
  expect(dispatch(KEYS, "main", "y", () => false)).toBe(false);
});

test("every footer key is in the ? list of its context", () => {
  for (const c of [...SIDES, "chats", "main", "trust"] as Ctx[]) {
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

test("cut and fit count terminal columns and never split a grapheme", () => {
  expect(cut("日本語テキスト", 7)).toBe("日本語…"); // 2 columns each
  expect(width(cut("日本語テキスト", 6))).toBeLessThanOrEqual(6);
  expect(cut("ok 👍🏽 fine", 5)).toBe("ok …"); // the skin-toned thumb (2 columns) does not fit before the …
  expect(cut("👨‍👩‍👧 family", 4)).toBe("👨‍👩‍👧 …"); // a ZWJ family stays whole
  expect(cut("🇯🇵🇯🇵🇯🇵", 5)).toBe("🇯🇵🇯🇵…");
  for (const w of [3, 8, 13]) expect(width(fit(["日本語 一", "二 三四", "emoji 🎉"], w, "? 鍵"))).toBeLessThanOrEqual(w);
  expect(cut("x", -3)).toBe("");
});

test("layout: accordion below 100 columns, side width, + modes, short terminals", () => {
  const wide = layout(120, 40, 0, "changes");
  expect(wide).toMatchObject({ side: 40, accordion: false });
  expect(wide.heights.reduce((a, b) => a + b, 0)).toBe(40 - 1);
  expect(Math.min(...wide.heights)).toBeGreaterThanOrEqual(3);
  const narrow = layout(80, 24, 0, "ws");
  expect(narrow).toMatchObject({ side: 28, accordion: true });
  expect(narrow.heights).toEqual([21, 1, 1]);
  expect(layout(80, 24, 0, "scripts").heights).toEqual([1, 1, 21]);
  expect(layout(200, 50, 0, "ws").side).toBe(44);
  expect(layout(120, 40, 1, "ws").side).toBe(24);
  expect(layout(120, 40, 2, "ws").side).toBe(0);
  expect(layout(120, 12, 0, "ws")).toMatchObject({ accordion: true, heights: [9, 1, 1] });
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

// Types `text` key by key, gap ms apart, from `focus`: what each key routes to. A key that opens the composer moves
// focus there, as main.tsx does.
function typed(text: string, focus: Ctx | "composer", m: Mode = { cmd: false, escAt: 0, quitAt: 0 }, gap = 150, working = true) {
  let now = 1e6;
  return [...text].map((ch) => {
    const r = route(m, { focus, id: keyId(k(ch)), ch, text: focus === "composer", working, now: (now += gap) });
    if (r === "compose") focus = "composer";
    return r;
  });
}

test("router: typed words never run a verb from any focus, at any speed", () => {
  for (const w of ["and", "can", "deploy", "yes", "quit"]) for (const f of [...SIDES, "chats", "main", "composer"] as const) for (const gap of [5, 60, 150, 600]) {
    const rs = typed(w, f, undefined, gap);
    expect([w, f, rs.includes("verb")]).toEqual([w, f, false]);
    expect(rs[0]).toBe(f === "composer" ? "input" : "compose");
  }
});

test("router: esc is command mode, where bound letters act and an unbound one types again", () => {
  const m: Mode = { cmd: false, escAt: 0, quitAt: 0 };
  expect(route(m, { focus: "chats", id: "escape", ch: "", text: false, working: false, now: 1 })).toBe("verb"); // back, and command mode
  expect(m.cmd).toBe(true);
  expect(typed("jjm", "chats", m)).toEqual(["verb", "verb", "verb"]); // m: model
  expect(typed("z", "chats", m)).toEqual(["compose"]);
  expect(m.cmd).toBe(false);
  expect(typed("m", "chats", m)).toEqual(["compose"]);
  // Leaving the composer (for the workspaces panel) is not: typing goes on; arrows, enter and ctrl aliases work either way.
  m.cmd = true;
  expect(route(m, { focus: "composer", id: "escape", ch: "", text: true, working: false, now: 1 })).toBe("leave");
  expect(m.cmd).toBe(false);
  expect(typed("now", "ws", m)).toEqual(["compose", "input", "input"]); // not n: new workspace
  for (const id of ["down", "return", "tab", "ctrl+n"]) expect(route({ cmd: false, escAt: 0, quitAt: 0 }, { focus: "chats", id, ch: "", text: false, working: false, now: 1 })).toBe("verb");
});

test("router: the composer keeps every ctrl key but ^c ^v ^q", () => {
  const m: Mode = { cmd: false, escAt: 0, quitAt: 0 };
  for (const id of ["ctrl+k", "ctrl+o", "ctrl+t", "ctrl+x", "ctrl+n", "ctrl+d", "ctrl+a", "ctrl+w", "ctrl+u"]) expect([id, route(m, { focus: "composer", id, ch: "", text: true, working: true, now: 1 })]).toEqual([id, "input"]);
  expect(route(m, { focus: "composer", id: "ctrl+v", ch: "", text: true, working: false, now: 1 })).toBe("paste");
  expect(route(m, { focus: "composer", id: "ctrl+q", ch: "", text: true, working: false, now: 1 })).toBe("quit");
});

test("router: ^c clears a draft on screen from any focus, then twice within QUIT_AGAIN quits", () => {
  const m: Mode = { cmd: false, escAt: 0, quitAt: 0 };
  const c = (focus: Ctx | "composer", text: boolean, now: number) => route(m, { focus, id: "ctrl+c", ch: "", text, working: true, now });
  expect(c("ws", true, 500)).toBe("clear");
  expect(c("composer", true, 1000)).toBe("clear");
  expect(c("composer", false, 1100)).toBe("quitArm");
  expect(c("composer", false, 1200)).toBe("quit");
  expect(c("chats", false, 10_000)).toBe("quitArm");
  expect(c("chats", false, 10_000 + QUIT_AGAIN)).toBe("quitArm"); // too late: asks again
});

test("router: esc esc from the composer interrupts a running turn, not an idle one or a slow second esc", () => {
  const esc = (m: Mode, focus: Ctx | "composer", now: number, working = true) => route(m, { focus, id: "escape", ch: "", text: false, working, now });
  const m: Mode = { cmd: false, escAt: 0, quitAt: 0 };
  expect([esc(m, "composer", 1000), esc(m, "chats", 1300)]).toEqual(["leave", "interrupt"]);
  expect([esc(m, "composer", 5000), esc(m, "chats", 5000 + ESC_AGAIN)]).toEqual(["leave", "verb"]);
  expect([esc(m, "composer", 9000, false), esc(m, "chats", 9100, false)]).toEqual(["leave", "verb"]);
  expect([esc(m, "chats", 20_000), esc(m, "chats", 20_100)]).toEqual(["verb", "verb"]); // from a panel: back, back
});

test("slash word: at the start or after a space, under the cursor; a pick replaces just it", () => {
  expect(slashAt("/rev", 4)).toEqual({ q: "rev", from: 0, to: 4 });
  expect(slashAt("/", 1)).toEqual({ q: "", from: 0, to: 1 });
  expect(slashAt("please run /rev", 15)).toEqual({ q: "rev", from: 11, to: 15 });
  expect(slashAt("please run /rev now", 13)).toEqual({ q: "rev", from: 11, to: 15 }); // the cursor inside the word
  expect(slashAt("line\n/rev", 9)).toEqual({ q: "rev", from: 5, to: 9 });
  expect(slashAt("please run /rev now", 19)).toBeNull(); // the cursor on another word
  expect(slashAt("a/b", 3)).toBeNull();
  expect(slashAt("/rev ", 5)).toBeNull(); // a space typed: done
  expect(slashAt("", 0)).toBeNull();
  expect(slashAt("сделай /co", 10)).toEqual({ q: "co", from: 7, to: 10 });
  expect(slashAt("中文 /co", 6)).toEqual({ q: "co", from: 3, to: 6 });
});

test("caret: the textarea's cursor as a plainText index, past Cyrillic, CJK and emoji", async () => {
  const { createTestRenderer } = await import("@opentui/core/testing");
  const { TextareaRenderable } = await import("@opentui/core");
  const { renderer } = await createTestRenderer({ width: 40, height: 4 });
  const ta = new TextareaRenderable(renderer, { width: 30, height: 2 });
  renderer.root.add(ta);
  for (const s of ["сделай /co", "中文 /co", "a👍b\nc /co"]) {
    ta.setText(s);
    ta.gotoBufferEnd();
    expect([s, caret(ta)]).toEqual([s, s.length]);
  }
  renderer.destroy();
});

test("approval line: what runs (the prompt's question); another chat's names it and how to get there", () => {
  expect(asks({ agent: "claude", tool: "Bash", input: { command: "npm test\nrm -rf x" } })).toBe("◐ Claude wants to run: npm test");
  expect(asks({ agent: "codex", tool: "Edit", input: { file_path: "a.ts" } })).toBe("◐ Codex wants to use Edit: a.ts");
  expect(asks({ agent: "claude", tool: "Bash", input: { command: "ls" }, chat: "fix tests", more: 2 })).toBe("◐ fix tests: Claude wants to run: ls — esc ! opens it (+2)");
  expect(asks({ agent: "claude", tool: "Bash", input: { command: "ls" }, chat: "fix tests", here: true })).toBe("◐ fix tests: Claude wants to run: ls — enter to answer");
});

test("duckdock's own / commands each run a binding (its label is the description)", () => {
  for (const [name, id] of Object.entries(SLASH)) expect([name, KEYS.some((b) => b.id === id)]).toEqual([name, true]);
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
  expect(line(120)).toBe("claude-opus-5-5 high · ctx ▕███░░▏69% · 5h ▕░░░░░▏3% 3h46m · wk ▕████░▏89% 16h56m · 37m");
  expect(statusSegs(o, 120).map((s) => s.level)).toEqual(["", "", "", "warn", ""]);
  expect(line(80)).toBe("claude-opus-5-5 high · ctx ▕███░░▏69% · 5h ▕░░░░░▏3% 3h46m");
  expect(line(48)).toBe("claude-opus-5-5 high · ctx ▕███░░▏69%");
  expect(line(80).length).toBeLessThanOrEqual(80);
  expect(line(19)).toBe("claude-opus-5-5 hi…");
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

test("attention: title counts waiting and unread chats; the bell rings on an off-screen chat's new wait or turn end", () => {
  const m = (o: Record<string, "input" | "working" | "unread" | "error" | undefined>) => new Map(Object.entries(o));
  expect(attention(undefined, m({ a: "input", b: "unread", c: "unread", d: "working" }))).toEqual({ title: "⠋ 1 · duckdock · ! 1 · ● 2", ring: false, working: 1 });
  expect(attention(undefined, m({ a: "working", b: "working", c: "input" }), undefined, 12).title).toBe("⠹ 2 · duckdock · ! 1"); // frame 12: the third step
  expect(attention(undefined, m({ a: undefined }))).toEqual({ title: "duckdock", ring: false, working: 0 });
  expect(attention(m({ a: "working" }), m({ a: "input" })).ring).toBe(true); // approval
  expect(attention(m({ a: "working" }), m({ a: "unread" })).ring).toBe(true); // turn ended
  expect(attention(m({ a: "working" }), m({ a: "error" })).ring).toBe(true);
  expect(attention(m({ a: "working" }), m({ a: "input" }), "a").ring).toBe(false); // on screen
  expect(attention(m({ a: "input" }), m({ a: "input" })).ring).toBe(false); // no transition
  expect(attention(m({ a: undefined }), m({ a: "unread" })).ring).toBe(false); // a reply mid-turn is no turn end
  expect(attention(m({ a: "input" }), m({ a: "working" })).ring).toBe(false);
  expect(attention(m({}), m({ b: "input" })).ring).toBe(true); // a new chat already waiting
});

test("chat tabs: [ ] and 1-9 in command mode, alt+ from anywhere; typed in the composer or outside command mode they type", () => {
  expect(matches(KEYS, "chats", "[").map((b) => b.id)).toEqual(["tabPrev"]);
  expect(matches(KEYS, "chats", "]").map((b) => b.id)).toEqual(["tabNext"]);
  expect(matches(KEYS, "chats", "3")[0]!.id).toBe("tab"); // before the global focus.scripts
  expect(matches(KEYS, "ws", "[").map((b) => b.id)).toEqual(["stackDown"]); // the tree's own [ ]
  expect(matches(KEYS, "ws", "meta+2").map((b) => b.id)).toEqual(["tab"]);
  const m: Mode = { cmd: true, escAt: 0, quitAt: 0 };
  expect(typed("[]19", "chats", m)).toEqual(["verb", "verb", "verb", "verb"]);
  expect(typed("[1]", "composer", m)).toEqual(["input", "input", "input"]);
  expect(typed("1[", "chats")).toEqual(["compose", "input"]); // not in command mode: a message
  for (const id of ["meta+1", "meta+9", "meta+[", "meta+]"]) expect(route({ cmd: false, escAt: 0, quitAt: 0 }, { focus: "composer", id, ch: "", text: true, working: false, now: 1 })).toBe("verb");
  expect(route({ cmd: false, escAt: 0, quitAt: 0 }, { focus: "composer", id: "meta+return", ch: "", text: true, working: false, now: 1 })).toBe("input"); // a newline
  expect(keyId(k("1", { meta: true, sequence: "\x1b1" }))).toBe("meta+1");
  expect(shownKeys(KEYS.find((b) => b.id === "tab")!)).toBe("1-9");
});

test("tab bar: whole titles when they fit, then cut, then a window around the open tab with hidden counts and marks", () => {
  const tabs = ["alpha", "beta", "a much longer title here", "delta", "epsilon"].map((title) => ({ title }));
  const all = (w: number, open = 0) => tabBar(tabs, open, w);
  const full = tabs.reduce((s, x) => s + tabW(x.title), 3);
  expect(all(full)).toMatchObject({ left: 0, right: 0 });
  expect(all(full).shown.map((x) => x.title)).toEqual(tabs.map((x) => x.title));
  const cutBar = all(full - 5);
  expect(cutBar).toMatchObject({ left: 0, right: 0 });
  expect(cutBar.shown[2]!.title).toBe("a much longer titl…"); // only the long one gives, by the 5 columns short
  expect(cutBar.shown[0]!.title).toBe("alpha");
  const narrow = all(40, 3);
  expect(narrow.shown.some((x) => x.i === 3)).toBe(true);
  expect(narrow.left + narrow.right + narrow.shown.length).toBe(5);
  expect(narrow.left).toBeGreaterThan(0);
  for (const w of [12, 20, 30, 40, 60, 80]) for (let open = 0; open < 5; open++) {
    const b = all(w, open);
    const size = b.shown.reduce((s, x) => s + tabW(x.title), 3) + (b.left ? String(b.left).length + 4 : 0) + (b.right ? String(b.right).length + 4 : 0);
    expect([w, open, size <= w || b.shown.length === 1]).toEqual([w, open, true]);
    expect(b.shown.map((x) => x.i)).toContain(open);
    expect(b.shown.every((x) => width(x.title) <= Math.max(TAB_MIN, ...tabs.map((t) => width(t.title))))).toBe(true);
  }
  expect(all(14, 2)).toMatchObject({ left: 2, right: 2 }); // only the open tab and the counts
  expect(width(all(14, 2).shown[0]!.title)).toBeLessThanOrEqual(TAB_MIN);
  expect(tabBar([], -1, 10)).toEqual({ shown: [], left: 0, right: 0, leftMark: undefined, rightMark: undefined });
});

test("tab bar: a long title is cut to TAB_MAX however wide the row, so it leaves room for the next", () => {
  const long = "я хочу выпустить релиз и сделать библиотеку публичной, опубликовать";
  const b = tabBar([{ title: long }, { title: "пересмотри публичный ридми и проверь всё" }, { title: "ok" }], 0, 200);
  expect(b).toMatchObject({ left: 0, right: 0 });
  expect(b.shown.map((x) => width(x.title))).toEqual([TAB_MAX, TAB_MAX, 2]);
  expect(b.shown[0]!.title.endsWith("…")).toBe(true);
  expect(tabW("ok")).toBe(9); // ` n m ok │`
});

test("tab bar: a hidden tab's mark shows on its side's count, the most urgent one", () => {
  const tabs = Array.from({ length: 8 }, (_, i) => ({ title: `chat number ${i}`, mark: i === 7 ? ("input" as const) : i === 6 ? ("unread" as const) : i === 1 ? ("working" as const) : undefined }));
  const b = tabBar(tabs, 3, 50);
  expect(b.right).toBeGreaterThan(0);
  expect(b.rightMark).toBe("input");
  expect(b.leftMark).toBe(b.left >= 7 ? "input" : b.left > 1 ? "working" : undefined);
  expect(tabBar(tabs, 7, 50).rightMark).toBeUndefined();
});

test("tab border: the tabs win the row, the info is cut first and dropped when short, every width exact", () => {
  const tabs = [{ title: "Fix the login redirect loop" }, { title: "Review the session cookie flags" }], info = "f00d · local · fix/login · port 41010";
  const row = (w: number, head = "» [0]") => {
    const r = tabBorder(tabs, 0, head, info, w);
    expect(4 + width(head) + barW(r.b) + r.fill + (r.info ? width(r.info) + 2 : 0)).toBe(w);
    expect(r.fill).toBeGreaterThanOrEqual(1);
    return r;
  };
  expect(row(140)).toMatchObject({ info, fill: 140 - 4 - 5 - 72 - width(info) - 2 }); // both tabs whole, the info whole
  expect(row(96).info).toBe("f00d · loca…");
  expect(row(80)).toMatchObject({ info: "" }); // the tabs cut to fit, no room left for the info
  expect(row(80).b.shown).toHaveLength(2);
  expect(row(40, "[0]").b).toMatchObject({ right: 1 }); // only the open tab, the other counted
});

test("thumb and edgeTop: the scroll position on the right border, and back", () => {
  expect(thumb(0, 10, 10)).toBeUndefined(); // it all fits
  expect(thumb(0, 100, 20)).toEqual({ at: 0, size: 4 });
  expect(thumb(80, 100, 20)).toEqual({ at: 16, size: 4 }); // the end: the thumb's last row on the last row
  expect(thumb(40, 100, 20)).toEqual({ at: 8, size: 4 });
  expect(thumb(5, 10_000, 20)).toEqual({ at: 0, size: 1 }); // at least a row
  expect(edgeTop(0, 100, 20)).toBe(0);
  expect(edgeTop(19, 100, 20)).toBe(80);
  expect(edgeTop(40, 100, 20)).toBe(80); // dragged past the end
  expect(edgeTop(-3, 100, 20)).toBe(0);
  expect(scrollPct(0, 100, 20)).toBe(0);
  expect(scrollPct(40, 100, 20)).toBe(50);
  expect(scrollPct(79, 100, 20)).toBeUndefined(); // following again
  expect(scrollPct(0, 10, 20)).toBeUndefined();
});

test("footBorder: position and marker right-aligned, the marker kept when narrow", () => {
  const row = (pos: string, marker: string, w: number) => {
    const r = footBorder(pos, marker, w);
    const text = width(r.pos) + (r.pos && r.marker ? 3 : 0) + width(r.marker);
    expect(3 + r.fill + (text ? text + 2 : 0)).toBe(w);
    return r;
  };
  const m = "↓ 7 new · G";
  for (const w of [140, 100, 80, 40]) expect(row("42%", m, w)).toMatchObject({ pos: "42%", marker: m });
  expect(row("42%", "", 140)).toMatchObject({ pos: "42%", marker: "", fill: 140 - 3 - 5 });
  expect(row("", "", 80)).toMatchObject({ fill: 77 }); // at the bottom: a plain line
  expect(row("42%", m, 18)).toMatchObject({ pos: "", marker: m }); // the marker beats the position
  expect(row("42%", m, 12).marker).toBe("↓ 7 n…");
  expect(row("top", "", 6)).toMatchObject({ pos: "", fill: 3 });
});

test("reopen: the chat open last in the workspace, else a waiting one, else unread, else the first", () => {
  const ks = ["h/a", "h/b", "h/c"], marks: Record<string, "input" | "unread" | undefined> = { "h/b": "unread", "h/c": "input" };
  expect(reopen(ks, "h/a", (k) => marks[k])).toBe("h/a");
  expect(reopen(ks, undefined, (k) => marks[k])).toBe("h/c");
  expect(reopen(ks, "h/gone", () => undefined)).toBe("h/a");
  expect(reopen(ks, undefined, (k) => (k === "h/b" ? "unread" : undefined))).toBe("h/b");
  expect(reopen([], "h/a", () => undefined)).toBeUndefined();
});

test("removing the open chat opens the next tab, else the previous; none when it was the last", () => {
  const ks = ["h/a", "h/b", "h/c"];
  expect(neighbour(ks, "h/b")).toBe("h/c");
  expect(neighbour(ks, "h/c")).toBe("h/b");
  expect(neighbour(["h/a"], "h/a")).toBeUndefined();
  expect(neighbour(ks, "h/x")).toBeUndefined();
});

test("no chat open while the workspace has tabs (removed elsewhere): reopen picks a remaining one, waiting first", () => {
  const left = ["h/a", "h/c"];
  expect(reopen(left, "h/b", (k) => (k === "h/c" ? "input" : undefined))).toBe("h/c");
  expect(reopen(left, "h/b", () => undefined)).toBe("h/a");
});

test("the chat view's ? list: digits are tabs there, so the panel keys show their other keys or not at all", () => {
  const chat = new Map(helpKeys(KEYS, "chats").map(({ b, keys }) => [b.id, keys]));
  expect(chat.get("tab")).toBe("1-9");
  expect(chat.has("focus.ws")).toBe(false);
  expect(chat.get("focus.changes")).toBe("^d");
  expect(chat.get("focus.scripts")).toBe("^s");
  expect(chat.get("focus.main")).toBe("0");
  expect(chat.get("next")).toBe("tab");
  const ws = new Map(helpKeys(KEYS, "ws").map(({ b, keys }) => [b.id, keys]));
  expect([ws.get("focus.ws"), ws.get("focus.changes")]).toEqual(["1", "2"]);
  expect(KEYS.filter((b) => b.footer && ["tab", "tabPrev", "tabNext"].includes(b.id))).toEqual([]);
});

test("jump keys: g/G and home/end in the chat view and the main view; import moved off g", () => {
  for (const c of ["chats", "main"] as Ctx[]) {
    expect(["g", "home"].map((x) => matches(KEYS, c, x)[0]?.id)).toEqual(["top", "top"]);
    expect(["G", "end"].map((x) => matches(KEYS, c, x)[0]?.id)).toEqual(["bottom", "bottom"]);
    expect(helpKeys(KEYS, c).find((x) => x.b.id === "top")?.keys).toBe("g home");
  }
  expect(matches(KEYS, "chats", "I").map((b) => b.id)).toEqual(["import"]);
  // Import is found where chats start: the workspaces panel and the chats, in both footers.
  for (const c of ["ws", "chats"] as Ctx[]) {
    expect(["I", "ctrl+g"].map((x) => matches(KEYS, c, x)[0]?.id)).toEqual(["import", "import"]);
    expect(forCtx(KEYS, c).some((b) => b.id === "import" && b.footer)).toBe(true);
  }
  expect(matches(KEYS, "ws", "g")).toEqual([]); // types into the composer there
});

test("transcript place: the entry at the top and the rows into it, kept as pages load above; gone or at the end: the bottom", () => {
  const es = [{ id: "ev-1", y: 1, height: 4 }, { id: "ev-2", y: 5, height: 0 }, { id: "ev-3", y: 5, height: 10 }];
  expect(anchorOf(es, 7)).toEqual({ id: "ev-3", off: 2 });
  expect(anchorOf(es, 0)).toEqual({ id: "ev-1", off: -1 }); // the handoff line above the first entry
  expect(anchorOf(es, 99)).toBeUndefined();
  const older = [{ id: "ev-0", y: 0, height: 30 }, ...es.map((e) => ({ ...e, y: e.y + 30 }))];
  expect(restoreTop({ id: "ev-3", off: 2 }, older, 40)).toBe(37);
  expect(restoreTop({ id: "ev-1", off: -1 }, es, 40)).toBe(0);
  expect(restoreTop({ id: "ev-9", off: 0 }, es, 40)).toBeUndefined(); // evicted or reloaded
  expect(restoreTop({ id: "ev-3", off: 8 }, es, 13)).toBeUndefined(); // content shrank: that is the end
  expect(restoreTop(undefined, es, 40)).toBeUndefined();
});

test("new below: entries after the last one seen at the bottom", () => {
  expect(newBelow([1, 2, 5, 9], 2)).toBe(2);
  expect(newBelow([-3, -1, 1, 2], 2)).toBe(0); // an older page loaded above is not new
  expect(newBelow([1, 2], undefined)).toBe(0);
});

test("shortModel: claude and gpt ids short, the rest as they are", () => {
  expect(shortModel("claude-opus-5-5")).toBe("opus 5.5");
  expect(shortModel("claude-sonnet-4-5-20250929")).toBe("sonnet 4.5");
  expect(shortModel("claude-opus-4-20250514")).toBe("opus 4");
  expect(shortModel("claude-haiku-5-5[1m]")).toBe("haiku 5.5");
  expect(shortModel("gpt-6.1-sol")).toBe("sol 6.1");
  expect(shortModel("gpt-6-astra")).toBe("astra 6");
  expect(shortModel("gpt-5.6-terra")).toBe("terra 5.6");
  expect(shortModel("gpt-reserve")).toBe("reserve");
  for (const x of ["codex-auto-review", "anthropic/claude-opus-4-1", "opencode/big-pickle", "claude-3-5-sonnet-20241022", "opus"]) expect(shortModel(x)).toBe(x);
});
