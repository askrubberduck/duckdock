import { afterEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Project, PullRequest, Result, Session, SessionEvent, Workspace, WorkspaceStatus } from "../protocol.ts";
import { checksOf, listPrs } from "./gh.ts";
import * as gitModule from "./git.ts";
import { git } from "./git.ts";
import { limits } from "./server.ts";
import { cleanup, client, repo as baseRepo, start, temp as baseTemp, until } from "./hostd-harness.ts";

const env = {
  PATH: process.env.PATH,
  FAKE_GH_PRS: process.env.FAKE_GH_PRS,
  FAKE_GH_LOG: process.env.FAKE_GH_LOG,
  FAKE_GH_AUTH: process.env.FAKE_GH_AUTH,
};
afterEach(async () => {
  await cleanup();
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
});

const temp = async () => realpathSync(await baseTemp());

const ident = ["-c", "user.name=t", "-c", "user.email=t@t"];
async function repo() {
  const d = realpathSync(await baseRepo());
  await git(d, ["branch", "-M", "main"]);
  return d;
}

// `gh` on PATH runs fixtures/fake-gh.ts with data; returns its argv log.
async function fakeGh(data: object) {
  const bin = await temp();
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures/fake-gh.ts")}" "$@"\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${env.PATH}`;
  process.env.FAKE_GH_PRS = join(bin, "prs.json");
  process.env.FAKE_GH_LOG = join(bin, "log");
  writeFileSync(process.env.FAKE_GH_PRS, JSON.stringify(data));
  writeFileSync(process.env.FAKE_GH_LOG, "");
  return () =>
    readFileSync(join(bin, "log"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as string[]);
}

// gh's --json shape of an open PR.
const ghPr = (number: number, head: string, base: string, o: object = {}) => ({
  number,
  title: `pr ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  author: { login: "me" },
  headRefName: head,
  baseRefName: base,
  isDraft: false,
  isCrossRepository: false,
  reviewDecision: "",
  statusCheckRollup: [],
  mergeStateStatus: "CLEAN",
  updatedAt: "2026-10-01T00:00:00Z",
  ...o,
});

const hostd = async () => client((await start(await temp())).path);
type Hostd = Awaited<ReturnType<typeof hostd>>;

test("checks rollup folds to fail, pending or pass; none is null", () => {
  expect(
    checksOf([
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "FAILURE" },
      { status: "IN_PROGRESS" },
    ]),
  ).toBe("fail");
  expect(checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "PENDING" }])).toBe("pending");
  expect(
    checksOf([
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { state: "SUCCESS" },
      { status: "COMPLETED", conclusion: "SKIPPED" },
    ]),
  ).toBe("pass");
  expect(checksOf([])).toBeNull();
});

test("gh output not of its shape fails naming the field; absent optional fields still map", async () => {
  const d = await temp();
  await fakeGh({ open: [ghPr(1, "a", "main", { headRefName: 5 })] });
  await expect(listPrs(d, {})).rejects.toThrow("gh pr list[0].headRefName must be a string");
  await fakeGh({ open: [{ number: 2, headRefName: "b", baseRefName: "main" }] });
  expect(await listPrs(d, {})).toMatchObject([
    { number: 2, title: "", author: "", review: null, checks: null, mergeable: "unknown" },
  ]);
});

test("pr.list: maps gh's fields, caches 60 s per project (the UIs poll each 60 s), refresh refetches", async () => {
  const src = await repo();
  const log = await fakeGh({
    open: [
      ghPr(7, "feat-a", "main", {
        reviewDecision: "APPROVED",
        statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }],
      }),
      ghPr(8, "feat-b", "feat-a", {
        isDraft: true,
        mergeStateStatus: "DIRTY",
        statusCheckRollup: [{ state: "PENDING" }],
      }),
    ],
    merged: [
      {
        number: 5,
        title: "old",
        url: "u",
        author: { login: "x" },
        headRefName: "old",
        baseRefName: "main",
        isCrossRepository: false,
        updatedAt: "t",
        mergedAt: "2026-09-01T00:00:00Z",
      },
    ],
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
  expect(r.prs[0]).toMatchObject({
    author: "me",
    head: "feat-a",
    base: "main",
    crossRepo: false,
  } satisfies Partial<PullRequest>);
  expect(r.prs[2]!.mergedAt).toBe("2026-09-01T00:00:00Z");
  expect(log().length).toBe(2);
  const [a, b] = await Promise.all([call("pr.list", { project: p.id }), call("pr.list", { project: p.id })]);
  expect(a).toEqual(r);
  expect(b).toEqual(r);
  expect(log().length).toBe(2);
  const now = Date.now(),
    clock = spyOn(Date, "now").mockReturnValue(now + 45_000);
  try {
    await call("pr.list", { project: p.id });
    expect(log().length).toBe(2);
    clock.mockReturnValue(now + 61_000);
    await call("pr.list", { project: p.id });
    expect(log().length).toBe(4);
  } finally {
    clock.mockRestore();
  }
  await call("pr.list", { project: p.id, refresh: true });
  expect(log().length).toBe(6);
  expect(log().map((x) => x.slice(0, 4))).toContainEqual(["pr", "list", "--state", "merged"]);
});

test("pr.list: gh missing or logged out is an error result, never a throw", async () => {
  const src = await repo();
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  process.env.PATH = "/usr/bin:/bin";
  expect(await call("pr.list", { project: p.id })).toMatchObject({
    prs: [],
    error: "gh not found on this host; install GitHub CLI",
  });
  await fakeGh({});
  process.env.FAKE_GH_AUTH = "none";
  expect(await call("pr.list", { project: p.id, refresh: true })).toMatchObject({
    prs: [],
    error: "gh is not logged in; run `gh auth login` on this host",
  });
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
  await git(seed, [
    "push",
    "-q",
    "origin",
    "feat-a",
    "feat-b",
    "feat-r",
    "feat-b:refs/pull/7/head",
    "fork:refs/pull/8/head",
  ]);
  const src = join(await temp(), "src");
  await git(origin, ["clone", "-q", origin, src]);
  return { origin, src, seed };
}
// workspace.revert with the at of a diff taken just before (the UI's order).
async function revert(call: Hostd["call"], id: string, path: string, base?: string, from?: string) {
  const at = (await call<Result<"workspace.diff">>("workspace.diff", { id, ...(base && { base }) })).at!;
  return call("workspace.revert", { id, path, at, ...(base && { base }), ...(from && { from }) });
}
const view = (head: string, base: string, o: object = {}) => ({
  headRefName: head,
  baseRefName: base,
  isCrossRepository: false,
  state: "OPEN",
  ...o,
});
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
  expect(w7.baseBranch).toBe("feat-a");

  const again = await call("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  expect(again).toMatchObject({ id: w7.id, existing: true });
  expect((await call<Workspace[]>("workspace.list")).length).toBe(1);

  const w8 = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 8 });
  expect(w8.branch).toBe("pr/8");
  expect(readFileSync(join(w8.dir, "f.txt"), "utf8")).toBe("f.txt\n");
  expect(await git(w8.dir, ["rev-parse", "--abbrev-ref", "@{u}"]).catch(() => "none")).toBe("none");

  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 11 })).rejects.toThrow(
    `branch main is checked out in ${src}`,
  );
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 10 })).rejects.toThrow(
    "PR #10 is merged",
  );
  const views = () => log().filter((a) => a[1] === "view").length;
  const before = views();
  for (const pr of [-1, 0, 1.5, "7"])
    await expect(call("workspace.create", { project: p.id, mode: "worktree", pr })).rejects.toThrow(/positive integer/);
  expect(views()).toBe(before);
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 9 })).rejects.toThrow(
    'invalid branch name "-x"',
  );
  await expect(call("workspace.create", { project: p.id, mode: "worktree", pr: 7, branch: "x" })).rejects.toThrow(
    /no branch/,
  );

  // A branch only on origin tracks it (before: a new branch off HEAD, no upstream).
  const wr = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "feat-r" });
  expect((await git(wr.dir, ["rev-parse", "--abbrev-ref", "@{u}"])).trim()).toBe("origin/feat-r");
  expect(readFileSync(join(wr.dir, "r.txt"), "utf8")).toBe("r.txt\n");

  for (const w of [w7, w8, wr]) await call("workspace.remove", { id: w.id });
  expect((await git(src, ["branch", "--format=%(refname:short)"])).split("\n").filter(Boolean).sort()).toEqual([
    "feat-b",
    "feat-r",
    "main",
    "pr/8",
  ]);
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

