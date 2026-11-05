// Release by rule ([factory.release], factory.ts cut): on the candidate (origin's main head) in a worktree of its own,
// each missing fact holds the release with its reason on each included ticket; all met, the recipe runs once and the
// tag it makes goes to the tickets. Scripted agents, a fake gh, a real origin.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.ts";
import { cleanup, fakeGh, line, temp, until } from "./hostd-harness.ts";

afterEach(cleanup);

const { prIs } = fakeGh();

// v0.1.0 on origin's main, then ENG-1 merged as a real commit on it (its landed SHA), held. release: the rule; byHand:
// that commit tagged v0.1.1 before the merge is seen (released by hand).
async function landed(release: object, byHand = false) {
  const l = await line("commit", { release });
  await l.c.call("project.setTrust", { project: l.p.id, mode: "trusted" }); // the line comments on tickets of a trusted project
  const push = async (msg: string) => {
    await git(l.src, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", msg]);
    await git(l.src, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
    return (await git(l.src, ["rev-parse", "HEAD"])).trim();
  };
  await git(l.src, ["tag", "v0.1.0"]);
  await git(l.src, ["push", "-q", "origin", "v0.1.0"]);
  await l.c.call("factory.enqueue", { project: l.p.id, key: "ENG-1" });
  await l.reach("ENG-1", "pr");
  const sha = await push("ENG-1's squash");
  if (byHand) (await git(l.src, ["tag", "v0.1.1"]), await git(l.src, ["push", "-q", "origin", "v0.1.1"]));
  prIs({ state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main" });
  await l.reach("ENG-1", "merged");
  prIs(null);
  const status = () => l.tk.asks.filter((x) => x.op === "comment").at(-1)?.args.text ?? "";
  const shows = (s: string) => until(() => (status().includes(`Release: ${s}`) ? status() : null), 15_000, `Release: ${s}`);
  const head = async () => (await git(l.src, ["rev-parse", "HEAD"])).trim().slice(0, 12);
  return { ...l, sha, push, status, shows, head };
}

test("all facts met: the recipe runs once in the candidate's own worktree, and its tag goes to the ticket", async () => {
  const marks = await temp();
  const { shows, item, src, list } = await landed({ test: "true", recipe: `pwd >> ${marks}/ran && git tag v0.2.0` });
  await shows("v0.2.0");
  expect((await item("ENG-1")).state).toBe("merged");
  await Bun.sleep(1000); // polls past it: never again on the same candidate
  const ran = readFileSync(join(marks, "ran"), "utf8").trim().split("\n");
  expect(ran.length).toBe(1);
  expect(ran[0]).not.toBe(src); // its own worktree, gone after
  expect(existsSync(ran[0]!)).toBe(false);
  expect((await list()).log.some((x) => x.reason === "released in v0.2.0 by rule")).toBe(true);
}, 30_000);

test("no recipe: ready on the ticket once the facts hold; a failing test (R4) and a dirtying one (R3) hold it", async () => {
  const one = await landed({ test: "false" });
  await one.shows(`waits for R4 (test failed on ${await one.head()}: exit 1)`);
  await cleanup();
  const two = await landed({ test: "touch dirt" });
  await two.shows(`waits for R3 (the test left the candidate's tree at ${await two.head()} dirty)`);
  await cleanup();
  const three = await landed({ test: "true" });
  await three.shows(`ready at ${await three.head()}`);
}, 60_000);

test("signoff: waits for the human's sign-off on the candidate (R5), a wrong sha signs nothing", async () => {
  const { c, p, shows, head, list, item } = await landed({ test: "true", recipe: "git tag v0.2.0", signoff: true });
  const at = await head();
  await shows(`waits for R5 (the human's sign-off on ${at})`);
  expect((await list()).signoff?.[p.id]?.slice(0, 12)).toBe(at); // the clients' Sign off, on the candidate
  expect((await item("ENG-1")).releaseWait).toBe(`waits for R5 (the human's sign-off on ${at})`);
  await c.call("factory.release_signoff", { project: p.id, sha: "0000000" });
  await Bun.sleep(600);
  await shows(`waits for R5 (the human's sign-off on ${at})`);
  await expect(c.call("factory.release_signoff", { project: p.id, sha: "x" })).rejects.toThrow("sha must be 7 to 40 hex digits");
  await c.call("factory.release_signoff", { project: p.id, sha: at });
  expect((await list()).signoff?.[p.id]).toBeUndefined();
  await shows("v0.2.0");
}, 30_000);

test("a revert in the held window escapes the item and blocks the release (R2) till it is settled", async () => {
  const { c, p, shows, push, sha, reach, item } = await landed({ test: "true", recipe: "git tag v0.2.0" });
  await push(`Revert "x"\n\nThis reverts commit ${sha}.`);
  await reach("ENG-1", "escaped");
  await shows("waits for R2 (ENG-1 escaped: settle it)");
  expect((await item("ENG-1")).unsettled).toBe(true); // the clients' Settle
  expect((await c.call("factory.settle", { project: p.id, key: "ENG-1" })).unsettled).toBeUndefined();
  await shows("v0.2.0");
}, 30_000);

test("nothing of the line merged since the last tag (R1): no release", async () => {
  const marks = await temp();
  const { push } = await landed({ test: "true", recipe: `touch ${marks}/ran` }, true);
  await push("a commit of the human's");
  await Bun.sleep(1500); // several polls
  expect(existsSync(join(marks, "ran"))).toBe(false);
}, 30_000);
