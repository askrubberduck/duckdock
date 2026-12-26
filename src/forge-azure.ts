// Azure DevOps Services over its REST API (7.1), with a personal access token in the host env (AZURE_DEVOPS_EXT_PAT,
// az's own variable).
// AZURE_DEVOPS_ORG names the organization whose projects Add project lists: a token is of one and cannot say which.
// AZURE_DEVOPS_API names another API base (default https://dev.azure.com).
import { azure as AZ, type AzPull, type AzThread } from './external-azure-schema.ts'
import {
  absent,
  cannot,
  cloneAs,
  envOf,
  headBranch,
  homeCx,
  logTail,
  ownerName,
  pages,
  prRef,
  publish,
  rerunEach,
  rest,
  settle,
  subjectOf,
  tokenLogin,
  tokenOf,
} from './forge-rest.ts'
import type { ForgeCx, ForgePort, ForgePr } from './forges.ts'
import {
  FORGES,
  HostError,
  type PrCheck,
  type PrNote,
  type PrReviewer,
  type PrThread,
  type PullRequest,
} from './protocol.ts'
import { parse } from './settings-schema.ts'

const NAME = FORGES.azure.name
// A merge past the branch policies: Azure asks for a reason, the human's word stands for it.
const BYPASS = 'Merged from duckdock past the branch policies, at the human’s word'

// The repository's organization, project and name, from its key: dev.azure.com/org/project/_git/repo,
// ssh.dev.azure.com/v3/org/project/repo (vs-ssh.visualstudio.com/v3/… too) or org.visualstudio.com/[collection/]project/_git/repo.
function where(cx: ForgeCx) {
  const p = (cx.repo ?? '').split('/').map(decodeURIComponent),
    g = p.indexOf('_git')
  const [org, project, repo, more] =
    p[1] === 'v3' // ssh.dev.azure.com, or the older vs-ssh.visualstudio.com
      ? p.slice(2)
      : g > 1
        ? [p[0] === 'dev.azure.com' ? p[1] : p[0]?.split('.')[0], p[g - 1], ...p.slice(g + 1)]
        : []
  if (!org || !project || !repo || more) throw new Error(`${NAME}: the project has no ${NAME} repository`)
  const e = encodeURIComponent,
    home = `/${e(org)}/${e(project)}`
  return {
    home,
    at: `${home}/_apis/git/repositories/${e(repo)}`,
    web: `https://dev.azure.com/${e(org)}/${e(project)}`,
    repo: e(repo),
  }
}
// An owner (org/project) in the API, and a repository (org/project/name) by its key (where) and its clone URL, its page
// too.
const homeOf = (owner: string) => `/${owner.split('/').map(encodeURIComponent).join('/')}`
const keyOf = (repo: string) => {
  const [owner, name] = ownerName(repo)
  return `dev.azure.com${homeOf(owner)}/_git/${encodeURIComponent(name)}`
}
const gitUrl = (repo: string) => `https://${keyOf(repo)}`
// v: the API version; policy evaluations and connectionData have only a preview one.
async function call(cx: ForgeCx, method: string, path: string, body?: object, v = '7.1') {
  const token = tokenOf(cx, 'azure')
  return rest(
    {
      name: NAME,
      base: (envOf(cx, 'AZURE_DEVOPS_API') || 'https://dev.azure.com').replace(/\/+$/, ''),
      auth: `Basic ${Buffer.from(`:${token}`).toString('base64')}`,
      token,
      refused: `${NAME} refused the token in AZURE_DEVOPS_EXT_PAT`,
      said: (j) => AZ.error.safeParse(j).data?.message,
    },
    method,
    `${path}${path.includes('?') ? '&' : '?'}api-version=${v}`,
    body,
  )
}
const api = (...a: Parameters<typeof call>): Promise<unknown> => call(...a).then((r) => r.json)
const pulls = (cx: ForgeCx, q: string) => `${where(cx).at}/pullrequests?${q}`
// Every page of a PR search ($top, $skip).
const every = (cx: ForgeCx, q: string) =>
  pages<AzPull, number>(`${NAME} pulls`, async (skip = 0) => {
    const { value } = parse(AZ.pulls, await api(cx, 'GET', pulls(cx, `${q}&$top=100&$skip=${skip}`)), `${NAME} pulls`)
    return { items: value, next: value.length < 100 ? null : skip + 100 }
  })

