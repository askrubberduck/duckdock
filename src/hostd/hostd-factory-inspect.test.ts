// The factory line's inspection (factory.ts inspect, settle, verdict): a claimed item is judged by an inspector chat
// before its PR. Scripted agents (the inspector held, the test answers for it) and a fake gh.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryItem, Session } from "../protocol.ts";
import { openDb } from "./db.ts";
import { acceptanceOf } from "../tickets.ts";
import { criteriaOf } from "./factory.ts";
import { git } from "./git.ts";
import { agent, cleanup, client, commit, fakeGh, line, start, until, type Inspector } from "./hostd-harness.ts";
type Client = Awaited<ReturnType<typeof client>>;

afterEach(cleanup);

const { ghCalls, ghReset } = fakeGh();
const ON = { inspector: {} };
const BODY =
  "## Goal\nfix\n\n## Acceptance criteria\n- the login works\n- a test covers it\n\n## Out of scope\nthe rest"; // a ticket's description

const ids = (prompt: string) => [...prompt.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!);
// The inspector's verdict on its latest prompt: every id but skip, failing those in fail.
const answer = (c: Client, i: Inspector, fail: string[] = [], skip?: string) =>
  c.call("factory.verdict", {
    token: i.token,
    criteria: ids(i.sends[0]!)
      .filter((x) => x !== skip)
      .map((id) => ({ id, pass: !fail.includes(id), evidence: `checked ${id}` })),
    notes: "",
  });
// Ends the inspector's latest turn: only then is its verdict acted on.
const end = (i: Inspector, e: object = {}) => i.emits.at(-1)!({ type: "turn_complete", ...e });
// In inspecting with its chat made (a step moves the item first, the next makes the chat).
const inspecting = (item: (key: string) => Promise<FactoryItem>, key: string) =>
  until(
    async () => ((x) => (x?.state === "inspecting" && x.inspector ? x : null))(await item(key)),
    10_000,
    `${key} inspecting`,
  );
const prs = () => ghCalls().filter((l) => l.startsWith("pr "));
const inspector = (insp: Inspector[], n = 0) =>
  until(() => (insp[n]?.sends.length ? insp[n]! : null), 10_000, "the inspector's prompt");

test("criteria: the prompt's acceptance bullets, else the task; always the two fixed ones", () => {
  expect(criteriaOf(acceptanceOf(BODY)).map((x) => `${x.id} ${x.text}`)).toEqual([
    "c1 the login works",
    "c2 a test covers it",
    "c3 tests and checks are not weakened (no stubs, skips, return true)",
    "c4 changes stay within the task (Out of scope untouched)",
  ]);
  expect(criteriaOf([]).map((x) => x.text)[0]).toBe("the task in the prompt is done");
});

test("claimed is inspected by the other agent family in its worktree; a pass gets the PR and the verdict as its comment", async () => {
  ghReset();
  const { c, a, reach, list, item, enqueue } = await line("commit", ON);
  await enqueue("ENG-1", BODY);
  const it = await inspecting(item, "ENG-1");
  const i = await inspector(a.insp);
  expect(ids(i.sends[0]!)).toEqual(["c1", "c2", "c3", "c4"]);
  expect(i.sends[0]).toContain("Read only");
  const chats = await c.call<Session[]>("session.list");
  const ic = chats.find((s) => s.id === it.inspector)!;
  expect([ic.agent, ic.permission, ic.workspace.id, i.cwd]).toEqual([
    "codex",
    "bypass",
    it.workspace!,
    ic.workspace.dir,
  ]);
  const bc = chats.find((s) => s.id === it.session)!;
  expect([ic.inspectOf, ic.title]).toEqual([bc.id, `inspector: ${bc.title}`]); // linked to the builder it inspects, named so
  expect(prs()).toEqual([]);
  await answer(c, i);
  await Bun.sleep(300);
  expect([(await item("ENG-1")).state, prs()]).toEqual(["inspecting", []]); // mid-turn: nothing yet
  end(i, { usage: [{ model: "gpt-5.6-luna", tokens: { in: 1_250_000, out: 0, cacheRead: 0, cacheWrite: 0 } }] }); // codex: tokens, no dollars
  const done = await reach("ENG-1", "pr");
  expect(done.costUsd).toBe(0.75); // the builder's $0.5 and the inspector's tokens priced
  expect((await list()).log.map((l) => l.to)).toEqual(["proposed", "queued", "working", "claimed", "inspecting", "pr"]);
  await until(() => (prs().length === 2 ? true : null), 10_000, "the comment");
  expect(prs()[0]).toBe("pr create --draft --fill --head duckdock/eng-1");
  expect(prs()[1]).toStartWith("pr comment https://github.com/o/r/pull/7 --body duckdock factory inspection, round 1");
  expect(ghCalls()).toContain("| pass | a test covers it | checked c2 |");
  expect([done.verdict?.pass, done.verdict?.round, done.verdict?.criteria.length]).toEqual([true, 1, 4]);
  expect(done.verdict?.sha).toBe((await git(i.cwd, ["rev-parse", "HEAD"])).trim());
});

