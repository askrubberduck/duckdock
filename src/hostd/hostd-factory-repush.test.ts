// A PR whose head moves past the inspected commit (factory.ts reinspect): a push on top or a force-push puts the item
// back to inspecting on the new head; a pass returns it to the same PR, a fail to the builder; the rule merges the
// head inspected last. Scripted agents (the inspector held), a fake gh, a real origin.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "./db.ts";
import { git } from "./git.ts";
import { cleanup, commit, fakeGh, line, temp, until } from "./hostd-harness.ts";

afterEach(cleanup);

const { ghCalls, ghReset, prIs } = fakeGh();
const URL = "https://github.com/o/r/pull/7";
const GREEN = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
const BRANCH = "duckdock/eng-1";
const ids = (prompt: string) => [...prompt.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!);

async function atPr() {
  ghReset();
  const l = await line("commit", { inspector: {}, merge: {} });
  await l.c.call("project.setTrust", { project: l.p.id, mode: "trusted" });
  await l.enqueue("ENG-1");
  const i = await until(() => (l.a.insp[0]?.sends.length ? l.a.insp[0]! : null), 10_000, "the inspector's prompt");
  // The inspector's verdict on its n-th prompt, then its turn's end.
  const verdict = async (n: number, fail: string[] = []) => {
    await until(() => (i.sends.length > n ? true : null), 10_000, `the inspector's prompt ${n + 1}`);
    await l.c.call("factory.verdict", {
      token: i.token,
      criteria: ids(i.sends[0]!).map((id) => ({ id, pass: !fail.includes(id), evidence: `checked ${id}` })),
      notes: "",
    });
    i.emits.at(-1)!({ type: "turn_complete" });
  };
  await verdict(0);
  const first = (await l.reach("ENG-1", "pr")).sha!;
  // GitHub's PR: CI pending (M3) till green, so nothing merges before the test says.
  const view = (head: string, green = false) =>
    prIs({
      state: "OPEN",
      headRefOid: head,
      isDraft: false,
      mergeable: "MERGEABLE",
      statusCheckRollup: green ? GREEN : [{ name: "ci", status: "IN_PROGRESS" }],
    });
  view(first);
  // Another clone of origin on the PR's branch: someone else's push.
  const other = await temp();
  await git(other, ["clone", "-q", (await git(l.src, ["remote", "get-url", "origin"])).trim(), "."]);
  await git(other, ["checkout", "-q", BRANCH]);
  const push = async (force: boolean) => {
    if (force) await git(other, ["reset", "-q", "--hard", "origin/main"]);
    writeFileSync(join(other, "pushed.txt"), force ? "forced\n" : "on top\n");
    await git(other, ["add", "."]);
    await commit(other, force ? "rewritten" : "after review");
    await git(other, ["push", "-q", ...(force ? ["-f"] : []), "origin", `HEAD:refs/heads/${BRANCH}`]);
    return (await git(other, ["rev-parse", "HEAD"])).trim();
  };
  const status = () => l.tk.asks.filter((x) => x.op === "comment").at(-1)?.args.text ?? "";
  const inspectingAt = (sha: string) =>
    until(
      async () => ((x) => (x.state === "inspecting" && x.sha === sha ? x : null))(await l.item("ENG-1")),
      10_000,
      `inspecting at ${sha}`,
    );
  const creates = () => ghCalls().filter((x) => x.startsWith("pr create"));
  const merges = () => [...new Set(ghCalls().filter((x) => x.startsWith("pr merge")))]; // the fake PR never merges: asked each poll
  const head = async () => (await git(i.cwd, ["rev-parse", "HEAD"])).trim();
  return { ...l, i, first, view, push, status, inspectingAt, creates, merges, verdict, head };
}

test("a push on top of the inspected commit: inspected again on the new head, a pass back to the same PR, merged at that head", async () => {
  const { push, view, inspectingAt, status, verdict, reach, creates, merges, head, list, first } = await atPr();
  const next = await push(false);
  view(next);
  await inspectingAt(next);
  expect(await head()).toBe(next); // the worktree moved to the PR head, fast-forward
  await until(
    () => (status().includes(`Inspecting: round 2 at ${next.slice(0, 12)}`) ? true : null),
    10_000,
    "the status at the new head",
  );
  expect(status()).not.toContain("M2");
  expect(merges()).toEqual([]); // nothing merged at the head inspected before
  await verdict(1);
  await reach("ENG-1", "pr");
  expect(creates()).toHaveLength(1); // the same PR, no second one
  view(next, true);
  await until(() => (merges().length ? true : null), 10_000, "the merge");
  expect(merges()).toEqual([`pr merge ${URL} --squash --match-head-commit ${next}`]);
  expect((await list()).log.map((l) => `${l.from}>${l.to}`)).toContain("pr>inspecting");
  expect(first).not.toBe(next);
}, 40_000);

test("a force-push: inspected on the rewritten head; a fail goes to the builder, whose fix passes on the same PR and merges", async () => {
  const { push, view, inspectingAt, verdict, reach, creates, merges, head, item, home, a } = await atPr();
  const forced = await push(true);
  view(forced);
  await inspectingAt(forced);
  expect(await head()).toBe(forced); // the old commit replaced
  await verdict(1, ["c1"]);
  await reach("ENG-1", "working");
  const fix = (
    await until(
      async () => ((x) => (x.state === "inspecting" && x.sha !== forced ? x : null))(await item("ENG-1")),
      10_000,
      "the fix inspected",
    )
  ).sha!;
  expect(a.sends.length).toBe(2); // the builder told what failed, its fix committed on the forced head
  expect(
    await git(a.insp[0]!.cwd, ["merge-base", "--is-ancestor", forced, fix]).then(
      () => true,
      () => false,
    ),
  ).toBe(true);
  view(fix, true); // the line's push of the fix: the PR head
  await verdict(2);
  await reach("ENG-1", "pr");
  expect(creates()).toHaveLength(1);
  await until(() => (merges().length ? true : null), 10_000, "the merge");
  expect(merges()).toEqual([`pr merge ${URL} --squash --match-head-commit ${fix}`]);
  expect((openDb(home).raw.query("SELECT round FROM factory_items").get() as { round: number }).round).toBe(3);
  expect(await head()).toBe(fix);
}, 40_000);

test("a worktree with local work the new head lacks is not moved: the item waits on M2, said once in its log", async () => {
  const { push, view, i, list, status, item } = await atPr();
  writeFileSync(join(i.cwd, "local.txt"), "x\n");
  await git(i.cwd, ["add", "."]);
  await commit(i.cwd, "local only");
  const forced = await push(true);
  view(forced);
  await until(() => (status().includes(`M2 (the PR head is ${forced.slice(0, 12)}`) ? true : null), 10_000, "M2");
  await Bun.sleep(600); // several polls
  expect((await list()).log.filter((l) => l.reason?.includes("not inspected")).map((l) => l.reason)).toEqual([
    expect.stringContaining("has commits the PR head lacks"),
  ]);
  expect((await item("ENG-1")).state).toBe("pr");
}, 40_000);
