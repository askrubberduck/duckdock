// SourceCraft (Yandex) over its REST API, with a personal access token in the host env (SOURCECRAFT_TOKEN, a secret
// reference as any): its src CLI is not needed. SOURCECRAFT_API names another API base (default api.sourcecraft.tech).
import { sourcecraft as SC, type ScComment, type ScPull } from './external-sourcecraft-schema.ts'
import type { ForgeCx, ForgePort, ForgePr } from './forges.ts'
import { runFile } from './hostd/proc.ts'
import {
  FORGES,
  HostError,
  type PrCheck,
  type PrNote,
  type PrReviewer,
  type PrThread,
  prNumber,
  type PullRequest,
} from './protocol.ts'
import { parse } from './settings-schema.ts'

const LIMIT_MS = 30_000,
  MERGE_WAIT_MS = 30_000
const DONE = new Set(['success', 'failed', 'cancel'])
const NAME = FORGES.sourcecraft.name

// The repository's org and repo slugs (sourcecraft.dev/org/repo).
function where(cx: ForgeCx) {
  const [, org, repo] = (cx.repo ?? '').split('/')
  if (!org || !repo) throw new Error(`${NAME}: the project has no ${NAME} repository`)
  return { org, repo, pulls: `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/pulls` }
}
// A variable as a CLI port's process gets it: the host env layer over hostd's own.
const envOf = (cx: ForgeCx, k: string) => cx.env[k] ?? process.env[k]
// One REST call: JSON in and out, the token as a bearer. A refusal says SourceCraft's own message; the token never.
async function api(cx: ForgeCx, method: string, path: string, body?: object): Promise<unknown> {
  const token = envOf(cx, 'SOURCECRAFT_TOKEN')
  if (!token)
    throw new HostError('forge', `${NAME}: set SOURCECRAFT_TOKEN in this host's env (a personal access token)`)
  const base = (envOf(cx, 'SOURCECRAFT_API') || 'https://api.sourcecraft.tech').replace(/\/+$/, '')
  // The token out of any text that may echo it: a plain env variable is no secret the redactor knows.
  const hide = (s: string) => s.split(token).join('***')
  const fail = (what: string) => new Error(hide(`${NAME} ${method} ${path.split('?')[0]}: ${what}`))
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(LIMIT_MS),
  }).catch((e: Error) => Promise.reject(fail(e.message)))
  if (r.status === 401) throw new HostError('forge', `${NAME} refused the token in SOURCECRAFT_TOKEN`)
  const text = await r.text()
  let json: unknown = null
  try {
    json = text.trim() ? JSON.parse(text) : null
  } catch {
    throw fail(`HTTP ${r.status}, not JSON`)
  }
  if (r.ok) return json
  throw fail(SC.error.safeParse(json).data?.message || `HTTP ${r.status}`)
}
// Every page of a paged list (page_token), as one list. Past PAGES pages, refused: a merge gate must not read a part.
const PAGES = 50
async function every<T>(cx: ForgeCx, path: string, read: (x: unknown) => { items: T[]; next?: string | null }) {
  const out: T[] = []
  let token = ''
  for (let page = 0; page < PAGES; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const { items, next } = read(
      await api(cx, 'GET', `${path}${sep}page_size=100${token && `&page_token=${encodeURIComponent(token)}`}`),
    )
    out.push(...items)
    if (!next) return out
    token = next
  }
  throw new Error(`${NAME} ${path}: more than ${PAGES} pages`)
}

