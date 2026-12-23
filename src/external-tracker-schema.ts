import { z } from 'zod'

import { n, obj, list, nodes, named } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Linear (GraphQL data), Jira, GitHub Issues and GitLab Issues (REST).
export const trackerError = obj({
  errors: z
    .union([list(obj({ message: s.optional() })), z.record(z.string(), z.unknown())])
    .optional()
    .catch(undefined),
  errorMessages: list(z.unknown()).optional(),
  message: z.unknown().optional(), // GitHub's and GitLab's, a text or fields
})
export type TrackerError = z.infer<typeof trackerError>
const linearNode = obj({
  identifier: s,
  title: s,
  url: s,
  branchName: s.nullish(),
  priority: n.nullish(),
  updatedAt: s,
  createdAt: s.nullish(),
  state: obj({ name: s.nullish(), type: s.nullish() }).nullish(),
  assignee: named,
})
export type LinearNode = z.infer<typeof linearNode>
const linearRelations = obj({
  relations: nodes(obj({ id: s, type: s, relatedIssue: linearNode.nullish() })).nullish(),
  inverseRelations: nodes(obj({ id: s, type: s, issue: linearNode.nullish() })).nullish(),
})
export type LinearRelations = z.infer<typeof linearRelations>
const issue = <S extends z.ZodRawShape>(shape: S) => obj({ issue: obj(shape).nullish() })
// A mutation's {<name>: {success}}.
export const linearOk = z.record(z.string(), obj({ success: b.nullish() }).nullish())
export const linear = {
  data: <S extends z.ZodType>(data: S) => obj({ data }),
  viewer: obj({ viewer: obj({ name: s }) }),
  id: issue({ id: s }),
  issues: obj({ issues: nodes(linearNode) }),
  assigned: obj({ viewer: obj({ assignedIssues: nodes(linearNode) }) }),
  teams: obj({ teams: nodes(obj({ id: s })) }),
  team: issue({ id: s, team: obj({ id: s }) }),
  states: issue({ id: s, team: obj({ states: nodes(obj({ id: s, name: s, type: s, position: n })) }) }),
  labels: obj({
    issue: obj({ id: s, team: obj({ id: s }), labels: nodes(obj({ name: s })) }).nullish(),
    issueLabels: nodes(obj({ id: s, team: obj({ id: s }).nullish() })),
  }),
  relations: issue({ id: s, ...linearRelations.shape }),
  view: obj({
    issue: linearNode
      .extend({
        description: s.nullish(),
        priorityLabel: s.nullish(),
        creator: named,
        labels: nodes(obj({ name: s })).nullish(),
        parent: obj({ identifier: s, title: s.nullish() }).nullish(),
        children: nodes(linearNode).nullish(),
        comments: nodes(obj({ body: s.nullish(), createdAt: s, user: named })),
        ...linearRelations.shape,
      })
      .nullish(),
  }),
  commentCreate: obj({ commentCreate: obj({ success: b.nullish(), comment: obj({ id: s }).nullish() }).nullish() }),
  issueCreate: obj({
    issueCreate: obj({ success: b.nullish(), issue: obj({ id: s, identifier: s, url: s }).nullish() }).nullish(),
  }),
  labelCreate: obj({ issueLabelCreate: obj({ success: b.nullish(), issueLabel: obj({ id: s }).nullish() }).nullish() }),
}

