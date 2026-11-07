// The factory line moves its item's ticket (factory.ts ticket): started when its chat starts, done when its PR is
// merged, through the repo's mapped tracker; its status is one comment edited in place (factory.ts status), its release
// the ticket's fixVersion or label. Synced trackers (hostd serves them itself) on recorded shapes, a fake gh.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { originKey, type Project } from "../protocol.ts";
import { git } from "./git.ts";
import { cleanup, fakeGh, line, until, type Mode } from "./hostd-harness.ts";

afterEach(cleanup);
const { prIs, apiIs } = fakeGh();

// The trackers' HTTP, as recorded: Linear's issue (its view, its team's states), issueUpdate, comments and labels; Jira's
// issue and its children (the view), transitions, comments, the issue's project and fixVersions, the project's versions.
// fail: every call's answer but a view's (the line reads its ticket at enqueue and start).
type Call = { url: string; method: string; body?: any };
let calls: Call[] = [],
  fail: Response | null = null;
const STATES = [
  { id: "st-todo", name: "Todo", type: "unstarted", position: 0 },
  { id: "st-review", name: "In Review", type: "started", position: 2 },
  { id: "st-progress", name: "In Progress", type: "started", position: 1 },
  { id: "st-done", name: "Done", type: "completed", position: 3 },
];
const TRANSITIONS = [
  { id: "11", name: "Start", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } },
  { id: "31", name: "Finish", to: { name: "Done", statusCategory: { key: "done" } } },
];
const real = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (!/linear\.app|atlassian\.net/.test(url)) return real(url, init);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body });
    if (fail && !isView({ url, method, body })) return fail.clone();
    const q: string = body?.query ?? "";
    const id = body?.variables?.id,
      key = /\/issue\/([A-Z]+-\d+)\?fields=summary/.exec(url)?.[1];
    const j = url.includes("linear.app")
      ? {
          data: q.includes("description")
            ? {
                issue: {
                  identifier: id,
                  title: "t",
                  url: `https://linear.app/x/${id}`,
                  description: "Kind: code\n\nx\n\n## Acceptance criteria\n- it is done",
                  updatedAt: "2026-01-01T00:00:00Z",
                  state: { name: "Todo", type: "unstarted" },
                  comments: { nodes: [] },
                },
              }
            : q.includes("issueUpdate")
              ? { issueUpdate: { success: true } }
              : q.includes("commentCreate")
                ? { commentCreate: { success: true, comment: { id: "lc1" } } }
                : q.includes("commentUpdate")
                  ? { commentUpdate: { success: true } }
                  : q.includes("issueLabelCreate")
                    ? { issueLabelCreate: { success: true, issueLabel: { id: "lb1" } } }
                    : q.includes("issueAddLabel")
                      ? { issueAddLabel: { success: true } }
                      : q.includes("issueLabels")
                        ? {
                            issue: { id: "uuid-1", team: { id: "t1" }, labels: { nodes: [] } },
                            issueLabels: { nodes: [] },
                          }
                        : { issue: { id: "uuid-1", team: { states: { nodes: STATES } } } },
        }
      : key
        ? {
            key,
            fields: {
              summary: "t",
              status: { name: "To Do", statusCategory: { key: "new" } },
              updated: "2026-01-01T00:00:00Z",
              description: {
                type: "doc",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: "Kind: code" }] },
                  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Acceptance criteria" }] },
                  {
                    type: "bulletList",
                    content: [
                      {
                        type: "listItem",
                        content: [{ type: "paragraph", content: [{ type: "text", text: "it is done" }] }],
                      },
                    ],
                  },
                ],
              },
            },
          }
        : url.includes("/search/jql")
          ? { issues: [] }
          : url.endsWith("/comment")
            ? { id: "100" }
            : url.endsWith("/comment/100")
              ? { id: "100" }
              : url.endsWith("/transitions")
                ? method === "POST"
                  ? {}
                  : { transitions: TRANSITIONS }
                : url.includes("fields=project,fixVersions")
                  ? { fields: { project: { id: "10000" }, fixVersions: [] } }
                  : url.endsWith("/project/10000/versions")
                    ? []
                    : {};
    return Response.json(j);
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));
afterEach(() => void ((calls = []), (fail = null)));
// Jira on a key it has no issue for.
const NO_ISSUE = () =>
  Response.json(
    { errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} },
    { status: 404 },
  );

