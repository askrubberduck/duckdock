import { z } from 'zod'

import { n, obj, list, nodes } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// gh's --json and api graphql output.
const ghCheck = obj({
  name: s.nullish(),
  workflowName: s.nullish(),
  context: s.nullish(),
  state: s.nullish(),
  status: s.nullish(),
  conclusion: s.nullish(),
  startedAt: s.nullish(),
  completedAt: s.nullish(),
  detailsUrl: z.unknown().optional(),
  targetUrl: z.unknown().optional(),
})
export type GhCheck = z.infer<typeof ghCheck>
const rollup = list(ghCheck).nullish()
const author = obj({ login: s.nullish() }).nullish()
const ghPullRequest = <S extends z.ZodRawShape>(shape: S) =>
  obj({ data: obj({ repository: obj({ pullRequest: obj(shape).nullish() }).nullish() }).nullish() })
const ghReviews = ghPullRequest({
  reviews: nodes(
    obj({
      id: s.nullish(),
      url: z.unknown().optional(),
      state: s.nullish(),
      submittedAt: s.nullish(),
      author,
      commit: obj({ oid: z.unknown().optional() }).nullish(),
    }),
  ).nullish(),
  reviewThreads: nodes(
    obj({
      isResolved: b.nullish(),
      isOutdated: b.nullish(),
      path: s.nullish(),
      line: z.unknown().optional(),
      originalLine: z.unknown().optional(),
      comments: nodes(
        obj({ body: s.nullish(), url: z.unknown().optional(), pullRequestReview: obj({ id: s.nullish() }).nullish() }),
      ).nullish(),
    }),
  ).nullish(),
})
export type GhReviews = z.infer<typeof ghReviews>
const ghPr = obj({
  number: n,
  title: s.nullish(),
  url: z.unknown().optional(),
  author,
  headRefName: s,
  baseRefName: s,
  isDraft: b.nullish(),
  isCrossRepository: b.nullish(),
  reviewDecision: s.nullish(),
  statusCheckRollup: rollup,
  mergeStateStatus: s.nullish(),
  updatedAt: s.nullish(),
  mergedAt: s.nullish(),
})
export type GhPr = z.infer<typeof ghPr>
const stackNodes = nodes(
  obj({
    number: n,
    stackEntry: obj({ position: n, stack: obj({ number: n, size: n, baseRefName: s }).nullish() }).nullish(),
  }),
).nullish()
const names = nodes(obj({ name: s })).nullish()
const counts = list(obj({ state: s, count: n })).nullish()
const recent = <S extends z.ZodRawShape>(shape: S) =>
  obj({
    data: obj({ viewer: obj({ login: s }), repository: obj({ viewerPermission: s.nullish(), ...shape }) }),
  })