// Atlassian Document Format: a node's attrs are read per node type (tickets-jira.ts adfToMd).
const adf = z.object(
  {
    type: s.optional(),
    text: s.optional(),
    attrs: z.record(z.string(), z.unknown()).nullish(),
    marks: list(obj({ type: s, attrs: z.record(z.string(), z.unknown()).nullish() })).optional(),
    get content(): z.ZodOptional<z.ZodArray<typeof adf>> {
      return z.array(adf, { error: 'a list' }).optional()
    },
  },
  { error: 'an object' },
)
export type Adf = z.infer<typeof adf>
const jiraFields = obj({
  summary: s.nullish(),
  updated: s.nullish(),
  created: s.nullish(),
  assignee: obj({ displayName: s.nullish() }).nullish(),
  status: obj({ name: s.nullish(), statusCategory: obj({ key: s.nullish() }).nullish() }).nullish(),
  priority: named,
})
const jiraIssue = obj({ key: s, fields: jiraFields.nullish() })
export type JiraIssue = z.infer<typeof jiraIssue>
const issuelinks = list(
  obj({
    id: s,
    type: obj({ name: s.nullish(), outward: s.nullish() }).nullish(),
    outwardIssue: jiraIssue.nullish(),
    inwardIssue: jiraIssue.nullish(),
  }),
).nullish()
const jiraLinks = obj({ fields: obj({ issuelinks }).nullish() })
export type JiraLinks = z.infer<typeof jiraLinks>
const jiraType = obj({ id: s, name: s.nullish(), hierarchyLevel: n.nullish(), subtask: b.nullish() })
export type JiraType = z.infer<typeof jiraType>
export const jira = {
  // Jira answers some writes with nothing (or null): what they answer is not read.
  unread: z.unknown().optional(),
  myself: obj({ displayName: s }),
  id: obj({ id: s.nullish() }),
  key: obj({ key: s }),
  search: obj({ issues: list(jiraIssue) }),
  children: obj({ issues: list(jiraIssue).nullish() }),
  transitions: obj({
    transitions: list(
      obj({
        id: s,
        name: s,
        to: obj({ name: s.nullish(), statusCategory: obj({ key: s.nullish() }).nullish() }).nullish(),
      }),
    ).nullish(),
  }),
  release: obj({
    fields: obj({ fixVersions: list(named).nullish(), project: obj({ id: s.nullish() }).nullish() }).nullish(),
  }),
  versions: list(obj({ name: s.nullish() })),
  links: jiraLinks,
  types: obj({ issueTypes: list(jiraType).nullish(), createMetaIssueType: list(jiraType).nullish() }),
  issuetype: obj({ fields: obj({ issuetype: jiraType.partial().nullish() }).nullish() }),
  view: jiraIssue.extend({
    fields: jiraFields
      .extend({
        description: adf.nullish(),
        comment: obj({
          comments: list(
            obj({ author: obj({ displayName: s.nullish() }).nullish(), body: adf.nullish(), created: s.nullish() }),
          ).nullish(),
        }).nullish(),
        parent: obj({ key: s.nullish(), fields: obj({ summary: s.nullish() }).nullish() }).nullish(),
        labels: list(s).nullish(),
        reporter: obj({ displayName: s.nullish() }).nullish(),
        issuelinks,
      })
      .nullish(),
  }),
}

const login = obj({ login: s })
const githubIssue = obj({
  id: n,
  number: n,
  title: s,
  body: s.nullish(),
  html_url: s,
  state: s,
  state_reason: s.nullish(),
  labels: list(z.union([s, obj({ name: s.nullish() })])),
  assignees: list(login).nullish(),
  user: login.nullish(),
  comments: n,
  created_at: s,
  updated_at: s,
  pull_request: z.unknown().optional(), // there: a PR
  parent_issue_url: s.nullish(),
  sub_issues_summary: obj({ total: n.nullish() }).nullish(),
  issue_dependencies_summary: obj({ total_blocked_by: n.nullish(), total_blocking: n.nullish() }).nullish(),
})
export type GithubIssue = z.infer<typeof githubIssue>
export const github = {
  unread: z.unknown().optional(),
  user: login,
  id: obj({ id: n }),
  issue: githubIssue,
  list: list(githubIssue),
  comments: list(obj({ body: s.nullish(), created_at: s, user: login.nullish() })),
}

const gitlabUser = obj({ id: n, username: s })
const gitlabIssue = obj({
  iid: n,
  project_id: n,
  title: s,
  description: s.nullish(),
  web_url: s,
  state: s,
  labels: list(s).nullish(),
  assignees: list(gitlabUser).nullish(),
  author: gitlabUser.nullish(),
  created_at: s,
  updated_at: s,
})
export type GitlabIssue = z.infer<typeof gitlabIssue>
export const gitlab = {
  unread: z.unknown().optional(),
  user: gitlabUser,
  id: obj({ id: n }),
  issue: gitlabIssue,
  list: list(gitlabIssue),
  notes: list(obj({ body: s.nullish(), created_at: s, system: b.nullish(), author: gitlabUser.nullish() })),
  links: list(gitlabIssue.extend({ issue_link_id: n, link_type: s })),
}
