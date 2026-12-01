// A host's PRs: pr.list and pr.view, cached by project, pr.ready, pr.merge and pr.checkLog, and the PR poll for
// autoArchiveOnMerge. gh runs with the host env (GH_TOKEN may be a secret).
import { ttlCache } from '../cache.ts'
import { isKind, type Params, type ProjectId, type Result } from '../protocol.ts'
import type { Db } from './db.ts'
import { checkLog, gh, listPrs, viewPr } from './gh.ts'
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
  function prView(p: Params<'pr.view'>): View | Promise<View> {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const k = `${proj.id}#${p.number}`
    const hit = viewCache.peek(k) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.prsTtl) return hit
    let run = viewRuns.get(k)
    if (!run) {
      const h = settings.hostEnv()
      const g = gen(proj.id)
      run = viewPr(proj.path, p.number, { ...h.env, ...settings.ghEnv(proj.id) })
        .then(
          (v) => ({ ...v, fetchedAt: Date.now() }),
          (e) => ({ body: '', checks: [], error: failure(e, h.secrets), fetchedAt: Date.now() }),
        )
        .then((r) => (g === gen(proj.id) && viewCache.set(k, r), r))
        .finally(() => viewRuns.get(k) === run && viewRuns.delete(k))
      viewRuns.set(k, run)
    }
    return run
  }
  // pr.ready, pr.merge: gh pr <sub> <n> ...extra, then the project's PRs are fetched fresh.
  const prAct =
    (sub: string, ...extra: string[]) =>
    async (p: Params<'pr.ready'>) => {
      const proj = db.project(p.project)
      if (!proj) throw new Error(`no project ${p.project}`)
      const n = p.number
      const h = settings.hostEnv()
      await gh(proj.path, ['pr', sub, String(n), ...extra], { ...h.env, ...settings.ghEnv(proj.id) }).catch((e) =>
        Promise.reject(new Error(failure(e, h.secrets))),
      )
      prGen.set(proj.id, gen(proj.id) + 1)
      prCache.delete(proj.id)
      prRuns.delete(proj.id)
      viewCache.delete(`${proj.id}#${n}`)
      viewRuns.delete(`${proj.id}#${n}`)
      return {}
    }
  async function prCheckLog(p: Params<'pr.checkLog'>) {
    const proj = db.project(p.project)
    if (!proj) throw new Error(`no project ${p.project}`)
    const h = settings.hostEnv()
    const tail = await checkLog(proj.path, p.url, h.env).catch((e) => Promise.reject(new Error(failure(e, h.secrets))))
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
    checkLog: prCheckLog,
    poll,
  }
}