const slug = (pr: string) => {
  const n = prNumber(pr) ?? Number(pr)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a ${NAME} pull request: ${pr}`)
  return n
}
const pullOf = async (cx: ForgeCx, n: number) =>
  parse(SC.pull, await api(cx, 'GET', `${where(cx).pulls}/${n}`), `${NAME} pull`)
const comments = (cx: ForgeCx, n: number) =>
  every(cx, `${where(cx).pulls}/${n}/comments`, (x) => {
    const r = parse(SC.comments, x, `${NAME} comments`)
    return { items: (r.pull_request_comments ?? []).filter((c) => !c.is_deleted), next: r.next_page_token }
  })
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
  const { org, repo } = where(cx)
  const r = parse(
    SC.repo,
    await api(cx, 'GET', `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}`),
    `${NAME} repo`,
  )
  return { web: r.web_url ?? `https://sourcecraft.dev/${org}/${repo}`, base: r.default_branch ?? 'main' }
}
const toPr = (p: ScPull, web: string): PullRequest => ({
  number: Number(p.slug),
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
const VERDICT: Record<string, PrReviewer['state']> = {
  approve: 'approved',
  trust: 'approved',
  block: 'changes',
  abstain: 'commented',
}
const author = (c: ScComment) => c.author?.slug ?? ''
const cannot = (what: string) => () => Promise.reject(new HostError('forge', `${NAME} cannot ${what} yet`))

export const sourcecraftForge: ForgePort = {
  kind: 'sourcecraft',
  caps: FORGES.sourcecraft.caps,
  async list(cx) {
    const { pulls } = where(cx)
    const read = (x: unknown) => parse(SC.pulls, x, `${NAME} pulls`).pull_requests ?? []
    const [{ web }, open, merged] = await Promise.all([
      webOf(cx),
      every(cx, `${pulls}?filter=${encodeURIComponent('status=open or status=draft or status=merging')}`, (x) => ({
        items: read(x),
        next: parse(SC.pulls, x, `${NAME} pulls`).next_page_token,
      })),
      api(cx, 'GET', `${pulls}?filter=${encodeURIComponent('status=merged')}&sort_by=-updated_at&page_size=20`).then(
        read,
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
    const notes: PrNote[] = roots
      .filter((c) => !c.anchor?.path)
      .map((c) => ({ kind: 'comment', id: c.id, author: author(c), at: c.created_at ?? '', body: c.body ?? '' }))
    const threads: PrThread[] = roots
      .filter((c) => c.anchor?.path)
      .map((c) => {
        const line = c.anchor?.position?.to ?? c.anchor?.position?.from
        return {
          id: ref(n, c.id),
          path: c.anchor!.path!,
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
      mergeable: !ch
        ? null
        : ch.conflicts === 'failure'
          ? 'conflicting'
          : ch.conflicts === 'success'
            ? 'mergeable'
            : 'unknown',
      crossRepo: fork(p),
      checks: ch?.checks ?? [],
    }
  },
  async landed(cx, head) {
    const filter = encodeURIComponent(`status=merged and source_branch="${head.replace(/["\\]/g, '')}"`)
    const ps = await every(cx, `${where(cx).pulls}?filter=${filter}`, (x) => {
      const r = parse(SC.pulls, x, `${NAME} pulls`)
      return { items: r.pull_requests ?? [], next: r.next_page_token }
    })
    return ps.map((p) => ({
      number: Number(p.slug),
      mergeSha: p.merge_info?.merge_commit_hash ?? null,
      mergedAt: mergedAt(p),
      base: p.target_branch,
      crossRepo: fork(p),
    }))
  },
  checks: async (cx, n) => (await checksOf(cx, n)).checks,
  checkLog: cannot("read a check's log"),
  rerun: cannot('run a check again'),
  rerunFailed: cannot('run a check again'),
  // A draft PR of head, already pushed, into the default branch, titled by head's last commit. An open one of head:
  // adopted.
  async create(cx, head) {
    const { pulls } = where(cx),
      { web, base } = await webOf(cx)
    const subject = await runFile(['git', 'log', '-1', '--format=%s', head, '--'], { cwd: cx.cwd, env: cx.env }).then(
      (r) => (r.code === 0 && r.stdout.trim()) || head,
    )
    const made = await api(cx, 'POST', pulls, {
      title: subject,
      source_branch: head,
      target_branch: base,
      publish: false,
    })
      .then((x) => parse(SC.pull, x, `${NAME} pull`))
      .catch(async (e: Error) => {
        if (!/already exists/i.test(e.message)) throw e
        const filter = encodeURIComponent(
          `(status=open or status=draft) and source_branch="${head.replace(/["\\]/g, '')}"`,
        )
        const own = parse(SC.pulls, await api(cx, 'GET', `${pulls}?filter=${filter}`), `${NAME} pulls`)
          .pull_requests?.[0]
        if (!own) throw e
        return own
      })
    return `${web}/pulls/${made.slug}`
  },
  edit: (cx, n, e) =>
    api(cx, 'PATCH', `${where(cx).pulls}/${n}`, {
      ...(e.title !== undefined && { title: e.title }),
      ...(e.body !== undefined && { description: e.body }),
    }).then(() => {}),
  ready: (cx, pr) => api(cx, 'POST', `${where(cx).pulls}/${slug(pr)}/publish`).then(() => {}),
  async close(cx, pr, comment) {
    const n = slug(pr)
    if (comment !== undefined)
      await api(cx, 'POST', `${where(cx).pulls}/${n}/comments`, { body: comment, publish: true })
    await api(cx, 'POST', `${where(cx).pulls}/${n}/discard`)
  },
  updateBranch: cannot('merge the base into a branch'),
  // SourceCraft merges asynchronously (an operation); the factory's poll reads the merge. No sha to pin: the factory's
  // own head check (M2) stands, its window open till SourceCraft starts. admin: force, past the merge checks.
  // No sha to pin in SourceCraft's merge: the head is read again just before it, and a moved one refused (a window
  // stays till SourceCraft starts). The merge runs as an operation: followed to its end for MERGE_WAIT_MS, then the
  // poll reads it.
  async merge(cx, pr, o) {
    const n = slug(pr)
    if (o.sha && (await pullOf(cx, n)).source?.sha !== o.sha)
      throw new Error(`${NAME}: PR ${n}'s head moved off ${o.sha.slice(0, 12)}; not merged`)
    let op = parse(
      SC.operation,
      await api(cx, 'POST', `${where(cx).pulls}/${n}/merge`, {
        ...(o.squash && { squash: true }),
        ...(o.admin && { force: true }),
      }),
      `${NAME} merge`,
    )
    for (const end = Date.now() + MERGE_WAIT_MS; !DONE.has(op.status ?? '') && op.operation_id && Date.now() < end;) {
      await Bun.sleep(1000)
      op = parse(SC.operation, await api(cx, 'GET', `/operations/merge/id:${op.operation_id}`), `${NAME} merge`)
    }
    if (op.status === 'failed' || op.status === 'cancel')
      throw new Error(
        `${NAME}: the merge of PR ${n} ${op.status === 'cancel' ? 'was canceled' : 'failed'}: ${op.error?.message ?? ''}`,
      )
  },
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
  // No ref of its PRs in git: the head branch itself (a fork's branch is not on this remote).
  refspec: (n, branch) => {
    if (!branch) throw new Error(`${NAME}: PR ${n} names no head branch`)
    return `refs/heads/${branch}`
  },
  owners: cannot('list owners'),
  repos: cannot('list repositories'),
  missing: cannot('check a repository'),
  clone: cannot('clone'),
  createRepo: cannot('create a repository'),
}
