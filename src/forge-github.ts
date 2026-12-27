// GitHub and GHES through the host's `gh` (src/hostd/gh.ts): its own login, or GH_TOKEN in the host env.
import { gh as GH, type GhWritten } from './external-gh-schema.ts'
import type { ForgeCx, ForgePort, ForgePr, PrNeed } from './forges.ts'
import {
  checkList,
  checkLog,
  gh,
  listPrs,
  prChecks,
  prOpenReview,
  prReviews,
  repoClone,
  repoCreate,
  repoList,
  repoMissing,
  repoOwners,
  rerunCheck,
  viewPr,
} from './hostd/gh.ts'
import { runFile } from './hostd/proc.ts'
import { actionsRun, type ForgeItem, FORGES, type ItemKind } from './protocol.ts'
import { parse } from './settings-schema.ts'

// gh's --repo: the approved repository, whatever gh's default, for a pinned call.
const on = (cx: ForgeCx) => (cx.pin && cx.repo ? ['--repo', cx.repo] : [])
// gh's GH_REPO off origin, or on a pinned call: every gh command, and gh api's {owner}/{repo}, on the approved
// repository, not gh's own pick among the remotes.
const envOf = (cx: ForgeCx) => (cx.repo && (!cx.onOrigin || cx.pin) ? { ...cx.env, GH_REPO: cx.repo } : cx.env)
const run = (cx: ForgeCx, args: string[], stdin?: string) => gh(cx.cwd, args, envOf(cx), undefined, stdin)
// A GraphQL mutation; its variables go on stdin, as a body may be too long for an argument.
const gql = (cx: ForgeCx, query: string, variables: Record<string, string>) =>
  run(cx, ['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables })).then(() => {})
const POLL = 'state,mergeCommit,mergedAt,baseRefName,headRefName,headRefOid'
const FIELDS: Record<PrNeed, string> = {
  state: 'state,headRefName',
  merged: 'state,headRefOid,mergeCommit,baseRefName,headRefName',
  target: 'headRefName,baseRefName,isCrossRepository,state',
  poll: POLL,
  merge: `${POLL},isDraft,mergeable,statusCheckRollup`,
}
const STATE: Record<string, ForgePr['state']> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' }
const MERGEABLE: Record<string, ForgePr['mergeable']> = {
  MERGEABLE: 'mergeable',
  CONFLICTING: 'conflicting',
  UNKNOWN: 'unknown',
}
const str = (x: unknown) => (typeof x === 'string' ? x : null)

// The repository's last changed items: one query of a few points of the 5000 an hour.
const WRITTEN =
  'number title url body createdAt updatedAt state author{login} labels(first:20){nodes{name}} timelineItems(last:10,itemTypes:[LABELED_EVENT]){nodes{... on LabeledEvent{createdAt label{name}}}}'
const LAST = 'first:100,orderBy:{field:UPDATED_AT,direction:DESC}'
const RECENT: Record<ItemKind, string> = {
  pr: `pullRequests(${LAST}){nodes{${WRITTEN} isDraft mergedAt headRefName headRefOid baseRefName isCrossRepository headRepositoryOwner{login} reviewRequests(first:20){nodes{requestedReviewer{... on User{login}}}} statusCheckRollup{contexts(first:1){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}`,
  issue: `issues(${LAST}){nodes{${WRITTEN}}}`,
  release:
    'releases(first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName name url description isDraft createdAt publishedAt updatedAt author{login}}}',
}
const WRITES = new Set(['ADMIN', 'MAINTAIN', 'WRITE'])
const GOING = new Set(['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED'])
const BROKEN = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE']) // a cancelled run did not fail
async function recent(cx: ForgeCx, kind: ItemKind): Promise<ForgeItem[]> {
  const host = cx.repo?.split('/')[0] ?? '',
    at = host && host !== 'github.com' ? ['--hostname', host] : [] // gh api asks github.com, whatever GH_REPO says
  const ask = async (what: string): Promise<unknown> => {
    const query = `query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){viewerPermission ${what}}}`
    return JSON.parse(
      await run(cx, ['api', 'graphql', ...at, '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${query}`]),
    )
  }
  const answer = await ask(RECENT[kind])
  // Those of the authors who may write. GitHub tells it only to one who may write too, and not to each token: for another
  // there are none. authorAssociation does not tell it: a reader can be a MEMBER, a writer a CONTRIBUTOR.
  const writers = async (all: GhWritten[], own: string | null | undefined) => {
    const logins = [...new Set(all.flatMap((x) => x.author?.login || []))] // an empty one would match anybody
    if (!logins.length || !WRITES.has(own ?? '')) return new Set<string>()
    const each = logins.map(
      (l, i) => `a${i}:collaborators(login:${JSON.stringify(l)},first:1){edges{permission node{login}}}`,
    )
    const roles = await ask(each.join(' ')).catch((e: Error) => {
      if (/do not have permission|not accessible by/i.test(e.message)) return null
      throw e
    })
    if (!roles) return new Set<string>()
    const { repository } = parse(GH.writers, roles, 'gh api graphql').data
    return new Set(
      Object.values(repository).flatMap((x) =>
        x && typeof x === 'object'
          ? (x.edges ?? []).flatMap((e) => (WRITES.has(e.permission) ? e.node.login : []))
          : [],
      ),
    )
  }
  const base = (x: GhWritten, me: string, team: Set<string>) => ({
    id: String(x.number),
    title: x.title,
    url: x.url,
    body: x.body ?? '',
    author: x.author?.login ?? '',
    me: x.author?.login === me,
    team: team.has(x.author?.login ?? ''),
    labels: x.labels?.nodes.map((l) => l.name) ?? [],
    labeled: Object.fromEntries(
      x.timelineItems?.nodes.map((e) => [e.label.name.toLowerCase(), Date.parse(e.createdAt)]) ?? [],
    ),
    open: x.state === 'OPEN',
    at: Date.parse(x.createdAt),
    updated: Date.parse(x.updatedAt),
  })
  if (kind === 'issue') {
    const { viewer, repository } = parse(GH.recentIssues, answer, 'gh api graphql').data
    const team = await writers(repository.issues.nodes, repository.viewerPermission)
    return repository.issues.nodes.map((x) => ({ kind, ...base(x, viewer.login, team) }))
  }
  if (kind === 'release') {
    const { viewer, repository } = parse(GH.recentReleases, answer, 'gh api graphql').data
    return repository.releases.nodes
      .filter((x) => !x.isDraft)
      .map((x) => ({
        kind,
        id: x.tagName,
        title: x.name || x.tagName,
        url: x.url,
        body: x.description ?? '',
        author: x.author?.login ?? '',
        me: x.author?.login === viewer.login,
        team: true,
        labels: [],
        open: true,
        at: Date.parse(x.publishedAt ?? x.createdAt),
        updated: Date.parse(x.updatedAt),
      }))
  }
  const { viewer, repository } = parse(GH.recentPrs, answer, 'gh api graphql').data
  const team = await writers(repository.pullRequests.nodes, repository.viewerPermission)
  return repository.pullRequests.nodes.map((x) => {
    const c = x.statusCheckRollup?.contexts,
      states = [...(c?.checkRunCountsByState ?? []), ...(c?.statusContextCountsByState ?? [])]
        .filter((y) => y.count)
        .map((y) => y.state)
    return {
      kind,
      ...base(x, viewer.login, team),
      pr: {
        head: x.headRefName,
        base: x.baseRefName,
        sha: x.headRefOid,
        crossRepo: x.isCrossRepository,
        own: !x.isCrossRepository || (!!x.author?.login && x.headRepositoryOwner?.login === x.author.login),
        draft: x.isDraft,
        asked: !!x.reviewRequests?.nodes.some((r) => r.requestedReviewer?.login === viewer.login),
        failed: states.some((y) => BROKEN.has(y)) && !states.some((y) => GOING.has(y)),
        ...(x.mergedAt && { merged: Date.parse(x.mergedAt) }),
      },
    }
  })
}

export const githubForge: ForgePort = {
  kind: 'github',
  caps: FORGES.github.caps,
  list: (cx) => listPrs(cx.cwd, envOf(cx)),
  view: (cx, n) => viewPr(cx.cwd, n, envOf(cx)),
  async pr(cx, pr, need) {
    const v = parse(GH.merged, JSON.parse(await run(cx, ['pr', 'view', pr, '--json', FIELDS[need]])), 'gh pr view')
    return {
      state: STATE[v.state] ?? 'closed',
      head: v.headRefName ?? null,
      headSha: str(v.headRefOid),
      base: str(v.baseRefName),
      mergeSha: str(v.mergeCommit?.oid),
      mergedAt: v.mergedAt ?? null,
      draft: v.isDraft ?? null,
      mergeable: v.mergeable ? (MERGEABLE[v.mergeable] ?? 'unknown') : null,
      crossRepo: !!v.isCrossRepository,
      checks: checkList(v.statusCheckRollup),
    }
  },
  async landed(cx, head) {
    const out = await run(cx, [
      'pr',
      'list',
      '--head',
      head,
      '--state',
      'merged',
      '--json',
      'number,mergeCommit,mergedAt,baseRefName,isCrossRepository',
      ...on(cx),
    ])
    return parse(GH.landed, JSON.parse(out), 'gh pr list').map((p) => ({
      number: p.number,
      mergeSha: p.mergeCommit?.oid ?? null,
      mergedAt: p.mergedAt ?? null,
      base: p.baseRefName ?? null,
      crossRepo: !!p.isCrossRepository,
    }))
  },
  checks: (cx, n) => prChecks(cx.cwd, n, envOf(cx)),
  checkLog: (cx, url, all) => checkLog(cx.cwd, url, envOf(cx), all),
  rerun: (cx, url) => rerunCheck(cx.cwd, url, envOf(cx)),
  // An Actions run's failed jobs, once a run.
  async rerunFailed(cx, picked, done) {
    const jobs = picked.flatMap((c) => {
      const a = c.url ? actionsRun(c.url) : null
      return a ? [{ a, c }] : []
    })
    for (const group of Map.groupBy(jobs, ({ a }) => `${a.repo}#${a.run}`).values()) {
      const { a } = group[0]!
      await run(cx, ['run', 'rerun', a.run, '--failed', '-R', a.repo])
      done(group.map(({ c }) => c))
    }
  },
  // Its URL is the one gh names after "already exists:", never looked up: a lookup by branch name can find a fork's or
  // another base's.
  // verbose: with several commits too, the PR's text has their whole messages, which its reviewer judged.
  async create(cx, head) {
    const out = await run(cx, ['pr', 'create', '--draft', '--fill-verbose', '--head', head, ...on(cx)]).catch((e) => {
      const url = /already exists:\s*\n\s*(https:\/\/\S+)/.exec(e?.stderr ?? '')?.[1]
      if (!url) throw e
      return url
    })
    return out.trim().split('\n').findLast(Boolean)
  },
  edit: (cx, n, e) =>
    run(
      cx,
      [
        'pr',
        'edit',
        String(n),
        ...(e.title !== undefined ? ['--title', e.title] : []),
        ...(e.body !== undefined ? ['--body-file', '-'] : []),
        ...(e.base !== undefined ? ['--base', e.base] : []),
      ],
      e.body,
    ).then(() => {}),
  ready: (cx, pr) => run(cx, ['pr', 'ready', pr]).then(() => {}),
  close: (cx, pr, comment) =>
    run(cx, ['pr', 'close', pr, ...(comment === undefined ? [] : ['--comment', comment])]).then(() => {}),
  updateBranch: (cx, pr) => run(cx, ['pr', 'update-branch', pr, ...on(cx)]).then(() => {}),
  // gh-stack reads a bare number as a stack's first, then a PR's; GitHub numbers stacks from the issues' and PRs'
  // counter (stack 1515 sits between PRs 1514 and 1516), so a PR's number names no stack.
  merge: (cx, pr, o) =>
    run(
      cx,
      o.stack
        ? ['stack', 'merge', pr, '--yes', ...(o.squash ? ['--squash'] : [])]
        : [
            'pr',
            'merge',
            pr,
            ...(o.squash ? ['--squash'] : []),
            ...(o.sha ? ['--match-head-commit', o.sha] : []),
            ...(o.admin ? ['--admin'] : []),
            ...on(cx),
          ],
    ).then(
      () => {},
      (e: Error) => {
        if (o.stack && /unknown command "stack"/.test(e.message))
          throw new Error('gh-stack is not installed on this host; run `gh extension install github/gh-stack`')
        throw e
      },
    ),
  comment: (cx, pr, body, long) =>
    (long
      ? run(cx, ['pr', 'comment', pr, '--body-file', '-'], body)
      : run(cx, ['pr', 'comment', pr, '--body', body])
    ).then(() => {}),
  issueComment: (cx, n, body) => run(cx, ['issue', 'comment', String(n), '--body-file', '-'], body).then(() => {}),
  recent,
  noteEdit: (cx, id, body) =>
    gql(cx, 'mutation($id:ID!,$body:String!){updateIssueComment(input:{id:$id,body:$body}){issueComment{id}}}', {
      id,
      body,
    }),
  noteDelete: (cx, id) => gql(cx, 'mutation($id:ID!){deleteIssueComment(input:{id:$id}){clientMutationId}}', { id }),
  reply: (cx, thread, body) =>
    gql(
      cx,
      'mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{id}}}',
      { thread, body },
    ),
  resolve: (cx, thread, resolved) =>
    gql(
      cx,
      `mutation($thread:ID!){${resolved ? 'resolveReviewThread' : 'unresolveReviewThread'}(input:{threadId:$thread}){thread{id}}}`,
      { thread },
    ),
  reviews: (cx, n) => prReviews(cx.cwd, n, envOf(cx)),
  openReview: (cx, n) => prOpenReview(cx.cwd, n, envOf(cx)),
  refspec: (n) => `pull/${n}/head`,
  // github.com only, as the app's login; logins has the other hosts' too (Settings › Trackers). --json never carries the token (only --show-token would); the jq keeps
  // state, account and where the token lives. It asks GitHub: bounded on its own, so a slow API holds no host.status.
  async auth(path, env) {
    if (!path) return { auth: 'unknown', detail: 'gh not found', logins: [] }
    // On its own, so an Enterprise Server out of reach hides no github.com login.
    const others = runFile(
      [
        ...[path, 'auth', 'status', '--active', '--json', 'hosts', '--jq'],
        '.hosts | to_entries[] | select(.key != "github.com") | .key as $h | .value[] | select(.state == "success") | [$h, .login, .tokenSource] | @tsv',
      ],
      { env, timeoutMs: 5000 },
    ).then(
      (r) =>
        r.code !== 0
          ? []
          : r.stdout.split('\n').flatMap((l) => {
              const [host, account, source] = l.split('\t')
              return host && account ? [{ host, account, ...(source && { source }) }] : []
            }),
      () => [],
    )
    const r = await runFile(
      [
        path,
        'auth',
        'status',
        '--active',
        '--hostname',
        'github.com',
        '--json',
        'hosts',
        '--jq',
        '.hosts["github.com"][]? | [.state, .login, .tokenSource] | @tsv',
      ],
      { env, timeoutMs: 5000 },
    ).catch(() => null)
    if (r && r.code === null) return { auth: 'unknown', detail: 'gh auth status timed out', logins: [] }
    if (r?.code !== 0) return { auth: 'unknown', detail: 'gh auth status failed (needs a gh with --json)', logins: [] } // most likely an old gh
    const out = r.stdout.trim()
    const [state, login = '', source = ''] = out.includes('\t') ? out.split('\n')[0]!.split('\t') : []
    if (state === 'success')
      return {
        auth: 'ok',
        detail: login,
        info: [
          ['account', login],
          ['credentials', source],
        ],
        logins: [{ host: 'github.com', account: login, source }, ...(await others)],
      }
    return {
      auth: 'missing',
      detail: state ? `${login || 'token'}: ${state}` : 'not logged in; run `gh auth login` on this host',
      logins: await others,
    }
  },
  owners: repoOwners,
  repos: repoList,
  missing: repoMissing,
  clone: repoClone,
  createRepo: repoCreate,
}