const statusOf = async (call: Hostd["call"], id: string) =>
  (await call<Session[]>("session.list")).find((s) => s.id === id)?.status;

// A trusted project whose setup/teardown append to marks, with a run script; scripts run in plain sh.
async function scripted(call: Hostd["call"], src: string) {
  const marks = join(await temp(), "marks");
  mkdirSync(join(src, ".duckdock"));
  writeFileSync(
    join(src, ".duckdock/settings.toml"),
    `[scripts]\nsetup = "echo setup >> ${marks}"\nteardown = "echo teardown >> ${marks}"\nrun.hi = { command = "echo hi", default = true }\n`,
  );
  await call("settings.setHost", { patch: { shell: "/bin/sh" } });
  const p = await call<Project>("project.add", { path: src });
  await call("project.setTrust", { project: p.id, mode: "trusted" });
  return { p, marks: () => (existsSync(marks) ? readFileSync(marks, "utf8") : "") };
}

test("archive keeps branch, chats and uncommitted work; restore brings them back in the same dir", async () => {
  const src = await repo();
  await commit(src, "keep.txt");
  await commit(src, "gone.txt");
  const { call } = await hostd();
  const { p, marks } = await scripted(call, src);
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  await until(() => marks() === "setup\n", 5000, "setup ran");
  const s = await call<Session>("session.create", {
    workspace: w.id,
    agent: "claude",
    permission: "bypass",
    prompt: "one",
  });
  await until(async () => (await statusOf(call, s.id)) === "idle", 5000, "turn done");
  writeFileSync(join(w.dir, "keep.txt"), "edited\n");
  rmSync(join(w.dir, "gone.txt"));
  writeFileSync(join(w.dir, "new.txt"), "new\n");
  const status = async () => (await git(w.dir, ["status", "--porcelain"])).split("\n").filter(Boolean).sort();
  const before = await status();
  expect(before).toEqual([" D gone.txt", " M keep.txt", "?? fake.txt", "?? new.txt"]);

  const a = await call<Workspace>("workspace.archive", { id: w.id });
  expect(a.archivedAt).toBeNumber();
  expect(a.port).toBeUndefined();
  expect(existsSync(w.dir)).toBe(false);
  expect(await git(src, ["rev-parse", "--verify", "-q", `refs/heads/${w.branch}`])).toBeTruthy();
  expect(marks()).toBe("setup\nteardown\n");
  expect((await call<Session[]>("session.list")).map((x) => [x.id, x.workspace.archivedAt])).toEqual([
    [s.id, a.archivedAt],
  ]);
  expect(
    (await call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).some((e) => e.type === "turn_end"),
  ).toBe(true);
  await expect(call("session.send", { session: s.id, text: "x" })).rejects.toThrow(/archived; restore it first/);
  await expect(call("session.create", { workspace: w.id, agent: "claude" })).rejects.toThrow(/archived/);
  await expect(call("script.run", { workspace: w.id })).rejects.toThrow(/archived/);
  await expect(call("workspace.archive", { id: w.id })).rejects.toThrow(/archived already/);

  const r = await call<Workspace>("workspace.restore", { id: w.id });
  expect(r).toMatchObject({ id: w.id, dir: w.dir, branch: w.branch });
  expect(r.archivedAt).toBeUndefined();
  expect(r.port).toBeNumber();
  expect(await status()).toEqual(before);
  expect(readFileSync(join(w.dir, "keep.txt"), "utf8")).toBe("edited\n");
  expect(await git(src, ["for-each-ref", "refs/duckdock-checkpoints/archive-*"])).toBe("");
  await until(() => marks() === "setup\nteardown\nsetup\n", 5000, "setup ran again");
  expect(await call("script.run", { workspace: w.id })).toMatchObject({ name: "hi", running: true });
  await call("session.send", { session: s.id, text: "two" });
  await until(
    async () =>
      (await statusOf(call, s.id)) === "idle" && readFileSync(join(w.dir, "fake.txt"), "utf8") === "one\ntwo\n",
    5000,
    "chat resumed",
  );
});

test("restore finishes a restore that died half way: worktree added, or saved work already put back", async () => {
  const src = await repo();
  await commit(src, "keep.txt");
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  writeFileSync(join(w.dir, "keep.txt"), "edited\n");
  const saved = `refs/duckdock-checkpoints/archive-${w.id}`;
  for (const applied of [false, true]) {
    await call("workspace.archive", { id: w.id });
    // what the dead restore got done
    await git(src, ["worktree", "add", w.dir, w.branch!]);
    if (applied) await git(w.dir, ["read-tree", "-u", "-m", `${saved}^{tree}`]);
    const r = await call<Workspace>("workspace.restore", { id: w.id });
    expect(r.archivedAt).toBeUndefined();
    expect((await git(w.dir, ["status", "--porcelain"])).trim()).toBe("M keep.txt");
    expect((await git(src, ["for-each-ref", "--format=%(refname)", saved])).trim()).toBe(applied ? saved : ""); // kept dirty: the ref stays
  }
});

