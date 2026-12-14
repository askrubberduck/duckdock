import { type Dirent, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { flights, ttlCache } from '../cache.ts'
import { portOf } from '../forges.ts'
import {
  cleanName,
  dirName,
  knownForge,
  type ForgeKind,
  FORGES,
  ghShorthand,
  HostError,
  type Params,
  type ProjectId,
  type Result,
} from '../protocol.ts'
import { newProjectId, type ProjectRow } from './db.ts'
import { git, gitLimits, netEnv, originKey, toplevel, tryGit } from './git.ts'
import { runFile, userHome } from './proc.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'

const MAX_DIRS = 500
const TCC_DIRS = new Set(['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'])

export const expandHome = (p: string) =>
  p === '~' ? userHome() : p.startsWith('~/') ? join(userHome(), p.slice(2)) : p
// p with ~ expanded; refused unless absolute.
function absPath(p: string) {
  const abs = expandHome(p)
  if (!isAbsolute(abs)) throw new Error(`path must be absolute or start with ~: ${p}`)
  return abs
}
// abs's target, symlinks resolved; refused when there is none.
function realPath(p: string, abs = absPath(p)) {
  try {
    return realpathSync(abs)
  } catch {
    throw new Error(`no such directory: ${p}`)
  }
}

// The folder picker's view of the host: what the hostd user could `ls` over ssh anyway.
export function listDirs(p: Params<'fs.list'>): Result<'fs.list'> {
  const raw = p.path ?? '~'
  const abs = absPath(raw)
  const real = realPath(raw, abs)
  if (!statSync(real).isDirectory()) throw new Error(`not a directory: ${raw}`)
  // No stat per entry: dirent types sort out plain dirs and files; only symlinks met before the bound
  // are stat'ed. readdir itself still reads every name.
  const byName = new Intl.Collator('en').compare
  const cands = readdirSync(real, { withFileTypes: true })
    .filter((d) => d.name.length <= 255 && (d.isDirectory() || d.isSymbolicLink()))
    .sort((a, b) => Number(a.name.startsWith('.')) - Number(b.name.startsWith('.')) || byName(a.name, b.name))
  const isDir = (d: Dirent) => {
    if (d.isDirectory()) return true
    try {
      return statSync(join(real, d.name)).isDirectory() // symlink: a link to a dir counts
    } catch {
      return false // dangling
    }
  }
  const picked: Dirent[] = []
  let truncated = false
  for (const d of cands) {
    if (!isDir(d)) continue
    if (picked.length === MAX_DIRS) {
      truncated = true
      break
    }
    picked.push(d)
  }
  // macOS asks for consent on the first look inside these (TCC), so their git flag is never probed; nor
  // through a symlink, which may lead into one.
  const mac = process.platform === 'darwin'
  const inHome = real === userHome() || abs === userHome()
  const guarded = (d: Dirent) => mac && (d.isSymbolicLink() || real === '/Volumes' || (inHome && TCC_DIRS.has(d.name)))
  const dirs = picked.map((d) => ({ name: d.name, git: !guarded(d) && existsSync(join(real, d.name, '.git')) }))
  dirs.sort((a, b) => Number(b.git) - Number(a.git)) // stable: name order kept within each group
  return { path: real, home: userHome(), git: existsSync(join(real, '.git')), dirs, truncated }
}

// Projects: add, clone, create, rename, order, remove and their branches; the folder picker's mkdir and gh's repos.
export function createProjects(cx: Deps, mods: () => Ctx) {
  const { db, settings, redact, broadcast } = cx
  const mustProject = (id: ProjectId) => {
    const p = db.project(id)
    if (!p) throw new Error(`no project ${id}`)
    return p
  }

  const removingProjects = flights<{}>()
  const liveProject = (id: ProjectId) => {
    const p = mustProject(id)
    if (removingProjects.has(id)) throw new Error(`project ${p.name} is being removed`)
    return p
  }

  async function addProject(path: string) {
    if (!path) throw new Error('path is required')
    const real = realPath(path)
    if (!statSync(real).isDirectory()) throw new Error(`not a directory: ${real}`)
    const gitRoot = (await toplevel(real)) === real
    const known = db.projectByPath(real) // after the await: a concurrent add may have won
    if (known) return settings.view(known)
    const row: ProjectRow = {
      id: newProjectId(),
      path: real,
      name: basename(real) || real,
      git: gitRoot,
      createdAt: Date.now(),
    }
    db.insertProject(row)
    const p = settings.view(row)
    broadcast('project', p)
    return p
  }

  // e's text redacted for the client, its kind kept.
  const hidden = (secrets: Record<string, string>, e: unknown) => {
    const m = capRedacted(String((e as Error)?.message ?? e), (x) => redact(x, secrets), 2000, 'head', '').trim()
    return e instanceof HostError ? new HostError(e.kind, m) : new Error(m)
  }
  // One new folder in an existing one, never one that is there. shown: the path as the client gave it.
  const mkdirOne = (abs: string, shown: string) => {
    try {
      mkdirSync(abs)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw new Error(`${shown} exists already`)
      if (code === 'ENOENT') throw new Error(`no such directory: ${dirname(shown)}`)
      throw e
    }
  }
  // forge.repos by forge and owner ('': the login's), 60 s; a create clears its owner's.
  const repoLists = ttlCache<Promise<Result<'forge.repos'>>>(60_000, 50)
  // A forge whose port lists, clones and makes repositories (cap repos); another is refused, kind forge.
  const reposOn = (kind: ForgeKind) => {
    const f = portOf(kind)
    if (!f.caps.includes('repos')) throw new HostError('forge', `${FORGES[kind].name} has no repositories here yet`)
    return f
  }
  const github = portOf('github') // a GitHub owner/repo shorthand's (project.clone)

  const api = {
    projectAdd: (p: Params<'project.add'>) => addProject(p.path),
    async projectMatch(p: Params<'project.match'>) {
      const want = originKey(p.origin)
      const out = []
      for (const x of db.projects()) {
        const o = x.git && want ? settings.approvedOrigin(x) : null // a moved copy is its approved repository's
        if (o && originKey(o) === want) out.push(settings.view(x))
      }
      return out
    },
    // With the host env (its credentials); errors redacted like target()'s. The folder is made first (its leading
    // ones too, kept: another call may share them), so a failed clone removes only that folder. A URL of a known forge
    // with the repos cap that git cannot clone (a host with no ssh key or known_hosts entry) goes through its CLI's
    // login next.
    async projectClone(p: Params<'project.clone'>) {
      if (!p.path) throw new Error('path is required')
      const abs = absPath(p.path)
      if (existsSync(abs)) throw new Error(`${p.path} exists already`)
      const h = settings.hostEnv()
      mkdirSync(dirname(abs), { recursive: true })
      mkdirOne(abs, p.path)
      try {
        if (ghShorthand(p.url)) await github.clone(h.env, p.url, abs)
        else {
          const r = await runFile(['git', 'clone', '-q', '--', p.url, abs], {
            env: netEnv(h.env),
            timeoutMs: gitLimits.longMs,
          })
          if (r.code !== 0) {
            const why = r.stderr.trim()
              ? r.stderr
              : r.code === null
                ? 'git clone: no answer within 10 min'
                : `git clone: exit ${r.code}`
            // only a known forge's host (never another host's URL to gh, never a host that reads as a flag)
            const k = originKey(p.url),
              kind = k && /^[\w][\w.-]*\/[\w.-]+\/[\w./-]+$/.test(k) ? knownForge(k.split('/')[0]!) : null,
              f = kind ? portOf(kind) : null
            if (!k || !f?.caps.includes('repos')) throw new Error(why)
            rmSync(abs, { recursive: true, force: true })
            mkdirOne(abs, p.path)
            await f.clone(h.env, k, abs).catch((e: Error) => {
              const text = `${why.trimEnd()}\n${e.message}`
              throw e instanceof HostError ? new HostError(e.kind, text) : new Error(text)
            })
          }
        }
      } catch (e) {
        rmSync(abs, { recursive: true, force: true })
        throw hidden(h.secrets, e)
      }
      return addProject(abs)
    },
    fsMkdir(p: Params<'fs.mkdir'>): Result<'fs.mkdir'> {
      const abs = absPath(p.path)
      if (!dirName(basename(abs))) throw new Error(`not a folder name: ${basename(abs)}`)
      mkdirOne(abs, p.path)
      return { path: realpathSync(abs) }
    },
    // The forge CLI's errors keep their kind, redacted like target()'s.
    forgeRepos(p: Params<'forge.repos'>) {
      const h = settings.hostEnv(),
        f = reposOn(p.forge)
      return repoLists
        .once(`${p.forge}\0${p.owner ?? ''}`, false, async (): Promise<Result<'forge.repos'>> => {
          const owners = await f.owners(h.env)
          return { owners, repos: await f.repos(h.env, p.owner ?? owners[0]!) }
        })
        .catch((e: unknown) => {
          throw hidden(h.secrets, e)
        })
    },
    // In order: nothing is written till the name and the forge's name are checked; the git identity is read in the
    // new repo (global, system and includeIf config, never a parent repo's) and its lack is a failed git step, which
    // removes the folder; a failed forge step keeps the project.
    async projectCreate(p: Params<'project.create'>): Promise<Result<'project.create'>> {
      const parent = realPath(p.parent)
      const dir = join(parent, p.name)
      if (existsSync(dir)) throw new Error(`${join(p.parent, p.name)} exists already`)
      const h = settings.hostEnv()
      const to = p.forge ?? (p.github && { kind: 'github' as const, owner: p.github.owner }),
        f = to && reposOn(to.kind),
        repo = to && `${to.owner}/${p.name}`
      if (f && repo) {
        const missing = await f.missing(h.env, repo).catch((e: unknown) => {
          throw hidden(h.secrets, e)
        })
        if (!missing) throw new Error(`${repo} exists on ${FORGES[f.kind].name} already`)
      }
      mkdirOne(dir, join(p.parent, p.name))
      try {
        await git(dir, ['init', '-q', '-b', 'main'], h.env, gitLimits.callMs)
        const who = await Promise.all(
          ['user.name', 'user.email'].map((k) => tryGit(dir, ['config', '--get', k], h.env)),
        )
        if (!who.every(Boolean))
          throw new Error('git user.name and user.email are not set on this host; set them with `git config --global`')
        await git(
          dir,
          ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'chore: init'],
          h.env,
          gitLimits.callMs,
        )
      } catch (e) {
        rmSync(dir, { recursive: true, force: true })
        throw hidden(h.secrets, e)
      }
      let project = await addProject(dir)
      if (!f || !repo || !to) return { project }
      const made = await f.createRepo(h.env, repo, dir).then(
        (url) => ({ url }),
        (e: unknown) => ({ error: hidden(h.secrets, e).message }),
      )
      repoLists.clear((k) => k === `${to.kind}\0` || k === `${to.kind}\0${to.owner}`)
      const row = db.project(project.id) // its origin now set
      if (row) broadcast('project', (project = settings.view(row)))
      return { project, repo: made, ...(p.github && { github: made }) }
    },
    projectList: () => db.projects().map(settings.view),
    projectRename(p: Params<'project.rename'>) {
      const proj = mustProject(p.id)
      db.setProjectName(proj.id, cleanName(p.name, 'name'))
      const v = settings.view(mustProject(proj.id))
      broadcast('project', v)
      return v
    },
    projectOrder(p: Params<'project.order'>) {
      for (const id of p.ids) mustProject(id)
      db.setProjectRanks(p.ids)
      for (const row of db.projects()) broadcast('project', settings.view(row))
      return {}
    },
    workspaceOrder(p: Params<'workspace.order'>) {
      mustProject(p.project)
      for (const id of p.ids)
        if (db.workspace(id)?.projectId !== p.project) throw new Error(`no workspace ${id} in project ${p.project}`)
      db.setWorkspaceRanks(p.project, p.ids)
      for (const w of db.workspaces(p.project)) broadcast('workspace', w)
      return {}
    },
    projectRemove(p: Params<'project.remove'>) {
      return removingProjects.run(p.id, async () => {
        const proj = mustProject(p.id)
        const n = db.workspaces(proj.id).length
        if (n && !p.force) throw new Error(`project ${proj.name} has ${n} workspace(s); pass force to remove them`)
        // Re-read each time: liveProject refuses new workspaces, so this ends.
        for (let w; (w = db.workspaces(proj.id)[0]);) await mods().removeWorkspace(w.id, false, true) // force: checked above
        db.removeProject(proj.id)
        settings.forget(proj.id)
        broadcast('projectRemoved', { project: proj.id })
        return {}
      })
    },

    async projectBranches(p: Params<'project.branches'>): Promise<Result<'project.branches'>> {
      const proj = mustProject(p.project)
      if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      const o = settings.remote(proj.id)
      let error: string | undefined
      if (p.fetch) {
        // A missing secret fails the fetch alone: the local branches still come.
        const r = await Promise.resolve()
          .then(() =>
            runFile(['git', 'fetch', '-q', '--prune', o], {
              cwd: proj.path,
              env: netEnv(settings.hostEnv().env),
              timeoutMs: gitLimits.callMs,
            }),
          )
          .catch((e: Error) => ({ code: 1, stderr: e.message }))
        if (r.code !== 0)
          error =
            redact(r.stderr).trim().split('\n')[0]
            || (r.code === null ? 'git fetch: no answer within 60 s' : `git fetch: exit ${r.code}`)
      }
      const refs = (
        await git(proj.path, [
          'for-each-ref',
          '--sort=-committerdate',
          '--count=500',
          '--format=%(refname)',
          'refs/heads',
          `refs/remotes/${o}`,
        ])
      ).split('\n')
      const under = (pre: string) =>
        refs.flatMap((r) => (r.startsWith(pre) && r !== `refs/remotes/${o}/HEAD` ? [r.slice(pre.length)] : []))
      const remotes = (await git(proj.path, ['remote'])).split('\n').filter(Boolean)
      return { local: under('refs/heads/'), remote: under(`refs/remotes/${o}/`), remotes, ...(error && { error }) }
    },
  }

  const projectRemoving = (id: string) => removingProjects.has(id)

  return { mustProject, liveProject, projectRemoving, addProject, api }
}
