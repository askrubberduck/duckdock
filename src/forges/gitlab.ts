// GitLab.com and self-hosted GitLab through the host's `glab`: its own login (`glab auth login`), or GITLAB_TOKEN in
// the host env. Each call is `glab api` on REST v4 at the repository's own host, so one login per host serves all.
import { Duration } from '../lib/time.ts'
import { netEnv } from '../node/git.ts'
import { runFile } from '../node/proc.ts'
import {
  type ForgeItem,
  FORGES,
  HostError,
  type ItemKind,
  type PrCheck,
  type PrNote,
  type PrReviewer,
  type PullRequest,
} from '../protocol.ts'
import { gitlab as GL, type GitlabJob, type GitlabMr, type GitlabWritten } from '../schema/external/gitlab.ts'
import { parse } from '../schema/settings.ts'
import type { ForgeCx, ForgePort, ForgePr } from './forges.ts'
import { cannot, homeCx, logTail, ownerName, PAGES, prRef, publish, rerunEach, subjectOf } from './rest.ts'

const LIMIT_MS = 30_000,
  LONG_MS = 10 * Duration.Minute // a clone or a first push
// The owners, the repositories and a new project are gitlab.com's. shortcut: one host; take it from the login's hosts
// (ForgeAuth.logins) once a human asks for a self-hosted GitLab here.
const HOME_HOST = 'gitlab.com'

// GitLab's own reason for a refusal: glab prints its answer's message on stdout, and only the HTTP status on stderr.
function said(stdout: string) {
  try {
    const m: unknown = JSON.parse(stdout)?.message
    return typeof m === 'string' ? m : m ? JSON.stringify(m) : ''
  } catch {
    return ''
  }
}
// stdout, else an error saying what to do on this host (kind forge: no glab, no login).
async function glab(cx: ForgeCx, args: string[], stdin?: string, timeoutMs = LIMIT_MS) {
  const { code, stdout, stderr } = await runFile(['glab', ...args], { cwd: cx.cwd, env: cx.env, timeoutMs, stdin })
  if (code === 0) return stdout
  if (code === 127) throw new HostError('forge', 'glab not found on this host; install GitLab CLI')
  if (/\b401\b|glab auth login|not logged in/i.test(stderr))
    throw new HostError('forge', 'glab is not logged in; run `glab auth login` on this host')
  throw Object.assign(
    new Error(
      said(stdout)
        || stderr.split('\n').find((l) => l.trim())
        || (code === null ? `glab: no answer within ${timeoutMs / 1000} s` : `glab ${args[0]}: exit ${code}`),
    ),
    { stderr },
  )
}

// The repository's host and its project's path in the API (host/group/…/repo).
function where(cx: ForgeCx) {
  const [host, ...path] = (cx.repo ?? '').split('/')
  if (!host || path.length < 2) throw new Error('GitLab: the project has no GitLab repository')
  return { host, project: `projects/${encodeURIComponent(path.join('/'))}` }
}
// One REST call on the repository's project (at: another project, a fork's pipeline); body goes as JSON on stdin.
async function api(cx: ForgeCx, method: string, path: string, body?: object, at?: string): Promise<unknown> {
  const { host, project: own } = where(cx),
    project = at ?? own
  const out = await glab(
    cx,
    [
      'api',
      '--hostname',
      host,
      '-X',
      method,
      `${project}${path}`,
      ...(body ? ['-H', 'Content-Type: application/json', '--input', '-'] : []),
    ],
    body && JSON.stringify(body),
  )
  return out.trim() ? JSON.parse(out) : null
}
const trace = (cx: ForgeCx, url: string) => {
  const j = jobOf(url)
  return glab(cx, ['api', '--hostname', where(cx).host, `${j.project}/jobs/${j.id}/trace`])
}
// shortcut: one page of 100 (a project's MRs, a login's groups and projects); page when one lists more.
const MANY = 'per_page=100'
// Every page of an MR's list (its discussions, jobs, commits, files): one page short would let a merge pass an open
// thread or a failed job. Past PAGES pages, refused. per: a page's size; GitLab 16 gives 30 files at most.
async function every(cx: ForgeCx, path: string, at?: string, per = 100): Promise<unknown[]> {
  const out: unknown[] = []
  for (let page = 1; page <= PAGES; page++) {
    const x = await api(
      cx,
      'GET',
      `${path}${path.includes('?') ? '&' : '?'}per_page=${per}&page=${page}`,
      undefined,
      at,
    )
    if (!Array.isArray(x)) throw new Error(`glab api ${path}: not a list`)
    out.push(...x)
    if (x.length < per) return out
  }
  throw new Error(`glab api ${path}: more than ${PAGES * per} items`)
}

