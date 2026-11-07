// Linear and Jira Cloud tickets for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts). No UI imports: hostd uses it too.
import { redact } from "./hostd/redact.ts";
import { originKey, type TicketDraft, type TrackerArgs, type TrackerOp } from "./protocol.ts";
import type {
  Category,
  Created,
  RepoMap,
  Status,
  Ticket,
  TicketList,
  Tracker,
  Trackers,
  TicketView,
} from "./tickets-shared.ts";
import {
  jira as JIRA,
  linear as LIN,
  linearOk,
  trackerError,
  type Adf,
  type JiraIssue,
  type JiraLinks,
  type JiraType,
  type LinearNode,
  type LinearRelations,
} from "./external-schema.ts";
import { parse } from "./settings-schema.ts";
import type { z } from "zod";
export * from "./tickets-shared.ts";

// Atlassian Document Format → markdown: paragraphs, headings, lists, code, quotes, links, mentions; any other node
// becomes its text.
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
    case "paragraph":
      return kids();
    case "heading":
      return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1))))} ${kids()}`;
    case "hardBreak":
      return "\n";
    case "mention":
      return String(n.attrs?.text ?? "");
    case "emoji":
      return String(n.attrs?.text ?? n.attrs?.shortName ?? "");
    case "inlineCard":
    case "blockCard":
      return String(n.attrs?.url ?? "");
    case "rule":
      return "---";
    case "codeBlock":
      return `\`\`\`${n.attrs?.language ?? ""}\n${kids()}\n\`\`\``;
    case "blockquote":
      return blocks().replace(/^/gm, "> ");
    case "bulletList":
    case "orderedList":
      return (n.content ?? [])
        .map((li, i) => {
          const mark = n.type === "bulletList" ? "- " : `${Number(n.attrs?.order ?? 1) + i}. `;
          return (
            mark +
            (li.content ?? [])
              .map(adfToMd)
              .filter(Boolean)
              .join("\n")
              .replace(/\n/g, `\n${" ".repeat(mark.length)}`)
          );
        })
        .join("\n");
    // Jira's checklist: its items' text inline; a nested list sits beside them in the list.
    case "taskList":
      return (n.content ?? [])
        .map((c) => (c.type === "taskList" ? adfToMd(c).replace(/^/gm, "  ") : adfToMd(c)))
        .filter(Boolean)
        .join("\n");
    case "taskItem":
      return `- [${n.attrs?.state === "DONE" ? "x" : " "}] ${kids()}`;
    default:
      return n.content ? blocks() : (n.text ?? "");
  }
}

const LINEAR = "https://api.linear.app/graphql";
const linearCat = (type?: string | null): Category =>
  type === "completed" ? "done" : type === "canceled" ? "canceled" : type === "started" ? "started" : "todo";
const JIRA_CAT: Record<string, Category> = { new: "todo", indeterminate: "started", done: "done" };
const ISSUE = "identifier title url branchName priority updatedAt state { name type } assignee { name }";
const RELATIONS = `relations { nodes { id type relatedIssue { ${ISSUE} } } } inverseRelations { nodes { id type issue { ${ISSUE} } } }`;
const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

export function linearTicket(n: LinearNode): Ticket {
  return {
    key: n.identifier,
    title: n.title,
    url: n.url,
    tracker: "linear",
    state: n.state?.name ?? "",
    category: linearCat(n.state?.type),
    ...(n.assignee?.name && { assignee: n.assignee.name }),
    ...(typeof n.priority === "number" && { priority: n.priority }),
    ...(n.branchName && { branch: n.branchName }),
    updatedAt: n.updatedAt,
  };
}
export function jiraTicket(i: JiraIssue, site: string): Ticket {
  const f = i.fields ?? {};
  return {
    key: i.key,
    title: f.summary ?? "",
    url: `${site}/browse/${i.key}`,
    tracker: "jira",
    state: f.status?.name ?? "",
    category: JIRA_CAT[f.status?.statusCategory?.key ?? ""] ?? "todo",
    ...(f.assignee?.displayName && { assignee: f.assignee.displayName }),
    updatedAt: f.updated ?? "",
  };
}

// An issue's blocks and related relations. out: it blocks the other (related: either way); id: the relation's, to delete.
// Jira: a link with an outwardIssue reads "this <outward> that" (Blocks: this blocks that), an inwardIssue "this
// <inward> that" (this is blocked by that).
type Kind = "blocks" | "related";
type Rel = { id: string; kind: Kind; out: boolean; ticket: Ticket };
const linearRels = (i: LinearRelations): Rel[] =>
  [
    ...(i.relations?.nodes ?? []).map((r) => ({ r, t: r.relatedIssue, out: true })),
    ...(i.inverseRelations?.nodes ?? []).map((r) => ({ r, t: r.issue, out: false })),
  ].flatMap(({ r, t, out }) =>
    t && (r.type === "blocks" || r.type === "related")
      ? [{ id: r.id, kind: r.type as Kind, out, ticket: linearTicket(t) }]
      : [],
  );
const jiraRels = (i: JiraLinks, site: string): Rel[] =>
  (i.fields?.issuelinks ?? []).flatMap((l) => {
    const kind: Kind | undefined =
      l.type?.name === "Blocks" || l.type?.outward === "blocks"
        ? "blocks"
        : l.type?.name === "Relates"
          ? "related"
          : undefined;
    const o = l.outwardIssue ?? l.inwardIssue;
    return kind && o ? [{ id: l.id, kind, out: !!l.outwardIssue, ticket: jiraTicket(o, site) }] : [];
  });
const grouped = (rs: Rel[]) => {
  const of = (f: (r: Rel) => boolean) => rs.filter(f).map((r) => r.ticket);
  const blockedBy = of((r) => r.kind === "blocks" && !r.out),
    blocks = of((r) => r.kind === "blocks" && r.out),
    related = of((r) => r.kind === "related");
  return {
    ...(blockedBy.length && { blockedBy }),
    ...(blocks.length && { blocks }),
    ...(related.length && { related }),
  };
};

