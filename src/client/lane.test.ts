import { expect, test } from "bun:test";
import type { FactoryItem, FactoryState } from "../protocol.ts";
import { laneOf, laneOrder, pipsOf, pipText, standing } from "./lane.ts";

const now = 1_000_000_000;
const item = (key: string, state: FactoryState, o: Partial<FactoryItem> = {}): FactoryItem => ({ project: "p", key, state, kind: "code", result: null, prompt: `${key}: do ${key}`, attempts: 0, turns: 0, costUsd: 0,
  workspace: null, session: null, inspector: null, reason: null, run: 1, watch: null, ask: null, asking: null, dispute: null, waitUntil: null, heldUntil: null, source: "human", spawnedFrom: null, parent: null,
  blockedBy: [], blocked: false, acceptor: "human", acceptedBy: null, report: false, maxUsd: null, maxTurns: null, createdAt: now, updatedAt: now - 5 * 60_000, ...o });

test("the queue's order: needs you, running, queued, blocked, held, done; dropped off it; as put on within a lane", () => {
  const items = [item("D1", "kept"), item("H1", "merged", { heldUntil: now + 86_400_000 }), item("B1", "queued", { blocked: true, blockedBy: ["X-1"] }), item("Q2", "queued", { createdAt: now + 1 }),
    item("Q1", "queued"), item("R1", "inspecting"), item("N1", "waiting-human", { reason: "no commits" }), item("DR", "dropped"), item("N2", "working", { asking: { to: "human", question: "?", ts: now } }),
    item("P1", "pr"), item("G1", "proposed"), item("A1", "accepted")];
  expect(laneOrder(items).map((i) => `${i.key}:${laneOf(i)}`)).toEqual(["N1:needs", "N2:needs", "R1:running", "Q1:queued", "G1:queued", "Q2:queued", "B1:blocked", "H1:held", "P1:held", "D1:done", "A1:done"]);
});

test("where it stands, one sentence per state; the human's in accent, a blocked one red naming its open blockers", () => {
  const blocker = item("B-1", "merged"), open = item("B-2", "working");
  const items = [blocker, open, item("Q1", "queued"), item("Q2", "queued", { createdAt: now + 1 })];
  const s = (i: FactoryItem) => standing(i, items.includes(i) ? items : [...items, i], { heldDays: 7 }, now);
  expect(s(item("W", "waiting-human", { reason: "no commits after 2 retries" }))).toEqual({ text: "needs you: no commits after 2 retries", tone: "need" });
  expect(s(item("A", "working", { asking: { to: "human", question: "?", ts: now - 120_000 } }))).toEqual({ text: "needs you: asks you · 2m", tone: "need" });
  expect(s(item("D", "delivered", { kind: "research" }))).toEqual({ text: "needs you: Document delivered: read it, then accept or reject", tone: "need" });
  // its cleared blocker (merged) is not named; one off the line is (the tracker's to say)
  expect(s(item("BL", "queued", { blocked: true, blockedBy: ["B-1", "B-2", "OFF-9"] }))).toEqual({ text: "⛔ waits on B-2 · OFF-9", tone: "blocked" });
  expect(s(item("R", "working", { turns: 12 })).text).toBe("building · turn 12 · 5m");
  expect(s(item("C", "claimed")).text).toBe("check running · 5m");
  expect(s(item("I", "inspecting")).text).toBe("inspector reading · 5m");
  expect(s(items[3]!)).toEqual({ text: "queued · position 2", tone: "" });
  expect(s(item("G", "proposed", { reason: "no auto rule matches" })).text).toBe("at the gate · no auto rule matches");
  expect(s(item("P", "pr")).text).toBe("PR open, waits for its merge");
  expect(s(item("RD", "delivered", { kind: "plan", acceptor: "role:architect" })).text).toBe("architect accepts");
  expect(s(item("M", "merged", { heldUntil: now + 2 * 86_400_000 })).text).toBe("held · 2d left of 7d");
  expect(s(item("K", "kept")).text).toBe("held ✓");
  expect(s(item("AC", "accepted", { acceptedBy: "role:architect" })).text).toBe("accepted by architect");
  expect(s(item("E", "escaped", { reason: "reverted in abc123" })).text).toBe("escaped: reverted in abc123");
  expect(s(item("X", "closed")).text).toBe("PR closed");
});

test("the stage pips: done up to its station, current there, failed in red, held while its window is open", () => {
  const p = (i: FactoryItem) => pipsOf(i).map((x) => x || "-").join("");
  expect(p(item("a", "proposed"))).toBe("c-------");
  expect(p(item("a", "queued"))).toBe("d-------");
  expect(p(item("a", "queued", { blocked: true }))).toBe("--------");
  expect(p(item("a", "working"))).toBe("dc------");
  const failed = { run: 1, round: 1, sha: "x", pass: false, notes: "", ts: 0, criteria: [] };
  expect(p(item("a", "working", { verdict: failed }))).toBe("dc-x----"); // built again after a failed inspection
  expect(p(item("a", "inspecting", { verdict: failed }))).toBe("dddc----"); // the next round under way
  expect(p(item("a", "claimed"))).toBe("ddc-----");
  expect(p(item("a", "pr"))).toBe("dddddc--");
  expect(p(item("a", "closed"))).toBe("dddddx--");
  expect(p(item("a", "merged"))).toBe("dddddddh");
  expect(p(item("a", "kept"))).toBe("dddddddd");
  expect(p(item("a", "escaped"))).toBe("dddddddx");
  expect(pipText(item("a", "pr"))).toBe("●●●●●◉○○");
});