test("archive: busy refused unless force; restore of a deleted branch; folder refused; archive and remove serialize", async () => {
  const src = await repo();
  const { call, notes } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  const s = await call<Session>("session.create", {
    workspace: w.id,
    agent: "claude",
    permission: "ask",
    prompt: "wait",
  });
  await until(async () => (await statusOf(call, s.id)) === "needs-approval", 5000, "approval asked");
  await expect(call("workspace.archive", { id: w.id })).rejects.toThrow(
    "workspace busy: 1 chat(s) working; pass force to archive anyway",
  );
  await call("workspace.archive", { id: w.id, force: true });
  expect(await statusOf(call, s.id)).toBe("idle");
  await git(src, ["branch", "-D", w.branch!]);
  await expect(call("workspace.restore", { id: w.id })).rejects.toThrow(`branch ${w.branch} no longer exists`);

  const f = await call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  await expect(call("workspace.archive", { id: f.id })).rejects.toThrow(/folder workspace/);
  await expect(call("workspace.restore", { id: f.id })).rejects.toThrow(/folder workspace/);

  const w2 = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  expect(
    await Promise.all([call("workspace.archive", { id: w2.id }), call("workspace.remove", { id: w2.id })]),
  ).toMatchObject([{ id: w2.id }, {}]);
  expect((await call<Workspace[]>("workspace.list")).map((x) => x.id).sort()).toEqual([w.id, f.id].sort());
  expect(existsSync(w2.dir)).toBe(false);
  await Bun.sleep(20);
  expect(notes.filter((n) => n.method === "workspaceRemoved").length).toBe(1);
  await call("workspace.remove", { id: w.id }); // archived rows remove too
  expect((await call<Workspace[]>("workspace.list")).map((x) => x.id)).toEqual([f.id]);
});

test("workspace.switch: checks out a PR's head in place; chats are told; refusals leave the tree alone", async () => {
  const { src } = await withOrigin();
  await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "dd-a" });
  const s = await call<Session>("session.create", {
    workspace: w.id,
    agent: "claude",
    permission: "bypass",
    prompt: "one",
  });
  await until(async () => (await statusOf(call, s.id)) === "idle", 5000, "turn done");
  await git(w.dir, ["add", "-A"]);
  await git(w.dir, [...ident, "commit", "-qm", "A's work"]);

  const sw = await call<Workspace>("workspace.switch", { id: w.id, pr: 7 });
  expect(sw).toMatchObject({ id: w.id, branch: "feat-b", dir: w.dir, baseBranch: "feat-a" });
  expect((await call<Workspace[]>("workspace.list"))[0]!.branch).toBe("feat-b");
  expect((await call<WorkspaceStatus>("workspace.status", { id: w.id })).branch).toBe("feat-b");
  expect((await call("workspace.diff", { id: w.id })).stat.map((d: { path: string }) => d.path)).toEqual(["b.txt"]);
  const evs = await call<SessionEvent[]>("session.events", { session: s.id, since: 0 });
  expect(evs.at(-1)).toMatchObject({ type: "branch_switch", from: "dd-a", to: "feat-b" });
  expect(await call("workspace.switch", { id: w.id, pr: 7 })).toMatchObject({ id: w.id, branch: "feat-b" }); // already there

  await call("session.send", { session: s.id, text: "two" });
  await until(async () => (await statusOf(call, s.id)) === "idle", 5000, "second turn");
  const told = (await call<SessionEvent[]>("session.events", { session: s.id, since: evs.length })).filter(
    (e) => e.type === "assistant_text" || e.type === "user",
  );
  expect(told.map((e) => (e as { text: string }).text)).toEqual([
    "two",
    "echo: [duckdock: the workspace was switched from branch dd-a to feat-b; files changed]\n\ntwo",
  ]);
  await git(w.dir, ["checkout", "-q", "--", "."]);
  await call("session.send", { session: s.id, text: "three" });
  await until(async () => (await statusOf(call, s.id)) === "idle", 5000, "third turn");
  expect(
    (await call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).findLast(
      (e) => e.type === "assistant_text",
    ),
  ).toMatchObject({ text: "echo: three" });

  // Dirty: refused untouched; force saves a checkpoint and switches.
  const other = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "dd-c" });
  expect(await call("workspace.switch", { id: other.id, branch: "feat-b" })).toMatchObject({
    id: w.id,
    existing: true,
  });
  writeFileSync(join(other.dir, "README.md"), "changed\n");
  await expect(call("workspace.switch", { id: other.id, branch: "feat-r" })).rejects.toThrow(
    "uncommitted changes; commit or archive first",
  );
  expect((await git(other.dir, ["symbolic-ref", "--short", "HEAD"])).trim()).toBe("dd-c");
  expect(readFileSync(join(other.dir, "README.md"), "utf8")).toBe("changed\n");
  await call("workspace.switch", { id: other.id, branch: "feat-r", force: true });
  expect((await git(other.dir, ["symbolic-ref", "--short", "HEAD"])).trim()).toBe("feat-r");
  expect((await git(other.dir, ["rev-parse", "--abbrev-ref", "@{u}"])).trim()).toBe("origin/feat-r");
  expect(
    await git(src, ["for-each-ref", "--format=%(refname)", `refs/duckdock-checkpoints/switch-${other.id}-*`]),
  ).toMatch(/switch-/);

  // A rebase under way: refused even with force. A working chat: refused.
  const gitDir = (await git(other.dir, ["rev-parse", "--absolute-git-dir"])).trim();
  mkdirSync(join(gitDir, "rebase-merge"));
  await expect(call("workspace.switch", { id: other.id, branch: "feat-a", force: true })).rejects.toThrow(
    /rebase is under way/,
  );
  rmSync(join(gitDir, "rebase-merge"), { recursive: true });
  const asking = await call<Session>("session.create", {
    workspace: other.id,
    agent: "claude",
    permission: "ask",
    prompt: "wait",
  });
  await until(async () => (await statusOf(call, asking.id)) === "needs-approval", 5000, "approval asked");
  await expect(call("workspace.switch", { id: other.id, branch: "feat-a" })).rejects.toThrow(
    "workspace busy: 1 chat(s) working",
  );
  await expect(call("workspace.switch", { id: other.id })).rejects.toThrow("pass branch or pr");

  // A slash command goes alone; the switch note waits for the next plain message.
  await call("workspace.switch", { id: w.id, branch: "dd-a", force: true });
  const before = (await call<SessionEvent[]>("session.events", { session: s.id, since: 0 })).length;
  await call("session.send", { session: s.id, text: "/review x" });
  const echoes = async () =>
    (await call<SessionEvent[]>("session.events", { session: s.id, since: before })).flatMap((e) =>
      e.type === "assistant_text" ? [e.text] : [],
    );
  await until(async () => (await echoes()).length === 1 && (await statusOf(call, s.id)) === "idle", 5000, "command");
  await call("session.send", { session: s.id, text: "next" });
  await until(async () => (await echoes()).length === 2 && (await statusOf(call, s.id)) === "idle", 5000, "note");
  expect(await echoes()).toEqual([
    "echo: /review x",
    "echo: [duckdock: the workspace was switched from branch feat-b to dd-a; files changed]\n\nnext",
  ]);

  // Neither the branch a workspace left nor the one it took is deleted with it.
  for (const x of [w, other]) await call("workspace.remove", { id: x.id, force: true }); // other's chat awaits approval
  const branches = (await git(src, ["branch", "--format=%(refname:short)"])).split("\n").filter(Boolean);
  expect(branches).toEqual(expect.arrayContaining(["dd-a", "feat-b", "dd-c", "feat-r"]));
  // Only uncommitted work the removal saved is left (the chats' fake.txt).
  expect(
    (await git(src, ["for-each-ref", "--format=%(refname)", "refs/duckdock-checkpoints/"]))
      .split("\n")
      .filter(Boolean)
      .every((r) => /\/removed-/.test(r)),
  ).toBe(true);
}, 30_000); // ~5 s alone, many git calls: past 15 s under the parallel run

