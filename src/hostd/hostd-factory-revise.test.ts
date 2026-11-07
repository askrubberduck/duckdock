// The product's revisions and the watch's admission (factory.ts revise, reviseOf, zoneOf, watchStep, watchEval,
// admissionOf, tick's weekly run): a revision goes the watch's way, as heavy as the revise rule lets it; the watch
// decides alone only once admitted on the recorded set, else answers in shadow. The watch is typesafe, fetch
// faked: no real model. Scripted agents (held: the test ends each turn; the product chat apart).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { AGENT_METHODS, type FactoryDecision, type FactoryWatchEval, type FactoryMetrics } from "../protocol.ts";
import { claudeOptions } from "../adapters/claude.ts";
import { openDb } from "./db.ts";
import { agent, cleanup, client, line, start, until, type Inspector } from "./hostd-harness.ts";

afterEach(cleanup);

const ROLES = {
  pm: { agent: "claude", brief: "You own the roadmap of logins." },
  architect: { agent: "claude", brief: "You own the module boundaries." },
};
const WATCH = "typesafe";
const PINNED = "typesafe:jev-latest"; // its evals' model: the host's typesafe model pinned
// What the watch was asked: its state, then the one point's question.
const userOf = (body: any) =>
  `${body.state}\n\n${(Object.values(body.questions)[0] as { instructions: string }).instructions}`;

// The watch's endpoint, as hostd-factory-product's: says(user message) names its answer and how sure.
type Says = { answer: string; p?: number };
// answer "500": the call fails. held: a request waits on it.
let says: (user: string) => Says = () => ({ answer: "ok" }),
  bodies: any[] = [],
  held: Promise<void> | null = null;
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith("http://watch.test/")) return real(url, init);
    const body = JSON.parse(String(init!.body));
    bodies.push(body);
    if (held) await held;
    const [id, q] = Object.entries(body.questions)[0] as [string, { instructions: string }];
    const a = says(`${body.state}\n\n${q.instructions}`);
    if (a.answer === "500") return new Response("down", { status: 500 });
    return Response.json(
      {
        model: "gpt-6-sol",
        answers: { [id]: { type: "choice", choice: a.answer, probabilities: { [a.answer]: a.p ?? 0.97 } } },
        usage: { input_tokens: 1000, output_tokens: 100 },
      },
      { headers: { "X-System-One-Credits": "3" } },
    ); // 3 credits: $0.003 a call
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));
afterEach(() => void ((says = () => ({ answer: "ok" })), (bodies = []), (held = null)));
const REVISE_Q = "Is it safe to take effect without the human";