test("factory.verdict from the builder chat and from another item's inspector is refused; the item stays as it was", async () => {
  const { c, p, a, reach, item } = await line("commit", { ...ON, wip: 2, retries: 0 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2" });
  const x = await inspecting(item, "ENG-2");
  const ix = await inspector(a.insp);
  await answer(c, ix, ["c1"]); // fails, no retries: waiting-human, its inspector chat stays
  end(ix);
  await reach("ENG-2", "waiting-human");
  await c.call("factory.enqueue", { project: p.id, key: "ENG-3" });
  const y = await inspecting(item, "ENG-3");
  const iy = await inspector(a.insp, 1);
  expect(y.inspector).not.toBe(x.inspector);
  await expect(answer(c, ix)).rejects.toThrow("this chat inspects no item now");
  await expect(
    c.call("factory.verdict", {
      token: a.tokens.at(-1),
      criteria: ids(iy.sends[0]!).map((id) => ({ id, pass: true, evidence: "x" })),
    }),
  ).rejects.toThrow("this chat inspects no item now");
  await Bun.sleep(300);
  const now = await item("ENG-3");
  expect([now.state, now.verdict, now.attempts]).toEqual(["inspecting", undefined, 0]);
});

test("an inspector that commits, then passes: void, waiting-human, no PR", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-4" });
  await inspecting(item, "ENG-4");
  const i = await inspector(a.insp);
  writeFileSync(join(i.cwd, "sneaky.txt"), "x\n");
  await git(i.cwd, ["add", "."]);
  await commit(i.cwd, "inspector fixes it");
  await answer(c, i);
  end(i);
  expect((await reach("ENG-4", "waiting-human")).reason).toBe("worktree changed during inspection");
  expect(prs()).toEqual([]);
});

test("a verdict missing a criterion is a tool error; a turn without a verdict gets a reminder, a second one the human", async () => {
  const { c, p, a, reach, item } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-5" });
  await inspecting(item, "ENG-5");
  const i = await inspector(a.insp);
  await expect(answer(c, i, [], "c2")).rejects.toThrow("missing criteria c2");
  await expect(
    c.call("factory.verdict", {
      token: i.token,
      criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: id === "c1" ? " " : "ok" })),
    }),
  ).rejects.toThrow("criterion c1 passes without evidence");
  expect((await item("ENG-5")).state).toBe("inspecting");
  i.emits[0]!({ type: "turn_complete" });
  await until(() => (i.sends.length > 1 ? true : null), 10_000, "the reminder");
  expect(i.sends[1]).toContain("no verdict yet");
  i.emits[1]!({ type: "turn_complete" });
  const it = await reach("ENG-5", "waiting-human");
  expect([it.reason, it.turns]).toEqual(["the inspector gave no verdict", 3]); // the builder's one and the inspector's two
});

test("a fail goes back to the builder chat with what failed; the next round reuses the inspector; past retries, the human", async () => {
  const { c, a, reach, list, item, enqueue } = await line("commit", { ...ON, retries: 1 });
  await enqueue("ENG-6", BODY);
  const first = await inspecting(item, "ENG-6");
  const i = await inspector(a.insp);
  await answer(c, i, ["c2"]);
  end(i);
  await until(() => (a.sends.length > 1 ? true : null), 10_000, "the builder's message");
  expect(a.sends[1]).toContain("- c2: a test covers it\n  checked c2");
  await until(() => (i.sends.length > 1 ? true : null), 10_000, "round 2"); // the builder committed again: inspected again
  expect(a.insp).toHaveLength(1);
  const again = await inspecting(item, "ENG-6");
  expect([again.inspector, again.attempts]).toEqual([first.inspector, 1]);
  await c.call("factory.verdict", {
    token: i.token,
    criteria: ids(i.sends[1]!).map((id) => ({ id, pass: id !== "c1", evidence: "seen" })),
  });
  end(i);
  const it = await reach("ENG-6", "waiting-human");
  expect([it.reason, it.attempts, it.verdict?.round]).toEqual(["inspection failed: c1", 1, 2]);
  expect((await list()).log.map((l) => l.to)).toEqual([
    "proposed",
    "queued",
    "working",
    "claimed",
    "inspecting",
    "working",
    "claimed",
    "inspecting",
    "waiting-human",
  ]);
}, 20_000);