const iid = (pr: string) => prRef(pr, 'GitLab merge request')
const mrOf = async (cx: ForgeCx, n: number) => parse(GL.mr, await api(cx, 'GET', `/merge_requests/${n}`), 'glab api')
// A note's or a thread's id as the clients hold it: its MR's iid, then its own (GitLab's ids live under the MR).
const ref = (n: number, id: string | number) => `${n}:${id}`
const unref = (r: string) => {
  const m = /^(\d+):([0-9a-f]+)$/i.exec(r)
  if (!m) throw new Error(`not a GitLab note: ${r}`)
  return { n: Number(m[1]), id: m[2]! }
}

// locked: GitLab's state while it merges; not closed, the next read says merged
const STATE: Record<string, ForgePr['state']> = { opened: 'open', merged: 'merged', closed: 'closed', locked: 'open' }
const PENDING = new Set(['checking', 'unchecked', 'preparing'])
// The commit a merged MR left on its base: the merge or squash commit; a fast-forward lands the head itself.
const landedSha = (m: GitlabMr) =>
  m.merge_commit_sha ?? m.squash_commit_sha ?? (m.state === 'merged' ? (m.sha ?? null) : null)
const fork = (m: GitlabMr) =>
  m.source_project_id != null && m.target_project_id != null && m.source_project_id !== m.target_project_id

// A job of the MR's pipeline as a check: its log and a retry are GitLab's (actions).
const CHECK: Record<string, PrCheck['state']> = {
  success: 'pass',
  failed: 'fail',
  canceled: 'fail',
  skipped: 'skipped',
}
// A job allowed to fail, failed or left manual, holds nothing; a blocking manual one waits for its run.
const checkOf = (j: GitlabJob): PrCheck => {
  const state =
    (j.status === 'failed' || j.status === 'manual') && j.allow_failure
      ? 'skipped'
      : (CHECK[j.status ?? ''] ?? 'pending')
  const url = j.web_url && /^https?:\/\//i.test(j.web_url) ? j.web_url : undefined
  return {
    name: j.name ?? '',
    state,
    ...(j.started_at && { startedAt: j.started_at }),
    ...(j.finished_at && { completedAt: j.finished_at }),
    ...(url && { url, actions: true as const }),
  }
}
// The MR's pipeline runs in its source project: a fork's, for a fork's MR.
const jobs = async (cx: ForgeCx, m: GitlabMr) => {
  const p = m.head_pipeline
  if (!p) return []
  const at = p.project_id == null ? undefined : `projects/${p.project_id}`
  return parse(GL.jobs, await every(cx, `/pipelines/${p.id}/jobs`, at), 'glab api').map(checkOf)
}
// A job by its page, https://<host>/<project path>/-/jobs/<id>: its project and id.
const jobOf = (url: string) => {
  const m = /^https?:\/\/[^/]+\/(.+?)\/-\/jobs\/(\d+)/.exec(url)
  if (!m) throw new Error('not a GitLab job')
  return { project: `projects/${encodeURIComponent(m[1]!)}`, id: m[2]! }
}
const retry = (cx: ForgeCx, url: string) => {
  const j = jobOf(url)
  return api(cx, 'POST', `/jobs/${j.id}/retry`, undefined, j.project).then(() => {})
}