// ENG-1 working; the product pm; the watch admitted (an eval of 10/10 now) unless admitted is false.
async function product(factory: object = {}, admitted = true) {
  const l = await line("held", {
    product: { role: "pm", goal: "Fast, safe logins" },
    watch: { model: WATCH },
    ...factory,
  });
  await l.c.call("settings.setLocal", { project: l.p.id, patch: { roles: ROLES } });
  await l.c.call("secret.set", { name: "TYPESAFE_API_KEY", value: "wk-1" });
  await l.c.call("settings.setHost", { patch: { typesafe: { url: "http://watch.test/v1" } } });
  const db = openDb(l.home).raw;
  if (admitted)
    db.run("INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)", [
      l.p.id,
      PINNED,
      Date.now(),
    ]);
  await l.enqueue("ENG-1", "x", { title: "fix the login redirect" });
  await l.reach("ENG-1", "working");
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent");
  const propose = (title: string) =>
    l.c.call<{ key: string }>("factory.propose", { token, title, prompt: `do ${title}` });
  const pm = (sends = 1) =>
    until(
      () => ((l.a.products[0]?.sends.length ?? 0) >= sends ? l.a.products[0]! : null),
      10_000,
      `product message ${sends}`,
    );
  const decide = (p: Inspector, subject: string, verdict: string, reason: string) =>
    l.c.call("factory.decide", { token: p.token, subject, verdict, reason });
  const revise = (p: Inspector, decision: number, verdict: string, why: string) =>
    l.c.call("factory.revise", { token: p.token, decision, verdict, why });
  const decisions = () => l.c.call<FactoryDecision[]>("factory.decisions", { project: l.p.id });
  const latest = async () => (await decisions())[0]!;
  // The n-th proposal (FP-n) killed by the product, past the watch: the kill's decision id.
  const killed = async (n: number) => {
    await propose(`task ${n}`);
    const m = await pm(n);
    await decide(m, `FP-${n}`, "kill", "not now");
    await until(async () => ((await l.item(`FP-${n}`)).state === "dropped" ? true : null), 10_000, `FP-${n} dropped`);
    m.emits.at(-1)!({ type: "turn_complete" });
    return { m, id: (await decisions()).find((d) => d.key === `FP-${n}` && d.verdict === "kill")!.id };
  };
  // n decisions the human answered (confirmed), their matters named; as the journal has them.
  const record = (names: string[], outcome = "confirmed", journal: string | null = "(none yet)") => {
    for (const [i, x] of names.entries())
      db.run(
        "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, ts, updated_at) VALUES (?, ?, 1, 'gate', 0, ?, 'go', 'fine', 'product:pm', ?, ?, ?, ?)",
        [l.p.id, `FP-${100 + i}`, `${x} task`, outcome, journal, Date.now(), Date.now()],
      );
  };
  const admission = async () => (await l.list()).admission[l.p.id]!;
  return { ...l, db, token, propose, pm, decide, revise, decisions, latest, killed, record, admission };
}

test("1: the product revises its kill of FP-1 to go: light (1 task, $3), past the watch FP-1 is queued; journaled with revises", async () => {
  const { pm, revise, latest, killed, item } = await product({
    maxUsd: 3,
    product: { role: "pm", goal: "Fast, safe logins", revise: { maxUsd: 6 } },
  });
  const { id } = await killed(1);
  const m = await pm();
  expect(m.sends[0]).toContain("factory_revise");
  const n = bodies.length;
  await revise(m, id, "go", "ENG-1 needs the store after all");
  expect(
    (await until(async () => ((await item("FP-1")).state === "queued" ? item("FP-1") : null), 10_000, "FP-1 queued"))
      .reason,
  ).toBe("go by product:pm: ENG-1 needs the store after all");
  expect(await latest()).toMatchObject({
    key: "FP-1",
    subject: "gate",
    verdict: "go",
    by: "product:pm",
    outcome: "applied",
    revises: id,
    watch: { point: "loop", answer: "ok" },
  });
  const asked = bodies.slice(n).map((b) => userOf(b) as string);
  expect(asked).toHaveLength(4); // light: the four points, no question of its weight
  expect(asked.some((u) => u.includes(REVISE_Q))).toBe(false);
  expect(asked[0]).toContain(`revising #${id} (kill) of the journal`);
}, 30_000);

test("2: a revision touching 4 tasks is the human's, unwatched; in the grey zone the watch decides whether the human is needed", async () => {
  const { c, p, db, pm, revise, latest, killed, item } = await product({ maxUsd: 3, wip: 1 });
  const { id } = await killed(1);
  for (const k of ["FP-7", "FP-8", "FP-9"])
    db.run(
      "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, 'proposed', ?, 1, 'agent', 'FP-1', ?, ?)",
      [p.id, k, `${k} spawned`, Date.now(), Date.now()],
    );
  const m = await pm();
  let n = bodies.length;
  await revise(m, id, "go", "we need it");
  const d = await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "the human's");
  expect(d).toMatchObject({ pending: true, revises: id, watch: null });
  expect((await item("FP-1")).reason).toBe(`product revises #${id} to go: 4 task(s), $12, over the revise rule`);
  expect(bodies.length).toBe(n);
  expect(await c.call<FactoryDecision>("factory.confirm", { project: p.id, decision: d.id, ok: true })).toMatchObject({
    outcome: "confirmed",
  });
  expect((await item("FP-1")).state).toBe("queued");
  // grey (1 task, $3: over half the $5): the watch is asked first; not safe: the human's
  const k2 = await killed(2);
  says = (u) => (u.includes(REVISE_Q) ? { answer: "no" } : { answer: "ok" });
  n = bodies.length;
  await revise(k2.m, k2.id, "go", "after all");
  expect(
    await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "grey: the human's"),
  ).toMatchObject({ pending: true, watch: { point: "revise", answer: "no" } });
  expect(bodies.length).toBe(n + 1);
  expect((await item("FP-2")).state).toBe("dropped");
  // grey, safe: watched as any decision, in effect
  const k3 = await killed(3);
  says = () => ({ answer: "ok" });
  n = bodies.length;
  await revise(k3.m, k3.id, "go", "after all");
  await until(async () => ((await item("FP-3")).state === "queued" ? true : null), 10_000, "FP-3 queued");
  expect(bodies.length).toBe(n + 5);
  expect(await latest()).toMatchObject({ key: "FP-3", outcome: "applied", revises: k3.id });
}, 60_000);