const written = obj({
  number: n,
  title: s,
  url: s,
  body: s.nullish(),
  createdAt: s,
  updatedAt: s,
  author,
  state: s,
  labels: names,
  timelineItems: nodes(obj({ createdAt: s, label: obj({ name: s }) })).nullish(),
})
export type GhWritten = z.infer<typeof written>
export const gh = {
  recentPrs: recent({
    pullRequests: nodes(
      written.extend({
        isDraft: b,
        mergedAt: s.nullish(),
        headRefName: s,
        headRefOid: s,
        baseRefName: s,
        isCrossRepository: b,
        headRepositoryOwner: obj({ login: s }).nullish(),
        reviewRequests: nodes(obj({ requestedReviewer: obj({ login: s.nullish() }).nullish() })).nullish(),
        statusCheckRollup: obj({
          contexts: obj({ checkRunCountsByState: counts, statusContextCountsByState: counts }),
        }).nullish(),
      }),
    ),
  }),
  // by an alias for each login asked, beside viewerPermission
  writers: obj({
    data: obj({
      repository: z.record(
        s,
        z.union([s, obj({ edges: list(obj({ permission: s, node: obj({ login: s }) })).nullish() })]).nullable(),
      ),
    }),
  }),
  recentIssues: recent({ issues: nodes(written) }),
  recentReleases: recent({
    releases: nodes(
      obj({
        tagName: s,
        name: s.nullish(),
        url: s,
        description: s.nullish(),
        isDraft: b,
        createdAt: s,
        publishedAt: s.nullish(),
        updatedAt: s,
        author,
      }),
    ),
  }),
  view: obj({
    title: s.nullish(),
    author,
    createdAt: s.nullish(),
    body: s.nullish(),
    labels: list(obj({ name: s, color: s.nullish() })).nullish(),
    // a User has login, a Team name
    reviewRequests: list(obj({ login: s.nullish(), name: s.nullish() })).nullish(),
    latestReviews: list(obj({ author, state: s.nullish() })).nullish(),
    statusCheckRollup: rollup,
    comments: list(obj({ id: s.nullish(), author, body: s.nullish(), createdAt: s.nullish() })).nullish(),
    reviews: list(
      obj({ id: s.nullish(), author, body: s.nullish(), state: s.nullish(), submittedAt: s.nullish() }),
    ).nullish(),
    commits: list(
      obj({
        oid: s,
        messageHeadline: s.nullish(),
        committedDate: s.nullish(),
        authors: list(obj({ login: s.nullish(), name: s.nullish() })).nullish(),
      }),
    ).nullish(),
    files: list(obj({ path: s, additions: n.nullish(), deletions: n.nullish() })).nullish(),
  }),
  // pr.view's review threads and gh's own login (gh.ts THREADS)
  threads: obj({
    data: obj({
      viewer: obj({ login: s.nullish() }).nullish(),
      repository: obj({
        pullRequest: obj({
          reviewThreads: nodes(
            obj({
              id: s,
              isResolved: b.nullish(),
              isOutdated: b.nullish(),
              path: s.nullish(),
              line: n.nullish(),
              comments: nodes(
                obj({ id: s, author, createdAt: s.nullish(), body: s.nullish(), diffHunk: s.nullish() }),
              ).nullish(),
            }),
          ).nullish(),
        }).nullish(),
      }).nullish(),
    }).nullish(),
  }),
  reviews: ghReviews,
  openReview: ghPullRequest({
    reviews: nodes(obj({ commit: obj({ oid: s.nullish() }).nullish() })).nullish(),
    reviewThreads: nodes(obj({ isResolved: b.nullish() })).nullish(),
  }),
  prs: list(ghPr),
  // pr.list's stacks (gh.ts STACKS): GitHub's stack entry of the open and the latest merged PRs.
  stacks: obj({
    data: obj({
      repository: obj({ open: stackNodes, merged: stackNodes }).nullish(),
    }).nullish(),
  }),
  // gh pr view: the factory's poll and merge facts, a merged PR's diff, a PR's checkout (forge-github.ts pr).
  merged: obj({
    state: s,
    headRefOid: z.unknown().optional(),
    mergeCommit: obj({ oid: z.unknown().optional() }).nullish(),
    baseRefName: z.unknown().optional(),
    headRefName: s.nullish(),
    mergedAt: s.nullish(),
    isDraft: b.nullish(),
    mergeable: s.nullish(),
    statusCheckRollup: rollup,
    isCrossRepository: b.nullish(),
  }),
  // gh pr list --head <branch> --state merged: the factory's landed check (factory-release.ts landedOf).
  landed: list(
    obj({
      number: n,
      mergeCommit: obj({ oid: s.nullish() }).nullish(),
      mergedAt: s.nullish(),
      baseRefName: s.nullish(),
      isCrossRepository: b.nullish(),
    }),
  ),
  // gh repo list --json nameWithOwner,isPrivate,updatedAt,description; gh api user; gh api user/orgs (forge.repos on GitHub).
  repos: list(obj({ nameWithOwner: s, isPrivate: b, updatedAt: s.nullish(), description: s.nullish() })),
  user: obj({ login: s }),
  orgs: list(obj({ login: s })),
}
export type GhView = z.infer<typeof gh.view>