test("autoArchiveOnMerge: a clean, idle workspace on a merged PR's branch is archived; dirty ones get a notice; merged before it was created: kept; off: nothing", async () => {
  const { src } = await withOrigin();
  const merged = (number: number, head: string, mergedAt = "t") => ({
    number,
    title: "t",
    url: "u",
    author: { login: "x" },
    headRefName: head,
    baseRefName: "main",
    isCrossRepository: false,
    updatedAt: "t",
    mergedAt,
  });
  await fakeGh({
    open: [],
    merged: [merged(7, "feat-b"), merged(9, "feat-r"), merged(3, "feat-old", "2020-01-01T00:00:00Z")],
  });
  const { call, notes } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const clean = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "feat-b" });
  const messy = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "feat-r" });
  writeFileSync(join(messy.dir, "wip.txt"), "wip\n");
  await call("workspace.create", { project: p.id, mode: "worktree", branch: "feat-old" }); // a reused name
  const archived = async () => (await call<Workspace[]>("workspace.list")).filter((w) => w.archivedAt).map((w) => w.id);

  await call("pr.list", { project: p.id });
  await Bun.sleep(300);
  expect(await archived()).toEqual([]);

  await call("settings.setLocal", { project: p.id, patch: { autoArchiveOnMerge: true } });
  await call("pr.list", { project: p.id }); // a cache hit: no fetch, no check
  await Bun.sleep(300);
  expect(await archived()).toEqual([]);
  await call("pr.list", { project: p.id, refresh: true });
  await until(async () => (await archived()).length, 5000, "archived");
  expect(await archived()).toEqual([clean.id]);
  expect(await git(src, ["rev-parse", "--verify", "-q", "refs/heads/feat-b"])).toBeTruthy();
  await until(() => notes.some((n) => n.method === "notice"), 5000, "notice");
  expect(notes.filter((n) => n.method === "notice").map((n) => n.params)).toEqual([
    { workspace: messy.id, text: "PR #9 merged; not archived: uncommitted changes" },
  ]);
  await expect(call("settings.setLocal", { project: p.id, patch: { autoArchiveOnMerge: "yes" } })).rejects.toThrow(
    /true or false/,
  );
});

test("autoArchiveOnMerge with no client listing PRs: hostd polls; a gh failure is logged once", async () => {
  const saved = { ...limits };
  Object.assign(limits, { prPollMs: 100, prsTtl: 0 });
  const warn = console.warn;
  const warns: string[] = [];
  console.warn = (s: string) => void warns.push(s);
  try {
    const { src } = await withOrigin();
    const log = await fakeGh({
      open: [],
      merged: [
        {
          number: 7,
          title: "t",
          url: "u",
          author: { login: "x" },
          headRefName: "feat-b",
          baseRefName: "main",
          isCrossRepository: false,
          updatedAt: "t",
          mergedAt: "t",
        },
      ],
    });
    process.env.FAKE_GH_AUTH = "none";
    const { call } = await hostd();
    const p = await call<Project>("project.add", { path: src });
    const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "feat-b" });
    await Bun.sleep(300);
    expect(log()).toEqual([]); // off: gh never runs
    await call("settings.setLocal", { project: p.id, patch: { autoArchiveOnMerge: true } });
    await until(() => log().length >= 6, 5000, "three failing polls");
    expect(warns.filter((s) => s.includes("PR poll"))).toEqual([
      `duckdock hostd: PR poll of ${p.name}: gh is not logged in; run \`gh auth login\` on this host`,
    ]);
    delete process.env.FAKE_GH_AUTH;
    await until(
      async () => (await call<Workspace[]>("workspace.list")).find((x) => x.id === w.id)?.archivedAt,
      5000,
      "archived",
    );
  } finally {
    console.warn = warn;
    Object.assign(limits, saved);
  }
});

test("pr.view: body and checks (runs and statuses: state, times, link), cached as pr.list; pr.ready and pr.merge run gh and drop the caches", async () => {
  const src = await repo();
  const log = await fakeGh({
    open: [ghPr(8, "feat-b", "main", { isDraft: true })],
    view: {
      8: {
        body: "Fixes **it**.",
        statusCheckRollup: [
          {
            __typename: "CheckRun",
            name: "test",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            startedAt: "2026-10-01T00:00:00Z",
            completedAt: "2026-10-01T00:02:00Z",
            detailsUrl: "https://ci/1",
          },
          {
            __typename: "CheckRun",
            name: "lint",
            status: "IN_PROGRESS",
            conclusion: "",
            startedAt: "2026-10-01T00:00:00Z",
            completedAt: "0001-01-01T00:00:00Z",
          },
          {
            __typename: "CheckRun",
            name: "e2e",
            status: "COMPLETED",
            conclusion: "FAILURE",
            startedAt: "2026-10-01T00:00:00Z",
            completedAt: "2026-10-01T00:00:06Z",
          },
          { __typename: "CheckRun", name: "deploy", status: "COMPLETED", conclusion: "SKIPPED" },
          { __typename: "StatusContext", context: "ci/legacy", state: "PENDING", targetUrl: "https://ci/2" },
          {
            __typename: "CheckRun",
            name: "odd",
            status: "COMPLETED",
            conclusion: "SUCCESS",
            detailsUrl: "javascript:alert(1)",
          },
        ],
      },
    },
  });
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const v = await call<Result<"pr.view">>("pr.view", { project: p.id, number: 8 });
  expect(v.error).toBeUndefined();
  expect(v.body).toBe("Fixes **it**.");
  expect(v.checks).toEqual([
    {
      name: "test",
      state: "pass",
      startedAt: "2026-10-01T00:00:00Z",
      completedAt: "2026-10-01T00:02:00Z",
      url: "https://ci/1",
    },
    { name: "lint", state: "pending", startedAt: "2026-10-01T00:00:00Z" },
    { name: "e2e", state: "fail", startedAt: "2026-10-01T00:00:00Z", completedAt: "2026-10-01T00:00:06Z" },
    { name: "deploy", state: "skipped" },
    { name: "ci/legacy", state: "pending", url: "https://ci/2" },
    { name: "odd", state: "pass" }, // only http(s) links are kept
  ]);
  expect(log()).toEqual([["pr", "view", "8", "--json", "body,statusCheckRollup"]]);
  await call("pr.view", { project: p.id, number: 8 });
  expect(log().length).toBe(1); // cached
  await call("pr.list", { project: p.id });
  const n = log().length;

  expect(await call("pr.ready", { project: p.id, number: 8 })).toEqual({});
  expect(log().at(-1)).toEqual(["pr", "ready", "8"]);
  await call("pr.view", { project: p.id, number: 8 });
  await call("pr.list", { project: p.id });
  expect(log().length).toBe(n + 1 + 3); // ready, then a fresh view and listing (open + merged)

  expect(await call("pr.merge", { project: p.id, number: 8 })).toEqual({});
  expect(log().at(-1)).toEqual(["pr", "merge", "8", "--squash"]);
  await call("pr.list", { project: p.id });
  expect(log().length).toBe(n + 4 + 1 + 2); // merge, then a fresh listing

  expect(await call("pr.view", { project: p.id, number: 99 })).toMatchObject({
    body: "",
    checks: [],
    error: "no pull requests found for 99",
  });
  await expect(call("pr.ready", { project: p.id, number: 99 })).rejects.toThrow("no pull requests found for 99");
  await expect(call("pr.merge", { project: p.id, number: 99 })).rejects.toThrow("no pull requests found for 99");
  await expect(call("pr.view", { project: p.id, number: -1 })).rejects.toThrow("number must be a positive integer");
});

