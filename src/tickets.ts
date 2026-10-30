// Linear and Jira Cloud tickets for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts). No UI imports: hostd uses it too.
import { redact } from "./hostd/redact.ts";
import { originKey, type TrackerArgs, type TrackerOp } from "./protocol.ts";

export type Tracker = "linear" | "jira";
export type Category = "todo" | "started" | "done" | "canceled";
export interface Ticket {
  key: string; // ENG-123
  title: string;
  url: string;
  tracker: Tracker;
  state: string; // the tracker's own status name
  category: Category; // Linear state.type, Jira statusCategory
  assignee?: string;
  priority?: number; // Linear: 0 none, 1 urgent … 4 low
  branch?: string; // Linear branchName
  updatedAt: string; // ISO 8601
}
export interface TicketComment { author: string; body: string; createdAt: string }
export interface TicketView { ticket: Ticket; body: string /* markdown */; comments: TicketComment[]; fetchedAt: number }
// unset: no tracker configured.
export interface TicketList { tickets: Ticket[]; error?: string; unset?: true; fetchedAt: number }

// repos: optional filters keyed by originKey(Project.origin). agents: how the hosts' agents reach the
// trackers (conn.ts): not at all, relayed through this client, or with the tokens synced to each host.
export type RepoMap = { tracker: Tracker; team?: string; project?: string; jql?: string };
export type AgentsMode = "off" | "relay" | "sync";
export const AGENTS_MODES: AgentsMode[] = ["off", "relay", "sync"];
export interface Trackers {
  linear?: { apiKey: string };
  jira?: { site: string; email: string; token: string };
  repos?: Record<string, RepoMap>;
  agents?: AgentsMode;
}
// What leaves serve: no secret value, only whether it is set.
export type TrackersView = { linear?: { set: true }; jira?: { site: string; email: string; set: true }; repos: Record<string, RepoMap>; agents: AgentsMode };
// null clears an entry; a jira patch merges into the saved one (a new email keeps the token).
export type TrackersPatch = {
  linear?: { apiKey: string } | null;
  jira?: Partial<Trackers["jira"] & {}> | null;
  repos?: Record<string, RepoMap | null>;
  agents?: AgentsMode;
};

export const trackersView = (c: Trackers): TrackersView => ({
  ...(c.linear && { linear: { set: true } }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email, set: true } }),
  repos: c.repos ?? {},
  agents: c.agents ?? "relay",
});

const str = (v: unknown, what: string) => {
  if (typeof v !== "string" || !v.trim() || v.length > 2000) throw new Error(`${what} must be a non-empty string`);
  return v.trim();
};
// Validated at serve's door: whatever the UI sends.
export function patchTrackers(c: Trackers, p: TrackersPatch): Trackers {
  const out: Trackers = { ...c };
  if (p.linear === null) delete out.linear;
  else if (p.linear) out.linear = { apiKey: str(p.linear.apiKey, "Linear API key") };
  if (p.jira === null) delete out.jira;
  else if (p.jira) {
    const j = { ...c.jira, ...Object.fromEntries(Object.entries(p.jira).filter(([, v]) => v !== undefined)) };
    const site = new URL(str(j.site, "Jira site").replace(/^(?!https?:\/\/)/, "https://"));
    if (site.protocol !== "https:") throw new Error("Jira site must be https");
    out.jira = { site: site.origin, email: str(j.email, "Jira email"), token: str(j.token, "Jira API token") };
  }
  if (p.repos) {
    const repos = { ...c.repos };
    // Keys are originKeys as the caller computed them, used as is: originKey is not idempotent (foo.git.git keys to
    // foo.git, whose own key is foo), so keying a key again can name another repository.
    for (const [k, v] of Object.entries(p.repos)) {
      if (!k) throw new Error("repo key must be non-empty");
      if (v === null) delete repos[k];
      else if (v.tracker !== "linear" && v.tracker !== "jira") throw new Error(`repo ${k}: tracker must be linear or jira`);
      else repos[k] = { tracker: v.tracker, ...Object.fromEntries((["team", "project", "jql"] as const).filter((x) => v[x]).map((x) => [x, str(v[x], x)])) };
    }
    out.repos = repos;
  }
  if (p.agents !== undefined) {
    if (!AGENTS_MODES.includes(p.agents)) throw new Error("agents must be off, relay or sync");
    out.agents = p.agents;
  }
  return out;
}