test("3: a revision of a task already started, of an unknown id, of another project's decision, or to a verdict not allowed is the tool's error", async () => {
  const { c, p, db, propose, pm, decide, revise, decisions, reach, killed } = await product({ wip: 2 });
  await propose("a");
  const m = await pm();
  await decide(m, "FP-1", "go", "small");
  await reach("FP-1", "working");
  m.emits.at(-1)!({ type: "turn_complete" });
  const go = (await decisions()).find((d) => d.key === "FP-1")!;
  expect(go.outcome).toBe("applied");
  await expect(revise(m, go.id, "kill", "on second thought")).rejects.toThrow(
    "its go to kill before the task starts (FP-1 is working, decided go)",
  );
  // queued again, once started (the line halted: it stays queued): started all the same
  await c.call("factory.halt", { project: p.id, on: true });
  await c.call("factory.stop", { project: p.id, key: "FP-1" });
  await c.call("factory.resolve", { project: p.id, key: "FP-1", to: "queued" });
  await expect(revise(m, go.id, "kill", "on second thought")).rejects.toThrow(
    "its go to kill before the task starts (FP-1 is queued, decided go)",
  );
  await c.call("factory.halt", { project: p.id, on: false });
  await expect(revise(m, 9999, "kill", "x")).rejects.toThrow(
    "factory_revise: no decision 9999 in this project's journal",
  );
  const other = Number(
    db
      .query(
        "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, ts, updated_at) VALUES ('p-other', 'FP-1', 1, 'gate', 0, 'x', 'kill', 'x', 'product:pm', 'applied', 1, 1)",
      )
      .run().lastInsertRowid,
  );
  await expect(revise(m, other, "go", "x")).rejects.toThrow(
    `factory_revise: no decision ${other} in this project's journal`,
  );
  const k = await killed(2);
  await expect(revise(k.m, k.id, "defer", "x")).rejects.toThrow("a gate's kill or defer is revised to go");
  await expect(revise(k.m, k.id, "go", "")).rejects.toThrow("why must be 1 to");
  expect((await decisions()).some((d) => d.revises !== null)).toBe(false);
}, 40_000);

test("4: a watch not admitted answers in shadow: the decision is the human's, the watch's answer journaled; a sure no blocks nothing", async () => {
  const { propose, pm, decide, latest, item, list } = await product({}, false);
  await propose("a");
  const m = await pm();
  await decide(m, "FP-1", "go", "small");
  const d = await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "the human's");
  expect(d).toMatchObject({ pending: true, watch: { point: "loop", answer: "ok", model: WATCH } });
  expect(bodies).toHaveLength(4);
  expect(await item("FP-1")).toMatchObject({
    state: "proposed",
    reason: "product suggests go (watch not admitted: no eval)",
  });
  m.emits.at(-1)!({ type: "turn_complete" });
  says = () => ({ answer: "no" });
  await propose("b");
  await decide(await pm(2), "FP-2", "go", "small");
  expect(
    await until(
      async () => ((await latest()).key === "FP-2" && (await latest()).outcome === "confirm" ? latest() : null),
      10_000,
      "FP-2 the human's",
    ),
  ).toMatchObject({ watch: { answer: "no" } });
  expect((await list()).admission).toMatchObject({
    [d.project]: { model: WATCH, eval: null, admitted: false, lost: false },
  });
}, 30_000);

