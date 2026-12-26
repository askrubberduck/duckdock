import { z } from 'zod'

import { list, n, nodes, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// GitLab's REST v4 answers, read through `glab api` (forge-gitlab.ts). Only the fields the port reads.
const user = obj({ username: s.nullish() }).nullish()
const mr = obj({
  iid: n,
  title: s.nullish(),
  description: s.nullish(),
  web_url: s.nullish(),
  author: user,
  created_at: s.nullish(),
  updated_at: s.nullish(),
  merged_at: s.nullish(),
  state: s, // opened, merged, closed, locked
  draft: b.nullish(),
  source_branch: s,
  target_branch: s,
  source_project_id: n.nullish(),
  target_project_id: n.nullish(),
  sha: s.nullish(),
  merge_commit_sha: s.nullish(),
  squash_commit_sha: s.nullish(),
  has_conflicts: b.nullish(),
  detailed_merge_status: s.nullish(),
  labels: list(s).nullish(),
  head_pipeline: obj({ id: n, project_id: n.nullish() }).nullish(),
})
export type GitlabMr = z.infer<typeof mr>
const job = obj({
  id: n,
  name: s.nullish(),
  status: s.nullish(),
  allow_failure: b.nullish(),
  started_at: s.nullish(),
  finished_at: s.nullish(),
  web_url: s.nullish(),
})
export type GitlabJob = z.infer<typeof job>
const note = obj({
  id: n,
  body: s.nullish(),
  author: user,
  created_at: s.nullish(),
  system: b.nullish(),
  resolvable: b.nullish(),
  resolved: b.nullish(),
  position: obj({
    new_path: s.nullish(),
    old_path: s.nullish(),
    new_line: n.nullish(),
    old_line: n.nullish(),
  }).nullish(),
})
// GraphQL's, for the last changed ones: their pipeline is in no REST list.
const who = obj({ id: s, username: s }).nullish()
const recent = <S extends z.ZodRawShape>(shape: S) =>
  obj({ data: obj({ currentUser: obj({ username: s }).nullish(), project: obj(shape).nullish() }) })
const written = obj({
  iid: s,
  title: s,
  webUrl: s,
  description: s.nullish(),
  createdAt: s,
  updatedAt: s,
  state: s,
  author: who,
  labels: nodes(obj({ title: s })).nullish(),
})
export type GitlabWritten = z.infer<typeof written>
export const gitlab = {
  recentMrs: recent({
    mergeRequests: nodes(
      written.extend({
        draft: b,
        mergedAt: s.nullish(),
        sourceBranch: s,
        targetBranch: s,
        diffHeadSha: s.nullish(),
        sourceProjectId: n.nullish(),
        targetProjectId: n,
        sourceProject: obj({ fullPath: s }).nullish(),
        reviewers: nodes(obj({ username: s })).nullish(),
        headPipeline: obj({ status: s }).nullish(),
      }),
    ),
  }),
  recentIssues: recent({ issues: nodes(written) }),
  recentReleases: recent({
    releases: nodes(
      obj({
        tagName: s,
        name: s.nullish(),
        description: s.nullish(),
        createdAt: s,
        releasedAt: s.nullish(),
        upcomingRelease: b.nullish(),
        author: who,
        links: obj({ selfUrl: s.nullish() }).nullish(),
      }),
    ),
  }),
  members: list(obj({ id: n, access_level: n })),
  mr,
  mrs: list(mr),
  jobs: list(job),
  discussions: list(obj({ id: s, individual_note: b.nullish(), notes: list(note) })),
  reviewers: list(obj({ user, state: s.nullish() })),
  commits: list(
    obj({ id: s, title: s.nullish(), author_name: s.nullish(), committed_date: s.nullish(), created_at: s.nullish() }),
  ),
  diffs: list(obj({ new_path: s, diff: s.nullish() })),
  user: obj({ username: s }),
  groups: list(obj({ full_path: s })),
  namespace: obj({ id: n }),
  projectInfo: obj({ default_branch: s }),
  project: obj({ web_url: s, http_url_to_repo: s }),
  projects: list(
    obj({
      path_with_namespace: s,
      visibility: s.nullish(),
      last_activity_at: s.nullish(),
      description: s.nullish(),
    }),
  ),
}
