// GitHub through the host's `gh`: its own login, or GH_TOKEN in the host env. No token is read or sent here.
import { homedir } from 'node:os'

import { gh as GH, type GhCheck, type GhPr, type GhReviews, type GhView } from '../external-gh-schema.ts'
import { logTail } from '../forge-rest.ts'
import type { ForgeCx, ForgePort } from '../forges.ts'
import {
  actionsRun,
  checksSum,
  type FactoryReview,
  HostError,
  type PrCheck,
  type PrDetail,
  type PrNote,
  type PrReviewer,
  type PullRequest,
  type Result,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { checkBranch, GIT_SHA, git, gitLimits, hasRef, netEnv, refSha, symRef, tryGit } from './git.ts'
import { runFile } from './proc.ts'

const ghLimits = { timeoutMs: 30_000 }

// stdout, else an error saying what to do on this host (kind gh: no gh, no login). env: the host env layer, secrets
// resolved.
export async function gh(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = ghLimits.timeoutMs,
  stdin?: string,
): Promise<string> {
  const { code, stdout, stderr } = await runFile(['gh', ...args], { cwd, env, timeoutMs, stdin })
  if (code === 0) return stdout
  if (code === 127) throw new HostError('gh', 'gh not found on this host; install GitHub CLI')
  if (code === 4 || /gh auth login|not logged in/i.test(stderr))
    throw new HostError('gh', 'gh is not logged in; run `gh auth login` on this host')
  // The first line untrimmed: callers redact it, and a trim first could cut a secret's edge off its match. The whole
  // stderr rides along unredacted, for a caller that reads gh's answer out of it.
  throw Object.assign(
    new Error(
      stderr.split('\n').find((l) => l.trim())
        || (code === null ? `gh: no answer within ${timeoutMs / 1000} s` : `gh ${args[0]}: exit ${code}`),
    ),
    { stderr },
  )
}

// statusCheckRollup holds CheckRuns (status, conclusion) and StatusContexts (state).
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])

const UNRUN = new Set(['CANCELLED', 'ACTION_REQUIRED'])

// Links from GitHub go to a browser: http(s) only.
const web = (u: unknown) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : undefined)

// gh's rollup entries: CheckRun {name, status, conclusion, startedAt, completedAt, detailsUrl}, StatusContext
// {context, state, startedAt, targetUrl}. A cancelled run that ran again is left out: it stays
// in the rollup beside the new one. No other is: two runs of one name may be of two events, and gh names no event.
export function checkList(rollup: GhCheck[] | null | undefined): PrCheck[] {
  const all = rollup ?? [],
    redone = (c: GhCheck) =>
      c.conclusion === 'CANCELLED'
      && !!c.workflowName
      && all.some(
        (x) => x.workflowName === c.workflowName && x.name === c.name && (x.startedAt ?? '') > (c.startedAt ?? ''),
      )
  return all.flatMap((c) => {
    if (redone(c)) return []
    const s = c.state ?? (c.status && c.status !== 'COMPLETED' ? 'PENDING' : (c.conclusion ?? ''))
    const state: PrCheck['state'] = FAILED.has(s)
      ? 'fail'
      : s === 'PENDING' || s === 'EXPECTED'
        ? 'pending'
        : s === 'SKIPPED' || s === 'NEUTRAL'
          ? 'skipped'
          : 'pass'
    const url = web(c.detailsUrl) ?? web(c.targetUrl)
    return {
      name: c.name ?? c.context ?? '',
      state,
      ...(UNRUN.has(s) && { unrun: true as const }),
      ...(c.startedAt && { startedAt: c.startedAt }),
      ...(c.completedAt && !c.completedAt.startsWith('0001') && { completedAt: c.completedAt }),
      ...(url && { url }),
      ...(url && actionsRun(url) && { actions: true as const }),
    }
  })
}

