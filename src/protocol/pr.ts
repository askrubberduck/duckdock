// Pull requests, checks and review threads, as a forge's port gives them. Free of zod and node imports: the app bundles
// it.
import type { ForgeKind } from './forge.ts'

// A pull request as pr.list reports it. head/base: branch names; crossRepo: head is in a fork. forge: its project's.
export interface PullRequest {
  number: number
  forge: ForgeKind
  title: string
  url: string
  author: string // login
  head: string
  base: string
  state: 'open' | 'merged' | 'closed'
  draft: boolean
  crossRepo: boolean
  review: 'approved' | 'changes' | 'required' | null
  checks: 'pass' | 'fail' | 'pending' | null // null: no checks
  mergeable: 'clean' | 'blocked' | 'conflict' | 'unknown'
  behind?: true // its base moved on: Update branch (pr.updateBranch) applies
  updatedAt: string // ISO 8601, as gh prints it
  mergedAt?: string
  // GitHub's own stack: its number (an id), this PR's place from the bottom (1) and the stack's size and trunk.
  // Absent: not in one, or a forge or GHES without stacks.
  stack?: { number: number; position: number; size: number; base: string }
}

// One CI check of a PR (a check run or a commit status). duration: from startedAt to completedAt (or now).
export interface PrCheck {
  name: string
  state: 'pass' | 'fail' | 'pending' | 'skipped'
  startedAt?: string // ISO 8601
  completedAt?: string
  url?: string
  unrun?: true // a fail with no result of its own: cancelled, or it waits for someone's approval
  actions?: true // its forge's own CI job: what the log and rerun caps reach (pr.checkLog, pr.rerun)
}

// A GitHub Actions check's run and job, from its url github.com/<owner>/<repo>/actions/runs/<run>[/job/<job>]; an
// Actions job id is its check run id. null: not an Actions check.
export function actionsRun(url: string) {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url)
  return m ? { repo: m[1]!, run: m[2]!, ...(m[3] && { job: m[3] }) } : null
}

// A PR's checks in one word, as pr.list's `checks` (hostd) and a pr.view's verdict (the clients) read them: any failed,
// else any running, else passed (skipped ones pass); none: null.
export const checksSum = (cs: PrCheck[]): PullRequest['checks'] =>
  !cs.length
    ? null
    : cs.some((c) => c.state === 'fail')
      ? 'fail'
      : cs.some((c) => c.state === 'pending')
        ? 'pending'
        : 'pass'

// Whether url names a CI job among a PR's checks, or a GitHub Actions run of one: what pr.checkLog and pr.rerun take
// (hostd's and the mock's). The host's token may reach other repositories, and a client names no job of theirs.
export function isPrJob(checks: PrCheck[], url: string) {
  const a = actionsRun(url)
  return checks.some((c) => {
    if (!c.actions || !c.url) return false
    const b = a && actionsRun(c.url)
    return a ? b?.repo === a.repo && b.run === a.run && (!a.job || b.job === a.job) : c.url === url
  })
}
export const NOT_PR_JOB = 'not a CI job of this PR'

// The checks a pr.rerun reruns (hostd's and the mock's): a job url, that job; a GitHub Actions run url, that run's
// failed jobs; no url, every failed check that reruns (actions).
export function rerunPicks(checks: PrCheck[], url?: string): PrCheck[] {
  if (!url) return checks.filter((c) => c.state === 'fail' && c.actions)
  const a = actionsRun(url)
  return !a
    ? checks.filter((c) => c.url === url) // another forge's check: that one
    : checks.filter((c) => {
        const b = c.url ? actionsRun(c.url) : null
        return !!b && b.repo === a.repo && b.run === a.run && (a.job ? b.job === a.job : c.state === 'fail')
      })
}

// A PR's comment or submitted review, as pr.view lists them (newest first). review: the review's verdict. id: its
// GraphQL node id (a comment's: pr.noteEdit, pr.noteDelete).
export interface PrNote {
  kind: 'comment' | 'review'
  id: string
  author: string // login
  at: string // ISO 8601
  body: string
  review?: 'approved' | 'changes' | 'commented'
}
// A PR's commit, oldest first; headline: its message's first line.
export interface PrCommit {
  sha: string
  headline: string
  author: string // login, else the git author's name
  at: string // ISO 8601
}
interface PrFile {
  path: string
  added: number
  removed: number
}
// A review thread on a line of the diff (pr.reply, pr.resolve by id). hunk: the diff around its line, as GitHub gives it.
export interface PrThread {
  id: string
  path: string
  line?: number
  hunk: string
  resolved: boolean
  outdated: boolean
  comments: { id: string; author: string; at: string; body: string }[]
}
// A reviewer and the state of their latest review; requested: asked, not reviewed yet.
export interface PrReviewer {
  login: string
  state: 'approved' | 'changes' | 'commented' | 'requested'
}
// pr.view's answer. viewer: gh's own login (whose notes are "mine"). A failure: error, the rest empty.
export interface PrDetail {
  title: string
  author: string
  createdAt: string
  body: string
  labels: { name: string; color: string }[] // color: hex without #
  reviewers: PrReviewer[]
  checks: PrCheck[]
  notes: PrNote[]
  threads: PrThread[]
  commits: PrCommit[]
  files: PrFile[]
  viewer: string
  error?: string
  fetchedAt: number
}
