// Bitbucket Cloud over its REST API 2.0, with a token in the host env: BITBUCKET_TOKEN, an Atlassian API token with
// BITBUCKET_EMAIL (Basic), or a workspace or repository access token alone (Bearer). BITBUCKET_API names another API
// base (default https://api.bitbucket.org/2.0).
import { bitbucket as BB, type BbComment, type BbPull } from './external-bitbucket-schema.ts'
import { envOf, rest } from './forge-rest.ts'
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

const NAME = FORGES.bitbucket.name
const MERGE_WAIT_MS = 30_000

// The repository's workspace and slug (bitbucket.org/workspace/repo).
function where(cx: ForgeCx) {
  const [, ws, repo] = (cx.repo ?? '').split('/')
  if (!ws || !repo) throw new Error(`${NAME}: the project has no ${NAME} repository`)
  const at = `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}`
  return { at, pulls: `${at}/pullrequests`, web: `https://bitbucket.org/${ws}/${repo}` }
}
const baseOf = (cx: ForgeCx) => (envOf(cx, 'BITBUCKET_API') || 'https://api.bitbucket.org/2.0').replace(/\/+$/, '')
async function api(cx: ForgeCx, method: string, path: string, body?: object) {
  const token = envOf(cx, 'BITBUCKET_TOKEN'),
    email = envOf(cx, 'BITBUCKET_EMAIL')
  if (!token)
    throw new HostError(
      'forge',
      `${NAME}: set BITBUCKET_TOKEN in this host's env (an API token with BITBUCKET_EMAIL, or an access token)`,
    )
  return rest(
    {
      name: NAME,
      base: baseOf(cx),
      auth: email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`,
      token,
      refused: `${NAME} refused the token in BITBUCKET_TOKEN`,
      said: (j) => BB.error.safeParse(j).data?.error?.message,
    },
    method,
    path,
    body,
  )
}
// Every page of a list (its next URL). A next off the API base is refused: the token goes nowhere else. Past PAGES
// pages, refused: a merge gate must not read a part.
const PAGES = 50
async function every<T>(cx: ForgeCx, path: string, read: (x: unknown) => { values: T[]; next?: string | null }) {
  const out: T[] = [],
    base = `${baseOf(cx)}/`
  for (let page = 0; page < PAGES; page++) {
    const { values, next } = read(await api(cx, 'GET', path))
    out.push(...values)
    if (!next) return out
    if (!next.startsWith(base)) throw new Error(`${NAME}: a next page off the API base`) // its URL may carry a secret
    path = next.slice(base.length - 1)
  }
  throw new Error(`${NAME}: more than ${PAGES} pages`)
}
// closed_on, a merge's time, comes only when asked for (updated_on moves with any comment)
const ONE = encodeURIComponent('+closed_on'),
  MANY = encodeURIComponent('+values.closed_on')
const pullsPage = (x: unknown) => parse(BB.pulls, x, `${NAME} pulls`)
// A filter's branch name: its quote and backslash dropped, as the filter's string takes no escape here. shortcut: a
// branch with a quote finds none of its PRs; hostd names the factory's branches, so read every page if one appears.
// A PR of head itself, as the filter may match more (its stripped quotes).
const ofHead = (p: BbPull, head: string) => p.source?.branch?.name === head
const fromBranch = (head: string) => encodeURIComponent(`source.branch.name="${head.replace(/["\\]/g, '')}"`)