const REVIEW: Record<string, PullRequest['review']> = { not_approved: 'required', requested_changes: 'changes' }
// The list has no pipeline: a PR's checks show on its view. shortcut: no approved state either; read
// /approvals per MR if a list must show it.
const toPr = (m: GitlabMr): PullRequest => ({
  number: m.iid,
  forge: 'gitlab',
  title: m.title ?? '',
  url: m.web_url ?? '',
  author: m.author?.username ?? '',
  head: m.source_branch,
  base: m.target_branch,
  state: STATE[m.state] ?? 'closed',
  draft: !!m.draft,
  crossRepo: fork(m),
  review: REVIEW[m.detailed_merge_status ?? ''] ?? null,
  checks: null,
  mergeable: m.has_conflicts
    ? 'conflict'
    : m.detailed_merge_status === 'mergeable'
      ? 'clean'
      : PENDING.has(m.detailed_merge_status ?? '') || !m.detailed_merge_status
        ? 'unknown'
        : 'blocked',
  ...(m.detailed_merge_status === 'need_rebase' && { behind: true as const }),
  updatedAt: m.updated_at ?? '',
  ...(m.merged_at && { mergedAt: m.merged_at }),
})

const VERDICT: Record<string, PrReviewer['state']> = {
  approved: 'approved',
  requested_changes: 'changes',
  reviewed: 'commented',
  unreviewed: 'requested',
}
// A diff's added and removed lines, its file headers left out.
const counts = (diff: string) => {
  let added = 0,
    removed = 0
  for (const l of diff.split('\n'))
    if (l.startsWith('+') && !l.startsWith('+++')) added++
    else if (l.startsWith('-') && !l.startsWith('---')) removed++
  return { added, removed }
}
const DRAFT = /^\s*(\[draft\]|\(draft\)|draft:)\s*/i
const SECTION = /section_(start|end):\d+:\S+\r?/g // a job log's folds

// The project's last changed items: one GraphQL query, which has each MR's pipeline, then which of their authors may
// push (Developer and up).
const WRITTEN =
  'iid title webUrl description createdAt updatedAt state author{id username} labels(first:20){nodes{title}}'
