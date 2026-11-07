import { expect, test } from "bun:test";
import type { FactoryItem, FactoryLog, FactoryReview, FactoryVerdict, Session } from "../protocol.ts";
import { cardsOf, chatLane, hasPr, needOf, opens, taskOf } from "./ticket-lane.ts";

const item = (o: Partial<FactoryItem> = {}): FactoryItem => ({
  project: "p1",
  key: "DD-29",
  state: "working",
  kind: "code",
  result: null,
  writes: null,
  prompt: "DD-29: Flakes under load\n\nFix them.\n\n## Acceptance criteria\n- two runs green\n- no timeout above 5 s",
  attempts: 0,
  turns: 0,
  costUsd: 0,
  workspace: "w1",
  session: "s2",
  inspector: null,
  reason: null,
  watch: null,
  ask: null,
  waitUntil: null,
  asking: null,
  dispute: null,
  heldUntil: null,
  run: 2,
  source: "human",
  spawnedFrom: null,
  parent: null,
  url: null,
  blockedBy: [],
  blocked: false,
  acceptor: "human",
  acceptedBy: null,
  report: false,
  maxUsd: null,
  maxTurns: null,
  createdAt: 100,
  updatedAt: 100,
  ...o,
});
const chat = (id: string, branch: string | null) =>
  ({ id, workspace: { projectId: "p1", branch } }) as Pick<Session, "id" | "workspace">;
const log = (
  run: number,
  ts: number,
  from: FactoryLog["from"],
  to: FactoryLog["to"],
  reason: string | null = null,
): FactoryLog => ({ project: "p1", key: "DD-29", run, ts, from, to, reason });
const verdict = (run: number, pass: boolean[]): FactoryVerdict => ({
  run,
  round: 1,
  sha: "9c41d02aa",
  pass: pass.every(Boolean),
  notes: "",
  ts: 0,
  criteria: pass.map((p, n) => ({
    id: `c${n + 1}`,
    text: ["two runs green", "no timeout above 5 s"][n]!,
    pass: p,
    evidence: p ? "ok" : "no test fails",
  })),
});

test("pin: a chat on a ticket's branch has one, with its item's pips; a chat on no ticket has none", () => {
  const fl = { items: [item()], log: [log(2, 10, null, "queued"), log(2, 11, "queued", "working")] };
  const l = chatLane(chat("s2", "dd-29-flakes"), fl, null)!;
  expect([l.pin.key, l.pin.title, l.mine]).toEqual(["DD-29", "Flakes under load", true]);
  expect(l.pin.pips).toEqual(["d", "c", "", "", "", "", "", ""]); // lane.ts pipsOf, the queue's
  expect(chatLane(chat("s9", "main"), fl, null)).toBeNull();
  expect(chatLane(chat("s9", null), fl, null)).toBeNull();
  // the ticket's chat off the line (Start work): its pin, no item, the tracker's reading as the task
  const off = chatLane(chat("s9", "eng-7-x"), fl, {
    title: "Seven",
    body: "## Acceptance criteria\n- it works",
    read: 5,
  })!;
  expect([off.pin.key, off.pin.title, off.pin.pips, off.cards, off.task?.criteria]).toEqual([
    "ENG-7",
    "Seven",
    null,
    [],
    [{ text: "it works" }],
  ]);
});

test("cards: only this chat's run; another run's events are not shown", () => {
  const i = item({ state: "inspecting", verdict: verdict(2, [true, false]) });
  const l = [
    log(1, 1, "inspecting", "working", "check failed: exit 1"),
    log(1, 2, "inspecting", "pr", "https://github.com/me/x/pull/1"),
    log(1, 3, "pr", "closed"),
    log(2, 10, "queued", "working"),
    log(2, 11, "inspecting", "working", "check failed: exit 2"),
    log(2, 12, "inspecting", "working", "inspection failed: c2"),
    log(2, 13, "claimed", "waiting-human", "protected paths changed: src/protocol.ts"),
    log(2, 14, "waiting-human", "waiting-human", "to PR by the human"),
    log(2, 15, "waiting-human", "waiting-human", "to PR by the human"), // notes, no new park
    { ...log(2, 16, "inspecting", "pr", "https://github.com/me/x/pull/9"), key: "DD-30" }, // another key
  ];
  const cs = cardsOf(i, l);
  expect(cs.map((c) => c.k)).toEqual(["check", "inspect", "parked"]);
  expect(cs[0]).toMatchObject({ why: "check failed: exit 2" });
  expect(cs[1]).toMatchObject({ pass: false, v: { run: 2 } });
  expect(cs[2]).toMatchObject({ paths: "src/protocol.ts" });
  // a chat on the branch that runs neither builder nor inspector: no cards
  expect(chatLane(chat("other", "dd-29"), { items: [i], log: l }, null)!.cards).toEqual([]);
  expect(chatLane(chat("s2", "dd-29"), { items: [i], log: l }, null)!.cards.length).toBe(3);
});

