// A host's PRs: pr.list and pr.view, cached by project, the PR edits (pr.ready, pr.merge, pr.edit…), pr.rerun and
// pr.checkLog, and the PR
// poll for autoArchiveOnMerge. gh runs with the host env (GH_TOKEN may be a secret).
import { ttlCache } from '../cache.ts'
import { actionsRun, isKind, type Params, type PrCheck, type ProjectId, rerunPicks, type Result } from '../protocol.ts'
import type { Db } from './db.ts'
import { checkLog, gh, listPrs, prChecks, rerunCheck, viewPr } from './gh.ts'
import { limits } from './limits.ts'
import type { Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'

export function createPrs(o: {
  db: Db
  settings: Settings
  sessions: Sessions
  failure: (e: unknown, secrets: Record<string, string>) => string // an error's text, redacted and capped
}) {
  const { db, settings, sessions, failure } = o
  // pr.list: per project. One listing per project at a time.
  type Prs = Result<'pr.list'>
  const prCache = ttlCache<Prs>(Infinity, 500) // by project
  const prRuns = new Map<string, Promise<Prs>>()
  const ghOff = new Set<ProjectId>() // its last listing failed on gh itself (HostError gh): the PR poll stops there
  // Bumped by pr.ready and pr.merge: a listing or view begun before it is not cached (it may predate the change).
  const prGen = new Map<string, number>()
  const gen = (id: ProjectId) => prGen.get(id) ?? 0
  function prList(p: Params<'pr.list'>): Prs | Promise<Prs> {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const hit = prCache.peek(proj.id) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.prsTtl) return hit
    let run = prRuns.get(proj.id)
    if (!run) {
      const g = gen(proj.id)
      let secrets: Record<string, string> = {}
      run = (async () => {
        const h = settings.hostEnv()
        secrets = h.secrets
        return listPrs(proj.path, { ...h.env, ...settings.ghEnv(proj.id) })
      })()
        .then(
          (prs) => {
            ghOff.delete(proj.id)
            // not awaited: a teardown may take a minute
            sessions
              .autoArchive(proj.id, prs)
              .catch((e) => console.warn(`duckdock hostd: autoArchive of ${proj.name} failed: ${e?.message ?? e}`))
            return { prs, fetchedAt: Date.now() }
          },
          (e) => {
            if (isKind(e, 'gh')) ghOff.add(proj.id)
            else ghOff.delete(proj.id)
            return { prs: [], error: failure(e, secrets), fetchedAt: Date.now() }
          },
        )
        .then((r) => (g === gen(proj.id) && prCache.set(proj.id, r), r))
        .finally(() => prRuns.get(proj.id) === run && prRuns.delete(proj.id))
      prRuns.set(proj.id, run)
    }
    return run
  }

  // pr.view: per project and PR, cached as pr.list (the UIs ask on open and on refresh).
  type View = Result<'pr.view'>
  const viewCache = ttlCache<View>(Infinity, 500) // by project#number
  const viewRuns = new Map<string, Promise<View>>()
  // pr.rerun's checks, by project#number#url (an Actions check has one): the check's startedAt before the rerun. Until GitHub starts the new
  // attempt, gh shows the check failed with that startedAt; pr.view reads it pending meanwhile.
  const reran = ttlCache<string>(10 * 60_000, Infinity, () => performance.now(), true)
  const rerunMark = (k: string, c: PrCheck) => reran.set(`${k}#${c.url}`, c.startedAt ?? '')
  const rerunning = (k: string, v: View): View => ({
    ...v,
    checks: v.checks.map((c) => {
      if (c.state !== 'fail' || !c.url || reran.get(`${k}#${c.url}`) !== (c.startedAt ?? '')) return c
      const { completedAt: _, ...was } = c
      return { ...was, state: 'pending' as const }
    }),
  })
  function prView(p: Params<'pr.view'>): View | Promise<View> {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const k = `${proj.id}#${p.number}`
    const hit = viewCache.peek(k) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.prsTtl) return rerunning(k, hit)
    let run = viewRuns.get(k)
    if (!run) {
      const h = settings.hostEnv()
      const g = gen(proj.id)
      run = viewPr(proj.path, p.number, { ...h.env, ...settings.ghEnv(proj.id) })
        .then(
          (v) => ({ ...v, fetchedAt: Date.now() }),
          (e): View => ({
            title: '',
            author: '',
            createdAt: '',
            body: '',
            labels: [],
            reviewers: [],
            checks: [],
            notes: [],
            threads: [],
            commits: [],
            files: [],
            viewer: '',
            error: failure(e, h.secrets),
            fetchedAt: Date.now(),
          }),
        )
        .then((r) => (g === gen(proj.id) && viewCache.set(k, r), r))
        .finally(() => viewRuns.get(k) === run && viewRuns.delete(k))
      viewRuns.set(k, run)
    }
    return run.then((v) => rerunning(k, v))
  }
  // A PR's cached listing and view dropped, after gh changed it.
  function dropPr(id: ProjectId, n: number) {
    prGen.set(id, gen(id) + 1)
    prCache.delete(id)
    prRuns.delete(id)
    viewCache.delete(`${id}#${n}`)
    viewRuns.delete(`${id}#${n}`)
  }
  // A PR edit: gh with args (stdin: what it reads), then the project's PRs are fetched fresh.
  async function prRun(p: Params<'pr.ready'>, args: string[], stdin?: string) {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const h = settings.hostEnv()
    await gh(proj.path, args, { ...h.env, ...settings.ghEnv(proj.id) }, undefined, stdin).catch((e) =>
      Promise.reject(new Error(failure(e, h.secrets))),
    )
    dropPr(proj.id, p.number)
    return {}
  }
  // pr.ready, pr.merge, pr.updateBranch, pr.close: gh pr <sub> <n> ...extra.
  const prAct =
    (sub: string, ...extra: string[]) =>
    (p: Params<'pr.ready'>) =>
      prRun(p, ['pr', sub, String(p.number), ...extra])
  // A GraphQL mutation; its variables go on stdin, as a body may be too long for an argument.
  const gql = (p: Params<'pr.ready'>, query: string, variables: Record<string, string>) =>
    prRun(p, ['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables }))
  function prEdit(p: Params<'pr.edit'>) {
    return prRun(
      p,
      [
        'pr',
        'edit',
        String(p.number),
        ...(p.title !== undefined ? ['--title', p.title] : []),
        ...(p.body !== undefined ? ['--body-file', '-'] : []),
      ],
      p.body,
    )
  }
  // pr.rerun: one check by its url (its startedAt from the view the client saw), else each run among the PR's failed
  // Actions checks, read fresh, once with --failed.
  async function prRerun(p: Params<'pr.rerun'>) {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const n = p.number,
      k = `${proj.id}#${n}`
    const h = settings.hostEnv(),
      env = { ...h.env, ...settings.ghEnv(proj.id) }
    // The checks it reruns (rerunPicks), from a fresh view: their startedAt marks them pending. Each rerun's checks are
    // marked once it succeeds, and the caches drop after any of them (a later run's rerun may fail).
    try {
      const picked = rerunPicks(await prChecks(proj.path, n, env), p.url)
      if (p.url) {
        await rerunCheck(proj.path, p.url, env)
        picked.forEach((c) => rerunMark(k, c))
      } else {
        const jobs = picked.flatMap((c) => {
          const a = c.url ? actionsRun(c.url) : null
          return a ? [{ a, c }] : []
        })
        for (const run of Map.groupBy(jobs, ({ a }) => `${a.repo}#${a.run}`).values()) {
          const { a } = run[0]!
          await gh(proj.path, ['run', 'rerun', a.run, '--failed', '-R', a.repo], env)
          run.forEach(({ c }) => rerunMark(k, c))
        }
      }
    } catch (e) {
      throw new Error(failure(e, h.secrets))
    } finally {
      dropPr(proj.id, n)
    }
    return {}
  }
  async function prCheckLog(p: Params<'pr.checkLog'>) {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const h = settings.hostEnv()
    const tail = await checkLog(proj.path, p.url, h.env, p.all).catch((e) =>
      Promise.reject(new Error(failure(e, h.secrets))),
    )
    return { tail: settings.redact(tail, h.secrets) }
  }

  // autoArchiveOnMerge with no client listing PRs: the same cached listing every prPollMs. gh missing or
  // logged out ends the tick; an error is logged when it changes, not on every tick.
  const pollErrs = new Map<ProjectId, string>()
  async function poll() {
    try {
      const projects = db.projects()
      const ids = new Set(projects.map((p) => p.id))
      for (const id of pollErrs.keys()) if (!ids.has(id)) pollErrs.delete(id)
      for (const id of ghOff) if (!ids.has(id)) ghOff.delete(id)
      for (const proj of projects) {
        let on: boolean | undefined
        try {
          on = settings.effective(proj.id).autoArchiveOnMerge
        } catch (e) {
          // a broken trusted file: off, said once while it stays
          const error = `settings: ${settings.errorText(proj.id, e)}`
          if (pollErrs.get(proj.id) !== error)
            console.warn(`duckdock hostd: PR poll of ${proj.name}: auto-archive off: ${error}`)
          pollErrs.set(proj.id, error)
          continue
        }
        if (pollErrs.get(proj.id)?.startsWith('settings: ')) pollErrs.delete(proj.id) // it reads again: a next break is said
        if (!on) continue
        const { error = '' } = await prList({ project: proj.id })
        if (error && pollErrs.get(proj.id) !== error) console.warn(`duckdock hostd: PR poll of ${proj.name}: ${error}`)
        pollErrs.set(proj.id, error)
        if (ghOff.has(proj.id)) return
      }
    } catch (e) {
      console.warn('duckdock hostd: pr poll failed:', e instanceof Error ? e.message : e)
    }
  }

  return {
    list: prList,
    view: prView,
    ready: prAct('ready'),
    merge: prAct('merge', '--squash'),
    updateBranch: prAct('update-branch'),
    close: prAct('close'),
    edit: prEdit,
    comment: (p: Params<'pr.comment'>) => prRun(p, ['pr', 'comment', String(p.number), '--body-file', '-'], p.body),
    noteEdit: (p: Params<'pr.noteEdit'>) =>
      gql(p, 'mutation($id:ID!,$body:String!){updateIssueComment(input:{id:$id,body:$body}){issueComment{id}}}', {
        id: p.id,
        body: p.body,
      }),
    noteDelete: (p: Params<'pr.noteDelete'>) =>
      gql(p, 'mutation($id:ID!){deleteIssueComment(input:{id:$id}){clientMutationId}}', { id: p.id }),
    reply: (p: Params<'pr.reply'>) =>
      gql(
        p,
        'mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{id}}}',
        { thread: p.thread, body: p.body },
      ),
    resolve: (p: Params<'pr.resolve'>) =>
      gql(
        p,
        `mutation($thread:ID!){${p.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'}(input:{threadId:$thread}){thread{id}}}`,
        { thread: p.thread },
      ),
    rerun: prRerun,
    checkLog: prCheckLog,
    poll,
  }
}
