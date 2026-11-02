// The factory line moves its item's ticket (factory.ts ticket): started when its chat starts, done when its PR is
// merged, through the repo's mapped tracker. Synced trackers (hostd serves them itself) on recorded shapes, a fake gh.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { originKey, type Project } from "../protocol.ts";
import { cleanup, fakeGh, line, until, type Mode } from "./hostd-harness.ts";

afterEach(cleanup);
const { prIs } = fakeGh();

// The trackers' HTTP, as recorded: Linear's issue (its team's states) and issueUpdate; Jira's transitions.
type Call = { url: string; body?: any };
let calls: Call[] = [], fail: Response | null = null;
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
    calls.push({ url, body });
    if (fail) return fail.clone();
    const j = url.includes("linear.app")
      ? body.query.includes("issueUpdate") ? { data: { issueUpdate: { success: true } } } : { data: { issue: { id: "uuid-1", team: { states: { nodes: STATES } } } } }
      : init?.method === "POST" ? {} : { transitions: TRANSITIONS };
    return Response.json(j);
  }) as typeof fetch;
});
afterAll(() => void (globalThis.fetch = real));
afterEach(() => void ((calls = []), (fail = null)));
// Jira on a key it has no issue for.
const NO_ISSUE = () => Response.json({ errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} }, { status: 404 });

// What reached the trackers: Linear's new state, Jira's transition.
const moves = () => calls.flatMap((c) => (c.body?.variables?.input?.stateId ? [c.body.variables.input.stateId] : c.body?.transition ? [`jira:${c.body.transition.id}`] : []));

// trust: the project's trust mode; a move is a write, so a trusted project's only.
async function rig(map: object | null, factory: object = {}, mode: Mode = "commit", trust: "trusted" | "ask" | "unsafe" = "trusted") {
  const l = await line(mode, factory);
  const p = l.p as Project;
  if (trust !== "ask") await l.c.call("project.setTrust", { project: p.id, mode: trust });
  await l.c.call("secret.set", { name: "DUCKDOCK_LINEAR_KEY", value: "lin_api_x" });
  await l.c.call("secret.set", { name: "DUCKDOCK_JIRA_TOKEN", value: "jira_x" });
  await l.c.call("tracker.sync", { trackers: { linear: {}, jira: { site: "https://acme.atlassian.net", email: "e" }, ...(map && { repos: { [originKey(p.origin!)!]: map } }) } });
  return l;
}

test("Linear: the chat's start moves the ticket to started, the merged PR to done", async () => {
  const { c, p, reach } = await rig({ tracker: "linear", team: "eng" });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-1", prompt: "x" });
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
  await c.call("factory.enqueue", { project: p.id, key: "API-7", prompt: "x" });
  await reach("API-7", "pr");
  await until(() => moves().length > 0, 10_000, "the started move");
  expect(calls.at(-1)!.url).toBe("https://acme.atlassian.net/rest/api/3/issue/API-7/transitions");
  prIs({ state: "CLOSED", mergeCommit: null });
  await reach("API-7", "closed");
  await Bun.sleep(300);
  expect(moves()).toEqual(["jira:11"]);
}, 30_000);

test("a tracker failure is a log note on the Factory screen; the item goes on to its PR", async () => {
  const { c, p, reach, list } = await rig({ tracker: "linear" });
  fail = new Response("{}", { status: 503 });
  await c.call("factory.enqueue", { project: p.id, key: "ENG-2", prompt: "x" });
  await reach("ENG-2", "pr");
  const note = (await list()).log.find((l) => l.reason?.startsWith("tracker:"));
  expect(note).toMatchObject({ key: "ENG-2", from: "working", to: "working", reason: expect.stringContaining("tracker: linear: 503") });
  expect((await list()).log.map((l) => l.to)).toEqual(["queued", "working", "working", "claimed", "pr"]);
}, 30_000);

test("nothing is sent: no mapping, a key not of the mapped team (hand-made), the switch off, or a project not trusted", async () => {
  const linear = { tracker: "linear" };
  for (const [map, key, factory, trust] of [[null, "ENG-3", {}, "trusted"], [{ tracker: "linear", team: "ENG" }, "FIX-1", {}, "trusted"], [linear, "ENG-4", { tracker: false }, "trusted"], [linear, "ENG-5", {}, "ask"], [linear, "ENG-6", {}, "unsafe"]] as const) {
    const { c, p, reach, list } = await rig(map, factory, "commit", trust);
    await c.call("factory.enqueue", { project: p.id, key, prompt: "x" });
    await reach(key, "pr");
    await Bun.sleep(300);
    expect(calls).toEqual([]);
    expect((await list()).log.some((l) => l.reason?.startsWith("tracker:"))).toBe(false);
    await cleanup();
  }
}, 90_000);

test("a mapping without team or project: a key the tracker has no issue for is no error either", async () => {
  const { c, p, reach, list } = await rig({ tracker: "jira" });
  fail = NO_ISSUE();
  await c.call("factory.enqueue", { project: p.id, key: "HAND-1", prompt: "x" });
  await reach("HAND-1", "pr");
  await until(() => calls.length > 0, 10_000, "the transitions read");
  await Bun.sleep(300);
  expect((await list()).log.some((l) => l.reason?.startsWith("tracker:"))).toBe(false);
}, 30_000);

test("back from waiting-human, the run starts again but its ticket is not moved twice", async () => {
  const { c, p, reach, list } = await rig({ tracker: "jira", project: "API" }, { retries: 0 }, "noop");
  await c.call("factory.enqueue", { project: p.id, key: "API-8", prompt: "x" });
  await reach("API-8", "waiting-human");
  await c.call("factory.resolve", { project: p.id, key: "API-8", to: "queued" });
  await until(async () => (await list()).log.filter((l) => l.to === "waiting-human").length === 2, 10_000, "parked again");
  await Bun.sleep(300);
  expect(moves()).toEqual(["jira:11"]);
}, 30_000);