test("pr.checkLog: the last 8 lines of gh run view --log-failed, by the check's job or run url; other urls refused", async () => {
  const src = await repo();
  const log = await fakeGh({
    log: Array.from({ length: 12 }, (_, i) => `test\tRun tests\tline ${i + 1}`).join("\n") + "\n\n",
  });
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const r = await call<Result<"pr.checkLog">>("pr.checkLog", {
    project: p.id,
    url: "https://github.com/o/r/actions/runs/11/job/22",
  });
  expect(r.tail.split("\n")).toEqual(Array.from({ length: 8 }, (_, i) => `test\tRun tests\tline ${i + 5}`));
  expect(log().at(-1)).toEqual(["run", "view", "--job", "22", "-R", "o/r", "--log-failed"]);
  await call("pr.checkLog", { project: p.id, url: "https://github.com/o/r/actions/runs/11" });
  expect(log().at(-1)).toEqual(["run", "view", "11", "-R", "o/r", "--log-failed"]);
  await expect(call("pr.checkLog", { project: p.id, url: "https://ci/1" })).rejects.toThrow(
    "not a GitHub Actions check",
  );
});

test("workspace.diff base: vs where HEAD left a stack's lower branch or the default branch; uncommitted work counts", async () => {
  const { src } = await withOrigin();
  await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 7 }); // feat-b on feat-a
  writeFileSync(join(w.dir, "c.txt"), "c\n");
  const paths = async (o: object) =>
    (await call("workspace.diff", { id: w.id, ...o })).stat.map((d: { path: string }) => d.path);
  expect(await paths({})).toEqual(["b.txt", "c.txt"]);
  expect(await paths({ base: "feat-a" })).toEqual(["b.txt", "c.txt"]);
  expect(await paths({ base: "main" })).toEqual(["a.txt", "b.txt", "c.txt"]);
  await expect(call("workspace.diff", { id: w.id, base: "nope" })).rejects.toThrow("no branch nope here or on origin");
  await expect(call("workspace.diff", { id: w.id, base: "--all" })).rejects.toThrow("invalid branch name");
});

test("workspace.diff pr: a merged PR's own changes, squashed or merged, its branch gone and HEAD past it; an open PR refused", async () => {
  const { src, seed } = await withOrigin();
  const sha = async (r: string) => (await git(seed, ["rev-parse", r])).trim();
  // #20 squashed onto main, #21 merged with a merge commit after main moved on; neither branch on origin.
  (await git(seed, ["checkout", "-qb", "s", "main"]), await commit(seed, "s.txt"));
  (await git(seed, ["checkout", "-qb", "m", "main"]), await commit(seed, "m.txt"));
  (await git(seed, ["checkout", "-q", "main"]),
    await git(seed, ["merge", "-q", "--squash", "s"]),
    await git(seed, [...ident, "commit", "-qm", "s (#20)"]));
  const squash = await sha("HEAD");
  await commit(seed, "c.txt");
  await git(seed, [...ident, "merge", "-q", "--no-ff", "-m", "merge #21", "m"]);
  const merge = await sha("HEAD");
  await commit(seed, "release.txt");
  await git(seed, ["push", "-q", "origin", "main", "s:refs/pull/20/head", "m:refs/pull/21/head"]);
  const merged = (head: string, oid: string) => ({
    state: "MERGED",
    headRefOid: head,
    mergeCommit: { oid },
    baseRefName: "main",
  });
  await fakeGh({
    view: { 7: view("feat-b", "feat-a"), 20: merged(await sha("s"), squash), 21: merged(await sha("m"), merge) },
  });
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "dd-p" });
  (await git(w.dir, ["fetch", "-q", "origin"]), await git(w.dir, ["checkout", "-q", "--detach", "origin/main"]));
  const paths = async (o: object) =>
    (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id, ...o })).stat.map((d) => d.path);
  expect(await paths({})).toEqual([]);
  expect(await paths({ pr: 20 })).toEqual(["s.txt"]); // its head fetched from pull/20/head
  expect(await paths({ pr: 21 })).toEqual(["m.txt"]);
  await expect(call("workspace.diff", { id: w.id, pr: 7 })).rejects.toThrow("PR #7 is open, not merged");
  for (const pr of [0, 1.5, "20"])
    await expect(call("workspace.diff", { id: w.id, pr })).rejects.toThrow("pr must be a positive integer");
  await expect(call("workspace.diff", { id: w.id, pr: 20, uncommitted: true })).rejects.toThrow("at most");
}, 30_000);

test("workspace.diff pr: a merged PR whose base branch is gone from origin, its merge commit fetched by sha", async () => {
  const { src, seed } = await withOrigin();
  const sha = async (r: string) => (await git(seed, ["rev-parse", r])).trim();
  // #22 merged into rel, then rel deleted on origin; the objects stay there, served by sha as GitHub does.
  (await git(seed, ["checkout", "-qb", "rel", "main"]), await commit(seed, "rel.txt"));
  (await git(seed, ["checkout", "-qb", "x", "rel"]), await commit(seed, "x.txt"));
  (await git(seed, ["checkout", "-q", "rel"]),
    await git(seed, [...ident, "merge", "-q", "--no-ff", "-m", "merge #22", "x"]));
  (await git(seed, ["push", "-q", "origin", "rel", "x:refs/pull/22/head"]),
    await git(seed, ["push", "-q", "origin", ":rel"]));
  const origin = (await git(seed, ["remote", "get-url", "origin"])).trim();
  await git(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  await fakeGh({
    view: {
      22: { state: "MERGED", headRefOid: await sha("x"), mergeCommit: { oid: await sha("rel") }, baseRefName: "rel" },
    },
  });
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "dd-p" });
  const r = await call<Result<"workspace.diff">>("workspace.diff", { id: w.id, pr: 22 });
  expect(r.stat.map((d) => d.path)).toEqual(["x.txt"]);
});

