import { afterEach, expect, test } from "bun:test";
import { chmodSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake } from "../adapters/fake.ts";
import type { Project, PullRequest, Result, Workspace, WorkspaceStatus } from "../protocol.ts";
import { checksOf } from "./gh.ts";
import { git } from "./git.ts";
import { startServer } from "./server.ts";

const temps: string[] = [];
const servers: { stop(): Promise<void> }[] = [];
const env = { PATH: process.env.PATH, FAKE_GH_PRS: process.env.FAKE_GH_PRS, FAKE_GH_LOG: process.env.FAKE_GH_LOG, FAKE_GH_AUTH: process.env.FAKE_GH_AUTH };
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});

async function temp() {
  const d = await mkdtemp(join(tmpdir(), "ddpr-"));
  temps.push(d);
  return realpathSync(d);
}

const ident = ["-c", "user.name=t", "-c", "user.email=t@t"];
async function repo() {
  const d = await temp();
  await git(d, ["init", "-q", "-b", "main"]);
  writeFileSync(join(d, "README.md"), "hi\n");
  await git(d, ["add", "."]);
  await git(d, [...ident, "commit", "-qm", "init"]);
  return d;
}

// `gh` on PATH runs fixtures/fake-gh.ts with data; returns its argv log.
async function fakeGh(data: object) {
  const bin = await temp();
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures/fake-gh.ts")}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${env.PATH}`;
  process.env.FAKE_GH_PRS = join(bin, "prs.json");
  process.env.FAKE_GH_LOG = join(bin, "log");
  writeFileSync(process.env.FAKE_GH_PRS, JSON.stringify(data));
  writeFileSync(process.env.FAKE_GH_LOG, "");
  return () => readFileSync(join(bin, "log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
}

// gh's --json shape of an open PR.
const ghPr = (number: number, head: string, base: string, o: object = {}) => ({
  number, title: `pr ${number}`, url: `https://github.com/o/r/pull/${number}`, author: { login: "me" }, headRefName: head, baseRefName: base,
  isDraft: false, isCrossRepository: false, reviewDecision: "", statusCheckRollup: [], mergeStateStatus: "CLEAN", updatedAt: "2026-10-01T00:00:00Z", ...o,
});

async function hostd() {
  const s = (await startServer(await temp(), () => fake))!;
  servers.push(s);
  let id = 0;
  let buf = "";
  const pending = new Map<number, (m: any) => void>();
  const notes: { method: string; params: any }[] = [];
  const sock = await Bun.connect({
    unix: s.path,
    socket: {
      data(_, chunk) {
        const lines = (buf + chunk.toString()).split("\n");
        buf = lines.pop()!;
        for (const l of lines) {
          const m = JSON.parse(l);
          if ("id" in m) pending.get(m.id)?.(m);
          else notes.push(m);
        }
      },
    },
  });
  servers.push({ stop: async () => void sock.end() });
  function call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const n = ++id;
    sock.write(JSON.stringify({ id: n, method, params }) + "\n");
    return new Promise((res, rej) => pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))));
  }
  return { call, notes };
}

test("checks rollup folds to fail, pending or pass; none is null", () => {
  expect(checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "FAILURE" }, { status: "IN_PROGRESS" }])).toBe("fail");
  expect(checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "PENDING" }])).toBe("pending");
  expect(checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }, { status: "COMPLETED", conclusion: "SKIPPED" }])).toBe("pass");
  expect(checksOf([])).toBeNull();
});

test("pr.list: maps gh's fields, caches 30 s per project, refresh refetches", async () => {
  const src = await repo();
  const log = await fakeGh({
    open: [
      ghPr(7, "feat-a", "main", { reviewDecision: "APPROVED", statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] }),
      ghPr(8, "feat-b", "feat-a", { isDraft: true, mergeStateStatus: "DIRTY", statusCheckRollup: [{ state: "PENDING" }] }),
    ],
    merged: [{ number: 5, title: "old", url: "u", author: { login: "x" }, headRefName: "old", baseRefName: "main", isCrossRepository: false, updatedAt: "t", mergedAt: "2026-09-01T00:00:00Z" }],
  });
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const r = await call<Result<"pr.list">>("pr.list", { project: p.id });
  expect(r.error).toBeUndefined();
  expect(r.prs.map((x) => [x.number, x.state, x.checks, x.review, x.draft, x.mergeable])).toEqual([
    [7, "open", "fail", "approved", false, "clean"],
    [8, "open", "pending", null, true, "conflict"],
    [5, "merged", null, null, false, "unknown"],
  ]);
  expect(r.prs[0]).toMatchObject({ author: "me", head: "feat-a", base: "main", crossRepo: false } satisfies Partial<PullRequest>);
  expect(r.prs[2]!.mergedAt).toBe("2026-09-01T00:00:00Z");
  expect(log().length).toBe(2);
  const [a, b] = await Promise.all([call("pr.list", { project: p.id }), call("pr.list", { project: p.id })]);
  expect(a).toEqual(r);
  expect(b).toEqual(r);
  expect(log().length).toBe(2);
  await call("pr.list", { project: p.id, refresh: true });
  expect(log().length).toBe(4);
  expect(log().map((x) => x.slice(0, 4))).toContainEqual(["pr", "list", "--state", "merged"]);
});

