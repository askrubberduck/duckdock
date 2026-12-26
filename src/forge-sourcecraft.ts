// SourceCraft (Yandex) over its REST API, with a personal access token in the host env (SOURCECRAFT_TOKEN, a secret
// reference as any): its src CLI is not needed. SOURCECRAFT_API names another API base (default api.sourcecraft.tech).
import { sourcecraft as SC, type ScComment, type ScPull } from './external-sourcecraft-schema.ts'
import {
  absent,
  cannot,
  cloneAs,
  envOf,
  headBranch,
  homeCx,
  ownerName,
  pages,
  prRef,
  publish,
  rest,
  settle,
  subjectOf,
  tokenLogin,
  tokenOf,
} from './forge-rest.ts'
import type { ForgeCx, ForgePort, ForgePr } from './forges.ts'
import { FORGES, type PrCheck, type PrNote, type PrReviewer, type PrThread, type PullRequest } from './protocol.ts'
import { parse } from './settings-schema.ts'

const DONE = new Set(['success', 'failed', 'cancel'])
const NAME = FORGES.sourcecraft.name

// The repository's org and repo slugs (sourcecraft.dev/org/repo).
function where(cx: ForgeCx) {
  const [, org, repo, more] = (cx.repo ?? '').split('/')
  if (!org || !repo || more) throw new Error(`${NAME}: the project has no ${NAME} repository`)
  const at = `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}`
  return { org, repo, at, pulls: `${at}/pulls` }
}
const gitUrl = (repo: string) => `https://git.sourcecraft.dev/${repo}.git`
const api = async (cx: ForgeCx, method: string, path: string, body?: object) => {
  const token = tokenOf(cx, 'sourcecraft')
  const base = (envOf(cx, 'SOURCECRAFT_API') || 'https://api.sourcecraft.tech').replace(/\/+$/, '')
  const { json } = await rest(
    {
      name: NAME,
      base,
      auth: `Bearer ${token}`,
      token,
      refused: `${NAME} refused the token in SOURCECRAFT_TOKEN`,
      said: (j) => SC.error.safeParse(j).data?.message,
    },
    method,
    path,
    body,
  )
  return json
}
// Every page of a paged list (page_token).
const every = <T>(cx: ForgeCx, path: string, read: (x: unknown) => { items: T[]; next?: string | null }) =>
  pages<T, string>(`${NAME} ${path}`, async (token) => {
    const sep = path.includes('?') ? '&' : '?'
    return read(
      await api(cx, 'GET', `${path}${sep}page_size=100${token ? `&page_token=${encodeURIComponent(token)}` : ''}`),
    )
  })

const slug = (pr: string) => prRef(pr, `${NAME} pull request`)
const pullOf = async (cx: ForgeCx, n: number) =>
  parse(SC.pull, await api(cx, 'GET', `${where(cx).pulls}/${n}`), `${NAME} pull`)
const comments = (cx: ForgeCx, n: number) =>
  every(cx, `${where(cx).pulls}/${n}/comments`, (x) => {
    const r = parse(SC.comments, x, `${NAME} comments`)
    return { items: (r.pull_request_comments ?? []).filter((c) => !c.is_deleted), next: r.next_page_token }
  })
const pullsPage = (x: unknown) => {
  const r = parse(SC.pulls, x, `${NAME} pulls`)
  return { items: r.pull_requests ?? [], next: r.next_page_token }
}
// A filter's branch name: its quote and backslash dropped, as SourceCraft's filter has no escape; ofHead then drops
// the PRs of the branch so named. shortcut: a branch with a quote finds none of its own; read every PR if one appears.
const branchIs = (head: string) => `source_branch="${head.replace(/["\\]/g, '')}"`
const ofHead = (p: ScPull, head: string) => p.source_branch === head
const reviewersOf = (cx: ForgeCx, n: number) =>
  every(cx, `${where(cx).pulls}/${n}/reviewers`, (x) => {
    const r = parse(SC.reviewers, x, `${NAME} reviewers`)
    return { items: r.reviewers ?? [], next: r.next_page_token }
  })
