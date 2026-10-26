import { afterAll, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrackers, writeTrackers } from "./client/prefs.ts";
import { adfToMd, createTickets, draftOf, keyOf, patchTrackers, slugOf, trackersView, type Trackers } from "./tickets.ts";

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

test("trackers.json: patched, validated, shown without secrets, written 0600", () => {
  let c = patchTrackers({}, { linear: { apiKey: ` ${LIN} ` }, jira: { site: "acme.atlassian.net/", email: "me@acme.com", token: JT }, repos: { "git@github.com:Acme/Web.git": { tracker: "jira", project: "API" } } });
  expect(c.jira!.site).toBe("https://acme.atlassian.net");
  expect(Object.keys(c.repos!)).toEqual(["github.com/acme/web"]);
  c = patchTrackers(c, { jira: { email: "new@acme.com" } }); // the token stays
  expect(c.jira).toEqual({ site: "https://acme.atlassian.net", email: "new@acme.com", token: JT });
  expect(() => patchTrackers({}, { jira: { site: "https://x.atlassian.net", email: "a@b.c" } })).toThrow(/token/);
  expect(() => patchTrackers({}, { agents: "on" as never })).toThrow();
  const v = trackersView(c);
  expect(v).toEqual({ linear: { set: true }, jira: { site: "https://acme.atlassian.net", email: "new@acme.com", set: true }, repos: { "github.com/acme/web": { tracker: "jira", project: "API" } }, agents: "off" });
  expect(JSON.stringify(v)).not.toContain(LIN);
  expect(trackersView(patchTrackers(c, { linear: null, agents: "relay" }))).toMatchObject({ agents: "relay" });
  const f = join(dir, "sub", "trackers.json");
  expect(readTrackers(f)).toEqual({});
  writeTrackers(c, f);
  expect(statSync(f).mode & 0o777).toBe(0o600);
  expect(readTrackers(f)).toEqual(c);
});
