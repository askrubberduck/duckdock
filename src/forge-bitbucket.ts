// Bitbucket Cloud over its REST API 2.0, with a token in the host env: BITBUCKET_TOKEN, an Atlassian API token with
// BITBUCKET_EMAIL (Basic), or a workspace or repository access token alone (Bearer). BITBUCKET_API names another API
// base (default https://api.bitbucket.org/2.0).
import { bitbucket as BB, type BbComment, type BbPull } from './external-bitbucket-schema.ts'
import {
  absent,
  cannot,
  cloneAs,
  envOf,
  headBranch,
  homeCx,
  logTail,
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

const NAME = FORGES.bitbucket.name

// The repository's workspace and slug (bitbucket.org/workspace/repo).
function where(cx: ForgeCx) {
  const [, ws, repo, more] = (cx.repo ?? '').split('/')
  if (!ws || !repo || more) throw new Error(`${NAME}: the project has no ${NAME} repository`)
  const at = `/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}`
  return { at, pulls: `${at}/pullrequests`, web: `https://bitbucket.org/${ws}/${repo}` }
}
// A repository by its name (workspace/slug): the API's path, its slug in lower case, and its clone URL.
const repoAt = (repo: string) => `/repositories/${repo.toLowerCase().split('/').map(encodeURIComponent).join('/')}`
const gitUrl = (repo: string) => `https://bitbucket.org/${repo}.git`
const baseOf = (cx: ForgeCx) => (envOf(cx, 'BITBUCKET_API') || 'https://api.bitbucket.org/2.0').replace(/\/+$/, '')
async function call(cx: ForgeCx, method: string, path: string, body?: object, accept?: string) {
  const token = tokenOf(cx, 'bitbucket'),
    email = envOf(cx, 'BITBUCKET_EMAIL')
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
    accept,
  )
}
const api = (...a: Parameters<typeof call>): Promise<unknown> => call(...a).then((r) => r.json)
// Every page of a list (its next URL). A next off the API base is refused: the token goes nowhere else.
const every = <T>(cx: ForgeCx, path: string, read: (x: unknown) => { values: T[]; next?: string | null }) => {
  const base = `${baseOf(cx)}/`
  return pages<T, string>(NAME, async (at = path) => {
    const { values, next } = read(await api(cx, 'GET', at))
    if (next && !next.startsWith(base)) throw new Error(`${NAME}: a next page off the API base`) // its URL may carry a secret
    return { items: values, next: next && next.slice(base.length - 1) }
  })
}
// closed_on, a merge's time, comes only when asked for (updated_on moves with any comment)
const ONE = encodeURIComponent('+closed_on'),
  MANY = encodeURIComponent('+values.closed_on')
const pullsPage = (x: unknown) => parse(BB.pulls, x, `${NAME} pulls`)
// A filter for head's PRs. Its string takes no escape here: a name with a quote goes by its longest part without one,
// which may match other branches too (ofHead).
const fromBranch = (head: string) => {
  const part = head.split('"').reduce((a, b) => (b.length > a.length ? b : a))
  return encodeURIComponent(`source.branch.name${part === head ? '=' : '~'}"${part}"`)
}
const ofHead = (p: BbPull, head: string) => p.source?.branch?.name === head

const num = (pr: string) => prRef(pr, `${NAME} pull request`)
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
  forge: 'bitbucket',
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