const TTL = 60_000;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// read: the saved config, read on every call (Settings edits it). Listings and views are cached 60 s (refresh skips
// that), one request per key at a time.
export function createTickets(read: () => Trackers, f: Fetch = fetch) {
  const cache = new Map<string, { at: number; p: Promise<any> }>();
  const once = <T>(k: string, refresh: boolean | undefined, run: () => Promise<T>): Promise<T> => {
    const hit = cache.get(k);
    if (hit && !refresh && Date.now() - hit.at < TTL) return hit.p;
    const p = run();
    cache.set(k, { at: Date.now(), p });
    p.catch(() => cache.get(k)?.p === p && cache.delete(k));
    return p;
  };

  // Every failure goes through here: the token never reaches a message. absent: Linear's own GraphQL not-found.
  // A response not of schema's shape fails as one: "<tracker>: response.<path> must be <what>".
  async function req<S extends z.ZodType>(
    c: Trackers,
    tracker: Tracker,
    url: string,
    schema: S,
    init: RequestInit = {},
  ): Promise<z.output<S>> {
    const secrets = {
      LINEAR: c.linear?.apiKey ?? "",
      JIRA: c.jira?.token ?? "",
      JIRA_BASIC: c.jira ? btoa(`${c.jira.email}:${c.jira.token}`) : "",
    };
    try {
      const auth = tracker === "linear" ? c.linear!.apiKey : `Basic ${secrets.JIRA_BASIC}`;
      const r = await f(url, {
        ...init,
        headers: { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      const j: unknown = await r.json().catch(() => ({}));
      const e = trackerError.safeParse(j).data ?? {}; // an answer not of this shape carries no error text
      const why =
        (Array.isArray(e.errors) ? e.errors[0]?.message : undefined) ??
        e.errorMessages?.[0] ??
        Object.values(e.errors ?? {})[0];
      if (!r.ok || why) {
        const absent =
          tracker === "linear" && Array.isArray(e.errors) && /^Entity not found\b/.test(e.errors[0]?.message ?? "");
        throw Object.assign(new Error(`${r.status}${why ? ` ${why}` : ` ${r.statusText}`}`), { absent });
      }
      return parse(schema, j, "response");
    } catch (e) {
      throw Object.assign(new Error(redact(`${tracker}: ${(e as Error)?.message ?? e}`, secrets)), {
        absent: !!(e as { absent?: boolean } | null)?.absent,
      });
    }
  }
  // data: the query's own schema.
  const gql = <S extends z.ZodType>(c: Trackers, data: S, query: string, variables: object) =>
    req(c, "linear", LINEAR, LIN.data(data), { method: "POST", body: JSON.stringify({ query, variables }) }).then(
      (j) => (j as { data: z.output<S> }).data,
    ); // checked: tsc can't see it through the generic
  const jira = <S extends z.ZodType>(c: Trackers, schema: S, path: string, init?: RequestInit) =>
    req(c, "jira", `${c.jira!.site}${path}`, schema, init);

  const lid = async (c: Trackers, key: string): Promise<string> => {
    const d = await gql(c, LIN.id, `query($id: String!) { issue(id: $id) { id } }`, { id: key });
    if (!d.issue) throw new Error(`linear: no issue ${key}`);
    return d.issue.id;
  };

  async function linearList(c: Trackers, m?: RepoMap) {
    const filter = {
      state: { type: { nin: ["completed", "canceled"] } },
      ...(m?.team && { team: { key: { eq: m.team } } }),
      ...(m?.scope === "free" && { or: [{ assignee: { isMe: { eq: true } } }, { assignee: { null: true } }] }),
    };
    const list = `(first: 100, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE} } }`;
    const q = `query($filter: IssueFilter) { ${m?.scope ? `issues${list}` : `viewer { assignedIssues${list} }`} }`;
    return (
      m?.scope
        ? (await gql(c, LIN.issues, q, { filter })).issues
        : (await gql(c, LIN.assigned, q, { filter })).viewer.assignedIssues
    ).nodes.map(linearTicket);
  }
  async function jiraList(c: Trackers, m?: RepoMap) {
    const who =
      m?.scope === "all"
        ? ""
        : m?.scope === "free"
          ? "(assignee = currentUser() OR assignee is EMPTY)"
          : "assignee = currentUser()";
    const jql =
      m?.jql ??
      `${[who, "statusCategory != Done", m?.project && `project = "${m.project.replace(/"/g, "")}"`].filter(Boolean).join(" AND ")} ORDER BY updated DESC`;
    const j = await jira(
      c,
      JIRA.search,
      `/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: "summary,status,assignee,updated", maxResults: "100" })}`,
    );
    return j.issues.map((i) => jiraTicket(i, c.jira!.site));
  }

  // Writes. Linear: the issue's own id and its team's states first; move picks the team's first state of that type.
  // Jira: comment bodies are ADF (a paragraph per blank-line block); move takes a transition whose target status is
  // in that category. id: edit that comment instead. Ids are "<tenant> <raw id>", the tenant "linear" or the Jira site,
  // so an id from another site is never edited there; it, or one someone deleted, is created anew.
  async function comment(
    c: Trackers,
    tracker: Tracker,
    key: string,
    text: string,
    id?: string,
  ): Promise<{ id: string }> {
    const tenant = tracker === "jira" ? c.jira!.site : "linear",
      own = (raw: unknown) => ({ id: `${tenant} ${raw}` });
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
      raw = id?.startsWith(`${tenant} `) ? id.slice(tenant.length + 1) : undefined;
    if (raw) {
      try {
        if (tracker === "jira")
          return own(
            (
              await jira(c, JIRA.id, `${path}/${encodeURIComponent(raw)}`, {
                method: "PUT",
                body: JSON.stringify({ body: adfOf(text) }),
              })
            ).id ?? raw,
          );
        const r = await gql(
          c,
          linearOk,
          `mutation($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }`,
          { id: raw, input: { body: text } },
        );
        if (!r.commentUpdate?.success) throw new Error(`linear: editing the comment on ${key} failed`);
        return own(raw);
      } catch (e) {
        if (!(e as { absent?: boolean }).absent && !/^jira: 404\b/.test((e as Error).message)) throw e;
      }
    }
    if (tracker === "linear") {
      const d = await gql(c, LIN.id, `query($id: String!) { issue(id: $id) { id } }`, { id: key });
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const r = await gql(
        c,
        LIN.commentCreate,
        `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }`,
        { input: { issueId: d.issue.id, body: text } },
      );
      if (!r.commentCreate?.success) throw new Error(`linear: comment on ${key} failed`);
      return own(r.commentCreate.comment?.id);
    }
    return own((await jira(c, JIRA.id, path, { method: "POST", body: JSON.stringify({ body: adfOf(text) }) })).id);
  }
  // Where key can go: Linear, its team's states in order (id: the state's); Jira, its transitions (id: the transition's).
  async function statuses(
    c: Trackers,
    tracker: Tracker,
    key: string,
  ): Promise<{ issue: string; list: (Status & { type?: string })[] }> {
    if (tracker === "linear") {
      const d = await gql(
        c,
        LIN.states,
        `query($id: String!) { issue(id: $id) { id team { states { nodes { id name type position } } } } }`,
        { id: key },
      );
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const list = d.issue.team.states.nodes
        .sort((a, b) => a.position - b.position)
        .map((x) => ({ id: x.id, name: x.name, category: linearCat(x.type), type: x.type }));
      return { issue: d.issue.id, list };
    }
    const ts =
      (await jira(c, JIRA.transitions, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)).transitions ?? [];
    return {
      issue: key,
      list: ts.map((x) => ({
        id: x.id,
        name: x.to?.name ?? x.name,
        category: JIRA_CAT[x.to?.statusCategory?.key ?? ""] ?? "todo",
        type: x.to?.statusCategory?.key ?? undefined,
      })),
    };
  }
  // to: the first started or done status (the factory line's), or one of statuses' by its id.
  async function move(
    c: Trackers,
    tracker: Tracker,
    key: string,
    to: "started" | "done" | { id: string },
  ): Promise<{ state: string }> {
    const { issue, list } = await statuses(c, tracker, key);
    const want =
      typeof to === "object"
        ? undefined
        : tracker === "linear"
          ? to === "done"
            ? "completed"
            : "started"
          : to === "done"
            ? "done"
            : "indeterminate";
    const st = typeof to === "object" ? list.find((x) => x.id === to.id) : list.find((x) => x.type === want);
    if (!st)
      throw new Error(
        typeof to === "object"
          ? `${tracker}: ${key} can't move to that status`
          : tracker === "linear"
            ? `linear: ${key}'s team has no ${want} state`
            : `jira: ${key} has no transition to a ${to} status`,
      );
    if (tracker === "linear") {
      const r = await gql(
        c,
        linearOk,
        `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        { id: issue, input: { stateId: st.id } },
      );
      if (!r.issueUpdate?.success) throw new Error(`linear: moving ${key} failed`);
    } else
      await jira(c, JIRA.unread, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
        method: "POST",
        body: JSON.stringify({ transition: { id: st.id } }),
      });
    return { state: st.name };
  }

  // The release version on the ticket, once (already there: nothing sent). Jira: a fixVersion of the issue's project,
  // made if the project has none of that name. Linear: a label of that name, the team's or the workspace's, made in the
  // team if neither has one.
  async function release(c: Trackers, tracker: Tracker, key: string, version: string): Promise<{ version: string }> {
    if (tracker === "jira") {
      const i = await jira(c, JIRA.release, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=project,fixVersions`);
      if ((i.fields?.fixVersions ?? []).some((x) => x?.name === version)) return { version };
      const pid = i.fields?.project?.id;
      if (
        !(await jira(c, JIRA.versions, `/rest/api/3/project/${encodeURIComponent(String(pid))}/versions`)).some(
          (x) => x.name === version,
        )
      )
        await jira(c, JIRA.unread, "/rest/api/3/version", {
          method: "POST",
          body: JSON.stringify({ name: version, projectId: Number(pid) }),
        });
      await jira(c, JIRA.unread, `/rest/api/3/issue/${encodeURIComponent(key)}`, {
        method: "PUT",
        body: JSON.stringify({ update: { fixVersions: [{ add: { name: version } }] } }),
      });
      return { version };
    }
    const d = await gql(
      c,
      LIN.labels,
      `query($id: String!, $n: String!) { issue(id: $id) { id team { id } labels { nodes { name } } } issueLabels(filter: { name: { eq: $n } }) { nodes { id team { id } } } }`,
      { id: key, n: version },
    );
    if (!d.issue) throw new Error(`linear: no issue ${key}`);
    const i = d.issue;
    if (i.labels.nodes.some((x) => x.name === version)) return { version };
    let label = d.issueLabels.nodes.find((x) => !x.team || x.team.id === i.team.id)?.id;
    if (!label) {
      const r = await gql(
        c,
        LIN.labelCreate,
        `mutation($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }`,
        { input: { name: version, teamId: i.team.id } },
      );
      label = r.issueLabelCreate?.success ? r.issueLabelCreate.issueLabel?.id : undefined;
      if (!label) throw new Error(`linear: making label ${version} failed`);
    }
    const r = await gql(
      c,
      linearOk,
      `mutation($id: String!, $label: String!) { issueAddLabel(id: $id, labelId: $label) { success } }`,
      { id: i.id, label },
    );
    if (!r.issueAddLabel?.success) throw new Error(`linear: labelling ${key} ${version} failed`);
    return { version };
  }

  // A new title, a whole new description, or both. Linear: issueUpdate; Jira: the fields (the description as ADF, as
  // create's; an empty one clears it).
  async function edit(c: Trackers, tracker: Tracker, key: string, e: { title?: string; body?: string }) {
    if (tracker === "linear") {
      const r = await gql(
        c,
        linearOk,
        `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        {
          id: await lid(c, key),
          input: {
            ...(e.title !== undefined && { title: e.title }),
            ...(e.body !== undefined && { description: e.body }),
          },
        },
      );
      if (!r.issueUpdate?.success) throw new Error(`linear: editing ${key} failed`);
      return;
    }
    await jira(c, JIRA.unread, `/rest/api/3/issue/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify({
        fields: {
          ...(e.title !== undefined && { summary: e.title }),
          ...(e.body !== undefined && { description: e.body.trim() ? adfOf(e.body) : null }),
        },
      }),
    });
  }

  // from blocks to (blocks), or from and to relate. Linear: issue ids, the blocker is issueId. Jira: keys.
  async function relate(c: Trackers, tracker: Tracker, kind: Kind, from: string, to: string) {
    if (tracker === "linear") {
      const r = await gql(
        c,
        linearOk,
        `mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`,
        { input: { issueId: from, relatedIssueId: to, type: kind } },
      );
      if (!r.issueRelationCreate?.success) throw new Error(`linear: relating ${from} and ${to} failed`);
      return;
    }
    // Blocks: the inwardIssue blocks the outwardIssue (which then shows "is blocked by"). The most-cited reading of
    // Jira's inverted naming, not yet confirmed on a live site: check it there.
    await jira(c, JIRA.unread, "/rest/api/3/issueLink", {
      method: "POST",
      body: JSON.stringify({
        type: { name: kind === "blocks" ? "Blocks" : "Relates" },
        inwardIssue: { key: from },
        outwardIssue: { key: to },
      }),
    });
  }
  async function unrelate(c: Trackers, tracker: Tracker, id: string) {
    if (tracker === "jira")
      return void (await jira(c, JIRA.unread, `/rest/api/3/issueLink/${encodeURIComponent(id)}`, { method: "DELETE" }));
    const r = await gql(c, linearOk, `mutation($id: String!) { issueRelationDelete(id: $id) { success } }`, { id });
    if (!r.issueRelationDelete?.success) throw new Error(`linear: removing relation ${id} failed`);
  }
  // key's relations as they are first: one already there is skipped, so running it again is harmless.
  async function link(
    c: Trackers,
    tracker: Tracker,
    key: string,
    a: { blockedBy: string[]; relates: string[]; unlink: string[] },
  ) {
    let id = key,
      rels: Rel[];
    if (tracker === "linear") {
      const d = await gql(c, LIN.relations, `query($id: String!) { issue(id: $id) { id ${RELATIONS} } }`, { id: key });
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      ((id = d.issue.id), (rels = linearRels(d.issue)));
    } else
      rels = jiraRels(
        await jira(c, JIRA.links, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuelinks`),
        c.jira!.site,
      );
    const has = (kind: Kind, k: string) =>
      rels.some((r) => r.kind === kind && r.ticket.key === k && (kind === "related" || !r.out));
    const other = (k: string) => (tracker === "linear" ? lid(c, k) : k);
    for (const k of a.blockedBy) if (!has("blocks", k)) await relate(c, tracker, "blocks", await other(k), id);
    for (const k of a.relates) if (!has("related", k)) await relate(c, tracker, "related", id, await other(k));
    for (const r of rels) if (a.unlink.includes(r.ticket.key)) await unrelate(c, tracker, r.id);
  }

  // Creates items in order (parents first), each parent an earlier item's ref or an existing key. Linear: the team is
  // the repo's, else the existing parent's; any parent makes an epic (sub-issues). Jira: the project is the repo's, else
  // the existing parent's key prefix; issue types by hierarchy (1 epic, 0 standard, -1 subtask), one under the parent.
  // Then the relations, a pair once (relates named from both sides too). A failure stops there and returns what was
  // created: no rollback, deleting in a tracker is worse than leaving.
  async function create(
    c: Trackers,
    tracker: Tracker,
    items: TicketDraft[],
    m?: RepoMap,
  ): Promise<{ created: Created[]; error?: string }> {
    const created: Created[] = [],
      ids = new Map<string, string>(); // ref -> Linear id or Jira key
    const ext = items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x));
    try {
      if (tracker === "linear") {
        const lookup = async (key: string) => {
          const d = await gql(c, LIN.team, `query($id: String!) { issue(id: $id) { id team { id } } }`, { id: key });
          if (!d.issue) throw new Error(`linear: no issue ${key}`);
          return d.issue;
        };
        const parents = new Map<string, string>(); // existing key -> id
        let team: string | undefined;
        if (m?.team) {
          team = (
            await gql(c, LIN.teams, `query($k: String!) { teams(filter: { key: { eq: $k } }) { nodes { id } } }`, {
              k: m.team.toUpperCase(),
            })
          ).teams.nodes[0]?.id;
          if (!team) throw new Error(`linear: no team ${m.team}`); // the mapped one, never the parent's instead
        }
        for (const k of new Set(
          items.flatMap((x) => (x.parent && !items.some((y) => y.ref === x.parent) ? [x.parent] : [])),
        )) {
          // all before the first write
          const p = await lookup(k);
          parents.set(k, p.id);
          team ??= p.team.id;
        }
        if (!team) throw new Error("linear: no team: set this repo's team in Settings › Trackers");
        for (const x of items) {
          const parentId = x.parent && (ids.get(x.parent) ?? parents.get(x.parent));
          const r = await gql(
            c,
            LIN.issueCreate,
            `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }`,
            { input: { teamId: team, title: x.title, description: x.body, ...(parentId && { parentId }) } },
          );
          const made = r.issueCreate?.success ? r.issueCreate.issue : undefined;
          if (!made) throw new Error(`linear: creating "${x.title}" failed`);
          ids.set(x.ref, made.id);
          created.push({ ref: x.ref, key: made.identifier, url: made.url });
        }
      } else {
        const project = (m?.project ?? ext?.replace(/-\d+$/, ""))?.toUpperCase(); // keys are upper case, a mapping may not be
        if (!project) throw new Error("jira: no project: set this repo's project in Settings › Trackers");
        const j = await jira(c, JIRA.types, `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes`);
        const types = j.issueTypes ?? j.createMetaIssueType ?? [];
        const level = (t: Partial<JiraType>) =>
          t.hierarchyLevel ?? (t.subtask ? -1 : /^epic$/i.test(t.name ?? "") ? 1 : 0);
        const pick = (l: number) =>
          types.find((t) => level(t) === l && /^(task|story|epic|sub-?task)$/i.test(t.name ?? "")) ??
          types.find((t) => level(t) === l);
        // Every item's type before the first write: a child sits one level under its parent, an existing one read.
        const levels = new Map<string, number>(),
          name = { 1: "epic", 0: "standard", [-1]: "subtask" } as Record<number, string>;
        for (const x of items) {
          if (x.parent && !levels.has(x.parent))
            levels.set(
              x.parent,
              level(
                (await jira(c, JIRA.issuetype, `/rest/api/3/issue/${encodeURIComponent(x.parent)}?fields=issuetype`))
                  .fields?.issuetype ?? {},
              ),
            );
          const l = x.epic ? 1 : x.parent ? levels.get(x.parent)! - 1 : 0;
          if (x.parent && l >= levels.get(x.parent)!)
            throw new Error(`jira: ${x.ref} can't be an epic under ${x.parent}`);
          if (l === -1 && x.parent && !items.some((y) => y.ref === x.parent) && !x.parent.startsWith(`${project}-`))
            throw new Error(`jira: subtask ${x.ref} must be in ${x.parent}'s project, not ${project}`);
          if (!pick(l)) throw new Error(`jira: project ${project} has no ${name[l] ?? `level ${l}`} issue type`);
          levels.set(x.ref, l);
        }
        for (const x of items) {
          const type = pick(levels.get(x.ref)!)!; // every item's checked above
          const parent = x.parent && (ids.get(x.parent) ?? x.parent);
          const r = await jira(c, JIRA.key, "/rest/api/3/issue", {
            method: "POST",
            body: JSON.stringify({
              fields: {
                project: { key: project },
                summary: x.title,
                ...(x.body.trim() && { description: adfOf(x.body) }),
                issuetype: { id: type.id },
                ...(parent && { parent: { key: parent } }),
              },
            }),
          });
          ids.set(x.ref, r.key);
          created.push({ ref: x.ref, key: r.key, url: `${c.jira!.site}/browse/${r.key}` });
        }
      }
      const done = new Set<string>(),
        idOf = async (n: string) => ids.get(n) ?? (tracker === "linear" ? lid(c, n) : n);
      for (const x of items)
        for (const [kind, ns] of [
          ["blocks", x.blockedBy],
          ["related", x.relates],
        ] as const)
          for (const n of ns ?? []) {
            const [from, to] = kind === "blocks" ? [n, x.ref] : [x.ref, n],
              pair = `${kind} ${kind === "blocks" ? [from, to] : [from, to].sort()}`;
            if (done.has(pair)) continue;
            done.add(pair);
            await relate(c, tracker, kind, await idOf(from), await idOf(to));
          }
    } catch (e) {
      if (!created.length) throw e;
      return { created, error: String((e as Error)?.message ?? e) };
    }
    return { created };
  }

  async function view(c: Trackers, tracker: Tracker, key: string): Promise<TicketView> {
    if (tracker === "linear") {
      const d = await gql(
        c,
        LIN.view,
        `query($id: String!) { issue(id: $id) { ${ISSUE} description priorityLabel createdAt creator { name } labels { nodes { name } } parent { identifier } ${RELATIONS} children(first: 100) { nodes { ${ISSUE} } } comments(first: 50) { nodes { body createdAt user { name } } } } }`,
        { id: key },
      );
      if (!d.issue) throw new Error(`linear: no issue ${key}`);
      const comments = d.issue.comments.nodes
        .map((x) => ({ author: x.user?.name ?? "?", body: x.body ?? "", createdAt: x.createdAt }))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const children = (d.issue.children?.nodes ?? []).map(linearTicket);
      const i = d.issue,
        labels = (i.labels?.nodes ?? []).map((x) => x.name);
      const meta = {
        ...(i.priority && i.priorityLabel && { priority: i.priorityLabel }),
        ...(labels.length && { labels }),
        ...(i.creator?.name && { reporter: i.creator.name }),
        ...(i.createdAt && { createdAt: i.createdAt }),
      };
      return {
        ticket: linearTicket(i),
        body: i.description ?? "",
        comments,
        ...meta,
        ...(d.issue.parent && { parent: d.issue.parent.identifier }),
        ...(children.length && { children }),
        ...grouped(linearRels(d.issue)),
        fetchedAt: Date.now(),
      };
    }
    const [i, kids] = await Promise.all([
      jira(
        c,
        JIRA.view,
        `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,assignee,updated,description,comment,parent,issuelinks,priority,labels,created,reporter`,
      ),
      jira(
        c,
        JIRA.children,
        `/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = "${key.replace(/["\\]/g, "")}" ORDER BY created ASC`, fields: "summary,status,assignee,updated", maxResults: "100" })}`,
      ),
    ]);
    const comments = (i.fields?.comment?.comments ?? []).map((x) => ({
      author: x.author?.displayName ?? "?",
      body: adfToMd(x.body),
      createdAt: x.created ?? "",
    }));
    const children = (kids.issues ?? []).map((x) => jiraTicket(x, c.jira!.site));
    const f = i.fields,
      labels = f?.labels ?? [];
    const meta = {
      ...(f?.priority?.name && { priority: f.priority.name }),
      ...(labels.length && { labels }),
      ...(f?.reporter?.displayName && { reporter: f.reporter.displayName }),
      ...(f?.created && { createdAt: f.created }),
    };
    return {
      ticket: jiraTicket(i, c.jira!.site),
      body: adfToMd(f?.description),
      comments,
      ...meta,
      ...(i.fields?.parent?.key && { parent: i.fields.parent.key }),
      ...(children.length && { children }),
      ...grouped(jiraRels(i, c.jira!.site)),
      fetchedAt: Date.now(),
    };
  }

  const set = (c: Trackers) => (["linear", "jira"] as const).filter((x) => c[x]);
  const repo = (c: Trackers, origin?: string) => (origin && c.repos?.[originKey(origin) ?? ""]) || undefined;
  // The factory line's ops (mapped): the repo's mapped tracker only, and a key of its team or project (a mapping without
  // either can't tell a hand-made key). false: unmapped or a hand-made key, nothing to send.
  const mappedFor = (c: Trackers, key: string, origin?: string) => {
    const m = repo(c, origin),
      own = m && (m.tracker === "linear" ? m.team : m.project);
    if (!m || (own && !key.startsWith(`${own.toUpperCase()}-`))) return false;
    if (!c[m.tracker]) throw new Error(`${m.tracker} is mapped for this repo but not set up`);
    return true;
  };

  // The factory line's ops (mapped) on a key the tracker has no issue for: null, nothing to do (a mapping without team
  // or project can't tell a hand-made key).
  const absentNull = (mapped?: boolean) => (e: Error & { absent?: boolean }) =>
    mapped && (e.absent || /^(linear: no issue|jira: 404\b)/.test(e.message)) ? null : Promise.reject(e);
  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const listed: (TicketList | null)[] = await Promise.all(
      [...cache].filter(([k]) => k.startsWith("l:")).map(([, v]) => v.p.catch(() => null)),
    );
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
      const c = read(),
        m = repo(c, origin);
      const which = m ? set(c).filter((x) => x === m.tracker) : set(c);
      if (m && !which.length)
        return { tickets: [], error: `${m.tracker} is mapped for this repo but not set up`, fetchedAt: Date.now() };
      if (!which.length) return { tickets: [], unset: true, fetchedAt: Date.now() };
      const r: TicketList = await once(`l:${m ? originKey(origin!) : "*"}`, refresh, async () => {
        const got = await Promise.allSettled(which.map((x) => (x === "linear" ? linearList(c, m) : jiraList(c, m))));
        const errs = got.flatMap((g) => (g.status === "rejected" ? [String(g.reason?.message ?? g.reason)] : []));
        const tickets = got
          .flatMap((g) => (g.status === "fulfilled" ? g.value : []))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return { tickets, ...(errs.length && { error: errs.join("; ") }), fetchedAt: Date.now() };
      });
      const ql = q.trim().toLowerCase();
      return ql ? { ...r, tickets: r.tickets.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(ql)) } : r;
    },
    // A key both trackers could own goes to the repo's tracker, else the one that listed it, else Linear then Jira.
    // Cached by the tracker it resolves to and the origin: the same key can be another ticket in the other tracker.
    async view(key: string, origin?: string, refresh?: boolean): Promise<TicketView> {
      const c = read(),
        owner = await ownerOf(c, key, origin);
      return once(`v:${owner ?? "*"}:${(origin && originKey(origin)) ?? ""}:${key}`, refresh, () =>
        each(c, owner, (x) => view(c, x, key)),
      );
    },
    // mapped (the factory line's): as move's; else null, nothing sent. id: the comment to edit.
    async comment(
      key: string,
      text: string,
      origin?: string,
      mapped?: boolean,
      id?: string,
    ): Promise<{ id: string } | null> {
      const c = read();
      if (mapped && !mappedFor(c, key, origin)) return null;
      const r = await each(c, await ownerOf(c, key, origin), (x) => comment(c, x, key, text, id)).catch(
        absentNull(mapped),
      );
      for (const k of cache.keys()) if (k.startsWith("v:") && k.endsWith(`:${key}`)) cache.delete(k);
      return r;
    },
    // was: the ticket as the edit's question showed it, read again first: its title or description changed since, the
    // edit refuses and writes nothing. ponytail: a write landing between that read and the edit's is not caught
    // (neither tracker takes a condition on an update); the window is one request long.
    async edit(
      key: string,
      e: { title?: string; body?: string },
      origin?: string,
      was?: { title: string; body: string },
    ): Promise<{}> {
      const c = read(),
        owner = await ownerOf(c, key, origin);
      const now = was && (await each(c, owner, async (x) => ({ x, v: await view(c, x, key) })));
      if (now && (now.v.ticket.title !== was!.title || now.v.body !== was!.body))
        throw new Error(
          `${key} changed in the tracker since the question was asked: nothing was written; read it again`,
        );
      try {
        await each(c, now ? now.x : owner, (x) => edit(c, x, key, e));
      } finally {
        cache.clear(); // listings show titles too
      }
      return {};
    },
    // Every view goes: the other side of a relation changed too.
    async link(
      key: string,
      a: { blockedBy: string[]; relates: string[]; unlink: string[] },
      origin?: string,
    ): Promise<{}> {
      const c = read();
      await each(c, await ownerOf(c, key, origin), (x) => link(c, x, key, a));
      for (const k of cache.keys()) if (k.startsWith("v:")) cache.delete(k);
      return {};
    },
    // mapped (the factory line's move): only the repo's tracker, and a key of its team or project; else null, nothing
    // sent. A mapping without either can't tell a hand-made key: the tracker's "not found" is null too (absentNull).
    async move(
      key: string,
      to: "started" | "done",
      origin?: string,
      mapped?: boolean,
    ): Promise<{ state: string } | null> {
      const c = read();
      if (mapped && !mappedFor(c, key, origin)) return null;
      const r = await each(c, await ownerOf(c, key, origin), (x) => move(c, x, key, to)).catch(absentNull(mapped));
      cache.clear(); // its listings changed too
      return r;
    },
    // The app's and the TUI's: where key can move, and moving it there.
    async statuses(key: string, origin?: string): Promise<Status[]> {
      const c = read();
      return (await each(c, await ownerOf(c, key, origin), (x) => statuses(c, x, key))).list.map(
        ({ id, name, category }) => ({ id, name, category }),
      );
    },
    async moveTo(key: string, status: string, origin?: string): Promise<{ state: string }> {
      const c = read();
      const r = await each(c, await ownerOf(c, key, origin), (x) => move(c, x, key, { id: status }));
      cache.clear();
      return r;
    },
    // The factory line's only (mapped, as move's).
    async release(key: string, version: string, origin?: string): Promise<{ version: string } | null> {
      const c = read();
      if (!mappedFor(c, key, origin)) return null;
      const r = await each(c, await ownerOf(c, key, origin), (x) => release(c, x, key, version)).catch(
        absentNull(true),
      );
      for (const k of cache.keys()) if (k.startsWith("v:") && k.endsWith(`:${key}`)) cache.delete(k);
      return r;
    },
    // To the repo's tracker, else the only one set up, else the one that owns the existing parent: listed, else the
    // first that has it, Linear then Jira (a hostd with synced trackers makes these per call, so no listing is cached).
    // Only "not there" moves on to the next tracker: any other failure stops, so an outage never picks the other one.
    // mapped (the factory line's): only the repo's mapped tracker; unmapped, nothing is created.
    async create(
      items: TicketDraft[],
      origin?: string,
      mapped?: boolean,
    ): Promise<{ created: Created[]; error?: string }> {
      const c = read(),
        m = repo(c, origin),
        ext = items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x));
      const absent = (e: Error & { absent?: boolean }) =>
        e.absent || /^jira: 404\b/.test(e.message) ? false : Promise.reject(e);
      const found = (x: Tracker, k: string) =>
        x === "linear"
          ? gql(c, LIN.id, `query($id: String!) { issue(id: $id) { id } }`, { id: k }).then((d) => !!d.issue, absent)
          : jira(c, JIRA.unread, `/rest/api/3/issue/${encodeURIComponent(k)}?fields=issuetype`).then(
              () => true,
              absent,
            );
      const has = async (k: string) => {
        for (const x of set(c)) if (await found(x, k)) return x;
      };
      if (mapped && !m) return { created: [] };
      const tracker =
        m?.tracker ??
        (set(c).length === 1 ? set(c)[0] : ext ? ((await ownerOf(c, ext, origin)) ?? (await has(ext))) : undefined);
      if (!tracker)
        throw new Error(
          set(c).length ? "which tracker? map this repo to one in Settings › Trackers" : "no tracker is set up",
        );
      if (!c[tracker]) throw new Error(`${tracker} is mapped for this repo but not set up`);
      try {
        return await create(c, tracker, items, m);
      } finally {
        cache.clear();
      }
    },
    // Settings' Test: who the saved credentials are.
    async test(tracker: Tracker): Promise<{ user: string }> {
      const c = read();
      if (!c[tracker]) throw new Error(`${tracker} is not set up`);
      if (tracker === "linear")
        return { user: (await gql(c, LIN.viewer, "{ viewer { name email } }", {})).viewer.name };
      return { user: (await jira(c, JIRA.myself, "/rest/api/3/myself")).displayName };
    },
    clear: () => cache.clear(), // the config changed
    mapped: (key: string, origin?: string) => mappedFor(read(), key, origin), // the factory line's ops: key is the repo's mapped tracker's
    mappedRepo: (origin?: string) => !!repo(read(), origin), // the repo has a tracker mapped
  };
}
export type Tickets = ReturnType<typeof createTickets>;

// Plain text as an ADF document: a paragraph per blank-line block, its lines joined by hard breaks.
export const adfOf = (text: string) => ({
  type: "doc",
  version: 1,
  content: text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({
      type: "paragraph",
      content: p
        .split("\n")
        .flatMap((l, i) => [...(i ? [{ type: "hardBreak" }] : []), ...(l ? [{ type: "text", text: l }] : [])]),
    })),
});

// One tracker op for an agent (hostd's synced trackers, or a client answering tracker.ask). args come from hostd,
// which filled key and origin; checked again here.
export async function runOp(t: Tickets, op: TrackerOp, a: TrackerArgs): Promise<unknown> {
  const key = () => {
    if (typeof a.key !== "string" || !KEY.test(a.key)) throw new Error("key must be a ticket key like ENG-123");
    return a.key.toUpperCase();
  };
  const origin = typeof a.origin === "string" ? a.origin : undefined;
  switch (op) {
    case "get":
      return a.mapped === true && !t.mapped(key(), origin) ? null : t.view(key(), origin, true); // mapped: as move's
    case "search": {
      // mapped (the factory line's intake): the repo's mapped tracker's tickets only, none unmapped
      if (a.mapped === true && !t.mappedRepo(origin)) return null;
      const l = await t.list(origin, typeof a.query === "string" ? a.query : "", true);
      return a.mapped === true ? { ...l, tickets: l.tickets.filter((x) => t.mapped(x.key, origin)) } : l;
    }
    case "comment":
      if (typeof a.text !== "string" || !a.text.trim() || a.text.length > 30_000)
        throw new Error("text must be 1 to 30000 characters");
      return t.comment(key(), a.text, origin, a.mapped === true, typeof a.comment === "string" ? a.comment : undefined);
    case "move":
      if (a.state !== "started" && a.state !== "done") throw new Error("state must be started or done");
      return t.move(key(), a.state, origin, a.mapped === true);
    case "create":
      return t.create(drafts(a.items), origin, a.mapped === true);
    case "release":
      if (typeof a.version !== "string" || !/^[\w.+-]{1,100}$/.test(a.version))
        throw new Error("version must be a release name like v1.2.3");
      if (a.mapped !== true) throw new Error("release is the factory line's own");
      return t.release(key(), a.version, origin);
    case "edit": {
      if (a.title !== undefined && (typeof a.title !== "string" || !a.title.trim() || a.title.length > 255))
        throw new Error("title must be 1 to 255 characters");
      if (a.body !== undefined && (typeof a.body !== "string" || a.body.length > 30_000))
        throw new Error("body must be up to 30000 characters");
      if (a.title === undefined && a.body === undefined) throw new Error("give title, body or both");
      const w = a.was,
        was =
          w && typeof w.title === "string" && typeof w.body === "string" ? { title: w.title, body: w.body } : undefined;
      return t.edit(
        key(),
        { ...(a.title !== undefined && { title: a.title.trim() }), ...(a.body !== undefined && { body: a.body }) },
        origin,
        was,
      );
    }
    case "link": {
      const keys = (v: unknown, what: string) => {
        if (
          v !== undefined &&
          (!Array.isArray(v) || v.length > 30 || v.some((x) => typeof x !== "string" || !KEY.test(x)))
        )
          throw new Error(`${what} must be up to 30 ticket keys`);
        return ((v ?? []) as string[]).map((x) => x.toUpperCase());
      };
      const k = key(),
        l = {
          blockedBy: keys(a.blockedBy, "blockedBy"),
          relates: keys(a.relates, "relates"),
          unlink: keys(a.unlink, "unlink"),
        };
      if (!l.blockedBy.length && !l.relates.length && !l.unlink.length)
        throw new Error("give blockedBy, relates or unlink");
      if ([...l.blockedBy, ...l.relates].includes(k)) throw new Error(`${k} can't relate to itself`);
      return t.link(k, l, origin);
    }
  }
  throw new Error(`unknown tracker op ${op}`);
}

