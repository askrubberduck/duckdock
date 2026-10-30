import { afterAll, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrackers, writeTrackers } from "./client/prefs.ts";
import { originKey } from "./protocol.ts";
import { adfOf, adfToMd, createTickets, draftOf, keyOf, patchTrackers, runOp, slugOf, trackersView, type Trackers } from "./tickets.ts";

const dir = await mkdtemp(join(tmpdir(), "dd-tickets-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

const LIN = "lin_api_SECRETSECRET123";
const JT = "ATATT3xJIRASECRET456";
const cfg: Trackers = { linear: { apiKey: LIN }, jira: { site: "https://acme.atlassian.net", email: "me@acme.com", token: JT } };

// A fake fetch: answers by URL, records what was asked.
function fake(answer: (url: string, body: any) => unknown, status = 200) {
  const calls: { url: string; auth: string; body: any }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, auth: (init?.headers as Record<string, string>).Authorization!, body });
    const a = answer(url, body);
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a), { status });
  };
  return { f, calls };
}

const LIN_NODE = {
  identifier: "ENG-1", title: "Fix login", url: "https://linear.app/acme/issue/ENG-1", branchName: "me/eng-1-fix-login", priority: 2,
  updatedAt: "2026-10-02T00:00:00.000Z", state: { name: "In Progress", type: "started" }, assignee: { name: "Me" },
};
const JIRA_ISSUE = {
  key: "API-7", fields: { summary: "Paginate", updated: "2026-10-01T00:00:00.000+0000", status: { name: "To Do", statusCategory: { key: "new" } }, assignee: { displayName: "Me" } },
};

test("keyOf and slugOf", () => {
  expect(["eng-123-fix-login", "feature/ENG-42", "me/eng-1-x", "dd/a3f9", "main", null].map(keyOf)).toEqual(["ENG-123", "ENG-42", "ENG-1", undefined, undefined, undefined]);
  expect(slugOf({ key: "API-7", title: "Paginate the audit-log export: CSV & JSON!" })).toBe("api-7-paginate-the-audit-log-export-csv-json");
});

test("ADF to markdown", () => {
  const doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
    { type: "paragraph", content: [{ type: "text", text: "Ask " }, { type: "mention", attrs: { text: "@Dana" } }, { type: "text", text: " about " },
      { type: "text", text: "this", marks: [{ type: "link", attrs: { href: "https://x.io" } }] }, { type: "text", text: " and ", marks: [] }, { type: "text", text: "run", marks: [{ type: "code" }] }] },
    { type: "bulletList", content: [
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one", marks: [{ type: "strong" }] }] },
        { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "sub" }] }] }] }] },
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }] }] },
    { type: "codeBlock", attrs: { language: "sh" }, content: [{ type: "text", text: "bun test" }] },
    { type: "panel", content: [{ type: "paragraph", content: [{ type: "text", text: "note" }] }] },
  ] };
  expect(adfToMd(doc)).toBe("## Steps\n\nAsk @Dana about [this](https://x.io) and `run`\n\n- **one**\n  1. sub\n- two\n\n```sh\nbun test\n```\n\nnote");
  expect(adfToMd(null)).toBe("");
});

