// Keymap and layout rules for the TUI shell. One table drives key dispatch, the footer and the ? menu.
import { ctxLevel, ctxPct, span, windowLevel } from "../client/store.ts";
import { t, usd, type MsgKey } from "../i18n/index.ts";
import type { ContextUsage, UsageWindow } from "../protocol.ts";

export type Side = "ws" | "chats" | "changes" | "scripts";
export type Ctx = Side | "main" | "trust" | "global";
export const SIDES: Side[] = ["ws", "chats", "changes", "scripts"];

// keys[0] is the one shown. Ctrl keys are the old bindings: hidden aliases that work from any focus,
// the composer included.
export interface Binding { id: string; ctx: Ctx[]; keys: string[]; label: MsgKey; footer?: boolean }

const G: Ctx[] = ["global"];
export const KEYS: Binding[] = [
  // Approvals: only while the pending one shows in the main view (the chat transcript).
  { id: "allow", ctx: ["chats", "main"], keys: ["y"], label: "tui.k.allow", footer: true },
  { id: "always", ctx: ["chats", "main"], keys: ["a"], label: "tui.k.always", footer: true },
  { id: "deny", ctx: ["chats", "main"], keys: ["x"], label: "tui.k.deny", footer: true },
  // First in its group: on an archived row it is the one footer key that matters.
  { id: "restoreWs", ctx: ["ws"], keys: ["r"], label: "tui.k.restoreWs", footer: true },
  { id: "restartHostd", ctx: ["ws"], keys: ["R"], label: "tui.k.restartHostd", footer: true },
  { id: "open", ctx: ["ws"], keys: ["return"], label: "tui.k.open", footer: true },
  { id: "newWs", ctx: ["ws"], keys: ["n"], label: "tui.k.newWs", footer: true },
  { id: "addProject", ctx: ["ws"], keys: ["a"], label: "tui.k.addProject", footer: true },
  { id: "trust", ctx: ["ws"], keys: ["p", "ctrl+p"], label: "tui.k.trust", footer: true },
  { id: "removeWs", ctx: ["ws"], keys: ["d", "ctrl+r", "ctrl+x"], label: "tui.k.removeWs", footer: true },
  { id: "stackDown", ctx: ["ws"], keys: ["["], label: "tui.k.stackDown", footer: true },
  { id: "stackUp", ctx: ["ws"], keys: ["]"], label: "tui.k.stackUp", footer: true },
  { id: "moveWs", ctx: ["ws"], keys: ["m"], label: "tui.k.moveWs" },
  { id: "compose", ctx: ["chats"], keys: ["return"], label: "tui.k.compose", footer: true },
  { id: "model", ctx: ["chats", "main"], keys: ["m"], label: "tui.k.model", footer: true },
  { id: "usage", ctx: ["chats", "main"], keys: ["u"], label: "tui.k.usage", footer: true },
  { id: "expand", ctx: ["chats", "main"], keys: ["v"], label: "tui.k.expand", footer: true },
  { id: "newChat", ctx: ["chats"], keys: ["n", "ctrl+n"], label: "tui.k.newChat", footer: true },
  { id: "removeChat", ctx: ["chats"], keys: ["d", "ctrl+x"], label: "tui.k.removeChat", footer: true },
  { id: "interrupt", ctx: ["chats", "main"], keys: ["c", "ctrl+c"], label: "tui.k.interrupt", footer: true },
  { id: "native", ctx: ["chats"], keys: ["o", "ctrl+o"], label: "tui.k.native", footer: true },
  { id: "shell", ctx: ["chats"], keys: ["t", "ctrl+t"], label: "tui.k.shell", footer: true },
  { id: "import", ctx: ["chats"], keys: ["g", "ctrl+g"], label: "tui.k.import" },
  { id: "showMain", ctx: ["changes"], keys: ["return"], label: "tui.k.showDiff", footer: true },
  { id: "turnPrev", ctx: ["changes"], keys: ["["], label: "tui.k.turnPrev", footer: true },
  { id: "turnNext", ctx: ["changes"], keys: ["]"], label: "tui.k.turnNext", footer: true },
  { id: "editor", ctx: ["ws", "changes"], keys: ["e"], label: "tui.k.editor", footer: true },
  { id: "toggle", ctx: ["scripts"], keys: ["space"], label: "tui.k.toggle", footer: true },
  { id: "restart", ctx: ["scripts"], keys: ["r"], label: "tui.k.restart", footer: true },
  { id: "showMain", ctx: ["scripts"], keys: ["return"], label: "tui.k.showLog", footer: true },
  { id: "setTrusted", ctx: ["trust"], keys: ["t"], label: "tui.k.trusted", footer: true },
  { id: "setAsk", ctx: ["trust"], keys: ["a"], label: "tui.k.ask", footer: true },
  { id: "setUnsafe", ctx: ["trust"], keys: ["u"], label: "tui.k.unsafe", footer: true },
  { id: "approve", ctx: ["trust"], keys: ["A"], label: "tui.k.approve", footer: true },
  { id: "focus.ws", ctx: G, keys: ["1"], label: "tui.k.focusWs" },
  { id: "focus.chats", ctx: G, keys: ["2"], label: "tui.k.focusChats" },
  { id: "focus.changes", ctx: G, keys: ["3", "ctrl+d"], label: "tui.k.focusChanges" },
  { id: "focus.scripts", ctx: G, keys: ["4", "ctrl+s"], label: "tui.k.focusScripts" },
  { id: "focus.main", ctx: G, keys: ["0"], label: "tui.k.focusMain" },
  { id: "next", ctx: G, keys: ["tab"], label: "tui.k.next" },
  { id: "prev", ctx: G, keys: ["shift+tab"], label: "tui.k.prev" },
  { id: "down", ctx: G, keys: ["down", "j"], label: "tui.k.down" },
  { id: "up", ctx: G, keys: ["up", "k"], label: "tui.k.up" },
  { id: "scrollDown", ctx: ["main", "global"], keys: ["J", "pagedown"], label: "tui.k.scrollDown", footer: true },
  { id: "scrollUp", ctx: ["main", "global"], keys: ["K", "pageup"], label: "tui.k.scrollUp", footer: true },
  { id: "compose", ctx: G, keys: ["i"], label: "tui.k.compose" },
  { id: "filter", ctx: G, keys: ["/"], label: "tui.k.filter" },
  { id: "find", ctx: G, keys: ["ctrl+k"], label: "tui.k.find" },
  { id: "back", ctx: G, keys: ["escape"], label: "tui.k.back" },
  { id: "bigger", ctx: G, keys: ["+"], label: "tui.k.bigger" },
  { id: "smaller", ctx: G, keys: ["_"], label: "tui.k.smaller" },
  { id: "jump", ctx: G, keys: ["!"], label: "tui.k.jump" },
  { id: "log", ctx: G, keys: ["@"], label: "tui.k.log" },
  { id: "help", ctx: G, keys: ["?"], label: "tui.k.help" },
  { id: "quit", ctx: G, keys: ["q", "ctrl+q"], label: "tui.k.quit" },
];