// The app's ticket acts (serve; serve --remote, a paired device's too), each param checked here: where a ticket can
// move, a comment on it, a move to one of those, a new ticket (title, body, an existing parent), the owner's edit of its
// title and description and of its links. No other tracker write.
export type TicketAct =
  | { op: "ticket.statuses"; key: string; origin?: string } // Status[]
  | { op: "ticket.comment"; key: string; origin?: string; text: string } // {id}
  | { op: "ticket.move"; key: string; origin?: string; status: string } // {state}
  | { op: "ticket.create"; origin?: string; title: string; body: string; parent?: string } // Created
  // the owner's edit (client/ticket-edit.ts), as an agent's ticket_edit and ticket_link without the question; was: as edit's
  | {
      op: "ticket.edit";
      key: string;
      origin?: string;
      title?: string;
      body?: string;
      was?: { title: string; body: string };
    } // {}
  | { op: "ticket.link"; key: string; origin?: string; blockedBy?: string[]; relates?: string[]; unlink?: string[] }; // {}
export async function ticketAct(t: Tickets, a: TicketAct): Promise<unknown> {
  const origin = typeof a.origin === "string" ? a.origin : undefined;
  const key = () => {
    if (!("key" in a) || typeof a.key !== "string" || !KEY.test(a.key))
      throw new Error("key must be a ticket key like ENG-123");
    return a.key.toUpperCase();
  };
  switch (a.op) {
    case "ticket.statuses":
      return t.statuses(key(), origin);
    case "ticket.comment":
      if (typeof a.text !== "string" || !a.text.trim() || a.text.length > 30_000)
        throw new Error("text must be 1 to 30000 characters");
      return t.comment(key(), a.text, origin);
    case "ticket.move":
      if (typeof a.status !== "string" || !a.status || a.status.length > 200)
        throw new Error("status must be a status id");
      return t.moveTo(key(), a.status, origin);
    case "ticket.create": {
      const [item] = drafts([
        { ref: "new", title: a.title, body: a.body ?? "", ...(a.parent !== undefined && { parent: a.parent }) },
      ]);
      const r = await t.create([item!], origin);
      if (!r.created[0]) throw new Error(r.error ?? "the ticket was not created");
      return r.created[0];
    }
    case "ticket.edit":
      return runOp(t, "edit", { key: a.key, origin, title: a.title, body: a.body, was: a.was });
    case "ticket.link":
      return runOp(t, "link", { key: a.key, origin, blockedBy: a.blockedBy, relates: a.relates, unlink: a.unlink });
  }
  throw new Error(`unknown ticket act ${String((a as { op: unknown }).op)}`);
}