// A thread's id as the clients hold it: its PR's number, then its root comment's id (a reply posts under the PR).
const ref = (n: number, id: string) => `${n}:${id}`
const unref = (r: string) => {
  const m = /^(\d+):([\w-]+)$/.exec(r)
  if (!m) throw new Error(`not a ${NAME} thread: ${r}`)
  return { n: Number(m[1]), id: m[2]! }
}
const commentId = (id: string) => {
  if (!/^[\w-]+$/.test(id)) throw new Error(`not a ${NAME} comment: ${id}`)
  return id
}

// merging: SourceCraft's state while it merges, asynchronously: still open, the next read says merged.
const STATE: Record<string, ForgePr['state']> = { draft: 'open', open: 'open', merging: 'open', merged: 'merged' }
// A fork's PR: its source branch's repository is not its target's (a label: org/repo:branch).
const repoOf = (label: string | null | undefined) => label?.slice(0, label.lastIndexOf(':')) ?? ''
const fork = (p: ScPull) => !!p.source?.label && repoOf(p.source.label) !== repoOf(p.target?.label)
const stateOf = (p: ScPull) => STATE[p.status] ?? 'closed'
// A merged PR's day: SourceCraft keeps no merge time, its last update stands for it.
const mergedAt = (p: ScPull) => (p.status === 'merged' ? (p.updated_at ?? null) : null)
// A PR's page: the repository's web URL, then /pulls/<n>. shortcut: one read of the repository per call; keep it if a
// list's calls grow.
const webOf = async (cx: ForgeCx) => {
  const { org, repo, at } = where(cx)
  const r = parse(SC.repo, await api(cx, 'GET', at), `${NAME} repo`)
  return { web: r.web_url ?? `https://sourcecraft.dev/${org}/${repo}`, base: r.default_branch ?? 'main' }
}
const toPr = (p: ScPull, web: string): PullRequest => ({
  number: Number(p.slug),
  forge: 'sourcecraft',
  title: p.title ?? '',
  url: `${web}/pulls/${p.slug}`,
  author: p.author?.slug ?? '',
  head: p.source_branch,
  base: p.target_branch,
  state: stateOf(p),
  draft: p.status === 'draft',
  crossRepo: fork(p),
  review: null,
  checks: null, // a PR's checks show on its view (merge-checks, one call each)
  mergeable: 'unknown',
  updatedAt: p.updated_at ?? '',
  ...(mergedAt(p) && { mergedAt: mergedAt(p)! }),
})

// A CI workflow of the PR's merge checks: no page or log here (SourceCraft names it by four slugs, no URL).
const CHECK: Record<string, PrCheck['state']> = {
  success: 'pass',
  failed: 'fail',
  canceled: 'fail',
  timeout: 'fail',
  rejected: 'fail',
  skipped: 'skipped',
}
const checksOf = async (cx: ForgeCx, n: number) => {
  const c = parse(SC.checks, await api(cx, 'GET', `${where(cx).pulls}/${n}/merge-checks`), `${NAME} merge-checks`)
  return {
    checks: (c.ci_workflows ?? [])
      .filter((w) => !w.disabled)
      .map((w): PrCheck => ({
        name: w.workflow_slug ?? '',
        state: CHECK[w.status ?? ''] ?? 'pending',
        ...(w.created_at && { startedAt: w.created_at }),
      })),
    conflicts: c.conflicts?.status ?? null, // success: none; failure: some; in_progress: not known yet
  }
}
const CONFLICTS: Record<string, 'conflicting' | 'mergeable'> = { failure: 'conflicting', success: 'mergeable' }
const VERDICT: Record<string, PrReviewer['state']> = {
  approve: 'approved',
  trust: 'approved',
  block: 'changes',
  abstain: 'commented',
}
const RESOLVES = new Set(['awaiting_resolution', 'resolved'])
const author = (c: ScComment) => c.author?.slug ?? ''