// A PR's comments and submitted reviews, newest first. Pending and dismissed reviews drop, and so do bodiless
// COMMENTED reviews: GitHub makes one for each inline thread, and the thread is not a note.
const NOTE: Record<string, PrNote['review']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  COMMENTED: 'commented',
}
function noteList(j: GhView): PrNote[] {
  return [
    ...(j.comments ?? []).map((c): PrNote => ({
      kind: 'comment',
      id: c.id ?? '',
      author: c.author?.login ?? '',
      at: c.createdAt ?? '',
      body: c.body ?? '',
    })),
    ...(j.reviews ?? []).flatMap((r): PrNote[] => {
      const review = NOTE[r.state ?? '']
      return review && (review !== 'commented' || r.body?.trim())
        ? [
            {
              kind: 'review',
              id: r.id ?? '',
              author: r.author?.login ?? '',
              at: r.submittedAt ?? '',
              body: r.body ?? '',
              review,
            },
          ]
        : []
    }),
  ].sort((a, b) => b.at.localeCompare(a.at))
}

// Repos outside any project: gh runs in the home dir. A clone or a push may take long, and never prompts.
const LONG = 10 * 60_000

// The login, then the orgs gh may read: without the read:org scope that read fails, and the login stands alone.
export async function repoOwners(env: Record<string, string>) {
  const me = parse(GH.user, JSON.parse(await gh(homedir(), ['api', 'user'], env)), 'gh api user').login
  const orgs = await gh(homedir(), ['api', 'user/orgs'], env).then(
    (o) => parse(GH.orgs, JSON.parse(o), 'gh api user/orgs').map((x) => x.login),
    (e: unknown) => {
      if (e instanceof HostError) throw e
      return []
    },
  )
  return [me, ...orgs.filter((o) => o !== me)]
}

export async function repoList(env: Record<string, string>, owner: string): Promise<Result<'forge.repos'>['repos']> {
  const out = await gh(
    homedir(),
    ['repo', 'list', owner, '--limit', '200', '--json', 'nameWithOwner,isPrivate,updatedAt,description'],
    env,
  )
  return parse(GH.repos, JSON.parse(out), 'gh repo list').map((r) => ({
    name: r.nameWithOwner,
    source: r.nameWithOwner,
    private: r.isPrivate,
    updatedAt: r.updatedAt ?? '',
    description: r.description ?? '',
  }))
}

// gh's own text for a repo it cannot see: missing, or private to another login.
export const repoMissing = (env: Record<string, string>, repo: string) =>
  gh(homedir(), ['repo', 'view', repo, '--json', 'name'], env).then(
    () => false,
    (e: Error & { stderr?: string }) => {
      if (/Could not resolve to a Repository/i.test(e.stderr ?? '')) return true
      throw e
    },
  )

export const repoClone = (env: Record<string, string>, repo: string, dir: string) =>
  gh(homedir(), ['repo', 'clone', repo, dir], netEnv(env), LONG)

// A private repo from dir, its origin set and pushed; its URL as gh prints it.
export async function repoCreate(env: Record<string, string>, repo: string, dir: string) {
  const out = await gh(
    dir,
    ['repo', 'create', repo, '--private', `--source=${dir}`, '--remote=origin', '--push'],
    netEnv(env),
    LONG,
  )
  return /https:\/\/\S+/.exec(out)?.[0] ?? `https://github.com/${repo}`
}

// A PR's review threads (thread: its first comment's hunk) and gh's own login. ponytail: the first 100 threads and
// 100 comments of each; page when a PR has more.
const THREADS =
  'query($owner:String!,$name:String!,$n:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$n){'
  + 'reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:100){nodes{id author{login} createdAt body diffHunk}}}}}}}'
const VIEW =
  'title,author,createdAt,body,labels,reviewRequests,latestReviews,statusCheckRollup,comments,reviews,commits,files'