interface KeyLike { name: string; ctrl: boolean; meta: boolean; shift: boolean; sequence: string }
// "j", "J", "?", "ctrl+x", "shift+tab", "return", "space", ...: printable keys by what they type.
export function keyId(k: KeyLike): string {
  if (k.ctrl) return `ctrl+${k.name}`;
  if (k.meta) return `meta+${k.name}`;
  if (k.name === "tab" && k.shift) return "shift+tab";
  return k.sequence.length === 1 && k.sequence > " " && k.sequence !== "\x7f" ? k.sequence : k.name;
}

const SHOW: Record<string, string> = { down: "↓", up: "↑", return: "enter", escape: "esc", pagedown: "pgdn", pageup: "pgup", "shift+tab": "S-tab" };
export const showKey = (k: string) => SHOW[k] ?? (k.startsWith("ctrl+") ? `^${k.slice(5)}` : k);
// What ? lists: the keys without the hidden ctrl aliases (a ctrl key that is the only key stays).
export const shownKeys = (b: Binding) => b.keys.filter((k, i) => i === 0 || !k.startsWith("ctrl+")).map(showKey).join(" ");

// Bindings for a key in a context: that context's first, then global ones; a ctrl key matches anywhere.
export function matches(table: Binding[], ctx: Ctx, id: string): Binding[] {
  const has = (b: Binding) => b.keys.includes(id);
  const local = table.filter((b) => has(b) && b.ctx.includes(ctx));
  const rest = table.filter((b) => has(b) && !b.ctx.includes(ctx) && (b.ctx.includes("global") || id.startsWith("ctrl+")));
  return [...local, ...rest];
}