test("Linear: list normalized, filtered by the repo's team, cached 60 s; view with comments; the draft", async () => {
  const { f, calls } = fake((_, b) => (b.query.includes("assignedIssues") ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } }
    : { data: { issue: { ...LIN_NODE, description: "Body **md**", comments: { nodes: [{ body: "later", createdAt: "2026-10-03", user: { name: "B" } }, { body: "first", createdAt: "2026-10-01", user: { name: "A" } }] } } } }));
  const c: Trackers = { linear: cfg.linear, repos: { "github.com/acme/web": { tracker: "linear", team: "ENG" } } };
  const tk = createTickets(() => c, f);
  const r = await tk.list("git@github.com:acme/web.git");
  expect(r).toEqual({ tickets: [{ key: "ENG-1", title: "Fix login", url: LIN_NODE.url, tracker: "linear", state: "In Progress", category: "started", assignee: "Me", priority: 2, branch: "me/eng-1-fix-login", updatedAt: LIN_NODE.updatedAt }], fetchedAt: r.fetchedAt });
  expect(calls[0]!.auth).toBe(LIN); // a personal key goes bare
  expect(calls[0]!.body.variables.filter).toEqual({ state: { type: { nin: ["completed", "canceled"] } }, team: { key: { eq: "ENG" } } });
  await tk.list("https://github.com/acme/web");
  expect(calls.length).toBe(1); // same repo, cached
  expect((await tk.list("https://github.com/acme/web", "nothing")).tickets).toEqual([]);
  await tk.list("https://github.com/acme/web", "", true);
  expect(calls.length).toBe(2);
  const v = await tk.view("ENG-1");
  expect([v.body, v.comments.map((x) => x.author)]).toEqual(["Body **md**", ["A", "B"]]);
  expect(draftOf(v)).toBe(`ENG-1: Fix login\n\n${LIN_NODE.url}\n\nBody **md**\n\nComments:\n\nA (2026-10-01):\nfirst\n\nB (2026-10-03):\nlater`);
});

