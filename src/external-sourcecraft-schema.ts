import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// SourceCraft's REST answers (api.sourcecraft.tech, its Swagger 2.0 of 2026-12), as forge-sourcecraft.ts reads them.
const user = obj({ slug: s.nullish() }).nullish()
const branch = obj({ label: s.nullish(), ref: s.nullish(), sha: s.nullish() }).nullish()
const pull = obj({
  slug: s,
  title: s.nullish(),
  description: s.nullish(),
  author: user,
  status: s, // draft, open, merging, merged, discarded
  source_branch: s,
  target_branch: s,
  source: branch,
  target: branch,
  created_at: s.nullish(),
  updated_at: s.nullish(),
  merge_info: obj({ merge_commit_hash: s.nullish() }).nullish(),
})
export type ScPull = z.infer<typeof pull>
const comment = obj({
  id: s,
  body: s.nullish(),
  parent_id: s.nullish(),
  author: user,
  created_at: s.nullish(),
  is_deleted: b.nullish(),
  is_outdated: b.nullish(),
  resolution_state: s.nullish(), // no_resolution_needed, awaiting_resolution, resolved
  anchor: obj({
    path: s.nullish(),
    position: obj({ to: n.nullish(), from: n.nullish() }).nullish(),
    hunk: obj({ patch: s.nullish() }).nullish(),
  }).nullish(),
})
export type ScComment = z.infer<typeof comment>
const run = obj({ status: s.nullish(), workflow_slug: s.nullish(), created_at: s.nullish(), disabled: b.nullish() })
const listed = obj({
  slug: s,
  clone_url: obj({ https: s.nullish() }).nullish(),
  visibility: s.nullish(), // public, internal, private
  last_updated: s.nullish(),
  description: s.nullish(),
})
export const sourcecraft = {
  pull,
  pulls: obj({ pull_requests: list(pull).nullish(), next_page_token: s.nullish() }),
  comment,
  comments: obj({ pull_request_comments: list(comment).nullish(), next_page_token: s.nullish() }),
  reviewers: obj({
    reviewers: list(obj({ user, review_decision: s.nullish() })).nullish(),
    next_page_token: s.nullish(),
  }),
  files: obj({
    files: list(obj({ filename: s, additions: s.nullish(), deletions: s.nullish() })).nullish(),
    next_page_token: s.nullish(),
  }),
  checks: obj({ ci_workflows: list(run).nullish(), conflicts: obj({ status: s.nullish() }).nullish() }),
  repo: obj({ default_branch: s.nullish(), web_url: s.nullish() }),
  repos: obj({ repositories: list(listed).nullish() }),
  orgs: obj({ organizations: list(obj({ slug: s })).nullish() }),
  user: obj({ username: s.nullish(), slug: s.nullish() }),
  error: obj({ message: s.nullish(), error_code: s.nullish() }),
  operation: obj({ operation_id: s.nullish(), status: s.nullish(), error: obj({ message: s.nullish() }).nullish() }),
}
