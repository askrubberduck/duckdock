import type { z } from 'zod'

import { linear as LIN, linearOk, type LinearNode, type LinearRelations } from './external-tracker-schema.ts'
// Linear's side of the tickets' ops (tickets-port.ts TrackerPort), over its GraphQL API.
import type { Kind, Rel, Req, TrackerPort } from './tickets-port.ts'
import type { Category, Ticket } from './tickets-shared.ts'

const LINEAR = 'https://api.linear.app/graphql'
const linearCat = (type?: string | null): Category =>
  type === 'completed' ? 'done' : type === 'canceled' ? 'canceled' : type === 'started' ? 'started' : 'todo'
const ISSUE = 'identifier title url branchName priority updatedAt createdAt state { name type } assignee { name }'
const RELATIONS = `relations { nodes { id type relatedIssue { ${ISSUE} } } } inverseRelations { nodes { id type issue { ${ISSUE} } } }`

function linearTicket(n: LinearNode): Ticket {
  return {
    key: n.identifier,
    title: n.title,
    url: n.url,
    tracker: 'linear',
    state: n.state?.name ?? '',
    category: linearCat(n.state?.type),
    ...(n.assignee?.name && { assignee: n.assignee.name }),
    ...(typeof n.priority === 'number' && { priority: n.priority }),
    ...(n.branchName && { branch: n.branchName }),
    updatedAt: n.updatedAt,
    ...(n.createdAt && { createdAt: n.createdAt }),
  }
}
const linearRels = (i: LinearRelations): Rel[] =>
  [
    ...(i.relations?.nodes ?? []).map((r) => ({ r, t: r.relatedIssue, out: true })),
    ...(i.inverseRelations?.nodes ?? []).map((r) => ({ r, t: r.issue, out: false })),
  ].flatMap(({ r, t, out }) =>
    t && (r.type === 'blocks' || r.type === 'related')
      ? [{ id: r.id, kind: r.type as Kind, out, ticket: linearTicket(t) }]
      : [],
  )

const WANT = { started: 'started', done: 'completed' } as const
// A query's issue null: the tracker's not-found, as req's absent.
const none = (key: string) => Object.assign(new Error(`linear: no issue ${key}`), { absent: true })