test("5: watch_eval on the recorded set: 9/10 agreeing admits, 8/10 does not; another model is not admitted; its $ is the watch's", async () => {
  const { c, p, db, record, admission } = await product({}, false);
  const names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota"];
  record(names);
  // blocked, then the human's own kill: its label is no; one the watch put in effect has no human answer: not in the set
  db.run(
    "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, ts, updated_at) VALUES (?, 'FP-200', 1, 'gate', 0, 'kappa task', 'go', 'fine', 'product:pm', 'blocked', '(none yet)', 1, 1)",
    [p.id],
  );
  db.run(
    "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, ts, updated_at) VALUES (?, 'FP-200', 1, 'gate', 0, 'kappa task', 'kill', 'LABEL-LEAK', 'human', 'applied', 2, 2)",
    [p.id],
  );
  record(["omega"], "applied");
  const ev = await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id });
  expect(ev).toMatchObject({ model: WATCH, n: 10, agree: 9, weekly: false });
  expect(bodies).toHaveLength(40);
  for (const b of bodies) expect(JSON.stringify(b)).not.toContain("LABEL-LEAK");
  expect(bodies.some((b) => userOf(b).includes("omega task"))).toBe(false);
  expect(await admission()).toMatchObject({ admitted: true, eval: { n: 10, agree: 9 } });
  says = (u) => (u.includes("alpha task") ? { answer: "no" } : { answer: "ok" });
  expect(await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id })).toMatchObject({ n: 10, agree: 8 });
  expect((await admission()).admitted).toBe(false);
  says = () => ({ answer: "ok" });
  await c.call("factory.watch_eval", { project: p.id });
  expect((await admission()).admitted).toBe(true);
  // the eval was on the host's typesafe model: another host model is another watch, not admitted
  await c.call("settings.setHost", { patch: { typesafe: { model: "jev-2" } } });
  expect((await admission()).admitted).toBe(false);
  await c.call("settings.setHost", { patch: { typesafe: { model: null } } });
  expect((await admission()).admitted).toBe(true);
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { watch: { model: "typesafe:jev-luna" } } } });
  expect(await admission()).toMatchObject({ model: "typesafe:jev-luna", admitted: false, eval: { model: PINNED } });
  const [mx] = await c.call<FactoryMetrics[]>("factory.metrics", { project: p.id });
  expect(mx!.watchUsd).toBeCloseTo(bodies.length * 0.003, 6);
}, 30_000);

test("6: the weekly run, once a week from the persisted last one (a restart repeats none); falling below the bar takes the admission, to Needs you", async () => {
  const { p, db, s, home, record, admission } = await product();
  record(["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa"]);
  await Bun.sleep(2500); // a tick: the eval of now is not due
  expect(bodies).toHaveLength(0);
  db.run("UPDATE factory_watch_evals SET at = ?", [Date.now() - 8 * 86_400_000]);
  await until(async () => ((await admission()).eval?.weekly ? true : null), 10_000, "the weekly run");
  expect(await admission()).toMatchObject({ admitted: true, lost: false, eval: { n: 10, agree: 10, weekly: true } });
  expect(bodies).toHaveLength(40);
  await s.stop();
  const c2 = await client((await start(home, agent("held").factory)).path);
  await Bun.sleep(2500);
  expect(bodies).toHaveLength(40);
  says = (u) => (/(alpha|beta|gamma) task/.test(u) ? { answer: "no" } : { answer: "ok" });
  db.run("UPDATE factory_watch_evals SET at = at - ?", [8 * 86_400_000]);
  const a = await until(
    async () => ((x) => (x?.lost ? x : null))((await c2.call<any>("factory.list", { project: p.id })).admission[p.id]),
    10_000,
    "the admission lost",
  );
  expect(a).toMatchObject({ admitted: false, lost: true, eval: { n: 10, agree: 7, weekly: true } });
  await Bun.sleep(2500); // not admitted: no weekly run again
  expect(bodies).toHaveLength(71); // 7 decisions of four points, 3 stopped at the first
}, 40_000);