// Runs the first binding whose action takes the key; an action returns false to pass (e.g. y with no approval).
export function dispatch(table: Binding[], ctx: Ctx, id: string, run: (b: Binding) => boolean | void): boolean {
  return matches(table, ctx, id).some((b) => run(b) !== false);
}

// Keys a context shows: its own, then global ones.
export const forCtx = (table: Binding[], ctx: Ctx) => [...new Set([...table.filter((b) => b.ctx.includes(ctx)), ...table.filter((b) => b.ctx.includes("global"))])];

// Type-ahead. Printable keys pressed while no input has focus wait BURST ms for the next one: a lone key
// is a verb, two or more within BURST of each other are typing and go to the composer, so a typed word
// ("deploy") never runs its letters. A key no verb takes is typing too.
export const BURST = 40;
export const keyOf = (c: string) => (c === " " ? "space" : c);
// A held movement key can repeat faster than BURST: a run of one of these still moves.
const REPEATS = ["down", "up", "scrollDown", "scrollUp"];
export function burst(buf: string, ctx: Ctx): "dispatch" | "compose" {
  const m = matches(KEYS, ctx, keyOf(buf[0]!));
  if (buf.length === 1) return m.length ? "dispatch" : "compose";
  return [...buf].every((c) => c === buf[0]) && m.some((b) => REPEATS.includes(b.id)) ? "dispatch" : "compose";
}
// Destructive and trust confirms: only a lone y, pressed CONFIRM_DELAY ms or more after the question opened,
// says yes; an early y waits; any other key says no, so the rest of a word typed slowly ("deploy") cancels.
export const CONFIRM_DELAY = 400;
export const answer = (buf: string, start: number, opened: number) =>
  buf !== "y" ? "no" : start - opened >= CONFIRM_DELAY ? "yes" : "wait";

// Add project: the typed path's directory (listed with fs.list) and the part after it (filters that list).
// Anything not starting with / or ~ filters the home directory.
export function pathParts(q: string): { dir: string; tail: string } {
  const i = q.lastIndexOf("/");
  if (!q.startsWith("/") && !q.startsWith("~")) return { dir: "~/", tail: q };
  return i < 0 ? { dir: "~", tail: "" } : { dir: q.slice(0, i + 1), tail: q.slice(i + 1) };
}

// "/a/b" -> "/a/", "/a" -> "/"; the root has none. Under home it's written ~/.
export function parentDir(path: string, home?: string): string | undefined {
  if (path === "/") return;
  const up = `${path.replace(/\/+$/, "").replace(/\/[^/]*$/, "")}/`;
  return home && (up + "/").startsWith(`${home}/`) && up.length > home.length ? `~${up.slice(home.length)}` : up;
}

// One line: parts joined by two spaces, dropped from the end until `last` fits after them.
export function fit(parts: string[], width: number, last = ""): string {
  const out = [...parts];
  const line = () => [...out, last].filter(Boolean).join("  ");
  while (out.length && line().length > width) out.pop();
  return cut(line(), width);
}

// ponytail: counts UTF-16 units; wide (CJK) characters would overflow by their extra column.
export const cut = (s: string, n: number) => (n <= 0 ? "" : s.length > n ? `${s.slice(0, n - 1)}…` : s);