test("pr.list: gh missing or logged out is an error result, never a throw", async () => {
  const src = await repo();
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  process.env.PATH = "/usr/bin:/bin";
  expect(await call("pr.list", { project: p.id })).toMatchObject({ prs: [], error: "gh not found on this host; install GitHub CLI" });
  await fakeGh({});
  process.env.FAKE_GH_AUTH = "none";
  expect(await call("pr.list", { project: p.id, refresh: true })).toMatchObject({ prs: [], error: "gh is not logged in; run `gh auth login` on this host" });
  await expect(call("pr.list", { project: "nope" })).rejects.toThrow(/no project/);
});

const commit = async (d: string, file: string) => {
  writeFileSync(join(d, file), `${file}\n`);
  await git(d, ["add", file]);
  await git(d, [...ident, "commit", "-qm", file]);
};
// A bare origin with main, feat-a, feat-b (on feat-a), feat-r, and PR refs pull/7/head (feat-b) and
// pull/8/head (a fork's commit); src is a clone of it with only main local.
async function withOrigin() {
  const seed = await repo();
  const origin = await temp();
  await git(origin, ["init", "-q", "--bare", "-b", "main"]);
  await git(seed, ["remote", "add", "origin", origin]);
  await git(seed, ["push", "-q", "origin", "main"]);
  await git(seed, ["checkout", "-qb", "feat-a"]);
  await commit(seed, "a.txt");
  await git(seed, ["checkout", "-qb", "feat-b"]);
  await commit(seed, "b.txt");
  await git(seed, ["checkout", "-qb", "feat-r", "main"]);
  await commit(seed, "r.txt");
  await git(seed, ["checkout", "-qb", "fork", "main"]);
  await commit(seed, "f.txt");
  await git(seed, ["push", "-q", "origin", "feat-a", "feat-b", "feat-r", "feat-b:refs/pull/7/head", "fork:refs/pull/8/head"]);
  const src = join(await temp(), "src");
  await git(origin, ["clone", "-q", origin, src]);
  return { origin, src, seed };
}
const view = (head: string, base: string, o: object = {}) => ({ headRefName: head, baseRefName: base, isCrossRepository: false, state: "OPEN", ...o });
const PR_VIEWS = {
  view: {
    7: view("feat-b", "feat-a"),
    8: view("main", "main", { isCrossRepository: true }),
    9: view("-x", "main"),
    10: view("feat-a", "main", { state: "MERGED" }),
    11: view("main", "main"),
  },
};

test("workspace.create {pr}: same-repo head tracks origin, fork as pr/<n>, occupied heads refused or jumped to", async () => {
  const { src } = await withOrigin();
  const log = await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w7 = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  expect(w7).toMatchObject({ name: "pr-7", branch: "feat-b" });
  expect((await call<WorkspaceStatus>("workspace.status", { id: w7.id })).branch).toBe("feat-b");
  expect((await git(w7.dir, ["rev-parse", "--abbrev-ref", "@{u}"])).trim()).toBe("origin/feat-b");
  expect(w7.baseSha).toBe((await git(src, ["rev-parse", "origin/feat-a"])).trim());

  const again = await call("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  expect(again).toMatchObject({ id: w7.id, existing: true });
  expect((await call<Workspace[]>("workspace.list")).length).toBe(1);

  const w8 = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 8 });
  expect(w8.branch).toBe("pr/8");
  expect(readFileSync(join(w8.dir, "f.txt"), "utf8")).toBe("f.txt\n");
  expect(await git(w8.dir, ["rev-parse", "--abbrev-ref", "@{u}"]).catch(() => "none")).toBe("none");

  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 11 })).rejects.toThrow(`branch main is checked out in ${src}`);
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 10 })).rejects.toThrow("PR #10 is merged");
  const views = () => log().filter((a) => a[1] === "view").length;
  const before = views();
  for (const pr of [-1, 0, 1.5, "7"]) await expect(call("workspace.create", { project: p.id, mode: "worktree", pr })).rejects.toThrow(/positive integer/);
  expect(views()).toBe(before);
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 9 })).rejects.toThrow('invalid branch name "-x"');
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 7, branch: "x" })).rejects.toThrow(/no branch/);

  // A branch only on origin tracks it (before: a new branch off HEAD, no upstream).
  const wr = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "feat-r" });
  expect((await git(wr.dir, ["rev-parse", "--abbrev-ref", "@{u}"])).trim()).toBe("origin/feat-r");
  expect(readFileSync(join(wr.dir, "r.txt"), "utf8")).toBe("r.txt\n");

  for (const w of [w7, w8, wr]) await call("workspace.remove", { id: w.id });
  expect((await git(src, ["branch", "--format=%(refname:short)"])).split("\n").filter(Boolean).sort()).toEqual(["feat-b", "feat-r", "main", "pr/8"]);
});

test("project.branches: local and origin's; fetch picks up new ones; a failed fetch still lists", async () => {
  const { src, seed } = await withOrigin();
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const r = await call<Result<"project.branches">>("project.branches", { project: p.id });
  expect(r.local).toEqual(["main"]);
  expect(r.remote.sort()).toEqual(["feat-a", "feat-b", "feat-r", "main"]);
  await git(seed, ["checkout", "-qb", "late", "main"]);
  await commit(seed, "late.txt");
  await git(seed, ["push", "-q", "origin", "late"]);
  const f = await call<Result<"project.branches">>("project.branches", { project: p.id, fetch: true });
  expect(f.error).toBeUndefined();
  expect(f.remote).toContain("late"); // order: committer date, all within this second here
  await git(src, ["remote", "set-url", "origin", join(src, "nowhere")]);
  const bad = await call<Result<"project.branches">>("project.branches", { project: p.id, fetch: true });
  expect(bad.error).toBeString();
  expect(bad.remote).toContain("late");
});