test("needs-you: one per item, the same the Factory lists; gone once answered", () => {
  const asking = item({ asking: { to: "human", question: "Keep v1?", ts: 1 } });
  expect(needOf(asking)).toEqual({ k: "answer", question: "Keep v1?" });
  expect(needOf({ ...asking, asking: null })).toBeNull();
  // hostd keeps asking till the builder's turn ends, its answer in: answered, no longer the human's
  expect(needOf({ ...asking, asking: { ...asking.asking!, answered: true } })).toBeNull();
  expect(needOf(item({ asking: { to: "architect", question: "?", ts: 1 } }))).toBeNull(); // a role's, not the human's
  expect(needOf(item({ state: "waiting-human", reason: "protected paths changed: a.ts, b.ts" }))).toEqual({
    k: "resolve",
    why: "protected paths changed: a.ts, b.ts",
    paths: "a.ts, b.ts",
  });
  expect(
    needOf(item({ dispute: { criterion: "c2", text: "t", why: "w", evidence: "e", ts: 1, product: true } })),
  ).toBeNull(); // the product's first
  expect(needOf(item({ state: "delivered", acceptor: "role:pm" }))).toBeNull();
});

test("task: the run's reading with the latest verdicts; what the previous run left open", () => {
  const t1 = taskOf("DD-29", null, item({ verdict: verdict(2, [true, false]) }), [log(2, 50, null, "queued")])!;
  expect([t1.title, t1.read, t1.left]).toEqual(["Flakes under load", 50, []]);
  expect(t1.criteria.map((c) => [c.text, c.pass])).toEqual([
    ["two runs green", true],
    ["no timeout above 5 s", false],
  ]);
  const t2 = taskOf("DD-29", null, item({ verdict: verdict(1, [true, false]) }), [])!;
  expect(t2.criteria.map((c) => c.pass)).toEqual([undefined, undefined]);
  expect(t2.left).toEqual(["no timeout above 5 s"]);
});

test("cards: the run's review rounds by time, one with an open finding opened", () => {
  const r = (round: number, ts: number, status: "open" | "fixed"): FactoryReview => ({
    round,
    reviewer: "codex",
    sha: null,
    verdict: status === "open" ? "changes" : "approve",
    ts,
    changed: null,
    url: null,
    findings: [{ path: "src/a.ts", line: 3, text: "x", status, url: null }],
  });
  const cs = cardsOf(
    item({ state: "pr" }),
    [log(2, 10, "inspecting", "pr", "https://github.com/me/x/pull/9")],
    [r(2, 30, "fixed"), r(1, 20, "open")],
  );
  expect(cs.map((c) => [c.k, c.ts])).toEqual([
    ["inspect", 10],
    ["pr", 10],
    ["review", 20],
    ["review", 30],
  ]);
  expect(cs.filter((c) => c.k === "review").map(opens)).toEqual([true, false]);
  expect(hasPr(item(), [log(2, 10, "inspecting", "pr", "https://github.com/me/x/pull/9")])).toBe(true);
  expect(hasPr(item(), [log(1, 10, "inspecting", "pr", "https://github.com/me/x/pull/1")])).toBe(false); // another run's
});

test("a merged or closed card keeps its run's PR", () => {
  const l = [log(2, 10, "inspecting", "pr", "https://github.com/me/x/pull/9"), log(2, 20, "pr", "merged", "dfd0f10aa")];
  expect(cardsOf(item({ state: "merged" }), l).find((c) => c.k === "merged")).toMatchObject({
    sha: "dfd0f10aa",
    url: "https://github.com/me/x/pull/9",
  });
});