// A read of a ticket's view: Linear's issue with its description, Jira's issue with its fields and its children.
function isView(c: Call) {
  return !!c.body?.query?.includes("description") || /fields=summary|\/search\/jql/.test(c.url);
}
// What reached the trackers: Linear's new state, Jira's transition.
const moves = () =>
  calls.flatMap((c) =>
    c.body?.variables?.input?.stateId
      ? [c.body.variables.input.stateId]
      : c.body?.transition
        ? [`jira:${c.body.transition.id}`]
        : [],
  );

// trust: the project's trust mode; a move is a write, so a trusted project's only.
async function rig(
  map: object | null,
  factory: object = {},
  mode: Mode = "commit",
  trust: "trusted" | "ask" | "unsafe" = "trusted",
) {
  const l = await line(mode, factory);
  const p = l.p as Project;
  if (trust !== "ask") await l.c.call("project.setTrust", { project: p.id, mode: trust });
  await l.c.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
  await l.c.call("secret.set", { name: "DUCKDOCK_JIRA_TOKEN", value: "jira_x" });
  await l.c.call("tracker.sync", {
    trackers: {
      linear: {},
      jira: { site: "https://acme.atlassian.net", email: "e" },
      ...(map && { repos: { [originKey(p.origin!)!]: map } }),
    },
  });
  return l;
}

