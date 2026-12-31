// A host's PRs: pr.list and pr.view, cached by project, the PR edits (pr.ready, pr.merge, pr.edit…), pr.rerun and
// pr.checkLog, through the project's forge (forges/forges.ts), and the PR poll for autoArchiveOnMerge. The forge runs with
// the host env (GH_TOKEN may be a secret).
import { flights, ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import {
  checksSum,
  forgeCan,
  FORGES,
  HostError,
  isKind,
  isPrJob,
  type Method,
  NOT_PR_JOB,
  type Params,
  type PrCheck,
  type ProjectId,
  rerunPicks,
  type Result,
  forgeInfo,
} from '../../protocol.ts'
import type { Db } from '../db.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'

export function createPrs(o: {
  db: Db
  settings: Settings
  sessions: Sessions
  failure: (e: unknown, secrets: Record<string, string>) => string // an error's text, redacted and capped
}) {
  const { db, settings, sessions, failure } = o
  // The project's forge, and a call's context on it in its checkout (settings.forge).
  const on = (proj: { id: ProjectId; path: string }, env: Record<string, string>) => {
    return settings.forge(proj.id, proj.path, env)
  }
  // pr.list: per project. One listing per project at a time.
  type Prs = Result<'pr.list'>
  const prCache = ttlCache<Prs>(Infinity, 500) // by project
  const prRuns = flights<Prs>()
  // Bumped by pr.ready and pr.merge: a listing or view begun before it is not cached (it may predate the change).
  const prGen = new Map<string, number>()
  const gen = (id: ProjectId) => prGen.get(id) ?? 0
  function prList(p: Params<'pr.list'>): Prs | Promise<Prs> {
    const proj = db.mustProject(p.project)
    const hit = prCache.peek(proj.id) // live by fetchedAt, against today's limits
    // one under way (a refresh) is newer than the cached one: join it
    if (hit && !p.refresh && !prRuns.has(proj.id) && Date.now() - hit.fetchedAt < limits.prsTtl)
      return withViews(proj.id, hit)
    const run = prRuns.run(proj.id, () => {
      const fetchedAt = Date.now() // its start: a check may end while it reads
      const g = gen(proj.id)
      let secrets: Record<string, string> = {}
      return (async () => {
        const h = settings.hostEnv()
        secrets = h.secrets
        const { f, cx } = on(proj, h.env)
        return f.list(cx)
      })()
        .then(
          (prs) => {
            // not awaited: a teardown may take a minute
            sessions
              .autoArchive(proj.id, prs)
              .catch((e) => console.warn(`duckdock hostd: autoArchive of ${proj.name} failed: ${e?.message ?? e}`))
            return { prs, fetchedAt }
          },
          (e) => {
            return { prs: [], error: failure(e, secrets), fetchedAt }
          },
        )
        .then((r) => (g === gen(proj.id) && prCache.set(proj.id, r), r))
    })
    return run.then((r) => withViews(proj.id, r))
  }
  // A listing whose open PRs' checks agree with their cached views: the later read decides, so a PR has one status
  // everywhere. A view with the same checks adds pr.rerun's pending ones. A view that the listing outdates is dropped, at
  // the latest prsTtl after it. The view stands till then where the listing knows less: a forge that lists no checks
  // (null), or a PR of more than 100 (gh pr list reads the first 100).
  const withViews = (id: ProjectId, r: Prs): Prs => ({
    ...r,
    prs: r.prs.map((x) => {
      const k = `${id}#${x.number}`,
        v = x.state === 'open' ? viewCache.peek(k) : undefined
      if (!v || v.error) return x
      const age = r.fetchedAt - v.fetchedAt,
        less = x.checks === null || v.checks.length > 100
      const old = age > 0 && (age >= limits.prsTtl || (!less && x.checks !== checksSum(v.checks)))
      if (old) return (viewCache.delete(k), x)
      return { ...x, checks: checksSum(rerunning(k, v).checks) }
    }),
  })

  // pr.view: per project and PR, cached as pr.list (the UIs ask on open and on refresh).
  type View = Result<'pr.view'>
  const viewCache = ttlCache<View>(Infinity, 500) // by project#number
  const viewRuns = flights<View>()
  // pr.rerun's checks, by project#number#url (an Actions check has one): the check's startedAt before the rerun. Until GitHub starts the new
  // attempt, gh shows the check failed with that startedAt; pr.view reads it pending meanwhile.
  const reran = ttlCache<string>(10 * Duration.Minute, Infinity, () => performance.now(), true)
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
    const proj = db.mustProject(p.project)
    const k = `${proj.id}#${p.number}`
    const hit = viewCache.peek(k) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.prsTtl) return rerunning(k, hit)
    const run = viewRuns.run(k, () => {
      const fetchedAt = Date.now()
      const h = settings.hostEnv()
      const g = gen(proj.id)
      const { f, cx } = on(proj, h.env)
      return f
        .view(cx, p.number)
        .then(
          (v) => ({ ...v, fetchedAt }),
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
            fetchedAt,
          }),
        )
        .then((r) => (g === gen(proj.id) && viewCache.set(k, r), r))
    })
    return run.then((v) => rerunning(k, v))
  }
  // A PR's cached listing and view dropped, after gh changed it; stack: the views of its stack's listed layers too (a
  // stack merge lands the lower ones and retargets the upper ones).
  function dropPr(id: ProjectId, n: number, stack?: boolean) {
    const listed = prCache.peek(id)?.prs ?? [],
      st = stack ? listed.find((p) => p.number === n)?.stack : undefined
    const drop = st ? listed.filter((p) => p.stack?.number === st.number).map((p) => p.number) : [n]
    prGen.set(id, gen(id) + 1)
    prCache.delete(id)
    prRuns.drop(id)
    for (const x of new Set([n, ...drop])) {
      viewCache.delete(`${id}#${x}`)
      viewRuns.drop(`${id}#${x}`)
    }
  }
  // A call its forge's port has no cap for (forgeCan): refused, kind forge.
  const can = (id: ProjectId, m: Method) => {
    const f = forgeInfo(settings.forge(id).f.kind)
    if (!forgeCan(f, m)) throw new HostError('forge', `${FORGES[f.kind].name} cannot do ${m}`)
  }
  // A failure redacted; the forge's own refusal keeps its kind (it names no secret).
  const hidden = (e: unknown, secrets: Record<string, string>) =>
    isKind(e, 'forge') ? e : new Error(failure(e, secrets))
  // A PR edit through the project's forge, then the project's PRs are fetched fresh.
  async function prRun(
    m: Method,
    p: Params<'pr.ready'>,
    act: (x: ReturnType<typeof on>) => Promise<void>,
    stack?: boolean,
  ) {
    const proj = db.mustProject(p.project)
    can(proj.id, m)
    const h = settings.hostEnv()
    await act(on(proj, h.env)).catch((e) => Promise.reject(hidden(e, h.secrets)))
    dropPr(proj.id, p.number, stack)
    return {}
  }
  // url as a CI job of PR n (isPrJob): by the view the client saw, else by the PR's checks read now.
  const viewed = (id: ProjectId, n: number, url: string) => isPrJob(viewCache.peek(`${id}#${n}`)?.checks ?? [], url)
  // pr.rerun: one check by its url (its startedAt from the view the client saw), else each run among the PR's failed
  // Actions checks, read fresh, once with --failed.
  async function prRerun(p: Params<'pr.rerun'>) {
    const proj = db.mustProject(p.project)
    can(proj.id, 'pr.rerun')
    const n = p.number,
      k = `${proj.id}#${n}`
    const h = settings.hostEnv(),
      { f, cx } = on(proj, h.env)
    // The checks it reruns (rerunPicks), from a fresh view: their startedAt marks them pending. Each rerun's checks are
    // marked once it succeeds, and the caches drop after any of them (a later run's rerun may fail).
    try {
      const checks = await f.checks(cx, n),
        picked = rerunPicks(checks, p.url)
      if (p.url) {
        if (!viewed(proj.id, n, p.url) && !isPrJob(checks, p.url)) throw new Error(NOT_PR_JOB)
        await f.rerun(cx, p.url)
        picked.forEach((c) => rerunMark(k, c))
      } else await f.rerunFailed(cx, picked, (group) => group.forEach((c) => rerunMark(k, c)))
    } catch (e) {
      throw hidden(e, h.secrets)
    } finally {
      dropPr(proj.id, n)
    }
    return {}
  }
  async function prCheckLog(p: Params<'pr.checkLog'>) {
    const proj = db.mustProject(p.project)
    const h = settings.hostEnv()
    const { f, cx } = settings.forge(proj.id, proj.path, h.env)
    can(proj.id, 'pr.checkLog')
    try {
      if (!viewed(proj.id, p.number, p.url) && !isPrJob(await f.checks(cx, p.number), p.url))
        throw new Error(NOT_PR_JOB)
      return { tail: settings.redact(await f.checkLog(cx, p.url, p.all), h.secrets) }
    } catch (e) {
      throw hidden(e, h.secrets)
    }
  }

  // A PR's state and checks read now, for a chat that waits for them (hostd/alarms.ts).
  async function look(id: ProjectId, n: number) {
    const h = settings.hostEnv(),
      { f, cx } = on(db.mustProject(id), h.env)
    return f.pr(cx, String(n), 'merge').catch((e) => Promise.reject(hidden(e, h.secrets)))
  }

  // autoArchiveOnMerge with no client listing PRs: the same cached listing every prPollMs, each project on its own
  // forge; an error is logged when it changes, not on every tick.
  const pollErrs = new Map<ProjectId, string>()
  async function poll() {
    try {
      const projects = db.projects()
      const ids = new Set(projects.map((p) => p.id))
      for (const id of pollErrs.keys()) if (!ids.has(id)) pollErrs.delete(id)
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
      }
    } catch (e) {
      console.warn('duckdock hostd: pr poll failed:', e instanceof Error ? e.message : e)
    }
  }

  return {
    list: prList,
    view: prView,
    ready: (p: Params<'pr.ready'>) => prRun('pr.ready', p, ({ f, cx }) => f.ready(cx, String(p.number))),
    merge: (p: Params<'pr.merge'>) =>
      prRun('pr.merge', p, ({ f, cx }) => f.merge(cx, String(p.number), { squash: true })),
    mergeStack: (p: Params<'pr.mergeStack'>) =>
      prRun('pr.mergeStack', p, ({ f, cx }) => f.merge(cx, String(p.number), { squash: true, stack: true }), true),
    updateBranch: (p: Params<'pr.updateBranch'>) =>
      prRun('pr.updateBranch', p, ({ f, cx }) => f.updateBranch(cx, String(p.number))),
    close: (p: Params<'pr.close'>) => prRun('pr.close', p, ({ f, cx }) => f.close(cx, String(p.number))),
    edit: (p: Params<'pr.edit'>) => prRun('pr.edit', p, ({ f, cx }) => f.edit(cx, p.number, p)),
    comment: (p: Params<'pr.comment'>) =>
      prRun('pr.comment', p, ({ f, cx }) => f.comment(cx, String(p.number), p.body, true)),
    noteEdit: (p: Params<'pr.noteEdit'>) => prRun('pr.noteEdit', p, ({ f, cx }) => f.noteEdit(cx, p.id, p.body)),
    noteDelete: (p: Params<'pr.noteDelete'>) => prRun('pr.noteDelete', p, ({ f, cx }) => f.noteDelete(cx, p.id)),
    reply: (p: Params<'pr.reply'>) => prRun('pr.reply', p, ({ f, cx }) => f.reply(cx, p.thread, p.body)),
    resolve: (p: Params<'pr.resolve'>) => prRun('pr.resolve', p, ({ f, cx }) => f.resolve(cx, p.thread, p.resolved)),
    rerun: prRerun,
    checkLog: prCheckLog,
    look,
    poll,
  }
}