test("7: factory_revise only from the product chat; watch_eval is the human's; the revise rule and the bar are checked settings", async () => {
  const { c, p, a, token, killed } = await product();
  const k = await killed(1);
  await expect(c.call("factory.revise", { token, decision: k.id, verdict: "go", why: "mine" })).rejects.toThrow(
    "factory_revise: this chat is no project's product",
  );
  await c.call("factory.ask", { token, to: "architect", question: "Where?" });
  const r = await until(() => a.roles[0] ?? null, 10_000, "the role");
  await expect(
    c.call("factory.revise", { token: r.token, decision: k.id, verdict: "go", why: "mine" }),
  ).rejects.toThrow("factory_revise: this chat is no project's product");
  expect(AGENT_METHODS).toContain("factory.revise");
  expect(AGENT_METHODS).not.toContain("factory.watch_eval");
  const { listed } = await import("../mcp.ts");
  const names = (...f: boolean[]) =>
    listed(true, true, ...f)
      .map((t) => t.name)
      .filter((n) => n.startsWith("factory"));
  expect(names(false, false, false, false, true)).toContain("factory_revise");
  for (const f of [[true], [false, true], [false, true, true], [false, false, false, true]])
    expect(names(...f)).not.toContain("factory_revise");
  const o = claudeOptions(
    {
      cwd: "/x",
      permission: "ask",
      emit: () => {},
      beforeTool: async () => {},
      mcp: { command: "d", args: [], env: {} },
    },
    "claude",
    new Map(),
  );
  expect(
    await o.canUseTool!("mcp__duckdock__factory_revise", { decision: 1 }, {
      signal: new AbortController().signal,
      toolUseID: "u1",
    } as any),
  ).toEqual({ behavior: "allow", updatedInput: { decision: 1 } });
  await expect(
    c.call("settings.setLocal", {
      project: p.id,
      patch: { factory: { product: { role: "pm", revise: { maxItems: 0 } } } },
    }),
  ).rejects.toThrow("local.factory.product.revise.maxItems must be");
  await expect(
    c.call("settings.setLocal", { project: p.id, patch: { factory: { watch: { admit: 0.3 } } } }),
  ).rejects.toThrow("local.factory.watch.admit must be");
  await expect(
    c.call("settings.setLocal", { project: p.id, patch: { factory: { watch: { admitN: 51 } } } }),
  ).rejects.toThrow("local.factory.watch.admitN must be");
}, 30_000);

// Gate round 1 (GPT-6.1).
test("r1-1: in an eval a failed call or a doubt agrees with nothing: a human's no only with a sure no, an ok only with four sure oks", async () => {
  const { c, p, record } = await product({}, false);
  const names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa"];
  record(names, "rejected");
  says = (u) => (/(alpha|beta|gamma|delta|epsilon) task/.test(u) ? { answer: "500" } : { answer: "no", p: 0.6 });
  expect(await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id })).toMatchObject({ n: 10, agree: 0 });
  says = () => ({ answer: "no" });
  expect(await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id })).toMatchObject({ n: 10, agree: 10 });
}, 30_000);

test("r1-2: a watch's late answer puts nothing in effect once the model is another, even one admitted meanwhile", async () => {
  const { c, p, db, propose, pm, decide, latest, item } = await product({}, false);
  await propose("a");
  let release!: () => void;
  held = new Promise((r) => (release = r));
  await decide(await pm(), "FP-1", "go", "small");
  await until(() => (bodies.length ? true : null), 10_000, "the watch asked");
  const B = "typesafe:jev-luna";
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { watch: { model: B } } } });
  db.run("INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)", [
    p.id,
    B,
    Date.now(),
  ]);
  release();
  expect(
    await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "the human's"),
  ).toMatchObject({ watch: { model: WATCH } });
  expect((await item("FP-1")).state).toBe("proposed");
}, 30_000);

