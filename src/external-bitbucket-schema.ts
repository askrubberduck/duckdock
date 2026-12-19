import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Bitbucket Cloud's REST 2.0 answers (api.bitbucket.org/swagger.json), as forge-bitbucket.ts reads them. A hash in a
// PR is short (12): the port reads the full one.
const account = obj({ display_name: s.nullish(), nickname: s.nullish() }).nullish()
const hash = obj({ hash: s.nullish() }).nullish()
const end = obj({
  branch: obj({ name: s.nullish() }).nullish(),
  commit: hash,
  repository: obj({ full_name: s.nullish() }).nullish(),
}).nullish()
const pull = obj({
  id: n,
  title: s.nullish(),
  summary: obj({ raw: s.nullish() }).nullish(),
  state: s, // OPEN, MERGED, DECLINED, SUPERSEDED
  draft: b.nullish(),
  author: account,
  source: end,
  destination: end,
  merge_commit: hash,
  created_on: s.nullish(),
  updated_on: s.nullish(),
  closed_on: s.nullish(),
  participants: list(
    obj({
      user: account,
      role: s.nullish(), // PARTICIPANT, REVIEWER
      state: s.nullish(), // approved, changes_requested
    }),
  ).nullish(),
})
export type BbPull = z.infer<typeof pull>
const comment = obj({
  id: n,
  content: obj({ raw: s.nullish() }).nullish(),
  user: account,
  created_on: s.nullish(),
  deleted: b.nullish(),
  pending: b.nullish(), // a draft of its author's review: not posted
  parent: obj({ id: n }).nullish(),
  inline: obj({ path: s.nullish(), to: n.nullish(), from: n.nullish() }).nullish(),
  resolution: obj({}).nullish(), // set: resolved
})
export type BbComment = z.infer<typeof comment>
// A page of a list: values, and the next page's absolute URL.
const page = <T extends z.ZodType>(t: T) => obj({ values: list(t), next: s.nullish() })
export const bitbucket = {
  pull,
  pulls: page(pull),
  comments: page(comment),
  statuses: page(
    obj({
      state: s.nullish(), // SUCCESSFUL, FAILED, INPROGRESS, STOPPED
      key: s.nullish(),
      name: s.nullish(),
      url: s.nullish(),
      created_on: s.nullish(),
      updated_on: s.nullish(),
    }),
  ),
  workspaces: page(obj({ workspace: obj({ slug: s }) })),
  repos: page(obj({ full_name: s, is_private: b.nullish(), updated_on: s.nullish(), description: s.nullish() })),
  steps: page(
    obj({
      uuid: s, // in braces
      state: obj({ result: obj({ name: s.nullish() }).nullish() }).nullish(), // FAILED, ERROR, SUCCESSFUL, STOPPED…
      started_on: s.nullish(), // none: not run yet
    }),
  ),
  diffstat: page(
    obj({
      new: obj({ path: s.nullish() }).nullish(),
      old: obj({ path: s.nullish() }).nullish(),
      lines_added: n.nullish(),
      lines_removed: n.nullish(),
    }),
  ),
  commits: page(
    obj({
      hash: s,
      message: s.nullish(),
      date: s.nullish(),
      author: obj({ raw: s.nullish(), user: account }).nullish(),
    }),
  ),
  mergeability: page(
    obj({
      type: s.nullish(), // git_mergeability_check, standard_merge_check, merge_queue_check…
      status: s.nullish(), // PASSED, FAILED, PENDING, SKIPPED, UNKNOWN
      blocking: b.nullish(),
      reason: s.nullish(), // a git check's: clean, conflicts, merge_impossible
    }),
  ),
  commit: obj({ hash: s }),
  user: obj({ nickname: s.nullish(), display_name: s.nullish() }),
  error: obj({ error: obj({ message: s.nullish() }).nullish() }),
}
