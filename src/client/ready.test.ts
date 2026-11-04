import { expect, test } from "bun:test";
import type { FactoryReady, FactoryReadyRow } from "../protocol.ts";
import { fixesOf, readyDoc } from "./ready.ts";

const row = (key: string, o: Partial<Record<"criteria" | "kind" | "blockers" | "line", [boolean, string]>> = {}): FactoryReadyRow => {
  const facts = (["criteria", "kind", "blockers", "line"] as const).map((id) => ({ id, ok: o[id]?.[0] ?? true, detail: o[id]?.[1] ?? { criteria: "3", kind: "code", blockers: "", line: "" }[id] }));
  return { key, title: `${key} title`, url: "", kind: "code", brief: `${key}: brief`, facts, ready: facts.every((f) => f.ok), protected: key === "ENG-1" ? ["src/protocol.ts"] : [] };
};
const card = (epic: boolean, rows: FactoryReadyRow[], gate: string | null = null): FactoryReady => ({ key: "ENG-9", title: "Epic", epic, rows,
  line: { agent: "claude", model: null, route: false, inspector: "codex", maxTurns: 30, maxUsd: 10, wip: 1, queued: 1, gate, halted: false } });

test("fact rows: green with the detail, red with what to fix; the judgment the gate's; the line the factory's", () => {
  const d = readyDoc(card(false, [row("ENG-1")], "product"), "demo · local");
  expect(d).toContain("- ✓ Acceptance criteria listed — 3 in the description");
  expect(d).toContain("- ✓ Blockers closed — none");
  expect(d).toContain("- ? One clear task within the limits — the gate decides: product");
  expect(d).toContain("````text\nENG-1: brief\n````");
  expect(d).toContain("demo · local · builder claude · inspector codex · ≤ 30 turns · ≤ $10 · **touches src/protocol.ts → your accept**");
  expect(d).toContain("_from [factory], not the ticket_ · position 2 · wip 1");
  expect(d).not.toContain("Fix in the ticket");
  const red = row("ENG-2", { criteria: [false, "0"], blockers: [false, "ENG-7 In Progress"], line: [false, "working"] });
  expect(red.ready).toBe(false);
  expect(fixesOf(red)).toBe("add an “Acceptance criteria” list to the description; open: ENG-7 In Progress; close them or drop the links; on the line: working");
  expect(readyDoc(card(false, [red]), "x")).toContain("**Fix in the ticket: add an “Acceptance criteria” list");
});

test("an epic: a section per open ticket with its facts and brief; none open says so", () => {
  const d = readyDoc(card(true, [row("ENG-1"), row("ENG-2", { kind: [false, "chore"] })]), "x");
  expect(d).toContain("Epic: its open tickets (2), each with its facts");
  expect(d).toContain("### ✓ ENG-1 ENG-1 title · code");
  expect(d).toContain("### ✗ ENG-2 ENG-2 title · code");
  expect(d).toContain("- ✗ Kind known — “chore” is no kind of this project: fix the ticket's “Kind:” line");
  expect(d).not.toContain("## The builder gets");
  expect(readyDoc(card(true, []), "x")).toContain("No open tickets under it.");
});