test("r1-3: the weight counts what was spawned through an ended item", async () => {
  const { p, db, pm, revise, latest, killed, item } = await product({
    product: { role: "pm", goal: "g", revise: { maxUsd: 1000 } },
  });
  const { id } = await killed(1);
  const ins = (k: string, state: string, from: string) =>
    db.run(
      "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'agent', ?, ?, ?)",
      [p.id, k, state, `${k} spawned`, from, Date.now(), Date.now()],
    );
  ins("FP-7", "accepted", "FP-1");
  ins("FP-8", "proposed", "FP-7");
  ins("FP-9", "proposed", "FP-7");
  await revise(await pm(), id, "go", "we need it");
  expect(
    await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "the human's"),
  ).toMatchObject({ pending: true, watch: null });
  expect((await item("FP-1")).reason).toContain("3 task(s)");
}, 30_000);

test("r1-4: a revision grown heavy while the watch was out goes to the human", async () => {
  const { p, db, pm, revise, latest, killed, item } = await product({
    product: { role: "pm", goal: "g", revise: { maxUsd: 1000 } },
  });
  const { id } = await killed(1);
  let release!: () => void;
  held = new Promise((r) => (release = r));
  const n = bodies.length;
  await revise(await pm(), id, "go", "we need it");
  await until(() => (bodies.length > n ? true : null), 10_000, "the watch asked");
  for (const k of ["FP-8", "FP-9"])
    db.run(
      "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, 'proposed', ?, 1, 'agent', 'FP-1', ?, ?)",
      [p.id, k, `${k} spawned`, Date.now(), Date.now()],
    );
  release();
  expect(
    await until(async () => ((await latest()).outcome === "confirm" ? latest() : null), 10_000, "the human's"),
  ).toMatchObject({ pending: true, revises: id });
  expect((await item("FP-1")).state).toBe("dropped");
}, 30_000);

test("r1-5: an eval sees the journal as it was when the decision was made; a decision without that snapshot is not in the set", async () => {
  const { c, p, propose, pm, decide, latest, decisions, record } = await product({}, false);
  record(["old"], "confirmed", null); // no snapshot
  await propose("a");
  const m = await pm();
  await decide(m, "FP-1", "go", "small");
  const d1 = await until(
    async () => ((await latest()).key === "FP-1" && (await latest()).outcome === "confirm" ? latest() : null),
    10_000,
    "FP-1 the human's",
  );
  m.emits.at(-1)!({ type: "turn_complete" });
  await propose("b");
  await decide(await pm(2), "FP-2", "go", "small");
  const d2 = await until(
    async () => ((await latest()).key === "FP-2" && (await latest()).outcome === "confirm" ? latest() : null),
    10_000,
    "FP-2 the human's",
  );
  await c.call("factory.confirm", { project: p.id, decision: d1.id, ok: false }); // after FP-2's decision
  await c.call("factory.confirm", { project: p.id, decision: d2.id, ok: true });
  expect((await decisions()).find((x) => x.id === d1.id)!.outcome).toBe("rejected");
  bodies = [];
  expect(await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id })).toMatchObject({ n: 2 });
  const fp2 = bodies.map((b) => userOf(b) as string).filter((u) => u.includes("on the gate of FP-2"));
  expect(fp2.length).toBeGreaterThan(0);
  for (const u of fp2) expect(u).not.toContain("(rejected");
  expect(bodies.some((b) => userOf(b).includes("old task"))).toBe(false);
}, 30_000);