test("workspace.diff: the whole branch, uncommitted, or one commit; the branch's commits newest first; a folder on a branch is its branch", async () => {
  const src = await repo();
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", branch: "dd-c" });
  for (const f of ["one", "two"])
    (writeFileSync(join(w.dir, `${f}.txt`), `${f}\n`),
      await git(w.dir, ["add", "."]),
      await git(w.dir, [...ident, "commit", "-qm", `add ${f}`]));
  writeFileSync(join(w.dir, "README.md"), "edited\n");
  const paths = async (o: object) =>
    (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id, ...o })).stat.map((d) => d.path);
  expect(await paths({})).toEqual(["README.md", "one.txt", "two.txt"]);
  expect(await paths({ uncommitted: true })).toEqual(["README.md"]);
  const { commits, at } = await call<Result<"workspace.diff">>("workspace.diff", { id: w.id, uncommitted: true });
  expect(at).toBeUndefined(); // no revert there
  expect(commits.map((c) => c.subject)).toEqual(["add two", "add one"]);
  expect(await paths({ commit: commits[0]!.sha })).toEqual(["two.txt"]);
  expect(await paths({ commit: commits[1]!.sha.slice(0, 8) })).toEqual(["one.txt"]);
  const other = (
    await git(src, ["commit-tree", "-m", "x", (await git(src, ["rev-parse", "HEAD^{tree}"])).trim()])
  ).trim(); // in the repo, not on the branch
  for (const bad of [other, "--all", "HEAD", "0".repeat(40)])
    await expect(call("workspace.diff", { id: w.id, commit: bad })).rejects.toThrow(/^no commit .* on this branch/);
  await expect(call("workspace.diff", { id: w.id, commit: 7 })).rejects.toThrow("commit must be a string");
  await expect(call("workspace.diff", { id: w.id, commit: commits[0]!.sha, uncommitted: true })).rejects.toThrow(
    "one of base, commit, uncommitted, turn and pr at most",
  );

  // A folder on the default branch: what is not committed, its last commits; on another branch: that branch's own.
  const f = await call<Workspace>("workspace.create", { project: p.id, mode: "folder" });
  writeFileSync(join(src, "x.txt"), "x\n");
  const fd = async (o: object = {}) => call<Result<"workspace.diff">>("workspace.diff", { id: f.id, ...o });
  expect((await fd()).stat.map((d) => d.path)).toEqual(["x.txt"]);
  expect((await fd()).commits.map((c) => c.subject)).toEqual(["init"]);
  (await git(src, ["checkout", "-qb", "topic"]),
    await git(src, ["add", "."]),
    await git(src, [...ident, "commit", "-qm", "add x"]));
  writeFileSync(join(src, "y.txt"), "y\n");
  expect((await fd()).stat.map((d) => d.path)).toEqual(["x.txt", "y.txt"]);
  expect((await fd()).commits.map((c) => c.subject)).toEqual(["add x"]);
  expect((await fd({ uncommitted: true })).stat.map((d) => d.path)).toEqual(["y.txt"]);
}, 30_000);

test("workspace.revert: tracked paths only, through git restore (written, or removed when the base lacks them), checkpointed first; the rest refused", async () => {
  const { src } = await withOrigin();
  await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  const outside = join(await temp(), "keep.txt");
  writeFileSync(outside, "keep\n");
  symlinkSync(outside, join(w.dir, "link")); // tracked, not in the base
  await git(w.dir, ["add", "link"]);
  await git(w.dir, [...ident, "commit", "-qm", "link"]);
  writeFileSync(join(w.dir, "README.md"), "changed\n");
  rmSync(join(w.dir, "a.txt"));
  writeFileSync(join(w.dir, "new.txt"), "n\n");
  writeFileSync(join(w.dir, ".gitignore"), "private.txt\n");
  writeFileSync(join(w.dir, "private.txt"), "irreplaceable\n");
  const paths = async (o: object = {}) =>
    (await call("workspace.diff", { id: w.id, ...o })).stat.map((d: { path: string }) => d.path);
  expect(await paths()).toEqual([".gitignore", "README.md", "a.txt", "b.txt", "link", "new.txt"]); // untracked new files show too

  for (const path of ["README.md", "a.txt", "b.txt", "link"]) expect(await revert(call, w.id, path)).toEqual({});
  expect(await paths()).toEqual([".gitignore", "new.txt"]);
  expect(readFileSync(join(w.dir, "README.md"), "utf8")).toBe("hi\n");
  expect(readFileSync(join(w.dir, "a.txt"), "utf8")).toBe("a.txt\n");
  expect(["b.txt", "link"].map((f) => existsSync(join(w.dir, f)))).toEqual([false, false]);
  expect(readFileSync(outside, "utf8")).toBe("keep\n"); // the link went, not what it pointed at
  expect(
    (await git(w.dir, ["for-each-ref", "--format=%(refname)", `refs/duckdock-checkpoints/revert-${w.id}-*`]))
      .trim()
      .split("\n"),
  ).toHaveLength(4);

  // Untracked or ignored: never touched (a checkpoint would not hold an ignored one). Refusals change nothing: one
  // diff's at serves them all (each diff is a dozen git spawns).
  let at = (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).at;
  for (const path of ["new.txt", "private.txt", ".gitignore"])
    await expect(call("workspace.revert", { id: w.id, path, at })).rejects.toThrow(`${path} is not tracked by git`);
  expect(["new.txt", "private.txt"].map((f) => existsSync(join(w.dir, f)))).toEqual([true, true]);
  // A directory where the base has a file.
  rmSync(join(w.dir, "a.txt"));
  mkdirSync(join(w.dir, "a.txt"));
  writeFileSync(join(w.dir, "a.txt", "inner"), "x\n");
  await expect(revert(call, w.id, "a.txt")).rejects.toThrow("a.txt is a directory here");
  expect(existsSync(join(w.dir, "a.txt", "inner"))).toBe(true);
  rmSync(join(w.dir, "a.txt"), { recursive: true });
  expect(await revert(call, w.id, "a.txt")).toEqual({});
  expect(await revert(call, w.id, "a.txt", "main")).toEqual({}); // main has no a.txt
  expect(existsSync(join(w.dir, "a.txt"))).toBe(false);

  at = (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).at;
  for (const path of [
    "../keep.txt",
    outside,
    ".git/config",
    ".GIT",
    ".Git/HEAD",
    ".git.",
    ".g\u200cit",
    "",
    "x/../../y",
    "./README.md",
  ]) {
    await expect(call("workspace.revert", { id: w.id, path, at })).rejects.toThrow(
      "path must be relative to the workspace, outside .git",
    );
  }
  expect(existsSync(join(w.dir, ".git"))).toBe(true);

  // No checkpoint, no change.
  writeFileSync(join(w.dir, "README.md"), "changed again\n");
  const cp = spyOn(gitModule, "checkpoint").mockResolvedValue(null);
  try {
    await expect(revert(call, w.id, "README.md")).rejects.toThrow("could not save a checkpoint first");
  } finally {
    cp.mockRestore();
  }
  expect(readFileSync(join(w.dir, "README.md"), "utf8")).toBe("changed again\n");
}, 30_000);