export async function viewPr(
  cwd: string,
  n: number,
  env: Record<string, string>,
): Promise<Omit<PrDetail, 'fetchedAt'>> {
  const [view, threads] = await Promise.all([
    gh(cwd, ['pr', 'view', String(n), '--json', VIEW], env),
    // threads and viewer only: a token that cannot read them (an App's) still shows the PR, with no threads
    gh(
      cwd,
      ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `n=${n}`, '-f', `query=${THREADS}`],
      env,
    ).catch(() => '{"data":{}}'),
  ])
  const j = parse(GH.view, JSON.parse(view), 'gh pr view')
  const t = parse(GH.threads, JSON.parse(threads), 'gh api graphql').data
  // Each login's latest review; a request (asked again after a review, too) reads requested.
  const reviewers = new Map<string, PrReviewer['state']>()
  for (const r of j.latestReviews ?? []) {
    const state = NOTE[r.state ?? '']
    if (state && r.author?.login) reviewers.set(r.author.login, state)
  }
  for (const r of j.reviewRequests ?? []) {
    const login = r.login ?? r.name
    if (login) reviewers.set(login, 'requested')
  }
  return {
    title: j.title ?? '',
    author: j.author?.login ?? '',
    createdAt: j.createdAt ?? '',
    body: j.body ?? '',
    labels: (j.labels ?? []).map((l) => ({ name: l.name, color: l.color ?? '' })),
    reviewers: [...reviewers].map(([login, state]) => ({ login, state })),
    checks: checkList(j.statusCheckRollup),
    notes: noteList(j),
    threads: (t?.repository?.pullRequest?.reviewThreads?.nodes ?? []).map((x) => {
      const cs = x.comments?.nodes ?? []
      return {
        id: x.id,
        path: x.path ?? '',
        ...(typeof x.line === 'number' && { line: x.line }),
        hunk: cs[0]?.diffHunk ?? '',
        resolved: !!x.isResolved,
        outdated: !!x.isOutdated,
        comments: cs.map((c) => ({
          id: c.id,
          author: c.author?.login ?? '',
          at: c.createdAt ?? '',
          body: c.body ?? '',
        })),
      }
    }),
    commits: (j.commits ?? []).map((c) => ({
      sha: c.oid,
      headline: c.messageHeadline ?? '',
      author: c.authors?.[0]?.login || c.authors?.[0]?.name || '',
      at: c.committedDate ?? '',
    })),
    files: (j.files ?? []).map((f) => ({ path: f.path, added: f.additions ?? 0, removed: f.deletions ?? 0 })),
    viewer: t?.viewer?.login ?? '',
  }
}

// A PR's checks alone (pr.rerun's fresh read).
export async function prChecks(cwd: string, n: number, env: Record<string, string>) {
  const j = parse(
    GH.view,
    JSON.parse(await gh(cwd, ['pr', 'view', String(n), '--json', 'statusCheckRollup'], env)),
    'gh pr view',
  )
  return checkList(j.statusCheckRollup)
}

// The last 8 lines of a failed Actions check's log, all: the last 60 of its whole log; url: its detailsUrl, github.com/<owner>/<repo>/actions/runs/<run>[/job/<job>].
export async function checkLog(cwd: string, url: string, env: Record<string, string>, all?: boolean) {
  const a = actionsRun(url)
  if (!a) throw new Error('not a GitHub Actions check')
  const out = await gh(
    cwd,
    ['run', 'view', ...(a.job ? ['--job', a.job] : [a.run]), '-R', a.repo, all ? '--log' : '--log-failed'],
    env,
  )
  return logTail('gh', out, all)
}

// An Actions check run again: its job, or, by a run url, its run's failed jobs.
export async function rerunCheck(cwd: string, url: string, env: Record<string, string>) {
  const a = actionsRun(url)
  if (!a) throw new Error('not a GitHub Actions check')
  await gh(cwd, ['run', 'rerun', ...(a.job ? ['--job', a.job] : [a.run, '--failed']), '-R', a.repo], env)
}

// A PR's reviews and their threads (the first comment's review owns a thread), as factory.reviews' rounds less their
// changed paths. ponytail: the first 50 reviews and 100 threads; page when a PR has more.
const REVIEWS =
  'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){'
  + 'reviews(first:50){nodes{id url state submittedAt author{login} commit{oid}}}'
  + 'reviewThreads(first:100){nodes{isResolved isOutdated path line originalLine comments(first:1){nodes{body url pullRequestReview{id}}}}}}}}'