// create's items, checked, refs and keys in any case: refs unique, a parent an earlier ref or a ticket key no item
// names as its ref; blockedBy and relates any other item's ref or such a key.
export function drafts(v: unknown): TicketDraft[] {
  if (!Array.isArray(v) || !v.length || v.length > 30) throw new Error("items must be 1 to 30 tickets");
  const refs = new Map<string, string>(),
    all = new Map<string, string>(
      v.flatMap((x: any) => (typeof x?.ref === "string" ? [[x.ref.toUpperCase(), x.ref]] : [])),
    ); // upper case -> the ref
  return v.map((x: any, i) => {
    const at = `items[${i}]`;
    if (typeof x?.ref !== "string" || !x.ref.trim() || x.ref.length > 100 || refs.has(x.ref.toUpperCase()))
      throw new Error(`${at}.ref must be a unique non-empty string`);
    if (typeof x.title !== "string" || !x.title.trim() || x.title.length > 255)
      throw new Error(`${at}.title must be 1 to 255 characters`);
    if (typeof x.body !== "string" || x.body.length > 30_000)
      throw new Error(`${at}.body must be up to 30000 characters`);
    const up = typeof x.parent === "string" ? x.parent.toUpperCase() : undefined,
      own = up && refs.get(up);
    if (x.parent !== undefined && !own && (up === undefined || all.has(up) || !KEY.test(up)))
      throw new Error(`${at}.parent must be an earlier item's ref or a ticket key`);
    const rel = (f: "blockedBy" | "relates") => {
      if (x[f] === undefined) return {};
      if (!Array.isArray(x[f]) || x[f].length > 30) throw new Error(`${at}.${f} must be up to 30 refs or ticket keys`);
      return {
        [f]: (x[f] as unknown[]).map((n) => {
          const up = typeof n === "string" ? n.toUpperCase() : "",
            to = all.get(up) ?? (KEY.test(up) ? up : undefined);
          if (!to || up === x.ref.toUpperCase())
            throw new Error(`${at}.${f} must name other items' refs or ticket keys`);
          return to;
        }),
      };
    };
    refs.set(x.ref.toUpperCase(), x.ref);
    return {
      ref: x.ref,
      title: x.title.trim(),
      body: x.body,
      ...(x.epic === true && { epic: true }),
      ...(x.parent !== undefined && { parent: own || up }),
      ...rel("blockedBy"),
      ...rel("relates"),
    };
  });
}