// A pipeline by its page: its repository (a fork's, for a fork's PR) and its number, which the API takes as its id.
const PIPELINE = /^https:\/\/bitbucket\.org\/([\w.-]+)\/([\w.-]+)\/(?:addon\/)?pipelines\/(?:home#!\/)?results\/(\d+)/
const pipelineAt = (url: string) => {
  const m = PIPELINE.exec(url)
  if (!m) throw new Error(`not a ${NAME} pipeline`)
  return `/repositories/${m[1]}/${m[2]}/pipelines/${m[3]}`
}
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
        ...(s.url && PIPELINE.test(s.url) && { actions: true as const }),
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
  // A pipeline's log is one per step: the last failed step's, else the last one's that ran.
  async checkLog(cx, url, all) {
    const at = `${pipelineAt(url)}/steps`
    const ran = (await every(cx, `${at}?pagelen=100`, (x) => parse(BB.steps, x, `${NAME} steps`))).filter(
      (x) => x.started_on,
    )
    const step = ran.findLast((x) => /^(FAILED|ERROR)$/.test(x.state?.result?.name ?? '')) ?? ran.at(-1)
    if (!step) throw new Error(`${NAME} printed no log`)
    const { text } = await call(cx, 'GET', `${at}/${encodeURIComponent(step.uuid)}/log`, undefined, '*/*')
    return logTail(NAME, text, all)
  },
  // Its API starts a new pipeline, deploy steps and all, but runs none again.
  rerun: cannot(NAME, 'run a check again'),
  rerunFailed: cannot(NAME, 'run a check again'),
  // A draft PR of head, already pushed, into the main branch, titled by head's last commit. An open one of head:
  // adopted.
  async create(cx, head) {
    const { pulls, web } = where(cx)
    // a fork's PR of a branch of the same name is not this one
    const own = (await every(cx, `${pulls}?state=OPEN&q=${fromBranch(head)}&pagelen=50`, pullsPage)).find(
      (p) => ofHead(p, head) && !crossRepo(p),
    )
    if (own) return `${web}/pull-requests/${own.id}`
    const made = parse(
      BB.pull,
      await api(cx, 'POST', pulls, {
        title: await subjectOf(cx, head),
        source: { branch: { name: head } },
        draft: true,
      }),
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
  updateBranch: cannot(NAME, 'merge the base into a branch'),
  // No sha to pin in Bitbucket's merge: the head is read again just before it, and a moved one refused (Bitbucket
  // itself refuses a ref that moves during the merge). A merge queue answers 202, no PR: followed (settle).
  async merge(cx, pr, o) {
    const n = num(pr),
      at = `${where(cx).pulls}/${n}`
    if (o.sha && (await full(cx, (await pullOf(cx, n)).source?.commit?.hash)) !== o.sha)
      throw new Error(`${NAME}: PR ${n}'s head moved off ${o.sha.slice(0, 12)}; not merged`)
    const r = await api(cx, 'POST', `${at}/merge`, { merge_strategy: o.squash ? 'squash' : 'merge_commit' })
    const done = (p: BbPull | undefined) => {
      if (p && p.state !== 'OPEN' && p.state !== 'MERGED')
        throw new Error(`${NAME}: PR ${n} is ${p.state.toLowerCase()}; not merged`)
      return p?.state === 'MERGED'
    }
    await settle(BB.pull.safeParse(r).data, done, () => pullOf(cx, n))
  },
  issueComment: cannot(NAME, 'comment on an issue'),
  recent: cannot(NAME, 'tell what happens in a repository'),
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
  refspec: headBranch(NAME),
  // The workspaces of the token's account: an access token, of a workspace or a repository, has none to list.
  owners: async (env) =>
    (
      await every(homeCx(env), '/user/workspaces?pagelen=100', (x) => parse(BB.workspaces, x, `${NAME} workspaces`))
    ).map((x) => x.workspace.slug),
  // shortcut: one page of 100, the latest changed first; page when a workspace has more.
  async repos(env, owner) {
    const x = await api(
      homeCx(env),
      'GET',
      `/repositories/${encodeURIComponent(owner)}?role=member&sort=-updated_on&pagelen=100`,
    )
    return parse(BB.repos, x, `${NAME} repositories`).values.map((r) => ({
      name: r.full_name,
      source: gitUrl(r.full_name),
      private: r.is_private !== false,
      updatedAt: r.updated_on ?? '',
      description: r.description ?? '',
    }))
  },
  missing: (env, repo) => absent(api(homeCx(env), 'GET', repoAt(repo))),
  clone(env, repo, dir) {
    const cx = homeCx(env, repo),
      url = `${where(cx).web}.git`
    return cloneAs(env, tokenLogin(url, tokenOf(cx, 'bitbucket')), url, dir)
  },
  async createRepo(env, repo, dir) {
    const cx = homeCx(env),
      url = gitUrl(repo.toLowerCase())
    await api(cx, 'POST', repoAt(repo), { scm: 'git', is_private: true })
    await publish(env, tokenLogin(url, tokenOf(cx, 'bitbucket')), url, dir)
    return url.replace(/\.git$/, '')
  },
}