export function linearTracker(req: Req): TrackerPort {
  // data: the query's own schema.
  const gql = <S extends z.ZodType>(data: S, query: string, variables: object) =>
    req(
      LINEAR,
      LIN.data(data),
      { method: 'POST', body: JSON.stringify({ query, variables }) },
      !query.startsWith('mutation'),
    ).then((j) => (j as { data: z.output<S> }).data) // checked: tsc can't see it through the generic
  // A mutation answering { <name>: { success } }; fail: what failed, for its refusal.
  const lmut = async (query: string, variables: object, fail: string) => {
    const r = await gql(linearOk, query, variables)
    if (!Object.values(r).some((x) => x?.success)) throw Object.assign(new Error(`linear: ${fail}`), { refused: true })
  }
  const lid = async (key: string): Promise<string> => {
    const d = await gql(LIN.id, `query($id: String!) { issue(id: $id) { id } }`, { id: key })
    if (!d.issue) throw none(key)
    return d.issue.id
  }
  const relate = (kind: Kind, from: string, to: string) =>
    lmut(
      `mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`,
      { input: { issueId: from, relatedIssueId: to, type: kind } },
      `relating ${from} and ${to} failed`,
    )

  return {
    name: 'linear',
    tenant: 'linear',
    // GraphQL's own not-found
    absent: (_, e) => Array.isArray(e.errors) && /^Entity not found\b/.test(e.errors[0]?.message ?? ''),
    async list(m) {
      const filter = {
        state: { type: { nin: ['completed', 'canceled'] } },
        ...(m?.team && { team: { key: { eq: m.team } } }),
        ...(m?.scope === 'free' && { or: [{ assignee: { isMe: { eq: true } } }, { assignee: { null: true } }] }),
      }
      const list = `(first: 100, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE} } }`
      const q = `query($filter: IssueFilter) { ${m?.scope ? `issues${list}` : `viewer { assignedIssues${list} }`} }`
      return (
        m?.scope
          ? (await gql(LIN.issues, q, { filter })).issues
          : (await gql(LIN.assigned, q, { filter })).viewer.assignedIssues
      ).nodes.map(linearTicket)
    },

    async view(key) {
      const d = await gql(
        LIN.view,
        `query($id: String!) { issue(id: $id) { ${ISSUE} description priorityLabel creator { name } labels { nodes { name } } parent { identifier title } ${RELATIONS} children(first: 100) { nodes { ${ISSUE} } } comments(first: 50) { nodes { body createdAt user { name } } } } }`,
        { id: key },
      )
      if (!d.issue) throw none(key)
      const comments = d.issue.comments.nodes
        .map((x) => ({ author: x.user?.name ?? '?', body: x.body ?? '', createdAt: x.createdAt }))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      const children = (d.issue.children?.nodes ?? []).map(linearTicket)
      const i = d.issue,
        labels = (i.labels?.nodes ?? []).map((x) => x.name)
      const meta = {
        ...(i.priority && i.priorityLabel && { priority: i.priorityLabel }),
        ...(labels.length && { labels }),
        ...(i.creator?.name && { reporter: i.creator.name }),
        ...(i.createdAt && { createdAt: i.createdAt }),
      }
      return {
        ticket: linearTicket(i),
        body: i.description ?? '',
        comments,
        ...meta,
        ...(d.issue.parent && {
          parent: d.issue.parent.identifier,
          ...(d.issue.parent.title && { parentTitle: d.issue.parent.title }),
        }),
        ...(children.length && { children }),
        rels: linearRels(d.issue),
      }
    },

    async editComment(key, raw, text) {
      await lmut(
        `mutation($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }`,
        { id: raw, input: { body: text } },
        `editing the comment on ${key} failed`,
      )
      return raw
    },
    async addComment(key, text) {
      const r = await gql(
        LIN.commentCreate,
        `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }`,
        { input: { issueId: await lid(key), body: text } },
      )
      if (!r.commentCreate?.success) throw new Error(`linear: comment on ${key} failed`)
      return r.commentCreate.comment?.id
    },

    // Its team's states in order (id: the state's).
    async statuses(key) {
      const d = await gql(
        LIN.states,
        `query($id: String!) { issue(id: $id) { id team { states { nodes { id name type position } } } } }`,
        { id: key },
      )
      if (!d.issue) throw none(key)
      const list = d.issue.team.states.nodes
        .sort((a, b) => a.position - b.position)
        .map((x) => ({ id: x.id, name: x.name, category: linearCat(x.type), type: x.type }))
      return { issue: d.issue.id, list }
    },
    want: WANT,
    lacks: (key, to) => `linear: ${key}'s team has no ${WANT[to]} state`,
    setStatus: (key, issue, id) =>
      lmut(
        `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        { id: issue, input: { stateId: id } },
        `moving ${key} failed`,
      ),

    // A label of that name, the team's or the workspace's, made in the team if neither has one.
    async release(key, version) {
      const d = await gql(
        LIN.labels,
        `query($id: String!, $n: String!) { issue(id: $id) { id team { id } labels { nodes { name } } } issueLabels(filter: { name: { eq: $n } }) { nodes { id team { id } } } }`,
        { id: key, n: version },
      )
      if (!d.issue) throw none(key)
      const i = d.issue
      if (i.labels.nodes.some((x) => x.name === version)) return
      let label = d.issueLabels.nodes.find((x) => !x.team || x.team.id === i.team.id)?.id
      if (!label) {
        const r = await gql(
          LIN.labelCreate,
          `mutation($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }`,
          { input: { name: version, teamId: i.team.id } },
        )
        label = r.issueLabelCreate?.success ? r.issueLabelCreate.issueLabel?.id : undefined
        if (!label) throw new Error(`linear: making label ${version} failed`)
      }
      await lmut(
        `mutation($id: String!, $label: String!) { issueAddLabel(id: $id, labelId: $label) { success } }`,
        { id: i.id, label },
        `labelling ${key} ${version} failed`,
      )
    },

    async edit(key, e) {
      await lmut(
        `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
        {
          id: await lid(key),
          input: {
            ...(e.title !== undefined && { title: e.title }),
            ...(e.body !== undefined && { description: e.body }),
          },
        },
        `editing ${key} failed`,
      )
    },

    async relations(key) {
      const d = await gql(LIN.relations, `query($id: String!) { issue(id: $id) { id ${RELATIONS} } }`, { id: key })
      if (!d.issue) throw none(key)
      return { id: d.issue.id, rels: linearRels(d.issue) }
    },
    issueId: lid,
    // Issue ids, the blocker is issueId.
    relate,
    unrelate: (id) =>
      lmut(
        `mutation($id: String!) { issueRelationDelete(id: $id) { success } }`,
        { id },
        `removing relation ${id} failed`,
      ),

    // The team is the repo's, else the existing parent's; any parent makes an epic (sub-issues).
    async create(items, m, _ext, ids, created) {
      const lookup = async (key: string) => {
        const d = await gql(LIN.team, `query($id: String!) { issue(id: $id) { id team { id } } }`, { id: key })
        if (!d.issue) throw none(key)
        return d.issue
      }
      const parents = new Map<string, string>() // existing key -> id
      let team: string | undefined
      if (m?.team) {
        team = (
          await gql(LIN.teams, `query($k: String!) { teams(filter: { key: { eq: $k } }) { nodes { id } } }`, {
            k: m.team.toUpperCase(),
          })
        ).teams.nodes[0]?.id
        if (!team) throw new Error(`linear: no team ${m.team}`) // the mapped one, never the parent's instead
      }
      for (const k of new Set(
        items.flatMap((x) => (x.parent && !items.some((y) => y.ref === x.parent) ? [x.parent] : [])),
      )) {
        // all before the first write
        const p = await lookup(k)
        parents.set(k, p.id)
        team ??= p.team.id
      }
      if (!team) throw new Error("linear: no team: set this repo's team in Settings › Trackers")
      for (const x of items) {
        const parentId = x.parent && (ids.get(x.parent) ?? parents.get(x.parent))
        const r = await gql(
          LIN.issueCreate,
          `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }`,
          { input: { teamId: team, title: x.title, description: x.body, ...(parentId && { parentId }) } },
        )
        const made = r.issueCreate?.success ? r.issueCreate.issue : undefined
        if (!made) throw new Error(`linear: creating "${x.title}" failed`)
        ids.set(x.ref, made.id)
        created.push({ ref: x.ref, key: made.identifier, url: made.url })
      }
    },
    found: (key) => gql(LIN.id, `query($id: String!) { issue(id: $id) { id } }`, { id: key }).then((d) => !!d.issue),

    user: async () => (await gql(LIN.viewer, '{ viewer { name email } }', {})).viewer.name,
    parts: async () => (await gql(LIN.parts, '{ teams(first: 250) { nodes { key name } } }', {})).teams.nodes,
  }
}