// The ticket key in a branch name: eng-123-fix-login, feature/ENG-123 → ENG-123.
export function keyOf(branch: string | null | undefined): string | undefined {
  const m = branch && /([A-Za-z][A-Za-z0-9]+)-(\d+)/.exec(branch);
  return m ? `${m[1]!.toUpperCase()}-${m[2]}` : undefined;
}

// A workspace name (hostd prefixes branchPrefix) for a ticket without its own branch: eng-123-fix-the-login.
export const slugOf = (t: Pick<Ticket, "key" | "title">) =>
  `${t.key}-${t.title}`.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "");

// The new chat's draft: never sent by itself (ticket text is untrusted: the user reads it first).
export function draftOf(v: Pick<TicketView, "ticket" | "body" | "comments">): string {
  const cs = v.comments.slice(-5).map((c) => `${c.author} (${c.createdAt.slice(0, 10)}):\n${c.body.trim()}`);
  return [`${v.ticket.key}: ${v.ticket.title}`, v.ticket.url, v.body.trim(), ...(cs.length ? ["Comments:", ...cs] : [])].filter(Boolean).join("\n\n");
}

// Atlassian Document Format → markdown: paragraphs, headings, lists, code, quotes, links, mentions; any other node
// becomes its text.
type Adf = { type?: string; text?: string; attrs?: Record<string, any>; marks?: { type: string; attrs?: Record<string, any> }[]; content?: Adf[] };
export function adfToMd(n: Adf | null | undefined): string {
  if (!n || typeof n !== "object") return "";
  const kids = (sep = "") => (n.content ?? []).map(adfToMd).join(sep);
  const blocks = () => (n.content ?? []).map(adfToMd).filter(Boolean).join("\n\n");
  switch (n.type) {
    case "text": {
      let s = n.text ?? "";
      for (const m of n.marks ?? []) {
        if (m.type === "code") s = `\`${s}\``;
        else if (m.type === "strong") s = `**${s}**`;
        else if (m.type === "em") s = `_${s}_`;
        else if (m.type === "strike") s = `~~${s}~~`;
        else if (m.type === "link" && m.attrs?.href) s = `[${s}](${m.attrs.href})`;
      }
      return s;
    }
    case "paragraph": return kids();
    case "heading": return `${"#".repeat(Math.min(6, Math.max(1, n.attrs?.level ?? 1)))} ${kids()}`;
    case "hardBreak": return "\n";
    case "mention": return n.attrs?.text ?? "";
    case "emoji": return n.attrs?.text ?? n.attrs?.shortName ?? "";
    case "inlineCard": case "blockCard": return n.attrs?.url ?? "";
    case "rule": return "---";
    case "codeBlock": return `\`\`\`${n.attrs?.language ?? ""}\n${kids()}\n\`\`\``;
    case "blockquote": return blocks().replace(/^/gm, "> ");
    case "bulletList": case "orderedList":
      return (n.content ?? []).map((li, i) => {
        const mark = n.type === "bulletList" ? "- " : `${(n.attrs?.order ?? 1) + i}. `;
        return mark + (li.content ?? []).map(adfToMd).filter(Boolean).join("\n").replace(/\n/g, `\n${" ".repeat(mark.length)}`);
      }).join("\n");
    default: return n.content ? blocks() : n.text ?? "";
  }
}

const LINEAR = "https://api.linear.app/graphql";
const linearCat = (type?: string): Category => (type === "completed" ? "done" : type === "canceled" ? "canceled" : type === "started" ? "started" : "todo");
const JIRA_CAT: Record<string, Category> = { new: "todo", indeterminate: "started", done: "done" };
const ISSUE = "identifier title url branchName priority updatedAt state { name type } assignee { name }";