test("Linear: the chat's start moves the ticket to started, the merged PR to done", async () => {
  const { c, p, reach } = await rig({ tracker: "linear", team: "eng" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1" });
  await reach("ENG-1", "pr");
  await until(() => moves().length > 0, 10_000, "the started move");
  expect(moves()).toEqual(["st-progress"]); // the team's first started state
  expect(calls[0]!.body.variables).toEqual({ id: "ENG-1" });
  prIs({ state: "MERGED", mergeCommit: { oid: "a".repeat(40) } });
  await reach("ENG-1", "merged");
  await until(() => moves().length > 1, 10_000, "the done move");
  expect(moves()).toEqual(["st-progress", "st-done"]);
}, 30_000);

test("Jira: started on start; a PR closed unmerged leaves the ticket as it is", async () => {
  const { c, p, reach } = await rig({ tracker: "jira", project: "API" });
  await c.call("factory.enqueue", { project: p.id, key: "API-7" });
  await reach("API-7", "pr");
  await until(() => moves().length > 0, 10_000, "the started move");
  expect(
    calls.some((x) => x.method === "POST" && x.url === "https://acme.atlassian.net/rest/api/3/issue/API-7/transitions"),
  ).toBe(true);
  prIs({ state: "CLOSED", mergeCommit: null });
  await reach("API-7", "closed");
  await Bun.sleep(300);
  expect(moves()).toEqual(["jira:11"]);
}, 30_000);

test("a tracker failure is a log note on the Factory screen; the item goes on to its PR", async () => {
  const { c, p, reach, list } = await rig({ tracker: "linear" });
  fail = new Response("{}", { status: 503 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2" });
  await reach("ENG-2", "pr");
  await until(
    async () => (await list()).log.some((l) => l.from === "working" && l.reason?.startsWith("tracker:")),
    10_000,
    "the move's note",
  );
  const notes = (await list()).log.filter((l) => l.reason?.startsWith("tracker:"));
  expect(notes.every((l) => l.key === "ENG-2" && l.from === l.to && l.reason!.includes("tracker: linear: 503"))).toBe(
    true,
  );
  expect((await list()).log.filter((l) => l.from !== l.to).map((l) => l.to)).toEqual([
    "proposed",
    "queued",
    "working",
    "claimed",
    "pr",
  ]);
}, 30_000);

test("nothing is written with the switch off or a project not trusted: the ticket is only read; no mapping or a hand-made key: nothing to enqueue", async () => {
  const linear = { tracker: "linear" };
  for (const [factory, key, trust] of [
    [{ tracker: false }, "ENG-4", "trusted"],
    [{}, "ENG-5", "ask"],
    [{}, "ENG-6", "unsafe"],
  ] as const) {
    calls = [];
    const { c, p, reach, list } = await rig(linear, factory, "commit", trust);
    await c.call("factory.enqueue", { project: p.id, key });
    await reach(key, "pr");
    await Bun.sleep(300);
    expect([calls.some(isView), calls.filter((x) => !isView(x))]).toEqual([true, []]);
    expect((await list()).log.some((l) => l.reason?.startsWith("tracker:"))).toBe(false);
    await cleanup();
  }
  for (const [map, key] of [
    [null, "ENG-3"],
    [{ tracker: "linear", team: "ENG" }, "FIX-1"],
  ] as const) {
    calls = [];
    const { c, p } = await rig(map);
    await expect(c.call("factory.enqueue", { project: p.id, key })).rejects.toThrow(
      `${key} is no ticket of this repo's mapped tracker`,
    );
    expect(calls).toEqual([]);
    await cleanup();
  }
}, 90_000);

test("a mapping without team or project: a key the tracker has no issue for is no error either", async () => {
  const { c, p, reach, list } = await rig({ tracker: "jira" });
  fail = NO_ISSUE();
  await c.call("factory.enqueue", { project: p.id, key: "HAND-1" });
  await reach("HAND-1", "pr");
  await until(() => calls.length > 0, 10_000, "the transitions read");
  await Bun.sleep(300);
  expect((await list()).log.some((l) => l.reason?.startsWith("tracker:"))).toBe(false);
}, 30_000);

test("back from waiting-human, the run starts again but its ticket is not moved twice", async () => {
  const { c, p, reach, list } = await rig({ tracker: "jira", project: "API" }, { retries: 0 }, "noop");
  await c.call("factory.enqueue", { project: p.id, key: "API-8" });
  await reach("API-8", "waiting-human");
  await c.call("factory.resolve", { project: p.id, key: "API-8", to: "queued" });
  await until(
    async () => (await list()).log.filter((l) => l.to === "waiting-human").length === 2,
    10_000,
    "parked again",
  );
  await Bun.sleep(300);
  expect(moves()).toEqual(["jira:11"]);
}, 30_000);

// Jira's comment writes: made (POST .../comment), edited (PUT .../comment/100); the last text sent.
const made = () => calls.filter((x) => x.method === "POST" && x.url.endsWith("/comment"));
const edits = () => calls.filter((x) => x.method === "PUT" && x.url.endsWith("/comment/100"));
const textOf = (c: Call) =>
  (c.body.body.content as any[]).map((p) => (p.content as any[]).map((n) => n.text ?? "\n").join("")).join("\n\n");

test("Jira: one status comment, made once then edited, through review rounds, merge, held window and release (fixVersion set)", async () => {
  const { c, p, reach, src, list } = await rig({ tracker: "jira", project: "API" });
  // GitHub's review of the PR: a round asking changes, one thread open, one resolved as it stands
  const thread = (n: number, resolved: boolean) => ({
    isResolved: resolved,
    isOutdated: false,
    path: "src/a.ts",
    line: n,
    comments: {
      nodes: [{ body: "why?", url: `https://github.com/o/r/pull/7#discussion_r${n}`, pullRequestReview: { id: "R1" } }],
    },
  });
  apiIs({
    data: {
      repository: {
        pullRequest: {
          reviews: {
            nodes: [
              {
                id: "R1",
                url: "https://github.com/o/r/pull/7#pullrequestreview-1",
                state: "CHANGES_REQUESTED",
                submittedAt: "2026-01-02T00:00:00Z",
                author: { login: "bob" },
                commit: { oid: "a".repeat(40) },
              },
            ],
          },
          reviewThreads: { nodes: [thread(3, false), thread(9, true)] },
        },
      },
    },
  });
  await c.call("factory.enqueue", { project: p.id, key: "API-9" });
  await reach("API-9", "pr");
  await until(() => edits().some((x) => textOf(x).includes("State: pr")), 10_000, "the status at pr");
  await until(
    () =>
      edits().some((x) =>
        textOf(x).includes(`Review rounds: 1\n- round 1 by bob at ${"a".repeat(12)}: changes, 1 open, 1 declined`),
      ),
    10_000,
    "the review rounds",
  );
  expect(made().length).toBe(1);
  expect(made()[0]!.url).toBe("https://acme.atlassian.net/rest/api/3/issue/API-9/comment");
  expect(textOf(edits().at(-1)!)).toContain("PR: https://github.com/o/r/pull/7");
  const sha = (await git(src, ["rev-parse", "HEAD"])).trim(); // on origin's main: what the held poll reads
  await git(src, ["tag", "v1.2.3", sha]);
  prIs({ state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main" });
  await reach("API-9", "merged");
  await until(() => calls.some((x) => x.method === "PUT" && x.url.endsWith("/issue/API-9")), 10_000, "the fixVersion");
  await until(() => edits().some((x) => textOf(x).includes("Release: v1.2.3")), 10_000, "the status with its release");
  const last = textOf(edits().at(-1)!);
  expect(last).toContain("State: merged");
  expect(last).toContain(`Merged: ${sha}`);
  expect(last).toContain("Held till ");
  expect(last).toMatch(/Run 1: \d+ turns, \$\d+\.\d\d, 0 inspection rounds/);
  expect(made().length).toBe(1); // still the one comment
  expect(calls.find((x) => x.method === "POST" && x.url.endsWith("/rest/api/3/version"))!.body).toEqual({
    name: "v1.2.3",
    projectId: 10000,
  });
  expect(calls.find((x) => x.method === "PUT" && x.url.endsWith("/issue/API-9"))!.body).toEqual({
    update: { fixVersions: [{ add: { name: "v1.2.3" } }] },
  });
  expect((await list()).log.some((l) => l.reason === "released in v1.2.3")).toBe(true);
  await Bun.sleep(600); // more polls: the release is set once
  expect(calls.filter((x) => x.method === "PUT" && x.url.endsWith("/issue/API-9")).length).toBe(1);
}, 30_000);

test("Linear: the status comment is edited in place; the release is a label", async () => {
  const { c, p, reach, src } = await rig({ tracker: "linear", team: "ENG" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-9" });
  await reach("ENG-9", "pr");
  const sha = (await git(src, ["rev-parse", "HEAD"])).trim();
  await git(src, ["tag", "v2.0.0", sha]);
  prIs({ state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main" });
  await reach("ENG-9", "merged");
  await until(() => calls.some((x) => x.body?.query?.includes("issueAddLabel")), 10_000, "the label");
  const q = (s: string) => calls.filter((x) => x.body?.query?.includes(s));
  expect(q("commentCreate").length).toBe(1);
  expect(q("commentUpdate").length).toBeGreaterThan(0);
  expect(q("commentUpdate").every((x) => x.body.variables.id === "lc1")).toBe(true);
  expect(q("issueLabelCreate")[0]!.body.variables.input).toEqual({ name: "v2.0.0", teamId: "t1" });
  expect(q("issueAddLabel")[0]!.body.variables).toEqual({ id: "uuid-1", label: "lb1" });
}, 30_000);

test("a failed status write is one log note; the next move writes the whole status again", async () => {
  const { c, p, reach, list } = await rig({ tracker: "jira", project: "API" });
  fail = new Response("{}", { status: 503 });
  await c.call("factory.enqueue", { project: p.id, key: "API-10" });
  await reach("API-10", "pr");
  await until(async () => (await list()).log.some((l) => l.reason?.startsWith("tracker:")), 10_000, "the note");
  await Bun.sleep(300);
  expect((await list()).log.filter((l) => l.reason?.startsWith("tracker:")).length).toBe(2); // the start's move, and the status's once (queued, working, pr)
  calls = [];
  fail = null;
  prIs({ state: "CLOSED", mergeCommit: null });
  await reach("API-10", "closed");
  await until(() => made().length > 0, 10_000, "the status after the outage");
  await Bun.sleep(300);
  expect(made().length).toBe(1);
  expect(textOf(made()[0]!)).toContain("State: closed");
}, 30_000);