const VERDICT: Record<string, FactoryReview['verdict']> = {
  APPROVED: 'approve',
  CHANGES_REQUESTED: 'changes',
  COMMENTED: 'comment',
}
export function reviewRounds(j: GhReviews): Omit<FactoryReview, 'changed'>[] {
  const pr = j.data?.repository?.pullRequest,
    threads = pr?.reviewThreads?.nodes ?? []
  const sha = (x: unknown) => (typeof x === 'string' && GIT_SHA.test(x) ? x : null)
  return (pr?.reviews?.nodes ?? [])
    .flatMap((r) => (VERDICT[r.state ?? ''] ? [{ ...r, verdict: VERDICT[r.state ?? '']! }] : []))
    .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)))
    .map((r, n) => ({
      round: n + 1,
      reviewer: r.author?.login ?? '?',
      sha: sha(r.commit?.oid),
      verdict: r.verdict,
      ts: Date.parse(r.submittedAt ?? '') || 0,
      url: web(r.url) ?? null,
      findings: threads.flatMap((x) => {
        const c = x.comments?.nodes?.[0],
          line = x.line ?? x.originalLine
        return c && c.pullRequestReview?.id === r.id
          ? [
              {
                path: x.path ?? '',
                line: typeof line === 'number' ? line : null,
                text: (c.body ?? '').trim(),
                status: x.isOutdated ? ('fixed' as const) : x.isResolved ? ('declined' as const) : ('open' as const),
                url: web(c.url) ?? null,
              },
            ]
          : []
      }),
    }))
}
export async function prReviews(cwd: string, n: number, env: Record<string, string>) {
  return reviewRounds(
    parse(
      GH.reviews,
      JSON.parse(
        await gh(
          cwd,
          ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `n=${n}`, '-f', `query=${REVIEWS}`],
          env,
        ),
      ),
      'gh api graphql',
    ),
  )
}

// What stands in a PR's merge by rule (factory.ts mergeWait M4): its unresolved review threads, and the commits its
// changes-requested reviews were on. ponytail: the first 100 of each; page when a PR has more.
const OPEN_REVIEW =
  'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){'
  + 'reviews(last:100,states:CHANGES_REQUESTED){nodes{commit{oid}}} reviewThreads(first:100){nodes{isResolved}}}}}'
export async function prOpenReview(cwd: string, n: number, env: Record<string, string>) {
  const pr = parse(
    GH.openReview,
    JSON.parse(
      await gh(
        cwd,
        ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `n=${n}`, '-f', `query=${OPEN_REVIEW}`],
        env,
      ),
    ),
    'gh api graphql',
  ).data?.repository?.pullRequest
  if (!pr) throw new Error('gh api graphql: no pull request in the answer')
  return {
    unresolved: (pr.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved).length,
    changes: (pr.reviews?.nodes ?? []).map((r) => r.commit?.oid ?? ''),
  }
}

const REVIEW: Record<string, PullRequest['review']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'required',
}
const MERGE: Record<string, PullRequest['mergeable']> = {
  CLEAN: 'clean',
  HAS_HOOKS: 'clean',
  UNSTABLE: 'blocked',
  BLOCKED: 'blocked',
  BEHIND: 'blocked',
  DRAFT: 'blocked',
  DIRTY: 'conflict',
}

const toPr = (j: GhPr, state: PullRequest['state']): PullRequest => ({
  number: j.number,
  forge: 'github',
  title: j.title ?? '',
  url: web(j.url) ?? '',
  author: j.author?.login ?? '',
  head: j.headRefName,
  base: j.baseRefName,
  state,
  draft: !!j.isDraft,
  crossRepo: !!j.isCrossRepository,
  review: REVIEW[j.reviewDecision ?? ''] ?? null,
  checks: checksSum(checkList(j.statusCheckRollup)),
  mergeable: MERGE[j.mergeStateStatus ?? ''] ?? 'unknown',
  ...(j.mergeStateStatus === 'BEHIND' && { behind: true as const }),
  updatedAt: j.updatedAt ?? '',
  ...(j.mergedAt && { mergedAt: j.mergedAt }),
})

const OPEN =
  'number,title,url,author,headRefName,baseRefName,isDraft,isCrossRepository,reviewDecision,statusCheckRollup,mergeStateStatus,updatedAt'
const MERGED = 'number,title,url,author,headRefName,baseRefName,isCrossRepository,updatedAt,mergedAt'

// GitHub's stacks of the PRs pr.list reads, in gh pr list's order (newest first).
const STACK = 'nodes{number stackEntry{position stack{number size baseRefName}}}'
const STACKS =
  'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){'
  + `open:pullRequests(states:OPEN,first:100,orderBy:{field:CREATED_AT,direction:DESC}){${STACK}} `
  + `merged:pullRequests(states:MERGED,first:20,orderBy:{field:CREATED_AT,direction:DESC}){${STACK}}}}`