const num = (pr: string) => prRef(pr, `${NAME} pull request`)
const pullOf = async (cx: ForgeCx, n: number) =>
  parse(AZ.pull, await api(cx, 'GET', `${where(cx).at}/pullrequests/${n}`), `${NAME} pull`)
const threadsOf = async (cx: ForgeCx, n: number) =>
  parse(AZ.threads, await api(cx, 'GET', `${where(cx).at}/pullrequests/${n}/threads`), `${NAME} threads`).value.filter(
    (t) => !t.isDeleted && t.comments[0]?.commentType !== 'system',
  )
// A thread's id as the clients hold it: its PR's number, then its own; a comment's adds its id in the thread.
const ids = (r: string, parts: 2 | 3) => {
  const m = r.split(':').map(Number)
  if (m.length !== parts || !m.every((x) => Number.isInteger(x) && x > 0)) throw new Error(`not a ${NAME} id: ${r}`)
  return m as [number, number, number]
}

const branch = (ref: string) => ref.replace(/^refs\/heads\//, '')
const STATE: Record<string, ForgePr['state']> = { active: 'open', completed: 'merged' }
const stateOf = (p: AzPull) => STATE[p.status] ?? 'closed'
const mergedAt = (p: AzPull) => (p.status === 'completed' ? (p.closedDate ?? null) : null)
// lastMergeCommit is Azure's trial merge while a PR is open: the merge only once completed.
const mergeSha = (p: AzPull) => (p.status === 'completed' ? (p.lastMergeCommit?.commitId ?? null) : null)
const MERGEABLE: Record<string, PullRequest['mergeable']> = {
  succeeded: 'clean',
  conflicts: 'conflict',
  rejectedByPolicy: 'blocked',
}
const CONFLICTS: Record<string, 'conflicting' | 'mergeable'> = { conflicts: 'conflicting', succeeded: 'mergeable' }
// A vote: 10 approved, 5 approved with suggestions, 0 none, -5 waiting for the author, -10 rejected.
const verdict = (vote: number | null | undefined): PrReviewer['state'] =>
  !vote ? 'requested' : vote > 0 ? 'approved' : 'changes'
const toPr = (cx: ForgeCx, p: AzPull): PullRequest => {
  const votes = (p.reviewers ?? []).map((r) => r.vote ?? 0)
  return {
    number: p.pullRequestId,
    forge: 'azure',
    title: p.title ?? '',
    url: `${where(cx).web}/_git/${where(cx).repo}/pullrequest/${p.pullRequestId}`,
    author: p.createdBy?.uniqueName ?? '',
    head: branch(p.sourceRefName),
    base: branch(p.targetRefName),
    state: stateOf(p),
    draft: !!p.isDraft,
    crossRepo: !!p.forkSource,
    review: votes.some((v) => v < 0) ? 'changes' : votes.some((v) => v > 0) ? 'approved' : null,
    checks: null, // a PR's checks show on its view (statuses and policies, two calls each)
    mergeable: MERGEABLE[p.mergeStatus ?? ''] ?? 'unknown',
    // Azure keeps no update time: the close, else the creation, stands for it
    updatedAt: p.closedDate ?? p.creationDate ?? '',
    ...(mergedAt(p) && { mergedAt: mergedAt(p)! }),
  }
}

const STATUS: Record<string, PrCheck['state']> = {
  succeeded: 'pass',
  failed: 'fail',
  error: 'fail',
  notApplicable: 'skipped',
}
const POLICY: Record<string, PrCheck['state']> = {
  approved: 'pass',
  rejected: 'fail',
  broken: 'fail',
  notApplicable: 'skipped',
}
// A build by its page, in the repository's project.
const buildUrl = (w: ReturnType<typeof where>, id: number | string) => `${w.web}/_build/results?buildId=${id}`
const buildAt = (cx: ForgeCx, url: string) => {
  const w = where(cx),
    id = /buildId=(\d+)$/.exec(url)?.[1]
  if (!id || url !== buildUrl(w, id)) throw new Error(`not an ${NAME} build`)
  return `${w.home}/_apis/build/builds/${id}`
}
// A build again: its failed jobs.
const retry = (cx: ForgeCx, url: string) => api(cx, 'PATCH', `${buildAt(cx, url)}?retry=true`, {}).then(() => {})
// The PR's latest iteration (a push makes one); none: 0.
const lastIteration = async (cx: ForgeCx, n: number) =>
  parse(
    AZ.iterations,
    await api(cx, 'GET', `${where(cx).at}/pullrequests/${n}/iterations`),
    `${NAME} iterations`,
  ).value.at(-1)?.id ?? 0
// A PR's policies as checks (a build's links to its page).
async function policiesOf(cx: ForgeCx, p: AzPull): Promise<PrCheck[]> {
  const w = where(cx),
    project = p.repository?.project?.id
  if (!project) return []
  const artifact = encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${project}/${p.pullRequestId}`)
  const x = await api(
    cx,
    'GET',
    `${w.home}/_apis/policy/evaluations?artifactId=${artifact}`,
    undefined,
    '7.1-preview.1',
  )
  return parse(AZ.evaluations, x, `${NAME} policies`)
    .value.filter((e) => e.configuration?.isEnabled !== false)
    .map((e): PrCheck => {
      const state = POLICY[e.status ?? ''] ?? 'pending'
      return {
        name: e.configuration?.settings?.displayName ?? e.configuration?.type?.displayName ?? '',
        state: state !== 'pass' && e.configuration?.isBlocking === false ? 'skipped' : state,
        ...(e.startedDate && { startedAt: e.startedDate }),
        ...(e.completedDate && { completedAt: e.completedDate }),
        ...(e.context?.buildId && { url: buildUrl(w, e.context.buildId), actions: true as const }),
      }
    })
}
// A PR's checks: its statuses (the latest of each; of an earlier iteration: none, its head is gone), then its
// policies. last: the PR's latest iteration.
async function checksOf(cx: ForgeCx, p: AzPull, last?: number): Promise<PrCheck[]> {
  const w = where(cx),
    n = p.pullRequestId
  const [st, policies, it] = await Promise.all([
    api(cx, 'GET', `${w.at}/pullrequests/${n}/statuses`).then((x) => parse(AZ.statuses, x, `${NAME} statuses`).value),
    policiesOf(cx, p),
    last ?? lastIteration(cx, n),
  ])
  // each context's latest status; one of an earlier iteration only: pending, as its new result is still to come
  const latest = new Map<string, PrCheck & { at: string }>()
  for (const s of st) {
    const name = [s.context?.genre, s.context?.name].filter(Boolean).join('/'),
      key = JSON.stringify([s.context?.genre ?? '', s.context?.name ?? '']), // a context is the pair, not its name
      was = latest.get(key),
      at = s.creationDate ?? ''
    if (s.iterationId != null && s.iterationId !== it) {
      if (!was) latest.set(key, { name, state: 'pending', at: '' })
    } else if (!was || was.at <= at)
      latest.set(key, {
        name,
        state: STATUS[s.state ?? ''] ?? 'pending',
        at,
        ...(at && { startedAt: at }),
        ...(s.targetUrl && { url: s.targetUrl }),
      })
  }
  return [...[...latest.values()].map(({ at: _, ...c }) => c), ...policies]
}
// Every page of a PR's commits, newest first (the next one's token in a header).
const commitsOf = (cx: ForgeCx, n: number) =>
  pages(`${NAME} commits`, async (token?: string) => {
    const r = await call(
      cx,
      'GET',
      `${where(cx).at}/pullrequests/${n}/commits?$top=1000${token ? `&continuationToken=${encodeURIComponent(token)}` : ''}`,
    )
    return { items: parse(AZ.commits, r.json, `${NAME} commits`).value, next: r.headers.get('x-ms-continuationtoken') }
  })
// Every page of an iteration's changes ($top, $skip; nextSkip while more).
const changesOf = (cx: ForgeCx, n: number, it: number) =>
  pages<string, number>(`${NAME} changes`, async (skip = 0) => {
    const r = parse(
      AZ.changes,
      await api(cx, 'GET', `${where(cx).at}/pullrequests/${n}/iterations/${it}/changes?$top=2000&$skip=${skip}`),
      `${NAME} changes`,
    )
    return {
      items: (r.changeEntries ?? []).flatMap((c) => (c.item?.path ? [c.item.path.replace(/^\//, '')] : [])),
      next: r.nextSkip,
    }
  })
const author = (c: AzThread['comments'][number]) => c.author?.uniqueName ?? ''
const comment = (c: AzThread['comments'][number], id: string) => ({
  id,
  author: author(c),
  at: c.publishedDate ?? '',
  body: c.content ?? '',
})
const OPEN = new Set(['active', 'pending'])

export const azureForge: ForgePort = {
  kind: 'azure',
  caps: FORGES.azure.caps,
  async list(cx) {
    const [open, merged] = await Promise.all([
      every(cx, 'searchCriteria.status=active'),
      api(cx, 'GET', pulls(cx, 'searchCriteria.status=completed&$top=20')).then(
        (x) => parse(AZ.pulls, x, `${NAME} pulls`).value,
      ),
    ])
    // shortcut: one read of the policies for each open PR that has no conflict; a batch if a list gets slow
    const held = await Promise.all(
      open.map(
        async (p) =>
          !p.isDraft
          && p.mergeStatus === 'succeeded'
          && (await policiesOf(cx, p)).some((c) => c.state !== 'pass' && c.state !== 'skipped'),
      ),
    )
    return [
      ...open.map((p, i) => ({ ...toPr(cx, p), ...(held[i] && { mergeable: 'blocked' as const }) })),
      ...merged.map((p) => toPr(cx, p)),
    ]
  },
  async view(cx, n) {
    const w = where(cx)
    const [p, ts, last, cm, me] = await Promise.all([
      pullOf(cx, n),
      threadsOf(cx, n),
      lastIteration(cx, n),
      commitsOf(cx, n),
      api(cx, 'GET', `/${w.home.split('/')[1]}/_apis/connectionData`, undefined, '7.1-preview.1').then((x) =>
        parse(AZ.me, x, `${NAME} user`),
      ),
    ])
    const [ch, files] = await Promise.all([checksOf(cx, p, last), last ? changesOf(cx, n, last) : []])
    const notes: PrNote[] = ts
      .filter((t) => !t.threadContext?.filePath)
      .flatMap((t) =>
        t.comments
          .filter((c) => !c.isDeleted)
          .map((c) => ({ kind: 'comment' as const, ...comment(c, `${n}:${t.id}:${c.id}`) })),
      )
    const threads: PrThread[] = ts
      .filter((t) => t.threadContext?.filePath)
      .map((t) => {
        const line = t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line
        return {
          id: `${n}:${t.id}`,
          path: t.threadContext!.filePath!.replace(/^\//, ''),
          ...(typeof line === 'number' && { line }),
          hunk: '', // shortcut: Azure gives no hunk; cut it from the iteration's diff if the view needs it
          resolved: !OPEN.has(t.status ?? ''),
          outdated: false,
          comments: t.comments.filter((c) => !c.isDeleted).map((c) => comment(c, `${n}:${t.id}:${c.id}`)),
        }
      })
    const u = me.authenticatedUser
    return {
      title: p.title ?? '',
      author: p.createdBy?.uniqueName ?? '',
      createdAt: p.creationDate ?? '',
      body: p.description ?? '',
      labels: [],
      reviewers: (p.reviewers ?? []).flatMap((r) =>
        r.uniqueName ? [{ login: r.uniqueName, state: verdict(r.vote) }] : [],
      ),
      checks: ch,
      notes: notes.sort((a, b) => b.at.localeCompare(a.at)),
      threads,
      commits: cm.toReversed().map((c) => ({
        sha: c.commitId,
        headline: (c.comment ?? '').split('\n')[0]!,
        author: c.author?.name ?? '',
        at: c.author?.date ?? '',
      })),
      // shortcut: Azure counts no lines in a PR's changes; count them from git if the view needs them
      files: files.map((path) => ({ path, added: 0, removed: 0 })),
      viewer: u?.properties?.Account?.$value ?? u?.providerDisplayName ?? '',
    }
  },
  async pr(cx, pr, need) {
    const p = await pullOf(cx, num(pr)),
      ch = need === 'merge' ? await checksOf(cx, p) : []
    return {
      state: stateOf(p),
      head: branch(p.sourceRefName),
      headSha: p.lastMergeSourceCommit?.commitId ?? null,
      base: branch(p.targetRefName),
      mergeSha: mergeSha(p),
      mergedAt: mergedAt(p),
      draft: !!p.isDraft,
      mergeable: need === 'merge' ? (CONFLICTS[p.mergeStatus ?? ''] ?? 'unknown') : null,
      crossRepo: !!p.forkSource,
      checks: ch,
    }
  },
  async landed(cx, head) {
    const ps = await every(
      cx,
      `searchCriteria.status=completed&searchCriteria.sourceRefName=${encodeURIComponent(`refs/heads/${head}`)}`,
    )
    return ps.map((p) => ({
      number: p.pullRequestId,
      mergeSha: mergeSha(p),
      mergedAt: mergedAt(p),
      base: branch(p.targetRefName),
      crossRepo: !!p.forkSource,
    }))
  },
  checks: async (cx, n) => checksOf(cx, await pullOf(cx, n)),
  // A build's log is one per task: the last failed task's, else the last one's that ran. shortcut: the whole log is read
  // for its tail; read /logs for its line count and ask from startLine if a log is too long for LIMIT_MS.
  async checkLog(cx, url, all) {
    const at = buildAt(cx, url)
    const { records } = parse(AZ.timeline, await api(cx, 'GET', `${at}/timeline`), `${NAME} timeline`)
    const ran = (records ?? [])
      .filter((r) => r.type === 'Task' && r.log)
      .sort((a, b) => (a.finishTime ?? '').localeCompare(b.finishTime ?? ''))
    const id = (ran.findLast((r) => r.result === 'failed') ?? ran.at(-1))?.log?.id
    if (id === undefined) throw new Error(`${NAME} printed no log`)
    return logTail(NAME, parse(AZ.log, await api(cx, 'GET', `${at}/logs/${id}`), `${NAME} log`).value.join('\n'), all)
  },
  rerun: retry,
  rerunFailed: rerunEach(retry),
  // A draft PR of head, already pushed, into the default branch, titled by head's last commit. An open one of head:
  // adopted.
  async create(cx, head) {
    const w = where(cx)
    const base = parse(AZ.repo, await api(cx, 'GET', w.at), `${NAME} repo`).defaultBranch ?? 'refs/heads/main'
    const made = await api(cx, 'POST', `${w.at}/pullrequests`, {
      sourceRefName: `refs/heads/${head}`,
      targetRefName: base,
      title: await subjectOf(cx, head),
      isDraft: true,
    })
      .then((x) => parse(AZ.pull, x, `${NAME} pull`))
      .catch(async (e: Error) => {
        // TF401179: an active PR of this source and target exists
        if (!/TF401179/.test(e.message)) throw e
        const own = parse(
          AZ.pulls,
          await api(
            cx,
            'GET',
            pulls(
              cx,
              `searchCriteria.status=active&searchCriteria.sourceRefName=${encodeURIComponent(`refs/heads/${head}`)}&searchCriteria.targetRefName=${encodeURIComponent(base)}`,
            ),
          ),
          `${NAME} pulls`,
        ).value.find((p) => p.targetRefName === base)
        if (!own) throw e
        return own
      })
    return toPr(cx, made).url
  },
  edit: (cx, n, e) =>
    api(cx, 'PATCH', `${where(cx).at}/pullrequests/${n}`, {
      ...(e.title !== undefined && { title: e.title }),
      ...(e.body !== undefined && { description: e.body }),
      ...(e.base !== undefined && { targetRefName: `refs/heads/${e.base}` }),
    }).then(() => {}),
  ready: (cx, pr) => api(cx, 'PATCH', `${where(cx).at}/pullrequests/${num(pr)}`, { isDraft: false }).then(() => {}),
  async close(cx, pr, body) {
    const n = num(pr)
    if (body !== undefined) await azureForge.comment(cx, pr, body)
    await api(cx, 'PATCH', `${where(cx).at}/pullrequests/${n}`, { status: 'abandoned' })
  },
  updateBranch: cannot(NAME, 'merge the base into a branch'),
  // Completes the PR at the head it names (sha, else the head read now): Azure refuses a head that moved. admin:
  // past the branch policies, with a reason. The merge runs on (settle).
  async merge(cx, pr, o) {
    const n = num(pr),
      at = `${where(cx).at}/pullrequests/${n}`
    const sha = o.sha ?? (await pullOf(cx, n)).lastMergeSourceCommit?.commitId
    if (!sha) throw new Error(`${NAME}: PR ${n} has no head commit; not merged`)
    const asked = parse(
      AZ.pull,
      await api(cx, 'PATCH', at, {
        status: 'completed',
        lastMergeSourceCommit: { commitId: sha },
        completionOptions: {
          mergeStrategy: o.squash ? 'squash' : 'noFastForward',
          ...(o.admin && { bypassPolicy: true, bypassReason: BYPASS }),
        },
      }),
      `${NAME} merge`,
    )
    const done = (p: AzPull) => {
      if (p.status !== 'active') return true
      if (p.mergeStatus === 'conflicts' || p.mergeStatus === 'failure' || p.mergeStatus === 'rejectedByPolicy')
        throw new Error(`${NAME}: the merge of PR ${n} failed: ${p.mergeStatus}`)
      return false
    }
    const p = await settle(asked, done, () => pullOf(cx, n))
    if (p.status === 'abandoned') throw new Error(`${NAME}: PR ${n} was abandoned; not merged`)
  },
  // A comment of the PR is a thread of its own with no file; no status, so it asks no resolution.
  issueComment: cannot(NAME, 'comment on an issue'),
  recent: cannot(NAME, 'tell what happens in a repository'),
  comment: (cx, pr, body) =>
    api(cx, 'POST', `${where(cx).at}/pullrequests/${num(pr)}/threads`, {
      comments: [{ parentCommentId: 0, content: body, commentType: 'text' }],
    }).then(() => {}),
  noteEdit(cx, id, body) {
    const [n, t, c] = ids(id, 3)
    return api(cx, 'PATCH', `${where(cx).at}/pullrequests/${n}/threads/${t}/comments/${c}`, { content: body }).then(
      () => {},
    )
  },
  noteDelete(cx, id) {
    const [n, t, c] = ids(id, 3)
    return api(cx, 'DELETE', `${where(cx).at}/pullrequests/${n}/threads/${t}/comments/${c}`).then(() => {})
  },
  // A reply goes under the thread's first comment, id 1 in each thread.
  reply(cx, thread, body) {
    const [n, t] = ids(thread, 2)
    return api(cx, 'POST', `${where(cx).at}/pullrequests/${n}/threads/${t}/comments`, {
      parentCommentId: 1,
      content: body,
      commentType: 'text',
    }).then(() => {})
  },
  resolve(cx, thread, resolved) {
    const [n, t] = ids(thread, 2)
    return api(cx, 'PATCH', `${where(cx).at}/pullrequests/${n}/threads/${t}`, {
      status: resolved ? 'fixed' : 'active',
    }).then(() => {})
  },
  // Azure keeps no review rounds with their commit: the line's own rounds stand alone.
  reviews: () => Promise.resolve([]),
  // A rejection or a wait for the author has no commit on Azure: it stands on the head while it holds.
  async openReview(cx, n) {
    const [p, ts] = await Promise.all([pullOf(cx, n), threadsOf(cx, n)])
    const head = p.lastMergeSourceCommit?.commitId
    return {
      // a thread on a line only: a general one shows as notes, with no resolve in duckdock
      unresolved: ts.filter((t) => t.threadContext?.filePath && OPEN.has(t.status ?? '')).length,
      changes: head && (p.reviewers ?? []).some((r) => (r.vote ?? 0) < 0) ? [head] : [],
    }
  },
  refspec: headBranch(NAME), // git has only a PR's trial merge (refs/pull/<n>/merge)
  // An owner is the organization and one of its projects.
  async owners(env) {
    const cx = homeCx(env),
      org = tokenOf(cx, 'azure') && envOf(cx, 'AZURE_DEVOPS_ORG') // the token is asked for first
    if (!org)
      throw new HostError(
        'forge',
        `${NAME}: set AZURE_DEVOPS_ORG for this host in Settings › Git (your organization's name, as in dev.azure.com/<name>)`,
      )
    const ps = await pages<string, number>(`${NAME} projects`, async (skip = 0) => {
      const { value } = parse(
        AZ.projects,
        await api(cx, 'GET', `/${encodeURIComponent(org)}/_apis/projects?$top=100&$skip=${skip}`),
        `${NAME} projects`,
      )
      return { items: value.map((p) => p.name), next: value.length < 100 ? null : skip + 100 }
    })
    return ps.sort().map((p) => `${org}/${p}`)
  },
  async repos(env, owner) {
    const x = await api(homeCx(env), 'GET', `${homeOf(owner)}/_apis/git/repositories`)
    return parse(AZ.repos, x, `${NAME} repositories`)
      .value.filter((r) => !r.isDisabled)
      .slice(0, 200)
      .map((r) => ({
        name: `${owner}/${r.name}`,
        source: gitUrl(`${owner}/${r.name}`),
        private: r.project?.visibility !== 'public',
        updatedAt: '', // Azure gives none
        description: '',
      }))
  },
  missing: (env, repo) => absent(api(homeCx(env), 'GET', where(homeCx(env, keyOf(repo))).at)),
  clone(env, repo, dir) {
    const cx = homeCx(env, repo),
      w = where(cx),
      url = `${w.web}/_git/${w.repo}`
    return cloneAs(env, tokenLogin(url, tokenOf(cx, 'azure')), url, dir)
  },
  // Its project says who sees a repository: a public one is refused, as this one is to be private.
  async createRepo(env, repo, dir) {
    const cx = homeCx(env),
      [owner, name] = ownerName(repo),
      [org, project] = ownerName(owner)
    const at = `/${encodeURIComponent(org)}/_apis/projects/${encodeURIComponent(project)}`
    if (parse(AZ.project, await api(cx, 'GET', at), `${NAME} project`).visibility !== 'private')
      throw new Error(`${NAME}: the project ${project} is public, so its repository would be too; not created`)
    await api(cx, 'POST', `${homeOf(owner)}/_apis/git/repositories`, { name })
    const url = gitUrl(repo)
    await publish(env, tokenLogin(url, tokenOf(cx, 'azure')), url, dir)
    return url
  },
}