const LAST = 'first:100,sort:UPDATED_DESC'
const RECENT: Record<ItemKind, string> = {
  pr: `mergeRequests(${LAST}){nodes{${WRITTEN} draft mergedAt sourceBranch targetBranch diffHeadSha sourceProjectId targetProjectId sourceProject{fullPath} reviewers(first:20){nodes{username}} headPipeline{status}}}`,
  issue: `issues(${LAST}){nodes{${WRITTEN}}}`,
  release:
    'releases(first:20,sort:RELEASED_AT_DESC){nodes{tagName name description createdAt releasedAt upcomingRelease author{id username} links{selfUrl}}}',
}
const DEVELOPER = 30
const gone = () => new Error('GitLab: this login sees no such project')
async function recent(cx: ForgeCx, kind: ItemKind): Promise<ForgeItem[]> {
  const { host } = where(cx),
    json = ['-H', 'Content-Type: application/json', '--input', '-']
  const answer: unknown = JSON.parse(
    await glab(
      cx,
      ['api', '--hostname', host, '-X', 'POST', 'graphql', ...json],
      JSON.stringify({
        query: `query($p:ID!){currentUser{username} project(fullPath:$p){${RECENT[kind]}}}`,
        variables: { p: cx.repo!.slice(host.length + 1) },
      }),
    ),
  )
  if (kind === 'release') {
    const { currentUser, project } = parse(GL.recentReleases, answer, 'glab api graphql').data
    if (!project) throw gone()
    return project.releases.nodes
      .filter((x) => !x.upcomingRelease)
      .map((x) => {
        const at = Date.parse(x.releasedAt ?? x.createdAt),
          author = x.author?.username ?? ''
        return {
          kind,
          id: x.tagName,
          title: x.name || x.tagName,
          url: x.links?.selfUrl ?? '',
          body: x.description ?? '',
          author,
          me: !!author && author === currentUser?.username,
          team: true,
          labels: [],
          open: true,
          at,
          updated: at,
        }
      })
  }
  const base = async (all: GitlabWritten[], me: string | undefined) => {
    const idOf = (x: GitlabWritten) => Number(x.author?.id.split('/').pop()),
      ids = [...new Set(all.map(idOf))].filter(Boolean)
    const members = ids.length
      ? parse(
          GL.members,
          await api(cx, 'GET', `/members/all?${MANY}${ids.map((id) => `&user_ids[]=${id}`).join('')}`),
          'glab api',
        )
      : []
    const team = new Set(members.filter((x) => x.access_level >= DEVELOPER).map((x) => x.id))
    return (x: GitlabWritten) => ({
      id: x.iid,
      title: x.title,
      url: x.webUrl,
      body: x.description ?? '',
      author: x.author?.username ?? '',
      me: !!me && x.author?.username === me,
      team: team.has(idOf(x)),
      labels: x.labels?.nodes.map((l) => l.title) ?? [],
      open: x.state === 'opened',
      at: Date.parse(x.createdAt),
      updated: Date.parse(x.updatedAt),
    })
  }
  if (kind === 'issue') {
    const { currentUser, project } = parse(GL.recentIssues, answer, 'glab api graphql').data
    if (!project) throw gone()
    const of = await base(project.issues.nodes, currentUser?.username)
    return project.issues.nodes.map((x) => ({ kind, ...of(x) }))
  }
  const { currentUser, project } = parse(GL.recentMrs, answer, 'glab api graphql').data
  if (!project) throw gone()
  const me = currentUser?.username,
    of = await base(project.mergeRequests.nodes, me)
  return project.mergeRequests.nodes.map((x) => ({
    kind,
    ...of(x),
    pr: {
      head: x.sourceBranch,
      base: x.targetBranch,
      sha: x.diffHeadSha ?? '',
      crossRepo: x.sourceProjectId !== x.targetProjectId,
      own:
        x.sourceProjectId === x.targetProjectId
        || (!!x.author && x.sourceProject?.fullPath.split('/').slice(0, -1).join('/') === x.author.username),
      draft: x.draft,
      asked: !!me && !!x.reviewers?.nodes.some((r) => r.username === me),
      failed: x.headPipeline?.status === 'FAILED',
      ...(x.mergedAt && { merged: Date.parse(x.mergedAt) }),
    },
  }))
}