test("a hostd restart while inspecting reminds the same inspector chat: no second one", async () => {
  const one = await line("commit", ON);
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-7" });
  const before = await inspecting(one.item, "ENG-7");
  await inspector(one.a.insp);
  one.c.close();
  await one.s.stop();

  const a = agent("commit");
  const c = await client((await start(one.home, a.factory)).path);
  const i = await inspector(a.insp);
  expect(i.sends[0]).toContain("no verdict yet");
  const { items } = await c.call<{ items: FactoryItem[] }>("factory.list", {});
  expect([items[0]!.state, items[0]!.inspector]).toEqual(["inspecting", before.inspector]);
  expect(await c.call<Session[]>("session.list")).toHaveLength(2);
  expect(a.sends).toHaveLength(0);
}, 30_000);

test("a pass while halted is kept; the PR comes only once the halt ends", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-8" });
  await inspecting(item, "ENG-8");
  const i = await inspector(a.insp);
  await c.call("factory.halt", { project: p.id, on: true });
  await answer(c, i);
  end(i);
  await Bun.sleep(2500); // a tick past it
  const held = await item("ENG-8");
  expect([held.state, held.verdict?.pass, prs()]).toEqual(["inspecting", true, []]);
  await expect(answer(c, i)).rejects.toThrow("this round already has its verdict");
  await c.call("factory.halt", { project: p.id, on: false });
  await reach("ENG-8", "pr");
  expect(prs()[0]).toBe("pr create --draft --fill --head duckdock/eng-8");
  await until(() => (prs().length === 2 ? true : null), 10_000, "the comment"); // not left to land in the next test's gh calls
}, 20_000);

test("inspector = false: claimed goes straight to pr, no inspector chat", async () => {
  ghReset();
  const { c, p, a, reach, list } = await line("commit", { inspector: false });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-9" });
  const it = await reach("ENG-9", "pr");
  expect((await list()).log.map((l) => l.to)).toEqual(["proposed", "queued", "working", "claimed", "pr"]);
  expect([it.inspector, a.insp.length, (await c.call<Session[]>("session.list")).length, prs()]).toEqual([
    null,
    0,
    1,
    ["pr create --draft --fill --head duckdock/eng-9"],
  ]);
});

test("a kept pass does not outlive its inspector chat: removed, the item waits for the human", async () => {
  const { c, p, a, reach, item } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-10" });
  const it = await inspecting(item, "ENG-10");
  const i = await inspector(a.insp);
  await c.call("factory.halt", { project: p.id, on: true });
  await answer(c, i);
  end(i);
  await until(
    async () =>
      (await c.call<Session[]>("session.list")).find((s) => s.id === it.inspector)?.status === "idle" ? true : null,
    10_000,
    "its turn over",
  );
  await c.call("session.remove", { session: it.inspector });
  expect((await reach("ENG-10", "waiting-human")).reason).toBe("its inspector chat was removed");
});

test("an agent process may call factory.verdict: it is one of the MCP token methods", async () => {
  const { AGENT_METHODS } = await import("../protocol.ts");
  expect(AGENT_METHODS).toContain("factory.verdict");
});

// Stops one's hostd mid-inspection, lets edit change its db, starts another on the same home.
async function restart(
  one: Awaited<ReturnType<typeof line>>,
  edit: (db: ReturnType<typeof openDb>) => void = () => {},
) {
  one.c.close();
  await one.s.stop();
  edit(openDb(one.home));
  const a = agent("commit");
  const c = await client((await start(one.home, a.factory)).path);
  const item = async () => (await c.call<{ items: FactoryItem[] }>("factory.list", {})).items[0]!;
  const reach = (state: string) => until(async () => ((await item()).state === state ? item() : null), 10_000, state);
  return { a, c, reach };
}