test("script.run waits for a revert under way, and a revert waits for a script start; then sees it running", async () => {
  const { src } = await withOrigin();
  await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  await call("settings.setLocal", {
    project: p.id,
    patch: { scripts: { run: { writer: { command: "printf newer > README.md; sleep 5" } } } },
  });
  writeFileSync(join(w.dir, "README.md"), "changed\n");
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const real = gitModule.checkpoint;
  const cp = spyOn(gitModule, "checkpoint").mockImplementation(
    async (...a) => (a[1].startsWith("revert-") && (entered.resolve(), await gate.promise), real(...a)),
  );
  try {
    const reverting = revert(call, w.id, "README.md");
    await entered.promise;
    const run = call("script.run", { workspace: w.id, name: "writer" });
    await Bun.sleep(300);
    expect(readFileSync(join(w.dir, "README.md"), "utf8")).toBe("changed\n"); // not started meanwhile
    gate.resolve();
    await reverting;
    expect((await run).running).toBe(true);
    await until(() => readFileSync(join(w.dir, "README.md"), "utf8") === "newer", 2000, "the script's write"); // after the revert, not undone by it
    await expect(revert(call, w.id, "README.md")).rejects.toThrow("workspace busy: 1 script(s) running");
  } finally {
    gate.resolve();
    cp.mockRestore();
    await call("script.stop", { workspace: w.id, name: "writer" });
  }
});

// git rm unlinks through a parent dir swapped for a symlink (git 2.56); revert goes through git restore, which won't.
for (const inBase of [false, true]) {
  test(`workspace.revert never writes or removes through a parent swapped for a link (path in the base: ${inBase})`, async () => {
    const src = await repo();
    if (inBase) {
      mkdirSync(join(src, "parent"));
      writeFileSync(join(src, "parent", "victim"), "base\n");
      await git(src, ["add", "."]);
      await git(src, [...ident, "commit", "-qm", "base"]);
    }
    const { call } = await hostd();
    const p = await call<Project>("project.add", { path: src });
    const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
    mkdirSync(join(w.dir, "parent"), { recursive: true });
    writeFileSync(join(w.dir, "parent", "victim"), "inside\n");
    await git(w.dir, ["add", "."]);
    await git(w.dir, [...ident, "commit", "-qm", "victim"]);
    const outside = await temp();
    writeFileSync(join(outside, "victim"), "outside\n");
    const real = gitModule.checkpoint;
    let swapped = false;
    const cp = spyOn(gitModule, "checkpoint").mockImplementation(async (...a) => {
      const r = await real(...a);
      swapped = true;
      renameSync(join(w.dir, "parent"), join(w.dir, "saved"));
      symlinkSync(outside, join(w.dir, "parent"));
      return r;
    });
    try {
      await revert(call, w.id, "parent/victim").catch(() => {});
    } finally {
      cp.mockRestore();
    }
    expect(swapped).toBe(true);
    expect(readFileSync(join(outside, "victim"), "utf8")).toBe("outside\n");
  });
}