export const sourcecraftForge: ForgePort = {
  kind: 'sourcecraft',
  caps: FORGES.sourcecraft.caps,
  async list(cx) {
    const { pulls } = where(cx)
    const [{ web }, open, merged] = await Promise.all([
      webOf(cx),
      every(cx, `${pulls}?filter=${encodeURIComponent('status=open or status=draft or status=merging')}`, pullsPage),
      api(cx, 'GET', `${pulls}?filter=${encodeURIComponent('status=merged')}&sort_by=-updated_at&page_size=20`).then(
        (x) => pullsPage(x).items,
      ),
    ])
    return [...open, ...merged].map((p) => toPr(p, web))
  },
  async view(cx, n) {
    const [p, cs, rs, fs, ch, me] = await Promise.all([
      pullOf(cx, n),
      comments(cx, n),
      reviewersOf(cx, n),
      every(cx, `${where(cx).pulls}/${n}/files`, (x) => {
        const r = parse(SC.files, x, `${NAME} files`)
        return { items: r.files ?? [], next: r.next_page_token }
      }),
      checksOf(cx, n),
      api(cx, 'GET', '/user').then((x) => parse(SC.user, x, `${NAME} user`)),
    ])
    const replies = Map.groupBy(
      cs.filter((c) => c.parent_id),
      (c) => c.parent_id!,
    )
    const roots = cs.filter((c) => !c.parent_id)
    // a thread on a line, or a general one (no path) with replies or a resolution; a lone comment is a note
    const isThread = (c: ScComment) => !!c.anchor?.path || replies.has(c.id) || RESOLVES.has(c.resolution_state ?? '')
    const notes: PrNote[] = roots
      .filter((c) => !isThread(c))
      .map((c) => ({ kind: 'comment', id: c.id, author: author(c), at: c.created_at ?? '', body: c.body ?? '' }))
    const threads: PrThread[] = roots.filter(isThread).map((c) => {
      const line = c.anchor?.position?.to ?? c.anchor?.position?.from
      return {
        id: ref(n, c.id),
        path: c.anchor?.path ?? '',
        ...(typeof line === 'number' && { line }),
        hunk: c.anchor?.hunk?.patch ?? '',
        resolved: c.resolution_state === 'resolved',
        outdated: !!c.is_outdated,
        comments: [c, ...(replies.get(c.id) ?? [])].map((x) => ({
          id: x.id,
          author: author(x),
          at: x.created_at ?? '',
          body: x.body ?? '',
        })),
      }
    })
    return {
      title: p.title ?? '',
      author: p.author?.slug ?? '',
      createdAt: p.created_at ?? '',
      body: p.description ?? '',
      labels: [],
      reviewers: rs.flatMap((r) =>
        r.user?.slug ? [{ login: r.user.slug, state: VERDICT[r.review_decision ?? ''] ?? 'requested' }] : [],
      ),
      checks: ch.checks,
      notes: notes.sort((a, b) => b.at.localeCompare(a.at)),
      threads,
      commits: [], // shortcut: SourceCraft has no PR commits endpoint; read git log of the PR's range if a view needs them
      files: fs.map((f) => ({ path: f.filename, added: Number(f.additions) || 0, removed: Number(f.deletions) || 0 })),
      viewer: me.username ?? me.slug ?? '',
    }
  },
  async pr(cx, pr, need) {
    const n = slug(pr),
      p = await pullOf(cx, n),
      ch = need === 'merge' ? await checksOf(cx, n) : null
    return {
      state: stateOf(p),
      head: p.source_branch,
      headSha: p.source?.sha ?? null,
      base: p.target_branch,
      mergeSha: p.merge_info?.merge_commit_hash ?? null,
      mergedAt: mergedAt(p),
      draft: p.status === 'draft',
      mergeable: ch && (CONFLICTS[ch.conflicts ?? ''] ?? 'unknown'),
      crossRepo: fork(p),
      checks: ch?.checks ?? [],
    }
  },
  async landed(cx, head) {
    const filter = encodeURIComponent(`status=merged and ${branchIs(head)}`)
    const ps = await every(cx, `${where(cx).pulls}?filter=${filter}`, pullsPage)
    return ps
      .filter((p) => ofHead(p, head))
      .map((p) => ({
        number: Number(p.slug),
        mergeSha: p.merge_info?.merge_commit_hash ?? null,
        mergedAt: mergedAt(p),
        base: p.target_branch,
        crossRepo: fork(p),
      }))
  },
  checks: async (cx, n) => (await checksOf(cx, n)).checks,
  checkLog: cannot(NAME, "read a check's log"),
  rerun: cannot(NAME, 'run a check again'),
  rerunFailed: cannot(NAME, 'run a check again'),
  // A draft PR of head, already pushed, into the default branch, titled by head's last commit. An open one of head:
  // adopted.
  async create(cx, head) {
    const { pulls } = where(cx),
      { web, base } = await webOf(cx)
    const made = await api(cx, 'POST', pulls, {
      title: await subjectOf(cx, head),
      source_branch: head,
      target_branch: base,
      publish: false,
    })
      .then((x) => parse(SC.pull, x, `${NAME} pull`))
      .catch(async (e: Error) => {
        if (!/already exists/i.test(e.message)) throw e
        const filter = encodeURIComponent(`(status=open or status=draft) and ${branchIs(head)}`)
        const own = pullsPage(await api(cx, 'GET', `${pulls}?filter=${filter}`)).items.find(
          (p) => ofHead(p, head) && !fork(p),
        )
        if (!own) throw e
        return own
      })
    return `${web}/pulls/${made.slug}`
  },
  edit: (cx, n, e) =>
    api(cx, 'PATCH', `${where(cx).pulls}/${n}`, {
      ...(e.title !== undefined && { title: e.title }),
      ...(e.body !== undefined && { description: e.body }),
      ...(e.base !== undefined && { target_branch: e.base }),
    }).then(() => {}),
  ready: (cx, pr) => api(cx, 'POST', `${where(cx).pulls}/${slug(pr)}/publish`).then(() => {}),
  async close(cx, pr, comment) {
    const n = slug(pr)
    if (comment !== undefined)
      await api(cx, 'POST', `${where(cx).pulls}/${n}/comments`, { body: comment, publish: true })
    await api(cx, 'POST', `${where(cx).pulls}/${n}/discard`)
  },
  updateBranch: cannot(NAME, 'merge the base into a branch'),
  // admin: force, past the merge checks. No sha to pin in SourceCraft's merge: the head is read again just before it,
  // and a moved one refused (a window stays till SourceCraft starts). The merge runs as an operation, followed (settle).
  async merge(cx, pr, o) {
    const n = slug(pr)
    if (o.sha && (await pullOf(cx, n)).source?.sha !== o.sha)
      throw new Error(`${NAME}: PR ${n}'s head moved off ${o.sha.slice(0, 12)}; not merged`)
    const asked = parse(
      SC.operation,
      await api(cx, 'POST', `${where(cx).pulls}/${n}/merge`, {
        ...(o.squash && { squash: true }),
        ...(o.admin && { force: true }),
      }),
      `${NAME} merge`,
    )
    const op = await settle(
      asked,
      (x) => DONE.has(x.status ?? '') || !x.operation_id,
      async (x) => parse(SC.operation, await api(cx, 'GET', `/operations/merge/id:${x.operation_id}`), `${NAME} merge`),
    )
    if (op.status === 'failed' || op.status === 'cancel')
      throw new Error(
        `${NAME}: the merge of PR ${n} ${op.status === 'cancel' ? 'was canceled' : 'failed'}: ${op.error?.message ?? ''}`,
      )
  },
  issueComment: cannot(NAME, 'comment on an issue'),
  recent: cannot(NAME, 'tell what happens in a repository'),
  comment: (cx, pr, body) =>
    api(cx, 'POST', `${where(cx).pulls}/${slug(pr)}/comments`, { body, publish: true }).then(() => {}),
  noteEdit: (cx, id, body) => api(cx, 'PATCH', `/pull_comments/id:${commentId(id)}`, { body }).then(() => {}),
  noteDelete: (cx, id) => api(cx, 'DELETE', `/pull_comments/id:${commentId(id)}`).then(() => {}),
  reply(cx, thread, body) {
    const r = unref(thread)
    return api(cx, 'POST', `${where(cx).pulls}/${r.n}/comments`, { body, parent_id: r.id, publish: true }).then(
      () => {},
    )
  },
  // A thread that needs no resolution goes through awaiting it first: SourceCraft refuses the step straight to resolved.
  async resolve(cx, thread, resolved) {
    const { id } = unref(thread),
      at = `/pull_comments/id:${id}`
    if (resolved) {
      const c = parse(SC.comment, await api(cx, 'GET', at), `${NAME} comment`)
      if (c.resolution_state === 'no_resolution_needed')
        await api(cx, 'PATCH', at, { resolution_state: 'awaiting_resolution' })
    }
    await api(cx, 'PATCH', at, { resolution_state: resolved ? 'resolved' : 'awaiting_resolution' })
  },
  // SourceCraft keeps no review rounds with their commit: the line's own rounds stand alone.
  reviews: () => Promise.resolve([]),
  // A block has no commit on SourceCraft: it stands on the head while it holds.
  async openReview(cx, n) {
    const [p, cs, rs] = await Promise.all([pullOf(cx, n), comments(cx, n), reviewersOf(cx, n)])
    return {
      unresolved: cs.filter((c) => !c.parent_id && c.resolution_state === 'awaiting_resolution').length,
      changes: p.source?.sha && rs.some((r) => r.review_decision === 'block') ? [p.source.sha] : [],
    }
  },
  refspec: headBranch(NAME),
  owners: async (env) =>
    (parse(SC.orgs, await api(homeCx(env), 'GET', '/me/orgs'), `${NAME} organizations`).organizations ?? []).map(
      (o) => o.slug,
    ),
  // shortcut: one page of 100; page when an organization has more.
  async repos(env, owner) {
    const x = await api(homeCx(env), 'GET', `/orgs/${encodeURIComponent(owner)}/repos?page_size=100`)
    return (parse(SC.repos, x, `${NAME} repositories`).repositories ?? []).map((r) => ({
      name: `${owner}/${r.slug}`,
      source: r.clone_url?.https ?? gitUrl(`${owner}/${r.slug}`),
      private: r.visibility !== 'public',
      updatedAt: r.last_updated ?? '',
      description: r.description ?? '',
    }))
  },
  missing: (env, repo) => absent(api(homeCx(env), 'GET', where(homeCx(env, `sourcecraft.dev/${repo}`)).at)),
  clone(env, repo, dir) {
    const cx = homeCx(env, repo),
      w = where(cx),
      url = gitUrl(`${w.org}/${w.repo}`)
    return cloneAs(env, tokenLogin(url, tokenOf(cx, 'sourcecraft')), url, dir)
  },
  async createRepo(env, repo, dir) {
    const cx = homeCx(env),
      [owner, slug] = ownerName(repo)
    const made = parse(
      SC.repo,
      await api(cx, 'POST', `/orgs/${encodeURIComponent(owner)}/repos`, { slug, visibility: 'private' }),
      `${NAME} repo`,
    )
    const url = gitUrl(repo)
    await publish(env, tokenLogin(url, tokenOf(cx, 'sourcecraft')), url, dir)
    return made.web_url ?? `https://sourcecraft.dev/${repo}`
  },
}