export type Screen = 0 | 1 | 2; // normal, half, full (main view only)
export interface Layout { side: number; accordion: boolean; heights: number[] }

// Side column: a third of the width (28-44); half mode 20%; full mode none. Below 100 columns the
// side panels (or too few rows for four) become an accordion: the open one takes the height, the others
// shrink to their title. The composer lives in the chat view; only the status line spans the bottom.
export function layout(cols: number, rows: number, screen: Screen, open: Side): Layout {
  const side = screen === 2 ? 0 : screen === 1 ? Math.max(20, Math.round(cols * 0.2)) : Math.min(44, Math.max(28, Math.round(cols / 3)));
  const h = Math.max(rows - 1, SIDES.length);
  const accordion = cols < 100 || h < SIDES.length * 3 + 4;
  const i = SIDES.indexOf(open);
  let heights: number[];
  if (accordion) heights = SIDES.map((_, j) => (j === i ? h - (SIDES.length - 1) : 1));
  else {
    // Weights 2:1:1:1, the open panel one more; at least 3 rows (border and one row) each.
    const w = SIDES.map((_, j) => (j === 0 ? 2 : 1) + (j === i ? 1 : 0));
    const sum = w.reduce((a, b) => a + b, 0);
    heights = w.map((x) => Math.max(3, Math.floor((h * x) / sum)));
    heights[i]! += h - heights.reduce((a, b) => a + b, 0);
  }
  return { side, accordion, heights };
}

// First visible row of a list `height` rows tall that keeps `sel` in view, centred where possible.
export const windowStart = (sel: number, count: number, height: number) =>
  Math.max(0, Math.min(sel - Math.floor(height / 2), count - height));

// The chat's status line under the composer: model · effort | context | 5h and week limits with their resets |
// cost | chat age. Segments drop from the right until the line fits width (joined by SEP): age, cost, then limits.
export interface Seg { text: string; level: string } // level: "", "warn" or "err"
export const SEP = " │ ";
export const bar = (pct: number, n = 5) => `▕${"█".repeat(Math.round((Math.min(100, pct) / 100) * n)).padEnd(n, "░")}▏`;
export function statusSegs(o: { model?: string; effort?: string; windows: UsageWindow[]; createdAt: number; context?: ContextUsage; cost?: number; now: number }, width: number): Seg[] {
  const LABEL: Record<string, MsgKey> = { "5h": "tui.5h", week: "tui.week" };
  const segs: Seg[] = [
    ...(o.model ? [{ text: o.effort ? `${o.model} · ${o.effort}` : o.model, level: "" }] : []),
    ...(o.context ? [{ text: `${t("tui.ctx")} ${bar(ctxPct(o.context))}${ctxPct(o.context)}%`, level: ctxLevel(ctxPct(o.context)) }] : []),
    ...o.windows.flatMap((w): Seg[] => (LABEL[w.label] && w.usedPercent !== null
      ? [{ text: `${t(LABEL[w.label]!)} ${bar(w.usedPercent)}${w.usedPercent}%${w.resetsAt ? ` ${span(w.resetsAt - o.now)}` : ""}`, level: windowLevel(w) }] : [])),
    ...(o.cost ? [{ text: usd(o.cost), level: "" }] : []),
    { text: span(o.now - o.createdAt), level: "" },
  ];
  while (segs.length > 1 && segs.map((x) => x.text).join(SEP).length > width) segs.pop();
  return segs.length === 1 && segs[0]!.text.length > width ? [{ ...segs[0]!, text: cut(segs[0]!.text, width) }] : segs;
}

// Composer history: ↑ on the first line, ↓ on the last, step through the chat's sent messages (index 0 the newest;
// -1 the draft). null: the key stays the textarea's (a line to move to, or nothing further back or forward).
export function recall(n: number, i: number, up: boolean, row: number, rows: number): number | null {
  if (up ? row > 0 : row < rows - 1) return null;
  const j = Math.max(-1, Math.min(n - 1, i + (up ? 1 : -1)));
  return j === i ? null : j;
}