test("Jira: list by JQL, Basic auth, ADF view; both trackers merge by update time", async () => {
  const { f, calls } = fake((url, b) => b ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } }
    : url.includes("/search/jql") ? { issues: [JIRA_ISSUE] }
    : { ...JIRA_ISSUE, fields: { ...JIRA_ISSUE.fields, description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
      comment: { comments: [{ author: { displayName: "Dana" }, created: "2026-10-01T10:00:00.000+0000", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ok" }] }] } }] } } });
  const tk = createTickets(() => cfg, f);
  const r = await tk.list();
  expect(r.tickets.map((x) => [x.key, x.tracker, x.category])).toEqual([["ENG-1", "linear", "started"], ["API-7", "jira", "todo"]]);
  const j = calls.find((c) => c.url.includes("/search/jql"))!;
  expect(new URL(j.url).searchParams.get("jql")).toBe("assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC");
  expect(j.auth).toBe(`Basic ${btoa(`me@acme.com:${JT}`)}`);
  const v = await tk.view("API-7"); // listed by Jira: asked there only
  expect(calls.at(-1)!.url).toBe("https://acme.atlassian.net/rest/api/3/issue/API-7?fields=summary,status,assignee,updated,description,comment");
  expect([v.ticket.url, v.body, v.comments]).toEqual(["https://acme.atlassian.net/browse/API-7", "Hi", [{ author: "Dana", body: "ok", createdAt: "2026-10-01T10:00:00.000+0000" }]]);
});

test("errors never carry a token; none configured is unset", async () => {
  const echo = fake((url) => (url.includes("linear") ? { errors: [{ message: `bad key ${LIN}` }] } : new Error(`fetch failed: Basic ${btoa(`me@acme.com:${JT}`)} ${JT}`)), 401);
  const tk = createTickets(() => cfg, echo.f);
  const r = await tk.list();
  expect(r.tickets).toEqual([]);
  expect(r.error).toContain("linear: 401 bad key");
  expect(r.error).toContain("jira: fetch failed");
  for (const s of [LIN, JT, btoa(`me@acme.com:${JT}`)]) expect(r.error).not.toContain(s);
  await expect(tk.test("jira")).rejects.toThrow(/^jira: fetch failed: Basic \$\{secret:JIRA_BASIC\}/);
  expect(await createTickets(() => ({}), echo.f).list()).toMatchObject({ tickets: [], unset: true });
});

test("a repo mapped to a tracker not set up says so; a Jira project scopes the default JQL", async () => {
  const { f, calls } = fake(() => ({ issues: [] }));
  const r = await createTickets(() => ({ linear: cfg.linear, repos: { "github.com/acme/api": { tracker: "jira" } } }), f).list("git@github.com:acme/api.git");
  expect(r).toEqual({ tickets: [], error: "jira is mapped for this repo but not set up", fetchedAt: r.fetchedAt });
  expect(calls).toEqual([]);
  // saved as Settings saves it (the origin's key), listed by another form of the same origin
  const c = patchTrackers({ jira: cfg.jira }, { repos: { [originKey("git@github.com:Acme/API.git")!]: { tracker: "jira", project: "DD" } } });
  await createTickets(() => c, f).list("https://github.com/acme/api");
  expect(new URL(calls[0]!.url).searchParams.get("jql")).toBe('assignee = currentUser() AND statusCategory != Done AND project = "DD" ORDER BY updated DESC');
});

test("trackers.json repos: keys are used as is, so a repo whose origin is another's key stays its own", () => {
  const short = { tracker: "jira" as const, project: "SHORT" }, long = { tracker: "linear" as const, team: "LONG" };
  const keys = ["/srv/git/foo.git", "/srv/git/foo.git.git"].map((o) => originKey(o)!); // /srv/git/foo, /srv/git/foo.git
  let c = patchTrackers({}, { repos: { [keys[0]!]: short, [keys[1]!]: long } });
  expect(c.repos).toEqual({ "/srv/git/foo": short, "/srv/git/foo.git": long });
  c = patchTrackers(c, { repos: { [keys[0]!]: null } }); // Clear on the foo.git row
  expect(c.repos).toEqual({ "/srv/git/foo.git": long });
  expect(() => patchTrackers({}, { repos: { "": short } })).toThrow(/non-empty/);
});

test("trackers.json: patched, validated, shown without secrets, written 0600", () => {
  let c = patchTrackers({}, { linear: { apiKey: ` ${LIN} ` }, jira: { site: "acme.atlassian.net/", email: "me@acme.com", token: JT }, repos: { "github.com/acme/web": { tracker: "jira", project: "API" } } });
  expect(c.jira!.site).toBe("https://acme.atlassian.net");
  expect(Object.keys(c.repos!)).toEqual(["github.com/acme/web"]);
  c = patchTrackers(c, { jira: { email: "new@acme.com" } }); // the token stays
  expect(c.jira).toEqual({ site: "https://acme.atlassian.net", email: "new@acme.com", token: JT });
  expect(() => patchTrackers({}, { jira: { site: "https://x.atlassian.net", email: "a@b.c" } })).toThrow(/token/);
  expect(() => patchTrackers({}, { agents: "on" as never })).toThrow();
  const v = trackersView(c);
  expect(v).toEqual({ linear: { set: true }, jira: { site: "https://acme.atlassian.net", email: "new@acme.com", set: true }, repos: { "github.com/acme/web": { tracker: "jira", project: "API" } }, agents: "relay" });
  expect(JSON.stringify(v)).not.toContain(LIN);
  expect(trackersView(patchTrackers(c, { linear: null, agents: "relay" }))).toMatchObject({ agents: "relay" });
  const f = join(dir, "sub", "trackers.json");
  expect(readTrackers(f)).toEqual({});
  writeTrackers(c, f);
  expect(statSync(f).mode & 0o777).toBe(0o600);
  expect(readTrackers(f)).toEqual(c);
});

test("Linear comment and move: the issue's id, then commentCreate / issueUpdate to the team's first state of that type", async () => {
  const states = [
    { id: "s-review", name: "In Review", type: "started", position: 3 },
    { id: "s-prog", name: "In Progress", type: "started", position: 2 },
    { id: "s-done", name: "Done", type: "completed", position: 5 },
  ];
  const { f, calls } = fake((_u, b) =>
    b.query.includes("commentCreate") ? { data: { commentCreate: { success: true } } }
    : b.query.includes("issueUpdate") ? { data: { issueUpdate: { success: true } } }
    : { data: { issue: { id: "uuid-1", team: { states: { nodes: states } } } } });
  const t = createTickets(() => ({ linear: cfg.linear }), f);
  expect(await t.comment("ENG-1", "Done in #12")).toEqual({});
  expect(calls[1]!.body).toMatchObject({ variables: { input: { issueId: "uuid-1", body: "Done in #12" } } });
  expect(await t.move("ENG-1", "started")).toEqual({ state: "In Progress" });
  expect(calls[3]!.body).toMatchObject({ variables: { id: "uuid-1", input: { stateId: "s-prog" } } });
  expect(await t.move("ENG-1", "done")).toEqual({ state: "Done" });
  expect(calls.every((c) => c.auth === LIN && c.url === "https://api.linear.app/graphql")).toBe(true);
});

test("Jira comment (ADF body) and move (a transition into the status category); failures name no token", async () => {
  const { f, calls } = fake((u) =>
    u.endsWith("/transitions") ? { transitions: [{ id: "11", name: "Start", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } }, { id: "31", name: "Finish", to: { name: "Done", statusCategory: { key: "done" } } }] } : {});
  const t = createTickets(() => ({ jira: cfg.jira }), f);
  await t.comment("API-7", "line one\nline two\n\nnext");
  expect(calls[0]).toMatchObject({ url: "https://acme.atlassian.net/rest/api/3/issue/API-7/comment", body: { body: adfOf("line one\nline two\n\nnext") } });
  expect(adfToMd(adfOf("line one\nline two\n\nnext"))).toBe("line one\nline two\n\nnext");
  expect(await t.move("API-7", "done")).toEqual({ state: "Done" });
  expect(calls.at(-1)).toMatchObject({ url: "https://acme.atlassian.net/rest/api/3/issue/API-7/transitions", body: { transition: { id: "31" } } });
  const none = createTickets(() => ({ jira: cfg.jira }), fake(() => ({ transitions: [] })).f);
  await expect(none.move("API-7", "started")).rejects.toThrow("jira: API-7 has no transition to a started status");
  const leak = createTickets(() => ({ jira: cfg.jira }), fake(() => new Error(`refused ${JT}`)).f);
  const e = await leak.comment("API-7", "x").catch((x: Error) => x.message);
  expect(e).toContain("jira: refused");
  expect(e).not.toContain(JT);
});

test("runOp checks what an agent asked: key shape, text, state, op", async () => {
  const t = createTickets(() => ({}), fake(() => ({})).f);
  await expect(runOp(t, "get", { key: "../x" })).rejects.toThrow("key must be a ticket key");
  await expect(runOp(t, "comment", { key: "ENG-1", text: " " })).rejects.toThrow("text must be");
  await expect(runOp(t, "move", { key: "ENG-1", state: "canceled" as never })).rejects.toThrow("state must be started or done");
  await expect(runOp(t, "delete" as never, {})).rejects.toThrow("unknown tracker op delete");
  expect(await runOp(t, "search", {})).toMatchObject({ tickets: [], unset: true });
});

test("view: cached per tracker and origin; a key Linear has does not answer for a repo mapped to Jira", async () => {
  const { f, calls } = fake((url) => (url.includes("linear") ? { data: { issue: { ...LIN_NODE, identifier: "ENG-7", description: "", comments: { nodes: [] } } } } : { ...JIRA_ISSUE, key: "ENG-7" }));
  const tk = createTickets(() => ({ ...cfg, repos: { "github.com/acme/api": { tracker: "jira" } } }), f);
  expect((await tk.view("ENG-7")).ticket.tracker).toBe("linear");
  expect((await tk.view("ENG-7", "git@github.com:acme/api.git")).ticket.tracker).toBe("jira");
  expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["api.linear.app", "acme.atlassian.net"]);
});