// Open PRs, then the latest merged ones (for badges and auto-archive), each with its GitHub stack. A failed stack read
// (GHES without stacks: undefinedField) leaves the PRs without one.
export async function listPrs(cwd: string, env: Record<string, string>): Promise<PullRequest[]> {
  const [open, merged, stacks] = await Promise.all([
    gh(cwd, ['pr', 'list', '--state', 'open', '--limit', '100', '--json', OPEN], env),
    gh(cwd, ['pr', 'list', '--state', 'merged', '--limit', '20', '--json', MERGED], env),
    gh(cwd, ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${STACKS}`], env, 10_000)
      .then((o) => parse(GH.stacks, JSON.parse(o), 'gh api graphql').data?.repository)
      .catch(() => null),
  ])
  const stackOf = new Map(
    [...(stacks?.open?.nodes ?? []), ...(stacks?.merged?.nodes ?? [])].flatMap((x) => {
      const st = x.stackEntry?.stack
      return x.stackEntry && st
        ? [
            [
              x.number,
              { number: st.number, position: x.stackEntry.position, size: st.size, base: st.baseRefName },
            ] as const,
          ]
        : []
    }),
  )
  const withStack = (p: PullRequest): PullRequest => {
    const st = stackOf.get(p.number)
    return st ? { ...p, stack: st } : p
  }
  return [
    ...parse(GH.prs, JSON.parse(open), 'gh pr list').map((j) => withStack(toPr(j, 'open'))),
    ...parse(GH.prs, JSON.parse(merged), 'gh pr list').map((j) => withStack(toPr(j, 'merged'))),
  ]
}

// A merged PR's head and merge commit, both fetched here when missing; refused unless merged. The forge's answer is
// kept: a merged PR never changes.
const merged = new Map<string, { head: string; merge: string; base: string; branch: string | null }>()
// cx: the project's forge context in its checkout (settings.forge); o: its remote.
export async function mergedPr(f: ForgePort, cx: ForgeCx, n: number, o: string) {
  const repo = cx.cwd,
    env = cx.env
  const key = `${repo}#${o}#${n}`
  let m = merged.get(key)
  if (!m) {
    const v = await f.pr(cx, String(n), 'merged')
    if (v.state !== 'merged') throw new Error(`PR #${n} is ${v.state}, not merged`)
    const sha = (x: unknown) => (typeof x === 'string' && GIT_SHA.test(x) ? x : null)
    const head = sha(v.headSha),
      merge = sha(v.mergeSha)
    if (!head || !merge) throw new Error(`PR #${n}: gh gave no head or merge commit`)
    merged.set(key, (m = { head, merge, base: await checkBranch(repo, v.base), branch: v.head }))
  }
  const net = netEnv(env)
  const has = async (c: string) =>
    await git(repo, ['cat-file', '-e', `${c}^{commit}`]).then(
      () => true,
      () => false,
    )
  // its ref (a branch since deleted, a forge with none): then the head itself, by sha
  if (!(await has(m.head)))
    await git(repo, ['fetch', '-q', o, f.refspec(n, m.branch)], net).catch(() =>
      git(repo, ['fetch', '-q', o, m.head], net),
    )
  if (!(await has(m.merge))) {
    // The base branch may be gone from o (or moved off the merge); then the merge commit itself, by sha.
    await git(repo, ['fetch', '-q', o, `+refs/heads/${m.base}:refs/remotes/${o}/${m.base}`], net).catch(() => {})
    if (!(await has(m.merge))) await git(repo, ['fetch', '-q', o, m.merge], net)
  }
  return m
}

// What workspace.create and workspace.switch check out. startRef: the branch is new, created from startRef and
// tracking it. prBase: the PR's base branch, fetched to <remote>/<prBase>. base: a new branch cut from <remote>/<base>
// (startRef), tracking nothing: a plain push must not go to the base. occupied: the worktree dir that has the
// branch checked out already. The remote is the project's (o, settings.remote).
interface Target {
  branch: string
  startRef?: string
  prBase?: string
  base?: string
  occupied?: string
}

// o's branch a new worktree starts from, fetched (offline: as last fetched): want, else o/HEAD's, else main or master;
// undefined without o. want missing on o is an error, not a silent cut from HEAD.
async function remoteBase(
  repo: string,
  o: string,
  want: string | undefined,
  fetch: (src: string, dst: string) => Promise<unknown>,
) {
  if (!want && (await tryGit(repo, ['remote', 'get-url', o])) === null) return undefined
  const def = (await symRef(repo, `refs/remotes/${o}/HEAD`))?.slice(`refs/remotes/${o}/`.length)
  const names = want ? [await checkBranch(repo, want)] : [...new Set([def, 'main', 'master'].filter((n) => !!n))]
  for (const n of names as string[]) {
    // git's own text: the remote has no such branch, so a ref left from an earlier fetch is a dead one. Any other
    // failure (offline) keeps it.
    const gone = await fetch(`refs/heads/${n}`, `refs/remotes/${o}/${n}`).then(
      () => false,
      (e: Error) => /couldn't find remote ref/i.test(String(e?.message ?? e)),
    )
    if (!gone && (await hasRef(repo, `refs/remotes/${o}/${n}`))) return n
  }
  if (want) throw new Error(`base branch ${want} is not on ${o}`)
  return undefined
}

// cx: the project's forge context in its checkout (settings.forge), asked only for a PR; o: the project's remote. cut:
// a new branch starts at o's base (remoteBase), base: the project's choice.
export async function resolveTarget(
  f: ForgePort,
  cx: ForgeCx,
  t: { branch?: string; pr?: number; cut?: boolean; base?: string },
  o: string,
): Promise<Target> {
  const repo = cx.cwd,
    env = () => cx.env
  // With the host's credentials, never a prompt, capped: a create waits on it.
  const fetch = (src: string, dst: string) =>
    git(repo, ['fetch', '-q', o, `+${src}:${dst}`], { ...netEnv(env()), LC_ALL: 'C' }, gitLimits.callMs) // remoteBase reads git's English
  let r: Target
  if (t.pr !== undefined) {
    const n = t.pr
    const v = await f.pr(cx, String(n), 'target')
    if (v.state !== 'open') throw new Error(`PR #${n} is ${v.state}`)
    const head = await checkBranch(repo, v.head)
    const base = await checkBranch(repo, v.base)
    await fetch(`refs/heads/${base}`, `refs/remotes/${o}/${base}`)
    if (v.crossRepo) {
      r = { branch: `pr/${n}`, prBase: base }
      const ref = `refs/heads/pr/${n}`,
        sha = v.headSha
      if (!(await hasRef(repo, ref))) {
        await git(repo, ['fetch', '-q', o, `${f.refspec(n, head)}:${ref}`], netEnv(env())).catch((e: unknown) => {
          if (!sha) throw e
        })
        // A forge with no PR refs fetches a fork's head by its branch name, which on o may be another branch: the head
        // by its sha then, else none.
        if (sha && (await refSha(repo, ref)) !== sha)
          await git(repo, ['fetch', '-q', o, sha], netEnv(env()))
            .then(() => git(repo, ['update-ref', ref, sha]))
            .catch(async (e: Error) => {
              await tryGit(repo, ['update-ref', '-d', ref])
              throw new Error(`PR #${n}'s head ${sha.slice(0, 12)} is not on ${o}: ${e.message}`)
            })
      }
    } else {
      r = { branch: head, prBase: base }
      if (!(await hasRef(repo, `refs/heads/${head}`))) {
        await fetch(`refs/heads/${head}`, `refs/remotes/${o}/${head}`)
        r.startRef = `${o}/${head}`
      }
    }
  } else {
    r = { branch: await checkBranch(repo, t.branch) }
    // Only on o: refreshed (offline: as last fetched) and tracked. Nowhere and cut: from o's base.
    const local = await hasRef(repo, `refs/heads/${r.branch}`)
    if (!local && (await hasRef(repo, `refs/remotes/${o}/${r.branch}`))) {
      await fetch(`refs/heads/${r.branch}`, `refs/remotes/${o}/${r.branch}`).catch(() => {})
      r.startRef = `${o}/${r.branch}`
    } else if (!local && t.cut) {
      const base = await remoteBase(repo, o, t.base, fetch)
      if (base) r = { ...r, base, startRef: `${o}/${base}` }
    }
  }
  // "worktree <dir>\nHEAD <sha>\nbranch refs/heads/<b>" per worktree, blank-line separated.
  for (const block of (await git(repo, ['worktree', 'list', '--porcelain'])).split('\n\n')) {
    const lines = block.split('\n')
    if (lines.includes(`branch refs/heads/${r.branch}`)) r.occupied = lines[0]!.slice('worktree '.length)
  }
  return r
}
