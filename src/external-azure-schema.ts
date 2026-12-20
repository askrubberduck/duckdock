import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Azure DevOps Services' REST answers (api-version 7.1), as forge-azure.ts reads them.
const who = obj({ uniqueName: s.nullish(), displayName: s.nullish() }).nullish()
const commit = obj({ commitId: s.nullish() }).nullish()
const pull = obj({
  pullRequestId: n,
  title: s.nullish(),
  description: s.nullish(),
  createdBy: who,
  status: s, // active, completed, abandoned
  isDraft: b.nullish(),
  sourceRefName: s,
  targetRefName: s,
  mergeStatus: s.nullish(), // succeeded, conflicts, rejectedByPolicy, failure, queued, notSet
  creationDate: s.nullish(),
  closedDate: s.nullish(),
  lastMergeSourceCommit: commit,
  lastMergeCommit: commit,
  forkSource: obj({}).nullish(),
  reviewers: list(obj({ uniqueName: s.nullish(), vote: n.nullish(), isRequired: b.nullish() })).nullish(),
  repository: obj({ project: obj({ id: s.nullish() }).nullish() }).nullish(),
})
export type AzPull = z.infer<typeof pull>
const line = obj({ line: n.nullish() }).nullish()
const thread = obj({
  id: n,
  status: s.nullish(), // active, pending, fixed, wontFix, closed, byDesign, unknown
  isDeleted: b.nullish(),
  threadContext: obj({ filePath: s.nullish(), rightFileStart: line, leftFileStart: line }).nullish(),
  comments: list(
    obj({
      id: n,
      content: s.nullish(),
      author: who,
      publishedDate: s.nullish(),
      commentType: s.nullish(), // text, codeChange, system
      isDeleted: b.nullish(),
    }),
  ),
})
export type AzThread = z.infer<typeof thread>
const values = <T extends z.ZodType>(t: T) => obj({ value: list(t) })
export const azure = {
  pull,
  pulls: values(pull),
  threads: values(thread),
  iterations: values(obj({ id: n })),
  changes: obj({
    changeEntries: list(obj({ item: obj({ path: s.nullish() }).nullish() })).nullish(),
    nextSkip: n.nullish(),
  }),
  commits: values(
    obj({ commitId: s, comment: s.nullish(), author: obj({ name: s.nullish(), date: s.nullish() }).nullish() }),
  ),
  statuses: values(
    obj({
      state: s.nullish(), // succeeded, failed, error, pending, notSet, notApplicable
      iterationId: n.nullish(), // none: the PR's own status, kept across pushes
      context: obj({ name: s.nullish(), genre: s.nullish() }).nullish(),
      targetUrl: s.nullish(),
      creationDate: s.nullish(),
    }),
  ),
  evaluations: values(
    obj({
      status: s.nullish(), // queued, running, approved, rejected, notApplicable, broken
      startedDate: s.nullish(),
      completedDate: s.nullish(),
      configuration: obj({
        isEnabled: b.nullish(),
        isBlocking: b.nullish(), // false: an optional policy, which holds no merge
        type: obj({ displayName: s.nullish() }).nullish(),
        settings: obj({ displayName: s.nullish() }).nullish(),
      }).nullish(),
      context: obj({ buildId: n.nullish() }).nullish(),
    }),
  ),
  timeline: obj({
    records: list(
      obj({
        type: s.nullish(), // Stage, Phase, Job, Task, Checkpoint…
        result: s.nullish(), // succeeded, succeededWithIssues, failed, canceled, skipped, abandoned
        finishTime: s.nullish(),
        log: obj({ id: n }).nullish(),
      }),
    ).nullish(),
  }),
  log: values(s), // its lines
  repo: obj({ defaultBranch: s.nullish() }),
  repos: values(obj({ name: s, isDisabled: b.nullish(), project: obj({ visibility: s.nullish() }).nullish() })),
  project: obj({ visibility: s.nullish() }), // private, public
  projects: values(obj({ name: s })),
  me: obj({
    authenticatedUser: obj({
      providerDisplayName: s.nullish(),
      properties: obj({ Account: obj({ $value: s.nullish() }).nullish() }).nullish(),
    }).nullish(),
  }),
  error: obj({ message: s.nullish() }),
}
