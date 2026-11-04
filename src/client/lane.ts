// The ticket lane, as both clients read a factory item: its stage pips (the ticket page's and the queue's), its place
// in the queue (lanes in order: needs you, running, queued, blocked, held, done) and one sentence of where it stands.
import { t } from "../i18n/index.ts";
import { FACTORY_DEFAULTS, type FactoryItem, type FactorySettings } from "../protocol.ts";
import { ago } from "./store.ts";

// The line's stations in order; a pip each: d done, c current, x failed, h held (its window open), "" ahead.
export const STAGES = ["in", "build", "check", "inspect", "review", "pr", "merge", "release"] as const;
export type Pip = "d" | "c" | "x" | "h" | "";
// Where each state stands: the station it is at (c), the ones before it done; null: all done.
const AT: Partial<Record<FactoryItem["state"], number>> = { proposed: 0, deferred: 0, queued: 1, working: 1, "waiting-human": 1, claimed: 2, inspecting: 3, delivered: 4, pr: 5, closed: 5, merged: 7, escaped: 7 };
export function pipsOf(i: FactoryItem): Pip[] {
  if (i.state === "dropped" || (i.state === "queued" && i.blocked)) return STAGES.map(() => "");
  const at = i.state === "kept" || i.state === "accepted" ? STAGES.length : AT[i.state]!;
  const ps = STAGES.map((_, n): Pip => (n < at ? "d" : n === at && i.state !== "queued" ? "c" : ""));
  if (i.state === "merged") ps[at] = "h";
  if (i.state === "closed" || i.state === "escaped") ps[at] = "x";
  if (i.verdict && !i.verdict.pass && at < 3) ps[3] = "x"; // its latest inspection failed: built again, or waiting
  return ps;
}
// The TUI's glyphs for them (its palette has one colour per row).
export const PIP_GLYPH: Record<Pip, string> = { d: "●", c: "◉", x: "✕", h: "◐", "": "○" };
export const pipText = (i: FactoryItem) => pipsOf(i).map((p) => PIP_GLYPH[p]).join("");

// Its title: the prompt's first line (draftOf's "KEY: title"), its key off.
export const titleOf = (i: FactoryItem) => { const l = i.prompt.split("\n", 1)[0]!.trim(); return l.startsWith(`${i.key}: `) ? l.slice(i.key.length + 2) : l; };

export const RUNNING = new Set<FactoryItem["state"]>(["working", "claimed", "inspecting"]);
// Waits for the human: parked, a document to accept, a report to see, a dispute, a question (in its chat or to the
// human) or a watchdog note; the product's own matters are not yet the human's.
export const needsHuman = (i: FactoryItem) => i.state === "waiting-human" || (i.state === "delivered" && i.acceptor === "human") || i.report
  || (!!i.dispute && !i.dispute.product) || !!i.ask || (i.asking?.to === "human" && !i.asking.product) || !!i.watch;

export const LANES = ["needs", "running", "queued", "blocked", "held", "done"] as const;
export type Lane = (typeof LANES)[number];
export function laneOf(i: FactoryItem): Lane {
  if (needsHuman(i)) return "needs";
  if (RUNNING.has(i.state)) return "running";
  if (i.state === "queued") return i.blocked ? "blocked" : "queued";
  if (i.state === "proposed" || i.state === "deferred") return "queued";
  if (i.state === "pr" || i.state === "delivered" || i.state === "merged") return "held";
  return "done";
}
// The queue's rows: one per ticket on the line (a dropped one is off it, in the log), by lane, then as put on.
export const laneOrder = (items: FactoryItem[]) => items.filter((i) => i.state !== "dropped")
  .map((i) => ({ i, n: LANES.indexOf(laneOf(i)) })).sort((a, b) => a.n - b.n || a.i.createdAt - b.i.createdAt).map((x) => x.i);