const num = (pr: string) => {
  const n = prNumber(pr) ?? Number(pr)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a ${NAME} pull request: ${pr}`)
  return n
}
const pullOf = async (cx: ForgeCx, n: number) =>
  parse(BB.pull, await api(cx, 'GET', `${where(cx).pulls}/${n}?fields=${ONE}`), `${NAME} pull`)
// A PR names its commits by a short hash: the full one, from the repository.
const full = async (cx: ForgeCx, h: string | null | undefined) =>
  !h
    ? null
    : h.length === 40
      ? h
      : parse(BB.commit, await api(cx, 'GET', `${where(cx).at}/commit/${encodeURIComponent(h)}`), `${NAME} commit`).hash
const comments = (cx: ForgeCx, n: number) =>
  every(cx, `${where(cx).pulls}/${n}/comments?pagelen=100`, (x) => parse(BB.comments, x, `${NAME} comments`)).then(
    (cs) => cs.filter((c) => !c.pending), // a deleted root stays: its replies hang on it
  )
// A thread or a note's id as the clients hold it: its PR's number, then its (root) comment's id.
const ids = (r: string) => {
  const m = /^(\d+):(\d+)$/.exec(r)
  if (!m) throw new Error(`not a ${NAME} id: ${r}`)
  return { n: Number(m[1]), id: Number(m[2]) }
}

const STATE: Record<string, ForgePr['state']> = { OPEN: 'open', MERGED: 'merged' }
const stateOf = (p: BbPull) => STATE[p.state] ?? 'closed'
const mergedAt = (p: BbPull) => (p.state === 'MERGED' ? (p.closed_on ?? null) : null)
const crossRepo = (p: BbPull) => {
  const a = p.source?.repository?.full_name,
    b = p.destination?.repository?.full_name
  return !!a && !!b && a.toLowerCase() !== b.toLowerCase()
}
const VERDICT: Record<string, PrReviewer['state']> = { approved: 'approved', changes_requested: 'changes' }
const toPr = (cx: ForgeCx, p: BbPull): PullRequest => ({
  number: p.id,
  title: p.title ?? '',
  url: `${where(cx).web}/pull-requests/${p.id}`,
  author: p.author?.nickname ?? p.author?.display_name ?? '',
  head: p.source?.branch?.name ?? '',
  base: p.destination?.branch?.name ?? '',
  state: stateOf(p),
  draft: !!p.draft,
  crossRepo: crossRepo(p),
  review: null, // a list has no participants: a PR's view shows its reviews
  checks: null, // a PR's checks show on its view (its head's statuses)
  mergeable: 'unknown', // Bitbucket says no more than its conflicts in the diff
  updatedAt: p.updated_on ?? '',
  ...(mergedAt(p) && { mergedAt: mergedAt(p)! }),
})

// A PR's checks: its head commit's statuses (Pipelines and any other build), one for each key.
const CHECK: Record<string, PrCheck['state']> = { SUCCESSFUL: 'pass', FAILED: 'fail', STOPPED: 'fail' }
const checksOf = async (cx: ForgeCx, p: BbPull, head: string | null) =>
  !head
    ? []
    : // refname: the head branch's statuses and the unscoped ones, not another branch's on the same commit
      (
        await every(
          cx,
          `${where(cx).at}/commit/${head}/statuses?refname=${encodeURIComponent(p.source?.branch?.name ?? '')}&pagelen=100`,
          (x) => parse(BB.statuses, x, `${NAME} statuses`),
        )
      ).map((s): PrCheck => ({
        name: s.name || s.key || '',
        state: CHECK[s.state ?? ''] ?? 'pending',
        ...(s.created_on && { startedAt: s.created_on }),
        ...(s.state !== 'INPROGRESS' && s.updated_on && { completedAt: s.updated_on }),
        ...(s.url && { url: s.url }),
      }))
// A PR's merge as Bitbucket would check it now: conflicting by its git check; mergeable when git's is clean and no
// other check blocks (a check that waits for the merge itself does not).
async function mergeableOf(cx: ForgeCx, n: number): Promise<ForgePr['mergeable']> {
  const cs = await every(cx, `${where(cx).pulls}/${n}/mergeability/checks`, (x) =>
    parse(BB.mergeability, x, `${NAME} mergeability`),
  )
  const g = cs.find((c) => c.type === 'git_mergeability_check')
  if (g?.reason === 'conflicts') return 'conflicting'
  if (!g || g.status === 'PENDING' || g.status === 'UNKNOWN') return 'unknown'
  // the PR's state (a draft) is the factory's own step, made ready just before the merge
  return cs.some((c) => c.blocking && c.type !== 'pullrequest_state_check') ? 'unknown' : 'mergeable'
}
const author = (c: BbComment) => c.user?.nickname ?? c.user?.display_name ?? ''
const said = (c: BbComment, id: string) => ({
  id,
  author: author(c),
  at: c.created_on ?? '',
  body: c.content?.raw ?? '',
})
const cannot = (what: string) => () => Promise.reject(new HostError('forge', `${NAME} cannot ${what} yet`))

export const bitbucketForge: ForgePort = {
  kind: 'bitbucket',
  caps: FORGES.bitbucket.caps,
  async list(cx) {
    const { pulls } = where(cx)
    const [open, merged] = await Promise.all([
      every(cx, `${pulls}?state=OPEN&pagelen=50&fields=${MANY}`, pullsPage),
      api(cx, 'GET', `${pulls}?state=MERGED&sort=-updated_on&pagelen=20&fields=${MANY}`).then(
        (x) => pullsPage(x).values,
      ),
    ])
    return [...open, ...merged].map((p) => toPr(cx, p))
  },
  async view(cx, n) {
    const w = where(cx)
    const p = await pullOf(cx, n)
    const [cs, files, commits, checks, me] = await Promise.all([
      comments(cx, n),
      every(cx, `${w.pulls}/${n}/diffstat?pagelen=100`, (x) => parse(BB.diffstat, x, `${NAME} diffstat`)),
      every(cx, `${w.pulls}/${n}/commits?pagelen=100`, (x) => parse(BB.commits, x, `${NAME} commits`)),
      full(cx, p.source?.commit?.hash).then((h) => checksOf(cx, p, h)),
      // an access token, or an API token with no account scope, may not read its user: no viewer then
      api(cx, 'GET', '/user').then(
        (x) => parse(BB.user, x, `${NAME} user`),
        () => null,
      ),
    ])
    const replies = Map.groupBy(
      cs.filter((c) => c.parent),
      (c) => c.parent!.id,
    )
    const roots = cs.filter((c) => !c.parent)
    const notes: PrNote[] = roots
      .filter((c) => !c.inline?.path)
      .flatMap((c) => [c, ...(replies.get(c.id) ?? [])])
      .filter((c) => !c.deleted)
      .map((c) => ({ kind: 'comment', ...said(c, `${n}:${c.id}`) }))
    const threads: PrThread[] = roots
      .filter((c) => c.inline?.path)
      .map((c) => {
        const line = c.inline?.to ?? c.inline?.from
        return {
          id: `${n}:${c.id}`,
          path: c.inline!.path!,
          ...(typeof line === 'number' && { line }),
          hunk: '', // shortcut: Bitbucket gives no hunk; cut it from the PR's diff if the view needs it
          resolved: !!c.resolution,
          outdated: false,
          comments: [c, ...(replies.get(c.id) ?? [])].filter((x) => !x.deleted).map((x) => said(x, `${n}:${x.id}`)),
        }
      })
      .filter((t) => t.comments.length)
    return {
      title: p.title ?? '',
      author: p.author?.nickname ?? p.author?.display_name ?? '',
      createdAt: p.created_on ?? '',
      body: p.summary?.raw ?? '',
      labels: [],
      reviewers: (p.participants ?? []).flatMap((r) => {
        const login = r.user?.nickname ?? r.user?.display_name,
          state = VERDICT[r.state ?? ''] ?? (r.role === 'REVIEWER' ? 'requested' : null)
        return login && state ? [{ login, state }] : []
      }),
      checks,
      notes: notes.sort((a, b) => b.at.localeCompare(a.at)),
      threads,
      commits: commits.map((c) => ({
        sha: c.hash,
        headline: (c.message ?? '').split('\n')[0]!,
        author: c.author?.user?.nickname ?? c.author?.raw ?? '',
        at: c.date ?? '',
      })),
      files: files.flatMap((f) => {
        const path = f.new?.path ?? f.old?.path
        return path ? [{ path, added: f.lines_added ?? 0, removed: f.lines_removed ?? 0 }] : []
      }),
      viewer: me?.nickname ?? me?.display_name ?? '',
    }
  },
  async pr(cx, pr, need) {
    const p = await pullOf(cx, num(pr))
    const [headSha, mergeSha] = await Promise.all([
      full(cx, p.source?.commit?.hash),
      p.state === 'MERGED' ? full(cx, p.merge_commit?.hash) : null,
    ])
    return {
      state: stateOf(p),
      head: p.source?.branch?.name ?? null,
      headSha,
      base: p.destination?.branch?.name ?? null,
      mergeSha,
      mergedAt: mergedAt(p),
      draft: !!p.draft,
      mergeable: need === 'merge' ? await mergeableOf(cx, p.id) : null,
      crossRepo: crossRepo(p),
      checks: need === 'merge' ? await checksOf(cx, p, headSha) : [],
    }
  },
  async landed(cx, head) {
    const ps = await every(
      cx,
      `${where(cx).pulls}?state=MERGED&q=${fromBranch(head)}&pagelen=50&fields=${MANY}`,
      pullsPage,
    )
    return Promise.all(
      ps
        .filter((p) => ofHead(p, head))
        .map(async (p) => ({
          number: p.id,
          mergeSha: await full(cx, p.merge_commit?.hash),
          mergedAt: mergedAt(p),
          base: p.destination?.branch?.name ?? null,
          crossRepo: crossRepo(p),
        })),
    )
  },
  checks: async (cx, n) => {
    const p = await pullOf(cx, n)
    return checksOf(cx, p, await full(cx, p.source?.commit?.hash))
  },
  checkLog: cannot("read a check's log"),
  rerun: cannot('run a check again'),
  rerunFailed: cannot('run a check again'),
  // A draft PR of head, already pushed, into the main branch, titled by head's last commit. An open one of head:
  // adopted.
  async create(cx, head) {
    const { pulls, web } = where(cx)
    // a fork's PR of a branch of the same name is not this one
    const own = (await every(cx, `${pulls}?state=OPEN&q=${fromBranch(head)}&pagelen=50`, pullsPage)).find(
      (p) => ofHead(p, head) && !crossRepo(p),
    )
    if (own) return `${web}/pull-requests/${own.id}`
    const title = await runFile(['git', 'log', '-1', '--format=%s', head, '--'], { cwd: cx.cwd, env: cx.env }).then(
      (r) => (r.code === 0 && r.stdout.trim()) || head,
    )
    const made = parse(
      BB.pull,
      await api(cx, 'POST', pulls, { title, source: { branch: { name: head } }, draft: true }),
      `${NAME} pull`,
    )
    return `${web}/pull-requests/${made.id}`
  },
  edit: (cx, n, e) =>
    api(cx, 'PUT', `${where(cx).pulls}/${n}`, {
      ...(e.title !== undefined && { title: e.title }),
      ...(e.body !== undefined && { description: e.body }),
      ...(e.base !== undefined && { destination: { branch: { name: e.base } } }),
    }).then(() => {}),
  ready: (cx, pr) => api(cx, 'PUT', `${where(cx).pulls}/${num(pr)}`, { draft: false }).then(() => {}),
  async close(cx, pr, body) {
    const n = num(pr)
    if (body !== undefined) await bitbucketForge.comment(cx, pr, body)
    await api(cx, 'POST', `${where(cx).pulls}/${n}/decline`)
  },
  updateBranch: cannot('merge the base into a branch'),
  // No sha to pin in Bitbucket's merge: the head is read again just before it, and a moved one refused (Bitbucket
  // itself refuses a ref that moves during the merge). A merge queue answers 202: followed for MERGE_WAIT_MS, then
  // the poll reads it.
  async merge(cx, pr, o) {
    const n = num(pr),
      at = `${where(cx).pulls}/${n}`
    if (o.sha && (await full(cx, (await pullOf(cx, n)).source?.commit?.hash)) !== o.sha)
      throw new Error(`${NAME}: PR ${n}'s head moved off ${o.sha.slice(0, 12)}; not merged`)
    const r = await api(cx, 'POST', `${at}/merge`, { merge_strategy: o.squash ? 'squash' : 'merge_commit' })
    let p = BB.pull.safeParse(r).data
    for (const end = Date.now() + MERGE_WAIT_MS; p?.state !== 'MERGED' && Date.now() < end;) {
      if (p && p.state !== 'OPEN') throw new Error(`${NAME}: PR ${n} is ${p.state.toLowerCase()}; not merged`)
      await Bun.sleep(1000)
      p = await pullOf(cx, n)
    }
  },
  comment: (cx, pr, body) =>
    api(cx, 'POST', `${where(cx).pulls}/${num(pr)}/comments`, { content: { raw: body } }).then(() => {}),
  noteEdit(cx, id, body) {
    const r = ids(id)
    return api(cx, 'PUT', `${where(cx).pulls}/${r.n}/comments/${r.id}`, { content: { raw: body } }).then(() => {})
  },
  noteDelete(cx, id) {
    const r = ids(id)
    return api(cx, 'DELETE', `${where(cx).pulls}/${r.n}/comments/${r.id}`).then(() => {})
  },
  reply(cx, thread, body) {
    const r = ids(thread)
    return api(cx, 'POST', `${where(cx).pulls}/${r.n}/comments`, {
      content: { raw: body },
      parent: { id: r.id },
    }).then(() => {})
  },
  resolve(cx, thread, resolved) {
    const r = ids(thread)
    return api(cx, resolved ? 'POST' : 'DELETE', `${where(cx).pulls}/${r.n}/comments/${r.id}/resolve`).then(() => {})
  },
  // Bitbucket keeps no review rounds with their commit: the line's own rounds stand alone.
  reviews: () => Promise.resolve([]),
  // A request for changes has no commit on Bitbucket: it stands on the head while it holds. A thread on a line only: a
  // general one shows as notes, with no resolve in duckdock.
  async openReview(cx, n) {
    const [p, cs] = await Promise.all([pullOf(cx, n), comments(cx, n)])
    const head = await full(cx, p.source?.commit?.hash)
    return {
      unresolved: cs.filter(
        (c) =>
          !c.parent
          && c.inline?.path
          && !c.resolution
          && (!c.deleted || cs.some((x) => x.parent?.id === c.id && !x.deleted)),
      ).length,
      changes: head && (p.participants ?? []).some((x) => x.state === 'changes_requested') ? [head] : [],
    }
  },
  // Bitbucket keeps no ref of its PRs in git: the head branch itself (a fork's head: by its sha, gh.ts).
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
