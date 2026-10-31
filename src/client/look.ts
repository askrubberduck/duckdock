// How a state reads in both clients: which states exist, their words, and each one's colour role. The TUI draws text
// glyphs in its palette (tui/views.tsx C), the app icons with its classes (.ok .warn .err .dim .accent). PR states and
// checks are GitHub's own colours (the gh- roles, tokens.css --gh-*): words on their emphasis fill, glyphs in the plain one.
import { locale, t } from "../i18n/index.ts";
import type { PrCheck, PullRequest, ScriptState, SessionEvent } from "../protocol.ts";
import { fmtDuration, type Mark } from "./store.ts";
import type { HostState } from "./types.ts";

export type GhRole = "gh-success" | "gh-danger" | "gh-done" | "gh-neutral" | "gh-attention";
export type Role = "accent" | "ok" | "warn" | "err" | "dim" | GhRole;

// A chat's mark (store.ts MARKS): its text glyph (the TUI's; working spins in both) and role.
export const MARK_LOOK: Record<Mark, { glyph: string; role: Role }> = {
  input: { glyph: "!", role: "accent" },
  working: { glyph: "◐", role: "dim" },
  error: { glyph: "✕", role: "err" },
  unread: { glyph: "●", role: "accent" },
  bg: { glyph: "⧗", role: "ok" },
};

// A PR as GitHub colours it: open green (red while its checks fail), draft grey, merged purple, closed red.
export const prState = (p: PullRequest) => (p.state === "open" && p.draft ? "draft" : p.state);
export const prRole = (p: PullRequest): GhRole =>
  p.state === "merged" ? "gh-done" : p.state === "closed" ? "gh-danger" : p.draft ? "gh-neutral" : p.checks === "fail" ? "gh-danger" : "gh-success";
// A CI check's state as GitHub colours it.
export const CHECK_ROLE: Record<PrCheck["state"], GhRole> = { pass: "gh-success", fail: "gh-danger", pending: "gh-attention", skipped: "gh-neutral" };

// A host: its dot's role (connecting pulses), its state in a word, and down: since when it is quiet (else the word).
export function hostLook(h: HostState) {
  const word = h.connected ? t(h.outdated ? (h.outdated === "hostd" ? "side.outdated" : "side.clientOlder") : "side.connected") : t(h.error ? "common.disconnected" : "side.connecting");
  return {
    role: (h.connected ? (h.outdated === "hostd" ? "warn" : "ok") : h.error ? "err" : "warn") as Role,
    pulse: !h.connected && !h.error,
    word,
    down: h.downSince ? t("side.quietAt", { at: fmtTime(h.downSince) }) : word,
  };
}

// A run script's state in words.
export const scriptState = (s: ScriptState) =>
  s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code });

const fmt = (o: Intl.DateTimeFormatOptions, ts: number) => new Intl.DateTimeFormat(locale(), o).format(ts);
const DAY = 86_400_000;
// Today: 14:32; within a week: Wed 14:32; else Oct 14, 14:32 (+ year when it differs).
export function fmtTime(ts: number, now = Date.now()) {
  const time = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, ts);
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(ts)) / DAY);
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${fmt({ weekday: "short" }, ts)} ${time}`;
  const year = new Date(ts).getFullYear() !== new Date(now).getFullYear();
  return `${fmt({ day: "numeric", month: "short", ...(year && { year: "numeric" }) }, ts)}, ${time}`;
}
export const fullTime = (ts: number) => fmt({ dateStyle: "full", timeStyle: "medium" }, ts);

// A finished turn's footer: how long it took (ms, when known), when it ended, the model, its cost, the files it changed.
export function turnFoot(end: Extract<SessionEvent, { type: "turn_end" }>, ms?: number) {
  const stat = end.diffstat ?? [];
  return {
    took: ms === undefined ? undefined : fmtDuration(ms), at: fmtTime(end.ts), model: end.model, cost: end.costUsd,
    files: stat.length, add: stat.reduce((n, d) => n + d.added, 0), del: stat.reduce((n, d) => n + d.removed, 0), paths: stat.map((d) => d.path),
  };
}