export function linearTicket(n: any): Ticket {
  return {
    key: n.identifier, title: n.title, url: n.url, tracker: "linear", state: n.state?.name ?? "", category: linearCat(n.state?.type),
    ...(n.assignee?.name && { assignee: n.assignee.name }), ...(typeof n.priority === "number" && { priority: n.priority }),
    ...(n.branchName && { branch: n.branchName }), updatedAt: n.updatedAt,
  };
}
export function jiraTicket(i: any, site: string): Ticket {
  const f = i.fields ?? {};
  return {
    key: i.key, title: f.summary ?? "", url: `${site}/browse/${i.key}`, tracker: "jira", state: f.status?.name ?? "",
    category: JIRA_CAT[f.status?.statusCategory?.key] ?? "todo", ...(f.assignee?.displayName && { assignee: f.assignee.displayName }), updatedAt: f.updated ?? "",
  };
}

const TTL = 60_000;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// read: the saved config, read on every call (Settings edits it). Listings and views are cached 60 s (refresh skips
// that), one request per key at a time.
export function createTickets(read: () => Trackers, f: Fetch = fetch) {
  const cache = new Map<string, { at: number; p: Promise<any> }>();
  const once = <T,>(k: string, refresh: boolean | undefined, run: () => Promise<T>): Promise<T> => {
    const hit = cache.get(k);
    if (hit && !refresh && Date.now() - hit.at < TTL) return hit.p;
    const p = run();
    cache.set(k, { at: Date.now(), p });
    p.catch(() => cache.get(k)?.p === p && cache.delete(k));
    return p;
  };

  // Every failure goes through here: the token never reaches a message.
  async function req(c: Trackers, tracker: Tracker, url: string, init: RequestInit = {}): Promise<any> {
    const secrets = { LINEAR: c.linear?.apiKey ?? "", JIRA: c.jira?.token ?? "", JIRA_BASIC: c.jira ? btoa(`${c.jira.email}:${c.jira.token}`) : "" };
    try {
      const auth = tracker === "linear" ? c.linear!.apiKey : `Basic ${secrets.JIRA_BASIC}`;
      const r = await f(url, { ...init, headers: { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000) });
      const j: any = await r.json().catch(() => ({}));
      const why = j.errors?.[0]?.message ?? j.errorMessages?.[0] ?? Object.values(j.errors ?? {})[0];
      if (!r.ok || why) throw new Error(`${r.status}${why ? ` ${why}` : ` ${r.statusText}`}`);
      return j;
    } catch (e) {
      throw new Error(redact(`${tracker}: ${(e as Error)?.message ?? e}`, secrets));
    }
  }
  const gql = (c: Trackers, query: string, variables: object) =>
    req(c, "linear", LINEAR, { method: "POST", body: JSON.stringify({ query, variables }) }).then((j) => j.data);
  const jira = (c: Trackers, path: string, init?: RequestInit) => req(c, "jira", `${c.jira!.site}${path}`, init);

  async function linearList(c: Trackers, m?: RepoMap) {
    const filter = { state: { type: { nin: ["completed", "canceled"] } }, ...(m?.team && { team: { key: { eq: m.team } } }) };
    const d = await gql(c, `query($filter: IssueFilter) { viewer { assignedIssues(first: 100, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE} } } } }`, { filter });
    return (d.viewer.assignedIssues.nodes as any[]).map(linearTicket);
  }
  async function jiraList(c: Trackers, m?: RepoMap) {
    const jql = m?.jql ?? `assignee = currentUser() AND statusCategory != Done${m?.project ? ` AND project = "${m.project.replace(/"/g, "")}"` : ""} ORDER BY updated DESC`;
    const j = await jira(c, `/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: "summary,status,assignee,updated", maxResults: "100" })}`);
    return (j.issues as any[]).map((i) => jiraTicket(i, c.jira!.site));
  }

  // Writes. Linear: the issue's own id and its team's states first; move picks the team's first state of that type.
  // Jira: comment bodies are ADF (a paragraph per blank-line block); move takes a transition whose target status is
  // in that category.
  async function comment(c: Trackers, tracker: Tracker, key: string, text: string) {
    if (tracker === "linear") {
      const d = await gql(c, `query($id: String!) { issue(id: $id) { id } }`, { id: key });
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const r = await gql(c, `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, { input: { issueId: d.issue.id, body: text } });
      if (!r.commentCreate?.success) throw new Error(`linear: comment on ${key} failed`);
      return;
    }
    await jira(c, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { method: "POST", body: JSON.stringify({ body: adfOf(text) }) });
  }
  async function move(c: Trackers, tracker: Tracker, key: string, to: "started" | "done"): Promise<{ state: string }> {
    if (tracker === "linear") {
      const d = await gql(c, `query($id: String!) { issue(id: $id) { id team { states { nodes { id name type position } } } } }`, { id: key });
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const type = to === "done" ? "completed" : "started";
      const st = (d.issue.team.states.nodes as any[]).filter((x) => x.type === type).sort((a, b) => a.position - b.position)[0];
      if (!st) throw new Error(`linear: ${key}'s team has no ${type} state`);
      const r = await gql(c, `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: d.issue.id, input: { stateId: st.id } });
      if (!r.issueUpdate?.success) throw new Error(`linear: moving ${key} failed`);
      return { state: st.name };
    }
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`;
    const cat = to === "done" ? "done" : "indeterminate";
    const t = ((await jira(c, path)).transitions as any[] ?? []).find((x) => x.to?.statusCategory?.key === cat);
    if (!t) throw new Error(`jira: ${key} has no transition to a ${to} status`);
    await jira(c, path, { method: "POST", body: JSON.stringify({ transition: { id: t.id } }) });
    return { state: t.to?.name ?? t.name };
  }

  async function view(c: Trackers, tracker: Tracker, key: string): Promise<TicketView> {
    if (tracker === "linear") {
      const d = await gql(c, `query($id: String!) { issue(id: $id) { ${ISSUE} description comments(first: 50) { nodes { body createdAt user { name } } } } }`, { id: key });
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const comments = (d.issue.comments.nodes as any[]).map((x) => ({ author: x.user?.name ?? "?", body: x.body ?? "", createdAt: x.createdAt }))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return { ticket: linearTicket(d.issue), body: d.issue.description ?? "", comments, fetchedAt: Date.now() };
    }
    const i = await jira(c, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,assignee,updated,description,comment`);
    const comments = ((i.fields?.comment?.comments ?? []) as any[]).map((x) => ({ author: x.author?.displayName ?? "?", body: adfToMd(x.body), createdAt: x.created ?? "" }));
    return { ticket: jiraTicket(i, c.jira!.site), body: adfToMd(i.fields?.description), comments, fetchedAt: Date.now() };
  }

  const set = (c: Trackers) => (["linear", "jira"] as const).filter((x) => c[x]);
  const repo = (c: Trackers, origin?: string) => (origin && c.repos?.[originKey(origin) ?? ""]) || undefined;

  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const listed: (TicketList | null)[] = await Promise.all([...cache].filter(([k]) => k.startsWith("l:")).map(([, v]) => v.p.catch(() => null)));
    return repo(c, origin)?.tracker ?? listed.flatMap((l) => l?.tickets ?? []).find((x) => x.key === key)?.tracker;
  }
  async function each<T>(c: Trackers, owner: Tracker | undefined, run: (x: Tracker) => Promise<T>): Promise<T> {
    const order = owner ? [owner] : set(c);
    if (!order.length) throw new Error("no tracker is set up");
    let err: unknown;
    for (const x of order) {
      try {
        return await run(x);
      } catch (e) {
        err = e;
      }
    }
    throw err;
  }

  return {
    // origin: Project.origin; its repos entry picks the tracker and filter, else every configured tracker's open
    // tickets assigned to me. q filters the listing by key or title.
    async list(origin?: string, q = "", refresh?: boolean): Promise<TicketList> {
      const c = read(), m = repo(c, origin);
      const which = m ? set(c).filter((x) => x === m.tracker) : set(c);
      if (m && !which.length) return { tickets: [], error: `${m.tracker} is mapped for this repo but not set up`, fetchedAt: Date.now() };
      if (!which.length) return { tickets: [], unset: true, fetchedAt: Date.now() };
      const r: TicketList = await once(`l:${m ? originKey(origin!) : "*"}`, refresh, async () => {
        const got = await Promise.allSettled(which.map((x) => (x === "linear" ? linearList(c, m) : jiraList(c, m))));
        const errs = got.flatMap((g) => (g.status === "rejected" ? [String(g.reason?.message ?? g.reason)] : []));
        const tickets = got.flatMap((g) => (g.status === "fulfilled" ? g.value : [])).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { tickets, ...(errs.length && { error: errs.join("; ") }), fetchedAt: Date.now() };
      });
      const ql = q.trim().toLowerCase();
      return ql ? { ...r, tickets: r.tickets.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(ql)) } : r;
    },
    // A key both trackers could own goes to the repo's tracker, else the one that listed it, else Linear then Jira.
    // Cached by the tracker it resolves to and the origin: the same key can be another ticket in the other tracker.
    async view(key: string, origin?: string, refresh?: boolean): Promise<TicketView> {
      const c = read(), owner = await ownerOf(c, key, origin);
      return once(`v:${owner ?? "*"}:${(origin && originKey(origin)) ?? ""}:${key}`, refresh, () => each(c, owner, (x) => view(c, x, key)));
    },
    async comment(key: string, text: string, origin?: string): Promise<{}> {
      const c = read();
      await each(c, await ownerOf(c, key, origin), (x) => comment(c, x, key, text));
      for (const k of cache.keys()) if (k.startsWith("v:") && k.endsWith(`:${key}`)) cache.delete(k);
      return {};
    },
    async move(key: string, to: "started" | "done", origin?: string): Promise<{ state: string }> {
      const c = read();
      const r = await each(c, await ownerOf(c, key, origin), (x) => move(c, x, key, to));
      cache.clear(); // its listings changed too
      return r;
    },
    // Settings' Test: who the saved credentials are.
    async test(tracker: Tracker): Promise<{ user: string }> {
      const c = read();
      if (!c[tracker]) throw new Error(`${tracker} is not set up`);
      if (tracker === "linear") return { user: (await gql(c, "{ viewer { name email } }", {})).viewer.name };
      return { user: (await jira(c, "/rest/api/3/myself")).displayName };
    },
    clear: () => cache.clear(), // the config changed
  };
}
export type Tickets = ReturnType<typeof createTickets>;

// Plain text as an ADF document: a paragraph per blank-line block, its lines joined by hard breaks.
export const adfOf = (text: string) => ({
  type: "doc",
  version: 1,
  content: text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => ({
    type: "paragraph",
    content: p.split("\n").flatMap((l, i) => [...(i ? [{ type: "hardBreak" }] : []), ...(l ? [{ type: "text", text: l }] : [])]),
  })),
});

// One tracker op for an agent (hostd's synced trackers, or a client answering tracker.ask). args come from hostd,
// which filled key and origin; checked again here.
export async function runOp(t: Tickets, op: TrackerOp, a: TrackerArgs): Promise<unknown> {
  const key = () => {
    if (typeof a.key !== "string" || !/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(a.key)) throw new Error("key must be a ticket key like ENG-123");
    return a.key.toUpperCase();
  };
  const origin = typeof a.origin === "string" ? a.origin : undefined;
  switch (op) {
    case "get": return t.view(key(), origin, true);
    case "search": return t.list(origin, typeof a.query === "string" ? a.query : "", true);
    case "comment":
      if (typeof a.text !== "string" || !a.text.trim() || a.text.length > 30_000) throw new Error("text must be 1 to 30000 characters");
      return t.comment(key(), a.text, origin);
    case "move":
      if (a.state !== "started" && a.state !== "done") throw new Error("state must be started or done");
      return t.move(key(), a.state, origin);
  }
  throw new Error(`unknown tracker op ${op}`);
}