const CLEARED = new Set<FactoryItem["state"]>(["merged", "kept", "accepted"]);
// A blocked item's open blockers: those on the line not landed or accepted, and those off it (the tracker's to say).
export const openBlockers = (i: FactoryItem, items: FactoryItem[]) => {
  const open = i.blockedBy.filter((k) => !CLEARED.has(items.find((x) => x.key === k)?.state ?? "queued"));
  return open.length ? open : i.blockedBy;
};
const askee = (i: FactoryItem) => (i.asking?.to === "human" ? t("factory.human") : i.asking?.to ?? "");
// Why it waits for the human now, in a few words.
export const whyNow = (i: FactoryItem, now = Date.now()) => [i.ask && t("factory.asks", { ago: ago(now - i.ask.ts) }), i.dispute && t("factory.disputes", { id: i.dispute.criterion }),
  i.asking && `${t("factory.asksTo", { to: askee(i) })} · ${ago(now - i.asking.ts)}`, i.watch, i.state === "waiting-human" && i.reason].filter(Boolean).join(" · ");
export const needWhy = (i: FactoryItem, now = Date.now()) =>
  i.state === "delivered" && i.acceptor === "human" ? t("factory.delivered") : i.report ? t("factory.report", { role: (i.acceptedBy ?? "").replace(/^role(\+report)?:/, "") }) : whyNow(i, now);

// Where it stands, in one sentence; tone: need (the human's: accent), blocked (red, naming its open blockers).
export function standing(i: FactoryItem, items: FactoryItem[], c?: FactorySettings, now = Date.now()): { text: string; tone: "need" | "blocked" | "" } {
  const lane = laneOf(i), since = ago(now - i.updatedAt);
  if (lane === "needs") return { text: t("factory.lane.needs", { why: needWhy(i, now) || t("factory.state.waiting-human") }), tone: "need" };
  if (lane === "blocked") return { text: t("factory.lane.waits", { keys: openBlockers(i, items).join(" · ") }), tone: "blocked" };
  const text = i.state === "working" ? t("factory.lane.building", { turns: i.turns, ago: since })
    : i.state === "claimed" ? t("factory.lane.checking", { ago: since })
    : i.state === "inspecting" ? t("factory.lane.inspecting", { ago: since })
    : i.state === "queued" ? t("factory.lane.queued", { n: items.filter((x) => x.project === i.project && x.state === "queued" && !x.blocked && x.createdAt <= i.createdAt).length })
    : i.state === "proposed" || i.state === "deferred" ? [t(`factory.lane.${i.state}`), i.reason].filter(Boolean).join(" · ")
    : i.state === "pr" ? t("factory.lane.pr")
    : i.state === "delivered" ? t("factory.roleAccepts", { role: i.acceptor.replace(/^role(\+report)?:/, "") })
    : i.state === "merged" ? (i.heldUntil ? t("factory.lane.held", { left: ago(Math.max(0, i.heldUntil - now)), days: c?.heldDays ?? FACTORY_DEFAULTS.heldDays }) : t("factory.state.merged"))
    : i.state === "kept" ? t("factory.lane.kept")
    : i.state === "accepted" && i.acceptedBy?.startsWith("role:") ? t("factory.acceptedBy", { who: i.acceptedBy.slice(5) })
    : i.state === "escaped" ? t("factory.lane.escaped", { why: i.reason ?? "" })
    : t(`factory.state.${i.state}`);
  return { text, tone: "" };
}

// Its wip places taken (hostd's tick): one waiting for the human holds its place too, while it has a chat.
export const wipUsed = (items: FactoryItem[]) => items.filter((i) => RUNNING.has(i.state) || (i.state === "waiting-human" && i.session)).length;
// The queue's header: wip used of its limit, this week's $ against the cap.
export function headOf(items: FactoryItem[], c: FactorySettings, now = Date.now()) {
  const w = weekSpend(items, c, now), usd = `$${w.usd.toFixed(2)}`;
  return { wip: t("factory.wipOf", { n: wipUsed(items), max: c.wip ?? 0 }), week: w.cap === false ? t("factory.lane.weekNoCap", { usd }) : t("factory.lane.week", { usd, cap: `$${w.cap}` }) };
}
// A project's spend this week (its items' runs touched in the last 7 days) and its weekly cap (none: false).
const WEEK = 7 * 86_400_000;
export const weekSpend = (items: FactoryItem[], c?: FactorySettings, now = Date.now()) => ({
  usd: items.filter((i) => now - i.updatedAt < WEEK).reduce((n, i) => n + i.costUsd, 0),
  cap: c?.weekUsd === undefined ? FACTORY_DEFAULTS.weekUsd : c.weekUsd,
});
export const usd = (n: number) => (n ? `$${n.toFixed(2)}` : "—");