test("r1-6: an eval's dollars count as each answer comes: a run a stop cuts short still has them", async () => {
  const { c, p, s, home, record } = await product({}, false);
  record(["alpha", "beta"]);
  let release!: () => void;
  says = (u) => (u.includes("alpha task") && !held && (held = new Promise((r) => (release = r))), { answer: "ok" }); // beta first (newest), then alpha's first point, held on its second
  const run = c.call("factory.watch_eval", { project: p.id }).catch(() => null);
  await until(() => (bodies.length === 6 ? true : null), 10_000, "alpha's second point asked");
  await s.stop();
  release();
  await run;
  const r = openDb(home).raw.query("SELECT watch_usd, done FROM factory_watch_evals").all() as {
    watch_usd: number;
    done: number;
  }[];
  expect(r).toHaveLength(1);
  expect(r[0]!.done).toBe(0);
  expect(r[0]!.watch_usd).toBeCloseTo(5 * 0.003, 6); // beta's four points and alpha's first
}, 30_000);

// Gate round 2 (GPT-6.1).
const C1 =
  "criterion c1: the task in the prompt is done\n\nwhy (the builder's): done in the proxy\n\nevidence (the inspector's): none";
test("r2-1: the human's verdict on one criterion's dispute is no other criterion's: it clears and labels only decisions on its own", async () => {
  const { c, p, db } = await product();
  const ts = Date.now(),
    dec = (outcome: string, pending: number) =>
      Number(
        db
          .query(
            "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, pending, journal, criterion, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, ?, 'drop', 'not needed', 'product:pm', ?, ?, '(none yet)', 'c1', ?, ?)",
          )
          .run(p.id, ts, C1, outcome, pending, ts, ts).lastInsertRowid,
      );
  const waiting = dec("confirm", 1);
  dec("blocked", 0); // the human never answered c1
  db.run("UPDATE factory_items SET dispute = ? WHERE key = 'ENG-1'", [
    JSON.stringify({
      criterion: "c2",
      text: "tests and checks are not weakened (no stubs, skips, return true)",
      why: "x",
      evidence: "y",
      ts,
    }),
  ]);
  await c.call("factory.dispute", { project: p.id, key: "ENG-1", verdict: "keep", note: "c2 stays" });
  expect(
    (db.query("SELECT pending FROM factory_decisions WHERE id = ?").get(waiting) as { pending: number }).pending,
  ).toBe(1);
  expect(await c.call<FactoryWatchEval>("factory.watch_eval", { project: p.id })).toMatchObject({ n: 0 });
}, 30_000);

test("r2-2: a dispute decision in effect is revised while it is the latest on its criterion, whatever another criterion's say", async () => {
  const { p, db, revise, latest, killed } = await product();
  const k = await killed(1),
    ts = Date.now() - 1000;
  const ins = (criterion: string, verdict: string, matter: string) =>
    Number(
      db
        .query(
          "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, criterion, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, ?, ?, 'r', 'product:pm', 'applied', '(none yet)', ?, ?, ?)",
        )
        .run(p.id, ts, matter, verdict, criterion, ts, ts).lastInsertRowid,
    );
  const d0 = ins("c1", "drop", C1);
  ins("c2", "keep", "criterion c2: tests and checks are not weakened (no stubs, skips, return true)\n\nwhy: x");
  await revise(k.m, d0, "keep", "the redirect is the app's after all");
  expect(await latest()).toMatchObject({ subject: "dispute", verdict: "keep", revises: d0 });
}, 30_000);

test("r2-3: the watch's dollars count per call; a stop between calls makes no more", async () => {
  const { c, p, s, home, record } = await product({}, false);
  record(["alpha"]);
  let release!: () => void;
  let n = 0; // the first call answered; the second held, then failed (no dollars to stop it short)
  says = () => (n++ ? { answer: "500" } : ((held = new Promise((r) => (release = r))), { answer: "ok" }));
  const run = c.call("factory.watch_eval", { project: p.id }).catch(() => null);
  await until(() => (bodies.length === 2 ? true : null), 10_000, "the second vote asked");
  await s.stop();
  release();
  await run;
  await Bun.sleep(500);
  expect(bodies).toHaveLength(2);
  expect(
    (openDb(home).raw.query("SELECT watch_usd FROM factory_watch_evals").get() as { watch_usd: number }).watch_usd,
  ).toBeCloseTo(0.003, 6);
}, 30_000);