test("workspace.revert: an ignored file in place of a base-tracked one is never overwritten; diff says which rows revert; a moved HEAD refuses", async () => {
  const { src } = await withOrigin();
  await fakeGh(PR_VIEWS);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree", pr: 7 });
  // Codex's case: tracked at the base, dropped from the index, ignored, private contents in its place.
  await git(w.dir, ["rm", "-q", "--cached", "README.md"]);
  const exclude = (await git(w.dir, ["rev-parse", "--git-path", "info/exclude"])).trim();
  mkdirSync(join(w.dir, exclude, ".."), { recursive: true });
  writeFileSync(join(w.dir, exclude), "README.md\n");
  writeFileSync(join(w.dir, "README.md"), "private\n");
  // A staged rename reverts as a pair; a plain mv (destination untracked) does not; a gitlink is a submodule.
  await git(w.dir, ["mv", "a.txt", "a2.txt"]);
  writeFileSync(join(w.dir, "u.txt"), "u\n");
  const d = await call<Result<"workspace.diff">>("workspace.diff", { id: w.id });
  expect(d.at).toEqual({
    base: (await git(w.dir, ["merge-base", "HEAD", "origin/feat-a"])).trim(),
    head: (await git(w.dir, ["rev-parse", "HEAD"])).trim(),
    branch: "feat-b",
  });
  expect(d.stat.map((x) => [x.path, x.from ?? null, x.revertable])).toEqual([
    ["README.md", null, false],
    ["a2.txt", "a.txt", true],
    ["b.txt", null, true],
    ["u.txt", null, false],
  ]);
  await expect(revert(call, w.id, "README.md")).rejects.toThrow("README.md is not tracked by git");
  expect(readFileSync(join(w.dir, "README.md"), "utf8")).toBe("private\n");
  expect(await revert(call, w.id, "a2.txt", undefined, "a.txt")).toEqual({});
  expect([existsSync(join(w.dir, "a2.txt")), readFileSync(join(w.dir, "a.txt"), "utf8")]).toEqual([false, "a.txt\n"]);
  renameSync(join(w.dir, "a.txt"), join(w.dir, "a3.txt")); // unstaged: a3.txt untracked, so the pair is not revertable
  expect(
    (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).stat.find((x) => x.path === "a3.txt"),
  ).toMatchObject({ from: "a.txt", revertable: false });
  renameSync(join(w.dir, "a3.txt"), join(w.dir, "a.txt"));
  await git(w.dir, [
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${(await git(w.dir, ["rev-parse", "HEAD"])).trim()},sub`,
  ]);
  await expect(revert(call, w.id, "sub")).rejects.toThrow(
    "submodules can't be reverted here; use git inside the submodule",
  );
  await git(w.dir, ["rm", "-q", "--cached", "sub"]);

  // The diff's at is the server's check: a commit since, or another base, and the list is out of date.
  const old = (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).at!;
  writeFileSync(join(w.dir, "c.txt"), "c\n");
  await git(w.dir, ["add", "c.txt"]);
  await git(w.dir, [...ident, "commit", "-qm", "c"]);
  await expect(call("workspace.revert", { id: w.id, path: "c.txt", at: old })).rejects.toThrow(
    "the changes list is out of date; refresh",
  );
  await expect(
    call("workspace.revert", {
      id: w.id,
      path: "c.txt",
      base: "main",
      at: { ...old, head: (await git(w.dir, ["rev-parse", "HEAD"])).trim() },
    }),
  ).rejects.toThrow("the changes list is out of date");
  await expect(call("workspace.revert", { id: w.id, path: "c.txt" })).rejects.toThrow(
    "at: the diff's own (workspace.diff) is needed",
  );
  expect(await revert(call, w.id, "c.txt")).toEqual({});
  expect(existsSync(join(w.dir, "c.txt"))).toBe(false);
}, 30_000);

// Fable's T7: restore would unlink a file sitting where a parent dir of the path goes; none is in the checkpoint.
test("workspace.revert: a file or link where a parent directory goes is refused, and kept", async () => {
  const src = await repo();
  mkdirSync(join(src, "parent"));
  writeFileSync(join(src, "parent", "victim"), "base\n");
  await git(src, ["add", "."]);
  await git(src, [...ident, "commit", "-qm", "base"]);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  writeFileSync(join(w.dir, "parent", "victim"), "changed\n");
  rmSync(join(w.dir, "parent"), { recursive: true });
  writeFileSync(join(w.dir, ".gitignore"), "parent\n");
  writeFileSync(join(w.dir, "parent"), "my ignored notes\n");
  await expect(revert(call, w.id, "parent/victim")).rejects.toThrow("parent is a file or link here; move it first");
  expect(readFileSync(join(w.dir, "parent"), "utf8")).toBe("my ignored notes\n");
  rmSync(join(w.dir, "parent"));
  symlinkSync(await temp(), join(w.dir, "parent"));
  await expect(revert(call, w.id, "parent/victim")).rejects.toThrow("parent is a file or link here; move it first");
});

// A rename goes back in one request, one checkpoint, one restore: an untracked file showing up at the old path
// since the diff refuses the whole pair, never half of it.
test("workspace.revert {from}: a rename pair goes back whole or not at all; neither a/b -> a nor a case-only rename does", async () => {
  const src = await repo();
  mkdirSync(join(src, "d"));
  writeFileSync(join(src, "d", "b"), "deep\n");
  writeFileSync(join(src, "Foo.txt"), "foo\n");
  await git(src, ["add", "."]);
  await git(src, [...ident, "commit", "-qm", "base"]);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  const cps = async () =>
    (await git(w.dir, ["for-each-ref", "--format=%(refname)", `refs/duckdock-checkpoints/revert-${w.id}-*`]))
      .trim()
      .split("\n")
      .filter(Boolean).length;
  await git(w.dir, ["mv", "README.md", "R.md"]);
  const at = (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).at!;
  writeFileSync(join(w.dir, "README.md"), "mine\n"); // untracked, after the diff
  await expect(call("workspace.revert", { id: w.id, path: "R.md", from: "README.md", at })).rejects.toThrow(
    "README.md is not tracked by git",
  );
  expect([
    readFileSync(join(w.dir, "R.md"), "utf8"),
    readFileSync(join(w.dir, "README.md"), "utf8"),
    await cps(),
  ]).toEqual(["hi\n", "mine\n", 0]);
  rmSync(join(w.dir, "README.md"));
  expect(await revert(call, w.id, "R.md", undefined, "README.md")).toEqual({});
  expect([existsSync(join(w.dir, "R.md")), readFileSync(join(w.dir, "README.md"), "utf8"), await cps()]).toEqual([
    false,
    "hi\n",
    1,
  ]);

  // d/b -> d: restore would bring back all of the base's directory d, not just d/b.
  await git(w.dir, ["mv", "d/b", "x"]);
  rmSync(join(w.dir, "d"), { recursive: true });
  await git(w.dir, ["mv", "x", "d"]);
  const caseless = existsSync(join(w.dir, "D"));
  await git(w.dir, ["mv", "Foo.txt", "foo.txt"]);
  const rows = (await call<Result<"workspace.diff">>("workspace.diff", { id: w.id })).stat.map((x) => [
    x.path,
    x.from ?? null,
    x.revertable,
  ]);
  // On a case-insensitive filesystem Foo.txt is foo.txt, which git doesn't track as Foo.txt (restore would delete it).
  expect(rows).toEqual([
    ["d", "d/b", false],
    ["foo.txt", "Foo.txt", !caseless],
  ]);
  await expect(revert(call, w.id, "d", undefined, "d/b")).rejects.toThrow("d is a directory at the base");
  if (caseless) {
    await expect(revert(call, w.id, "foo.txt", undefined, "Foo.txt")).rejects.toThrow("Foo.txt is not tracked by git");
    expect(readFileSync(join(w.dir, "foo.txt"), "utf8")).toBe("foo\n");
  }
}, 30_000);

// ls-tree recursing into p for p/f drops p's own tree entry unless -t.
test("workspace.diff: a file where the base has a directory is not revertable when a path under it is listed too", async () => {
  const src = await repo();
  mkdirSync(join(src, "p"));
  writeFileSync(join(src, "p", "f"), "one\ntwo\nthree\n");
  await git(src, ["add", "."]);
  await git(src, [...ident, "commit", "-qm", "base"]);
  const { call } = await hostd();
  const pr = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: pr.id, mode: "worktree" });
  await git(w.dir, ["rm", "-rq", "p"]);
  writeFileSync(join(w.dir, "p"), "something\nelse\nentirely\n");
  await git(w.dir, ["add", "p"]);
  const d = await call<Result<"workspace.diff">>("workspace.diff", { id: w.id });
  expect(d.stat.map((x) => [x.path, x.from ?? null, x.revertable])).toEqual([
    ["p", null, false],
    ["p/f", null, false],
  ]);
  await expect(revert(call, w.id, "p")).rejects.toThrow("p is a directory at the base");
});

// A restore failing midway (a required smudge filter erroring on the old path) once left both sides of a rename gone.
test("workspace.revert: a rename whose restore fails midway is put back as it was", async () => {
  const src = await repo();
  writeFileSync(join(src, "z-old"), "old\n");
  writeFileSync(join(src, ".gitattributes"), "z-old filter=bad\n");
  await git(src, ["add", "."]);
  await git(src, [...ident, "commit", "-qm", "base"]);
  const { call } = await hostd();
  const p = await call<Project>("project.add", { path: src });
  const w = await call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });
  await git(w.dir, ["mv", "z-old", "a-new"]);
  await git(w.dir, ["config", "filter.bad.smudge", "false"]);
  await git(w.dir, ["config", "filter.bad.required", "true"]);
  const e = await revert(call, w.id, "a-new", undefined, "z-old").catch((x: Error) => x);
  expect([
    existsSync(join(w.dir, "a-new")) && readFileSync(join(w.dir, "a-new"), "utf8"),
    existsSync(join(w.dir, "z-old")),
  ]).toEqual(["old\n", false]);
  expect((await git(w.dir, ["status", "--porcelain"])).trim()).toBe("R  z-old -> a-new");
  expect(String(e)).toContain("smudge filter bad failed; nothing reverted");
});