export const gitlabForge: ForgePort = {
  kind: 'gitlab',
  caps: FORGES.gitlab.caps,
  async list(cx) {
    const [open, merged] = await Promise.all([
      api(cx, 'GET', `/merge_requests?state=opened&${MANY}`),
      api(cx, 'GET', '/merge_requests?state=merged&order_by=updated_at&per_page=20'),
    ])
    return [...parse(GL.mrs, open, 'glab api'), ...parse(GL.mrs, merged, 'glab api')].map(toPr)
  },
  async view(cx, n) {
    const [m, ds, rs, cs, fs, me] = await Promise.all([
      mrOf(cx, n),
      every(cx, `/merge_requests/${n}/discussions`).then((x) => parse(GL.discussions, x, 'glab api')),
      api(cx, 'GET', `/merge_requests/${n}/reviewers`).then((x) => parse(GL.reviewers, x, 'glab api')),
      every(cx, `/merge_requests/${n}/commits`).then((x) => parse(GL.commits, x, 'glab api')),
      every(cx, `/merge_requests/${n}/diffs`, undefined, 30).then((x) => parse(GL.diffs, x, 'glab api')),
      // the login, not the project's: GET /user
      glab(cx, ['api', '--hostname', where(cx).host, 'user']).then((x) => parse(GL.user, JSON.parse(x), 'glab api')),
    ])
    const notes: PrNote[] = ds
      .flatMap((d) => (d.individual_note ? d.notes : []))
      .filter((x) => !x.system && !x.position)
      .map((x) => ({
        kind: 'comment',
        id: ref(n, x.id),
        author: x.author?.username ?? '',
        at: x.created_at ?? '',
        body: x.body ?? '',
      }))
    return {
      title: m.title ?? '',
      author: m.author?.username ?? '',
      createdAt: m.created_at ?? '',
      body: m.description ?? '',
      labels: (m.labels ?? []).map((name) => ({ name, color: '' })),
      reviewers: rs.flatMap((r) =>
        r.user?.username ? [{ login: r.user.username, state: VERDICT[r.state ?? ''] ?? 'requested' }] : [],
      ),
      checks: await jobs(cx, m),
      notes: notes.sort((a, b) => b.at.localeCompare(a.at)),
      threads: ds.flatMap((d) => {
        // a thread on a line, or a general one (no path); a lone comment off the diff is a note
        const first = d.notes[0]
        if (!first || (d.individual_note && !first.position)) return []
        const line = first.position?.new_line ?? first.position?.old_line
        return [
          {
            id: ref(n, d.id),
            path: first.position?.new_path ?? first.position?.old_path ?? '',
            ...(typeof line === 'number' && { line }),
            hunk: '',
            resolved: !!first.resolved,
            outdated: false,
            comments: d.notes.map((x) => ({
              id: ref(n, x.id),
              author: x.author?.username ?? '',
              at: x.created_at ?? '',
              body: x.body ?? '',
            })),
          },
        ]
      }),
      commits: cs.toReversed().map((c) => ({
        sha: c.id,
        headline: c.title ?? '',
        author: c.author_name ?? '',
        at: c.committed_date ?? c.created_at ?? '',
      })),
      files: fs.map((f) => ({ path: f.new_path, ...counts(f.diff ?? '') })),
      viewer: me.username,
    }
  },
  async pr(cx, pr, need) {
    const m = await mrOf(cx, iid(pr))
    return {
      state: STATE[m.state] ?? 'closed',
      head: m.source_branch,
      headSha: m.sha ?? null,
      base: m.target_branch,
      mergeSha: landedSha(m),
      mergedAt: m.merged_at ?? null,
      draft: m.draft ?? null,
      mergeable: m.has_conflicts
        ? 'conflicting'
        : PENDING.has(m.detailed_merge_status ?? '') || !m.detailed_merge_status
          ? 'unknown'
          : 'mergeable',
      crossRepo: fork(m),
      checks: need === 'merge' ? await jobs(cx, m) : [],
    }
  },
  async landed(cx, head) {
    const out = await api(cx, 'GET', `/merge_requests?state=merged&source_branch=${encodeURIComponent(head)}&${MANY}`)
    return parse(GL.mrs, out, 'glab api').map((m) => ({
      number: m.iid,
      mergeSha: landedSha(m),
      mergedAt: m.merged_at ?? null,
      base: m.target_branch,
      crossRepo: fork(m),
    }))
  },
  checks: async (cx, n) => jobs(cx, await mrOf(cx, n)),
  checkLog: async (cx, url, all) => logTail('glab', (await trace(cx, url)).replace(SECTION, ''), all),
  rerun: retry,
  rerunFailed: rerunEach(retry),
  // A draft MR of head, already pushed, into the project's default branch, titled by head's last commit: over REST, as
  // glab mr create --fill pushes again past the factory's pinned push. An open MR of head in this project: adopted.
  async create(cx, head) {
    const base = parse(GL.projectInfo, await api(cx, 'GET', ''), 'glab api').default_branch
    const made = await api(cx, 'POST', '/merge_requests', {
      source_branch: head,
      target_branch: base,
      title: `Draft: ${await subjectOf(cx, head)}`,
    }).catch(async (e: Error) => {
      if (!/already exists/i.test(e.message)) throw e
      const own = parse(
        GL.mrs,
        await api(cx, 'GET', `/merge_requests?state=opened&source_branch=${encodeURIComponent(head)}`),
        'glab api',
      ).find((m) => !fork(m))
      if (!own) throw e
      return own
    })
    return parse(GL.mr, made, 'glab api').web_url ?? undefined
  },
  // A title edit keeps a draft a draft: GitLab reads the draft from the title's prefix.
  async edit(cx, n, e) {
    const title =
      e.title === undefined
        ? undefined
        : (await mrOf(cx, n)).draft && !DRAFT.test(e.title)
          ? `Draft: ${e.title}`
          : e.title
    await api(cx, 'PUT', `/merge_requests/${n}`, {
      ...(title !== undefined && { title }),
      ...(e.body !== undefined && { description: e.body }),
      ...(e.base !== undefined && { target_branch: e.base }),
    })
  },
  async ready(cx, pr) {
    const n = iid(pr),
      m = await mrOf(cx, n)
    if (m.draft) await api(cx, 'PUT', `/merge_requests/${n}`, { title: (m.title ?? '').replace(DRAFT, '') })
  },
  async close(cx, pr, comment) {
    const n = iid(pr)
    if (comment !== undefined) await api(cx, 'POST', `/merge_requests/${n}/notes`, { body: comment })
    await api(cx, 'PUT', `/merge_requests/${n}`, { state_event: 'close' })
  },
  updateBranch: cannot(FORGES.gitlab.name, 'merge the base into a branch'),
  // No bypass of the project's rules on GitLab: admin asks nothing more.
  merge: (cx, pr, o) =>
    api(cx, 'PUT', `/merge_requests/${iid(pr)}/merge`, {
      ...(o.squash && { squash: true }),
      ...(o.sha && { sha: o.sha }),
    }).then(() => {}),
  comment: (cx, pr, body) => api(cx, 'POST', `/merge_requests/${iid(pr)}/notes`, { body }).then(() => {}),
  issueComment: (cx, n, body) => api(cx, 'POST', `/issues/${n}/notes`, { body }).then(() => {}),
  recent,
  noteEdit(cx, id, body) {
    const r = unref(id)
    return api(cx, 'PUT', `/merge_requests/${r.n}/notes/${r.id}`, { body }).then(() => {})
  },
  noteDelete(cx, id) {
    const r = unref(id)
    return api(cx, 'DELETE', `/merge_requests/${r.n}/notes/${r.id}`).then(() => {})
  },
  reply(cx, thread, body) {
    const r = unref(thread)
    return api(cx, 'POST', `/merge_requests/${r.n}/discussions/${r.id}/notes`, { body }).then(() => {})
  },
  resolve(cx, thread, resolved) {
    const r = unref(thread)
    return api(cx, 'PUT', `/merge_requests/${r.n}/discussions/${r.id}`, { resolved }).then(() => {})
  },
  // GitLab keeps no review rounds (a reviewer's verdict with its commit): the line's own rounds stand alone.
  reviews: () => Promise.resolve([]),
  // A request for changes has no commit on GitLab: it stands on the head while it is open.
  async openReview(cx, n) {
    const [m, ds, rs] = await Promise.all([
      mrOf(cx, n),
      every(cx, `/merge_requests/${n}/discussions`).then((x) => parse(GL.discussions, x, 'glab api')),
      api(cx, 'GET', `/merge_requests/${n}/reviewers`).then((x) => parse(GL.reviewers, x, 'glab api')),
    ])
    return {
      unresolved: ds.filter((d) => d.notes[0]?.resolvable && !d.notes[0].resolved).length,
      changes: m.sha && rs.some((r) => r.state === 'requested_changes') ? [m.sha] : [],
    }
  },
  refspec: (n) => `merge-requests/${n}/head`,
  // Each host glab is logged in to, with its account: glab prints "Logged in to <host> as <user>" on stderr, and a host
  // whose token fails on its own lines, then exits non-zero.
  async auth(path, env) {
    if (!path) return { auth: 'unknown', detail: 'glab not found', logins: [] }
    const r = await runFile([path, 'auth', 'status', '--all'], { env, timeoutMs: 5000 }).catch(() => null)
    if (!r) return { auth: 'unknown', detail: 'glab auth status failed', logins: [] }
    if (r.code === null) return { auth: 'unknown', detail: 'glab auth status timed out', logins: [] }
    const logins = [...`${r.stdout}\n${r.stderr}`.matchAll(/Logged in to (\S+) as (\S+)/g)].map((m) => ({
      host: m[1]!,
      account: m[2]!,
    }))
    // one host's failed token does not hide the hosts that work
    if (logins.length)
      return {
        auth: 'ok',
        detail: logins.map((l) => `${l.account}@${l.host}`).join(', '),
        info: [['account', logins.map((l) => `${l.account}@${l.host}`).join(', ')]],
        logins,
      }
    return { auth: 'missing', detail: 'not logged in; run `glab auth login` on this host', logins: [] }
  },
  // The login, then the groups it may create projects in (Developer and up).
  async owners(env) {
    const cx = homeCx(env),
      at = ['api', '--hostname', HOME_HOST]
    const [me, groups] = await Promise.all([
      glab(cx, [...at, 'user']).then((x) => parse(GL.user, JSON.parse(x), 'glab api').username),
      glab(cx, [...at, `groups?min_access_level=30&${MANY}`]).then((x) =>
        parse(GL.groups, JSON.parse(x), 'glab api').map((g) => g.full_path),
      ),
    ])
    return [me, ...groups.filter((g) => g !== me)]
  },
  async repos(env, owner) {
    const cx = homeCx(env),
      me = parse(GL.user, JSON.parse(await glab(cx, ['api', '--hostname', HOME_HOST, 'user'])), 'glab api').username
    const path =
      owner === me
        ? `users/${encodeURIComponent(me)}/projects?order_by=last_activity_at&${MANY}`
        : `groups/${encodeURIComponent(owner)}/projects?include_subgroups=true&order_by=last_activity_at&${MANY}`
    return parse(GL.projects, JSON.parse(await glab(cx, ['api', '--hostname', HOME_HOST, path])), 'glab api').map(
      (r) => ({
        name: r.path_with_namespace,
        source: `https://${HOME_HOST}/${r.path_with_namespace}.git`,
        private: r.visibility !== 'public',
        updatedAt: r.last_activity_at ?? '',
        description: r.description ?? '',
      }),
    )
  },
  // GitLab's 404 for a project it does not show this login: missing, or private to another.
  missing: (env, repo) =>
    glab(homeCx(env), ['api', '--hostname', HOME_HOST, `projects/${encodeURIComponent(repo)}`]).then(
      () => false,
      (e: Error & { stderr?: string }) => {
        if (/\b404\b/.test(e.stderr ?? e.message)) return true
        throw e
      },
    ),
  // repo: group/…/name on gitlab.com, or host/group/…/name (a clone's fallback names the host).
  clone: (env, repo, dir) =>
    glab(
      homeCx(netEnv(env)),
      ['repo', 'clone', /^[^/]+\.[^/]+\//.test(repo) ? `https://${repo}` : repo, dir],
      undefined,
      LONG_MS,
    ),
  // The project made over the API in its owner's namespace, then dir's origin set to it and pushed with glab's login as
  // git's credential (glab auth git-credential). glab's own repo create is not used: its local setup varies by version.
  async createRepo(env, repo, dir) {
    const cx = homeCx(netEnv(env)),
      at = ['api', '--hostname', HOME_HOST],
      [owner, name] = ownerName(repo)
    const ns = parse(
      GL.namespace,
      JSON.parse(await glab(cx, [...at, `namespaces/${encodeURIComponent(owner)}`])),
      'glab api',
    )
    const made = parse(
      GL.project,
      JSON.parse(
        await glab(
          cx,
          [...at, '-X', 'POST', 'projects', '-H', 'Content-Type: application/json', '--input', '-'],
          JSON.stringify({ name, path: name, namespace_id: ns.id, visibility: 'private' }),
        ),
      ),
      'glab api',
    )
    const helper = ['-c', 'credential.helper=', '-c', 'credential.helper=!glab auth git-credential']
    await publish(env, { args: helper }, made.http_url_to_repo, dir)
    return made.web_url
  },
}