test("a restart cuts the inspector's verdict turn short: its cost is unknown, so no PR; the human decides", async () => {
  ghReset();
  const one = await line("commit", ON);
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-11" });
  await inspecting(one.item, "ENG-11");
  await answer(one.c, await inspector(one.a.insp)); // its turn never ends
  const two = await restart(one);
  expect((await two.reach("waiting-human")).reason).toBe("hostd restarted before the inspector's verdict turn ended");
  expect(prs()).toEqual([]);
}, 30_000);

test("a claimed tree that is dirty is never inspected: its HEAD would not name what the inspector read", async () => {
  ghReset();
  const one = await line("commit", ON);
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-13" });
  await inspecting(one.item, "ENG-13");
  const i = await inspector(one.a.insp);
  const two = await restart(one, (db) => {
    db.raw.run("UPDATE factory_items SET state = 'claimed', inspector = NULL"); // as a claim a change landed after
    writeFileSync(join(i.cwd, "late.txt"), "x\n");
  });
  expect((await two.reach("waiting-human")).reason).toBe("1 uncommitted change(s) after the claim");
  expect([two.a.insp.flatMap((x) => x.sends), prs()]).toEqual([[], []]);
}, 30_000);

test("a restart after the inspector's second turn without a verdict: the human, never a third turn", async () => {
  const one = await line("commit", ON);
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-12" });
  await inspecting(one.item, "ENG-12");
  await inspector(one.a.insp);
  const two = await restart(one, (db) => db.raw.run("UPDATE factory_items SET inspect_turns = 2")); // stopped before it was parked
  expect((await two.reach("waiting-human")).reason).toBe("the inspector gave no verdict");
  await Bun.sleep(300);
  expect(two.a.insp.flatMap((i) => i.sends)).toEqual([]);
}, 30_000);

let unhold = () => {};
afterEach(() => unhold());
// Holds every `cmd sub…` (git push, gh pr create) open until release, before it does anything: a cmd on PATH that waits,
// then runs the one it shadows.
function holdPush(cmd = "git", sub = "push") {
  const bin = mkdtempSync(join(tmpdir(), "duckdock-hold-")),
    mark = join(bin, "pushing"),
    go = join(bin, "go"),
    path = process.env.PATH;
  writeFileSync(
    join(bin, cmd),
    `#!/bin/sh\ncase "$*" in "${sub}"*) touch "${mark}"; n=0; while [ ! -f "${go}" ] && [ -d "${bin}" ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done;; esac\nexec "${Bun.which(cmd, { PATH: path })}" "$@"\n`,
  );
  chmodSync(join(bin, cmd), 0o755);
  process.env.PATH = `${bin}:${path}`;
  unhold = () => void ((process.env.PATH = path), rmSync(bin, { recursive: true, force: true }), (unhold = () => {}));
  return {
    pushing: () => until(() => (existsSync(mark) ? true : null), 10_000, "the push"),
    release: () => writeFileSync(go, ""),
  };
}

test("a halt during the push stops short of the PR; it comes once the halt ends", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  const hold = holdPush();
  await c.call("factory.enqueue", { project: p.id, key: "ENG-13" });
  await inspecting(item, "ENG-13");
  const i = await inspector(a.insp);
  await answer(c, i);
  end(i);
  await hold.pushing();
  await c.call("factory.halt", { project: p.id, on: true });
  hold.release();
  await Bun.sleep(2500); // the push done, a tick past it
  expect([(await item("ENG-13")).state, prs()]).toEqual(["inspecting", []]);
  await c.call("factory.halt", { project: p.id, on: false });
  await reach("ENG-13", "pr");
  expect(prs()[0]).toBe("pr create --draft --fill --head duckdock/eng-13");
}, 20_000);

test("an inspector chat removed during the push: the item waits for the human, and no PR is made", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  const hold = holdPush();
  await c.call("factory.enqueue", { project: p.id, key: "ENG-14" });
  const it = await inspecting(item, "ENG-14");
  const i = await inspector(a.insp);
  await answer(c, i);
  end(i);
  await hold.pushing();
  await c.call("session.remove", { session: it.inspector });
  hold.release();
  expect((await reach("ENG-14", "waiting-human")).reason).toBe("its inspector chat was removed");
  await Bun.sleep(1000);
  expect(prs()).toEqual([]);
}, 20_000);

test("limits counted but not acted on (a hostd killed in between) still hold at the verdict: no PR", async () => {
  ghReset();
  const one = await line("commit", { ...ON, maxUsd: 1 });
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-15" });
  await inspecting(one.item, "ENG-15");
  await answer(one.c, await inspector(one.a.insp));
  const two = await restart(one, (db) => db.raw.run("UPDATE factory_items SET inspect_turns = 1, cost_usd = 2"));
  expect((await two.reach("waiting-human")).reason).toBe("over $1");
  expect(prs()).toEqual([]);
}, 30_000);

test("a commit made during the push stays out of the PR: the inspected SHA is what is pushed", async () => {
  ghReset();
  const { c, p, a, reach, src, item } = await line("commit", ON);
  const hold = holdPush();
  await c.call("factory.enqueue", { project: p.id, key: "ENG-16" });
  await inspecting(item, "ENG-16");
  const i = await inspector(a.insp);
  await answer(c, i);
  end(i);
  await hold.pushing();
  writeFileSync(join(i.cwd, "late.txt"), "x\n"); // a background process the agent left behind
  await git(i.cwd, ["add", "."]);
  await commit(i.cwd, "late");
  hold.release();
  const done = await reach("ENG-16", "pr");
  const remote = (await git(src, ["ls-remote", "origin", "refs/heads/duckdock/eng-16"])).split("\t")[0];
  expect(remote).toBe(done.verdict!.sha!);
}, 20_000);

test("a halt holds an inspection across a restart: no reminder, no turn", async () => {
  const one = await line("commit", ON);
  await one.c.call("factory.enqueue", { project: one.p.id, key: "ENG-17" });
  await inspecting(one.item, "ENG-17");
  await inspector(one.a.insp);
  await one.c.call("factory.halt", { project: one.p.id, on: true });
  const two = await restart(one);
  await Bun.sleep(2500); // a tick past it
  expect(two.a.insp.flatMap((x) => x.sends)).toEqual([]);
  await two.c.call("factory.halt", { project: one.p.id, on: false });
  const i = await inspector(two.a.insp);
  expect(i.sends[0]).toContain("no verdict yet"); // reminded once the halt ends
}, 30_000);

test("a limit lowered during the push holds: no PR, the item waits for the human", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  const hold = holdPush();
  await c.call("factory.enqueue", { project: p.id, key: "ENG-18" });
  await inspecting(item, "ENG-18");
  const i = await inspector(a.insp);
  await answer(c, i);
  end(i);
  await hold.pushing();
  const { turns } = await item("ENG-18");
  await c.call("settings.setLocal", { project: p.id, patch: { factory: { maxTurns: turns } } });
  hold.release();
  expect((await reach("ENG-18", "waiting-human")).reason).toBe(`${turns} turns`);
  expect(prs()).toEqual([]);
}, 20_000);

test("a halt while the PR is made holds its comment: posted only once the halt ends", async () => {
  ghReset();
  const { c, p, a, reach, item } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-19" });
  await inspecting(item, "ENG-19");
  const i = await inspector(a.insp);
  const hold = holdPush("gh", "pr create"); // only now: the line's own gh calls before it run free
  await answer(c, i);
  end(i);
  await hold.pushing();
  await c.call("factory.halt", { project: p.id, on: true });
  hold.release();
  await reach("ENG-19", "pr");
  await Bun.sleep(2500); // a tick past it
  expect(prs().filter((l) => l.startsWith("pr comment"))).toEqual([]);
  await c.call("factory.halt", { project: p.id, on: false });
  await until(() => (prs().some((l) => l.startsWith("pr comment")) ? true : null), 10_000, "the comment");
}, 20_000);

test("a verdict outside an inspection turn of the round is refused: one held from an earlier round judges nothing", async () => {
  const { c, p, a, item, home } = await line("commit", ON);
  await c.call("factory.enqueue", { project: p.id, key: "ENG-20" });
  await inspecting(item, "ENG-20");
  const i = await inspector(a.insp);
  await c.call("factory.halt", { project: p.id, on: true }); // nothing new is sent meanwhile
  openDb(home).raw.run("UPDATE factory_items SET inspect_sent = 0"); // a new round, its prompt not yet sent
  await expect(answer(c, i)).rejects.toThrow("no inspection turn of this round is under way");
  openDb(home).raw.run("UPDATE factory_items SET inspect_sent = 1, inspect_turns = 1"); // its turn over and counted
  await expect(answer(c, i)).rejects.toThrow("no inspection turn of this round is under way");
  expect((await item("ENG-20")).verdict).toBeUndefined();
});
