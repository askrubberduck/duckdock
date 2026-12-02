import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { ttlCache } from '../cache.ts'
import { archiveRoot } from '../client/archive-run.ts'
import { CONFIG } from '../client/hosts.ts'
import { DUCK_NAMES } from '../ducks.ts'
import {
  byteType,
  cleanName,
  dirName,
  MAX_READ_BYTES,
  ghShorthand,
  HostError,
  midTurn,
  type Params,
  type PullRequest,
  type Result,
  type StopReason,
  type Workspace,
  type WorkspaceStatus,
  type WorkspaceId,
  type ProjectId,
  DEFAULT_REMOTE,
} from '../protocol.ts'
import { dropAuto } from './checkpoints.ts'
import { defaultNamed, newProjectId, newWorkspaceId, type ProjectRow } from './db.ts'
import { repoClone, repoCreate, repoList, repoMissing, repoOwners, resolveTarget } from './gh.ts'
import {
  checkBranch,
  checkpoint,
  cleanOrigin,
  git,
  gitBusy,
  gitNames,
  gitOp,
  hasRef,
  originKey,
  removeCheckpoints,
  snapshot,
  toplevel,
  tryGit,
  worktreeAdd,
  worktreeRemove,
} from './git.ts'
import { runFile } from './proc.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'
import { copyIgnored, inside } from './settings.ts'
import { repoDir } from './views.ts'

const MAX_FILES = 20000
export const MAX_READ = 1 << 20
const MAX_DIRS = 500
const TCC_DIRS = new Set(['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'])

const userHome = () => process.env.HOME || homedir()
const expandHome = (p: string) => (p === '~' ? userHome() : p.startsWith('~/') ? join(userHome(), p.slice(2)) : p)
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

// In-flight removals by id: a second remove gets the same promise; creates under them are refused.
// f validates inside, so a repeat never fails on a row the first call is deleting.
export const once = (m: Map<string, Promise<{}>>, id: string, f: () => Promise<unknown>) => {
  let p = m.get(id)
  if (!p)
    m.set(
      id,
      (p = f()
        .then(() => ({}))
        .finally(() => m.delete(id))),
    )
  return p
}

// Projects and workspaces: git worktrees, archive, restore, switch and removal, one op at a time per workspace.
export function createWorkspaces(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, scripts, redact, broadcast } = cx
  const mustWs = (id: WorkspaceId) => {
    const w = db.workspace(id)
    if (!w) throw new Error(`no workspace ${id}`)
    return w
  }
  const mustProject = (id: ProjectId) => {
    const p = db.project(id)
    if (!p) throw new Error(`no project ${id}`)
    return p
  }

  const removingProjects = new Map<string, Promise<{}>>()
  const removingWorkspaces = new Map<WorkspaceId, Promise<{}>>()

  // Archive, restore, switch and remove of one workspace run one at a time, in call order; liveWs refuses chat
  // starts meanwhile. A branch rename (block false) queues the same way but leaves chats free.
  const wsOps = new Map<string, Promise<unknown>>()
  const blocking = new Map<string, number>() // queued or running ops that liveWs refuses chat starts for
  const serial = <T>(id: string, f: () => Promise<T>, block = true): Promise<T> => {
    if (block) blocking.set(id, (blocking.get(id) ?? 0) + 1)
    const p = (wsOps.get(id) ?? Promise.resolve()).then(f)
    const tail = p.then(
      () => {},
      () => {},
    )
    wsOps.set(id, tail)
    void tail.then(() => {
      if (wsOps.get(id) === tail) wsOps.delete(id)
      const n = block ? blocking.get(id)! - 1 : -1
      if (n === 0) blocking.delete(id)
      else if (n > 0) blocking.set(id, n)
    })
    return p
  }
  const liveProject = (id: ProjectId) => {
    const p = mustProject(id)
    if (removingProjects.has(id)) throw new Error(`project ${p.name} is being removed`)
    return p
  }

  const liveWs = (id: WorkspaceId) => {
    const w = mustWs(id)
    if (removingWorkspaces.has(id)) throw new Error(`workspace ${w.name} is being removed`)
    if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
    if (blocking.has(id)) throw new Error(`workspace ${w.name} is being archived, restored or switched; try again`)
    return w
  }
  const dirOf = (w: Workspace) => {
    if (!existsSync(w.dir)) throw new Error(`workspace dir missing: ${w.dir}`)
    return w.dir
  }
  // duckdock's own files (secrets.json, the db) never leave through a workspace; its worktrees are workspaces.
  const homeReal = realpathSync(home)
  const ownFile = (real: string) => inside(homeReal, real) && !inside(join(homeReal, 'wt'), real)
  // A host-wide read (hostFile) also leaves out this machine's client config and its archive of the hosts' databases.
  // ponytail: an archive that settings.dock puts elsewhere is not known here.
  const ownDirs = [CONFIG, archiveRoot()]
  const ownAnywhere = (real: string) =>
    ownFile(real)
    || ownDirs.some((d) => {
      try {
        return inside(realpathSync(d), real)
      } catch {
        return false // none on this host
      }
    })
  // A diff snapshots untracked files too: a dir holding the home would show them. Export takes worktrees only.
  const holdsHome = (w: Workspace) => {
    if (inside(realpathSync(dirOf(w)), homeReal))
      throw new Error(`workspace ${w.name} holds duckdock's own files (${home}); use a workspace without them`)
  }

  // A duck worktree's first auto-titled chat renames its placeholder branch (prefix + duck name) to prefix + slug,
  // then -2, -3… if taken; only while that branch is still checked out there, its own, and never pushed. The name
  // and dir stay: agents run in the dir.
  function renameBranch(ws: WorkspaceId, slug: string) {
    return serial(
      ws,
      async () => {
        const w = db.workspace(ws)
        if (
          !w?.branch
          || w.mode !== 'worktree'
          || w.archivedAt
          || w.movedFrom
          || removingWorkspaces.has(ws)
          || !db.ownsBranch(ws)
        )
          return
        const old = w.branch,
          prefix = settings.effective(w.projectId).branchPrefix ?? ''
        if (!defaultNamed(w) || w.name === w.id || old !== prefix + w.name) return
        if ((await checkedOut(w.dir)) !== old) return // the user or agent moved on
        if (await tryGit(w.dir, ['rev-parse', '-q', '--verify', `${old}@{upstream}`])) return
        if (await tryGit(w.repoPath, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/*/${old}`]))
          return
        const base = prefix + slug
        let branch = base
        for (
          let n = 2;
          (await hasRef(w.repoPath, `refs/heads/${branch}`))
          || (await hasRef(w.repoPath, `refs/remotes/${settings.remote(w.projectId)}/${branch}`))
          || db.workspaces(w.projectId).some((x) => x.branch === branch); // an archived one's, its branch deleted
          n++
        )
          branch = `${base}-${n}`
        await git(w.dir, ['branch', '-m', old, await checkBranch(w.repoPath, branch)])
        db.renameBranch(ws, branch)
        wsChanged(ws)
      },
      false,
    )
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

  // A step its project's settings did not read for (a broken trusted file): skipped, and the workspace says why.
  const unread = (w: Workspace, skipped: string, e: unknown) =>
    broadcast('notice', { workspace: w.id, text: `✕ ${w.name}: ${skipped}: ${settings.errorText(w.projectId, e)}` })

  async function dropWorktree(repo: string, dir: string, branch: string | null, ownsBranch: boolean) {
    // Cleanup failures (e.g. dir already gone) leave leftovers rather than blocking the removal.
    await worktreeRemove(repo, dir).catch(() => {})
    await git(repo, ['worktree', 'prune']).catch(() => {}) // dir deleted by hand: unregister so branch -D works
    if (ownsBranch && branch) await git(repo, ['branch', '-D', branch]).catch(() => {})
  }

  const real = (d: string) => {
    try {
      return realpathSync(d)
    } catch {
      return d
    }
  }
  // The live worktree workspace at dir (as `git worktree list` prints it).
  // resolveTarget with the host env for gh; its errors (gh's stderr among them) redacted like pr.list's.
  const target = (project: ProjectId, repo: string, t: Parameters<typeof resolveTarget>[1]) => {
    const h = settings.hostEnv()
    return resolveTarget(repo, t, () => ({ ...h.env, ...settings.ghEnv(project) }), settings.remote(project)).catch(
      (e: Error) => {
        throw new Error(capRedacted(String(e?.message ?? e), (x) => redact(x, h.secrets), 2000, 'head', '').trim())
      },
    )
  }
  const checkedOut = async (dir: string) =>
    (await tryGit(dir, ['symbolic-ref', '-q', 'HEAD']))?.replace(/^refs\/heads\//, '') || null
  // Refused while a merge or rebase is under way in dir (shown: the dir the error names).
  const notBusy = async (dir: string, shown: string) => {
    if (await gitBusy(dir)) throw new Error(`a merge or rebase is under way in ${shown}; finish or abort it first`)
  }
  // A workspace's branch: the one checked out in its dir as last seen by workspace.list, workspace.status or a diff
  // look (a checkout outside duckdock shows from the next one). A folder's: null outside git or detached. A worktree's
  // stays while detached or mid merge/rebase; its own branch renamed stays its own, another checked out is not (a
  // remove never deletes it), with that branch's base.
  // git over the network in dir with this host's credentials, never prompting or opening an editor; its error redacted.
  async function netGit(dir: string, args: string[]) {
    const h = settings.hostEnv()
    const r = await runFile(['git', ...args], {
      cwd: dir,
      env: { ...h.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
      timeoutMs: 60_000,
    })
    if (r.code === 0) return
    const why = capRedacted(r.stderr, (x) => redact(x, h.secrets), 2000, 'head', '').trim()
    throw new Error(`git ${args[0]}: ${why || (r.code === null ? 'no answer within 60 s' : `exit ${r.code}`)}`)
  }

  // workspace.status, see protocol.ts.
  async function wsStatus(id: WorkspaceId): Promise<WorkspaceStatus> {
    const w = mustWs(id)
    const dir = dirOf(w)
    // Full refs: --short turns a branch that shares its name with a tag into "heads/<name>".
    const [branchRef, porcelain, origin, last, fetchHead, unmerged, op] = await Promise.all([
      tryGit(dir, ['symbolic-ref', '-q', 'HEAD']),
      tryGit(dir, ['status', '--porcelain']),
      tryGit(w.repoPath, ['remote', 'get-url', settings.remote(w.projectId)]),
      tryGit(dir, ['log', '-1', '--format=%H%x00%ct%x00%s']),
      tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD']),
      tryGit(dir, ['diff', '--name-only', '-z', '--diff-filter=U']),
      gitOp(dir),
    ])
    const short = (r: string | null) => r?.replace(/^refs\/heads\//, '') || null
    const branch = short(branchRef)
    syncBranch(w, branch)
    if (!w.archivedAt) mods().queueDiff(w.id) // a client looking: its sidebar count follows edits made outside a chat
    const base = await mods().baseOf(w)
    const baseSha = await mods().ownBase(w, branch, base)
    const count = async (range: string) => {
      const n = await tryGit(dir, ['rev-list', '--count', range])
      return n === null ? null : Number(n)
    }
    // behind: vs origin's copy first, what a PR shows
    const [ahead, behind] =
      baseSha && base
        ? await Promise.all([count(`${baseSha}..HEAD`), count(`HEAD..${base.origin ?? base.local}`)])
        : [null, null]
    const baseBranch = baseSha ? base!.name : null
    // One line: the upstream's short name and how far off it is ("ahead 1, behind 2", "gone", or in step).
    const track = branchRef
      ? await tryGit(dir, ['for-each-ref', '--format=%(upstream:short)%00%(upstream:track,nobracket)', branchRef])
      : null
    const [upstream = '', how = ''] = track?.split('\0') ?? []
    const n = (k: string) => Number(how.match(new RegExp(`${k} (\\d+)`))?.[1] ?? 0)
    const [sha = '', at = '', subject = ''] = last?.split('\0') ?? []
    const fetched = fetchHead && existsSync(fetchHead) ? statSync(fetchHead).mtimeMs : null
    return {
      branch,
      baseBranch,
      baseSha,
      ahead,
      behind,
      dirty: porcelain === null ? null : porcelain.split('\n').filter(Boolean).length,
      sessions: db
        .list()
        .filter((s) => s.workspace.id === w.id)
        .map((s) => ({ id: s.id, agent: s.agent, title: s.title, status: s.status, costUsd: db.cost(s.id) })),
      origin: origin && cleanOrigin(origin),
      ...(branchRef && {
        upstream: upstream || null,
        sync: upstream && how !== 'gone' ? { ahead: n('ahead'), behind: n('behind') } : null,
      }),
      fetchedAt: fetched && Math.round(fetched),
      head: sha ? { sha, subject, at: Number(at) * 1000 } : null,
      op,
      conflicts: (unmerged ?? '').split('\0').filter(Boolean).slice(0, 200),
    }
  }

  const syncBranch = (w: Workspace, branch: string | null) => {
    if (branch === w.branch || !db.workspace(w.id)) return w
    if (w.mode === 'folder') return (db.renameBranch(w.id, branch), wsChanged(w.id))
    if (!branch || w.archivedAt) return w
    void serial(
      w.id,
      async () => {
        const now = db.workspace(w.id)
        if (!now || now.archivedAt || removingWorkspaces.has(w.id) || !existsSync(now.dir) || (await gitBusy(now.dir)))
          return
        const b = await checkedOut(now.dir)
        if (!b || b === now.branch) return
        if (now.branch && db.ownsBranch(now.id) && !(await hasRef(now.repoPath, `refs/heads/${now.branch}`)))
          db.renameBranch(now.id, b)
        else db.setBranch(now.id, b, null)
        wsChanged(now.id)
        mods().queueDiff(now.id) // against the new base
      },
      false,
    ).catch(() => {})
    return w
  }
  const wsAt = (project: ProjectId, dir: string) =>
    db.workspaces(project).find((x) => x.mode === 'worktree' && real(x.dir) === real(dir))

  // A new worktree's default name (also its branch's and dir's): from a random point in DUCK_NAMES, the first free in the
  // project, as a workspace name (archived ones too), a branch here or on origin, or a dir; then with -2, -3… Picks in
  // flight count. Random, so a name freed by a merged PR's deleted branch rarely comes back.
  const picking = new Set<string>()
  // ~/.duckdock/wt/<repo>-<n>; a dot-named repo (.github) gets a visible dir.
  // A picking key for a dir in <home>/wt (where every worktree made here and every orphan is): its name, which needs no
  // realpath (the dir, even wt itself, may not exist yet, and /var is /private/var once it does).
  const wtKey = (d: string) => `dir:${basename(d)}`
  const wtDir = (repo: string, n: string) => join(home, 'wt', `${repoDir(repo)}-${n}`)
  async function duckName(proj: ProjectRow, prefix: string, held: string[], avoid?: string) {
    const rows = db.workspaces(proj.id)
    const used = new Set(rows.map((w) => w.name)),
      taken = new Set(rows.map((w) => w.branch)) // an archived one's too, its branch deleted
    const o = settings.remote(proj.id)
    const refs = new Set(
      (await tryGit(proj.path, ['for-each-ref', '--format=%(refname)', 'refs/heads', `refs/remotes/${o}`]))?.split('\n')
        ?? [],
    )
    const start = Math.floor(Math.random() * DUCK_NAMES.length)
    for (let n = 1; ; n++) {
      for (let i = 0; i < DUCK_NAMES.length; i++) {
        const d = DUCK_NAMES[(start + i) % DUCK_NAMES.length]!,
          name = n === 1 ? d : `${d}-${n}`,
          b = `${prefix}${name}`
        if (
          used.has(name)
          || picking.has(`${proj.id}/${name}`)
          || refs.has(`refs/heads/${b}`)
          || refs.has(`refs/remotes/${o}/${b}`)
          || taken.has(b)
          || b === avoid
          || existsSync(wtDir(proj.path, name))
        )
          continue
        picking.add(`${proj.id}/${name}`)
        held.push(`${proj.id}/${name}`)
        return name
      }
    }
  }

  // The worktree's own git config (git worktree config, enabled for the repo): pushUpstream sets
  // push.autoSetupRemote; a project remote other than origin is its remote.pushDefault, so a plain git push goes there.
  // Best effort, as the files copy: the worktree works without it.
  async function upstream(project: ProjectId, repo: string, dir: string, on: boolean | undefined) {
    const o = settings.remote(project)
    if (!on && o === DEFAULT_REMOTE) return
    // Written once: concurrent creates would race on the shared config's lock. Not with a shared core.worktree, which
    // the extension would need moved.
    if ((await tryGit(repo, ['config', '--get', 'core.worktree'])) !== null) return
    if (
      (await tryGit(repo, ['config', '--get', 'extensions.worktreeConfig'])) !== 'true'
      && (await tryGit(repo, ['config', 'extensions.worktreeConfig', 'true'])) === null
    )
      return
    if (on) await tryGit(dir, ['config', '--worktree', 'push.autoSetupRemote', 'true'])
    if (o !== DEFAULT_REMOTE) await tryGit(dir, ['config', '--worktree', 'remote.pushDefault', o])
  }

  // fork (workspace.import's copy): the new branch goes to the checkpoint at's parent, its tree put back unstaged
  // (as restore does), with the source's base branch.
  type Fork = { at: string; baseBranch: string | null; avoid?: string } // avoid: a copy's source branch, on another host
  async function createWorkspace(p: Params<'workspace.create'>, fork?: Fork) {
    const held: string[] = []
    try {
      return await makeWorkspace(p, held, fork)
    } finally {
      for (const k of held) picking.delete(k)
    }
  }
  async function makeWorkspace(p: Params<'workspace.create'>, held: string[], fork?: Fork) {
    if (p.pr !== undefined && (p.branch !== undefined || p.mode !== 'worktree'))
      throw new Error('pr takes a worktree workspace and no branch')
    const label = p.label === undefined ? undefined : cleanName(redact(p.label), 'label') // redacted first: cleanName joins whitespace
    const proj = liveProject(p.project)
    const id = newWorkspaceId()
    let w: Workspace
    let ownsBranch = false
    let unfiled: string | undefined // why the project's files were not copied
    if (p.mode === 'folder') {
      const branch = await checkedOut(proj.path)
      if (db.workspaces(proj.id).some((x) => x.mode === 'folder'))
        throw new Error(`project ${proj.name} already has a folder workspace`)
      w = {
        id,
        projectId: proj.id,
        name: p.name || proj.name,
        repoPath: proj.path,
        dir: proj.path,
        mode: 'folder',
        branch,
        baseBranch: null,
      }
    } else if (p.mode === 'worktree') {
      if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      const eff = settings.effective(proj.id)
      const duck =
        !p.name && p.pr === undefined ? await duckName(proj, eff.branchPrefix ?? '', held, fork?.avoid) : undefined
      const name = p.name || duck || `pr-${p.pr}`
      // An archived workspace whose branch archive deleted still owns the name: a new branch of it would be taken for
      // its work on restore.
      const wanted = p.pr === undefined && (p.branch ?? `${eff.branchPrefix}${name}`)
      for (const x of db.workspaces(proj.id))
        if (
          wanted
          && x.archivedAt
          && x.branch === wanted
          && !(await hasRef(proj.path, `refs/heads/${wanted}`))
          && (await hasRef(proj.path, tipRef(x.id)))
        )
          throw new Error(`branch ${wanted} is archived workspace ${x.name}'s; restore it, or pick another name`)
      const t = await target(
        proj.id,
        proj.path,
        p.pr !== undefined
          ? { pr: p.pr }
          : { branch: p.branch ?? `${eff.branchPrefix}${name}`, cut: !fork, base: eff.baseBranch },
      )
      const branch = t.branch
      // A worktree in our wt dir that no workspace (archived ones too) has: a hostd killed between its git worktree add
      // and its row. Taken over, else the branch stays blocked for good; its branch is not ours to delete (unknown).
      // One a create in flight is making (or taking over) has no row yet either: its dir is held in picking till then.
      const orphan =
        !!t.occupied
        && !fork
        && !picking.has(wtKey(t.occupied))
        && real(join(t.occupied, '..')) === real(join(home, 'wt'))
        && !db.workspaces().some((x) => real(x.dir) === real(t.occupied!))
      if (t.occupied && !orphan) {
        const other = wsAt(proj.id, t.occupied)
        if (other) return { ...other, existing: true as const }
        throw new Error(`branch ${branch} is checked out in ${t.occupied}`)
      }
      const dir = orphan ? t.occupied! : wtDir(proj.path, duck ?? id)
      ;(held.push(wtKey(dir)), picking.add(wtKey(dir))) // same tick as the check above
      // Only a branch made here, from HEAD or origin's base, is ours to delete.
      if (!orphan)
        ownsBranch = (await worktreeAdd(proj.path, dir, branch, t.startRef, !t.base)) && (!t.startRef || !!t.base)
      // The branch it is cut from: a PR's base, origin's base, else (a new branch from the project's HEAD) the
      // project's branch.
      const baseBranch = fork
        ? fork.baseBranch
        : (t.prBase
          ?? t.base
          ?? (orphan ? eff.baseBranch : undefined)
          ?? (ownsBranch || orphan ? await checkedOut(proj.path) : null))
      await upstream(proj.id, proj.path, dir, eff.pushUpstream)
      if (fork) {
        try {
          await git(dir, ['reset', '-q', '--hard', `${fork.at}^`]) // a fresh branch: nothing of its own to lose
          await git(dir, ['read-tree', '-u', '-m', `${fork.at}^{tree}`]) // tracked deletions too
          await git(dir, ['reset', '-q'])
        } catch (e) {
          await dropWorktree(proj.path, dir, branch, ownsBranch)
          throw e
        }
      }
      if (eff.files?.length) {
        // Best effort: the worktree is usable without them.
        await copyIgnored(proj.path, dir, eff.files, ownFile).catch((e: Error) => void (unfiled = e.message))
      }
      w = { id, projectId: proj.id, name, repoPath: proj.path, dir, mode: 'worktree', branch, baseBranch }
      try {
        liveProject(proj.id) // project.remove may have started (or finished) while git ran
      } catch (e) {
        await dropWorktree(proj.path, dir, branch, ownsBranch)
        throw e
      }
    } else throw new Error(`unknown mode ${p.mode}`)
    liveProject(proj.id)
    w.port = scripts.allocPort() // same tick as the insert, see allocPort
    w.createdAt = Date.now()
    db.insertWorkspace(w, ownsBranch)
    if (label) (db.setLabel(id, label), (w.label = label))
    broadcast('workspace', w)
    if (unfiled) broadcast('notice', { workspace: id, text: `✕ ${w.name}: files not copied: ${unfiled}` })
    scripts.setup(w)
    mods().queueDiff(id)
    return db.workspace(id)!
  }

  const chatsIn = (ws: WorkspaceId) => db.list().filter((s) => s.workspace.id === ws)
  // Why the workspace's tree can't change under it now, or null.
  // Background tasks and shell runs count too: they write to the tree after the turn.
  function busyWhy(ws: WorkspaceId) {
    const ids = chatsIn(ws)
    const chats = ids.filter((s) => midTurn(s.status)).length
    const tasks = ids.reduce((n, s) => n + mods().bgOf(s.id), 0)
    const shells = ids.reduce((n, s) => n + mods().shellsOf(s.id), 0)
    const runs = scripts.runningIn(ws)
    if (!chats && !tasks && !shells && !runs) return null
    return `workspace busy: ${[chats && `${chats} chat(s) working`, tasks && `${tasks} background task(s) running`, shells && `${shells} shell run(s) going`, runs && `${runs} script(s) running`].filter(Boolean).join(', ')}`
  }
  const dirty = async (dir: string) => (await git(dir, ['status', '--porcelain'])).trim() !== ''
  // The next send starts each chat's agent afresh, in the tree as it is then.
  async function stopChats(ws: WorkspaceId, why: string, reason: StopReason) {
    for (const s of chatsIn(ws)) {
      mods().api.clearLimit(s.id)
      if (reason === 'archived') mods().clearQueue(s.id, false)
      else mods().pauseQueue(s.id)
      mods().stopShells(s.id)
      await mods().stopAdapter(s.id, reason)
      mods().cutShort(s, `stopped: ${why}`)
    }
  }
  // Its chats carry a copy of the row, so they go out too.
  function wsChanged(id: WorkspaceId) {
    const w = db.workspace(id)!
    broadcast('workspace', w)
    for (const s of chatsIn(id)) broadcast('session', s)
    return w
  }
  // For archive/restore/switch, inside serial: a removal queued before them is done (row gone), one queued
  // after waits.
  const opWs = (id: WorkspaceId) => {
    const w = mustWs(id)
    if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
    return w
  }

  // An archived workspace's branch tip, kept while archive deleted the branch (deleteBranchOnArchive).
  const tipRef = (id: WorkspaceId) => `refs/duckdock-checkpoints/branch-${id}`
  // branch (autoArchive): only while the tree still has it checked out, as seen inside the lock.
  function archiveWorkspace(p: Params<'workspace.archive'>, branch?: string) {
    const to = p.movedTo
    return serial(p.id, async () => {
      const w = opWs(p.id)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived already`)
      if (branch !== undefined && (await checkedOut(w.dir)) !== branch)
        throw new Error(`${branch} is no longer checked out`)
      const why = busyWhy(w.id)
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to archive anyway`)
      const there = existsSync(w.dir)
      if (there) await notBusy(w.dir, w.dir)
      if (p.expectTree !== undefined || p.expectHead !== undefined) {
        const now = there ? await snapshot(w.dir, join(home, 'tmp')) : null
        if (now?.tree !== p.expectTree || now?.head !== p.expectHead)
          throw new Error(`workspace ${w.name} changed since it was exported; not archived`)
      }
      if (p.expectSeqs !== undefined && chatsIn(w.id).some((s) => !(s.lastSeq <= (p.expectSeqs![s.id] ?? -1)))) {
        throw new Error(`a chat in workspace ${w.name} went on since it was exported; not archived`)
      }
      await stopChats(w.id, 'workspace archived', 'archived')
      for (const s of db.list()) if (s.workspace.id === w.id && !s.parent && !s.archivedAt) mods().boardChat(s, 'gone') // out of its channels
      // Before teardown: the work as the user left it.
      if (there && (await dirty(w.dir))) await checkpoint(w.dir, `archive-${w.id}`, join(home, 'tmp'))
      await scripts.teardown(w)
      await dropWorktree(w.repoPath, w.dir, w.branch, false)
      let drop = false
      try {
        drop = !!settings.effective(w.projectId).deleteBranchOnArchive
      } catch (e) {
        unread(w, 'branch kept', e) // a broken trusted file: off
      }
      // Only a branch duckdock made; its tip kept for restore. One git refuses to delete (checked out elsewhere) stays,
      // and so does not hold the archive.
      if (drop && w.branch && db.ownsBranch(w.id) && (await hasRef(w.repoPath, `refs/heads/${w.branch}`))) {
        await git(w.repoPath, ['update-ref', tipRef(w.id), `refs/heads/${w.branch}`])
        if ((await tryGit(w.repoPath, ['branch', '-D', w.branch])) === null)
          await tryGit(w.repoPath, ['update-ref', '-d', tipRef(w.id)])
      }
      await dropAuto(w.repoPath, w.id, () => settings.hostEnv().env, settings.remote(w.projectId)) // its archive checkpoint keeps the work
      db.setArchived(w.id, Date.now())
      db.setPort(w.id, null)
      if (to) db.setMovedTo(w.id, { host: to.host, workspace: to.workspace })
      return wsChanged(w.id)
    })
  }

  function restoreWorkspace(p: Params<'workspace.restore'>) {
    return serial(p.id, async () => {
      const w = opWs(p.id)
      if (!w.archivedAt) throw new Error(`workspace ${w.name} is not archived`)
      if (!w.branch) throw new Error(`workspace ${w.name} has no branch`)
      // Deleted by archive (deleteBranchOnArchive): made again at its kept tip, which goes once the worktree is back. A
      // branch of that name at another commit is other work's: refused, the tip kept.
      const [tip, head] = await Promise.all([
        tryGit(w.repoPath, ['rev-parse', '-q', '--verify', tipRef(w.id)]),
        tryGit(w.repoPath, ['rev-parse', '-q', '--verify', `refs/heads/${w.branch}`]),
      ])
      if (tip && head && head !== tip)
        throw new Error(`branch ${w.branch} now holds other work; this workspace's is kept at ${tip.slice(0, 12)}`)
      if (!head) {
        if (!tip) throw new Error(`branch ${w.branch} no longer exists`)
        await git(w.repoPath, ['branch', w.branch, tip])
      }
      // A restore that died half way left w.dir a worktree: on the branch it is kept, else dropped and redone.
      const there = (await git(w.repoPath, ['worktree', 'list', '--porcelain']))
        .split('\n\n')
        .map((b) => b.split('\n'))
        .find((l) => real(l[0]!.slice('worktree '.length)) === real(w.dir))
      const kept = !!there?.includes(`branch refs/heads/${w.branch}`) && existsSync(w.dir)
      if (there && !kept) await tryGit(w.repoPath, ['worktree', 'remove', '--force', w.dir])
      await tryGit(w.repoPath, ['worktree', 'prune'])
      if (!kept) await worktreeAdd(w.repoPath, w.dir, w.branch) // the same dir: agents resume by cwd
      await tryGit(w.repoPath, ['update-ref', '-d', tipRef(w.id)])
      const saved = `refs/duckdock-checkpoints/archive-${w.id}`
      // A kept tree with changes had the saved work put back already (a fresh worktree is clean); unstaged again.
      // Its ref stays, in case those changes were not the saved ones; workspace.remove deletes it.
      if (kept && (await dirty(w.dir))) await git(w.dir, ['reset', '-q'])
      else if (await hasRef(w.repoPath, saved)) {
        // ponytail: the saved tree goes back as is, so commits the branch got meanwhile show as unstaged reverts.
        try {
          await git(w.dir, ['read-tree', '-u', '-m', `${saved}^{tree}`]) // tracked deletions too
          await git(w.dir, ['reset', '-q']) // unstaged, as they were
        } catch (e) {
          await dropWorktree(w.repoPath, w.dir, null, false)
          throw e
        }
        await git(w.repoPath, ['update-ref', '-d', saved])
      }
      scripts.forget(w.id)
      let files: string[] | undefined
      try {
        const eff = settings.effective(w.projectId)
        files = eff.files
        if (!kept) await upstream(w.projectId, w.repoPath, w.dir, eff.pushUpstream) // its config went with the worktree
      } catch (e) {
        unread(w, 'files not copied, push upstream not set', e) // a broken trusted file: setup skips too
      }
      if (files?.length)
        await copyIgnored(w.repoPath, w.dir, files, ownFile).catch((e: Error) =>
          broadcast('notice', { workspace: w.id, text: `✕ ${w.name}: files not copied: ${e.message}` }),
        )
      db.setPort(w.id, scripts.allocPort()) // same tick, see allocPort
      db.setArchived(w.id, null)
      db.setMovedTo(w.id, null)
      for (const s of db.list()) if (s.workspace.id === w.id && !s.archivedAt) mods().rehome(s.id) // another took its handle
      scripts.setup(wsChanged(w.id))
      mods().queueDiff(w.id)
      return db.workspace(w.id)!
    })
  }

  const noticed = new Set<string>() // "<workspace>#<pr>": each skip is told once per hostd run
  // After a pr.list fetch. Branch names are compared; a workspace created after the merge reuses the name, not the PR.
  async function autoArchive(project: ProjectId, prs: PullRequest[]) {
    try {
      if (!settings.effective(project).autoArchiveOnMerge) return
    } catch {
      return // a broken trusted file: off
    }
    const open = new Set(prs.flatMap((x) => (x.state === 'open' && !x.crossRepo ? [x.head] : [])))
    for (const pr of prs) {
      if (pr.state !== 'merged' || pr.crossRepo || open.has(pr.head)) continue
      if (cx.down) return // a stopping hostd closes the DB without waiting for this (not awaited: a teardown may take a minute)
      for (const w of db.workspaces(project)) {
        if (cx.down) return
        if (w.mode !== 'worktree' || w.archivedAt || removingWorkspaces.has(w.id) || !existsSync(w.dir)) continue
        if (w.createdAt && pr.mergedAt && Date.parse(pr.mergedAt) < w.createdAt) continue
        if ((await checkedOut(w.dir)) !== pr.head) continue
        const why = busyWhy(w.id) ?? ((await dirty(w.dir).catch(() => true)) ? 'uncommitted changes' : null)
        if (cx.down) return // again after the awaits above: an archive not yet begun must not start into a closing DB
        const skip =
          why
          ?? (await archiveWorkspace({ id: w.id }, pr.head).then(
            () => null,
            (e: Error) => e.message,
          ))
        if (skip && !noticed.has(`${w.id}#${pr.number}`)) {
          noticed.add(`${w.id}#${pr.number}`)
          broadcast('notice', { workspace: w.id, text: `PR #${pr.number} merged; not archived: ${skip}` })
        }
      }
    }
  }

  function switchWorkspace(p: Params<'workspace.switch'>) {
    if ((p.branch === undefined) === (p.pr === undefined)) throw new Error('pass branch or pr')
    return serial(p.id, async (): Promise<Result<'workspace.switch'>> => {
      const w = opWs(p.id)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const why = busyWhy(w.id)
      if (why) throw new HostError('busy', why)
      await notBusy(dirOf(w), w.dir)
      const t = await target(w.projectId, w.repoPath, p.pr !== undefined ? { pr: p.pr } : { branch: p.branch })
      if (t.occupied) {
        if (real(t.occupied) === real(w.dir)) return w
        const other = wsAt(w.projectId, t.occupied)
        if (other) return { ...other, existing: true as const }
        throw new Error(`branch ${t.branch} is checked out in ${t.occupied}`)
      }
      const from = await checkedOut(w.dir)
      const force = await dirty(w.dir)
      if (force && !p.force) throw new HostError('dirty', 'uncommitted changes; commit or archive first')
      if (force) await checkpoint(w.dir, `switch-${w.id}-${Date.now()}`, join(home, 'tmp'))
      await git(w.dir, [
        'checkout',
        '-q',
        ...(force ? ['-f'] : []),
        ...(t.startRef ? ['--track', '-b', t.branch, t.startRef] : [t.branch]),
        '--',
      ])
      await stopChats(w.id, 'branch switched', 'switched')
      db.setBranch(w.id, t.branch, t.prBase ?? null)
      for (const s of chatsIn(w.id)) mods().append(s.id, { type: 'branch_switch', from, to: t.branch })
      mods().queueDiff(w.id)
      return wsChanged(w.id)
    })
  }

  // Branch tips before each import here (null: it made the branch), for workspace.remove's undoImport.
  // ponytail: in memory, so a hostd restart between import and rollback leaves the branch moved.
  const imported = new Map<string, { branch: string; tip: string | null }>()
  function removeWorkspace(id: WorkspaceId, undoImport = false, force = false) {
    return once(removingWorkspaces, id, () =>
      serial(id, async () => {
        const w = mustWs(id)
        const there = w.mode === 'worktree' && !w.archivedAt && existsSync(w.dir)
        const why = !w.archivedAt && busyWhy(w.id)
        if (why && !force) throw new HostError('busy', `${why}; pass force to remove anyway`)
        // liveWs refuses new chats from here on; the second pass is a safety net before the row goes.
        const dropChats = async () => {
          for (let s; (s = db.list().find((x) => x.workspace.id === id));) await mods().api.remove({ session: s.id })
        }
        await dropChats()
        // The work as the user left it, as archive saves it; kept after the workspace is gone. A move's rollback
        // skips it: the work is still on the host it came from.
        if (there && !undoImport && (await dirty(w.dir).catch(() => false)))
          await checkpoint(w.dir, `removed-${id}`, join(home, 'tmp'))
        if (!w.archivedAt) await scripts.teardown(w) // archive ran it
        if (w.mode === 'worktree') {
          // A kept tip: archive deleted its branch, so a branch of that name now is other work's, unless it stands at
          // that tip (a restore that made it again and stopped).
          const [tip, head] = await Promise.all([
            tryGit(w.repoPath, ['rev-parse', '-q', '--verify', tipRef(id)]),
            w.branch ? tryGit(w.repoPath, ['rev-parse', '-q', '--verify', `refs/heads/${w.branch}`]) : null,
          ])
          await dropWorktree(w.repoPath, w.dir, w.branch, db.ownsBranch(id) && (!tip || head === tip))
          await git(w.repoPath, ['update-ref', '-d', `refs/duckdock-checkpoints/archive-${id}`]).catch(() => {})
          await git(w.repoPath, ['update-ref', '-d', tipRef(id)]).catch(() => {})
          await git(w.repoPath, ['update-ref', '-d', `refs/duckdock-checkpoints/move-${id}`]).catch(() => {})
          await dropAuto(w.repoPath, id, () => settings.hostEnv().env, settings.remote(w.projectId))
          await removeCheckpoints(w.repoPath, `switch-${id}`).catch(() => {})
          const u = undoImport ? imported.get(id) : undefined
          if (u)
            await git(
              w.repoPath,
              u.tip ? ['update-ref', `refs/heads/${u.branch}`, u.tip] : ['branch', '-D', u.branch],
            ).catch(() => {})
        }
        await removeCheckpoints(w.repoPath, `revert-${id}`).catch(() => {})
        imported.delete(id)
        await dropChats()
        db.removeWorkspace(id)
        scripts.forget(id)
        broadcast('workspaceRemoved', { workspace: id })
      }),
    )
  }

  const wsRemoving = (id: WorkspaceId) => removingWorkspaces.has(id)
  const projectRemoving = (id: string) => removingProjects.has(id)
  const markImported = (id: WorkspaceId, x: { branch: string; tip: string | null }) => void imported.set(id, x)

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
  // gh.repos by owner ('': the login's), 60 s; a create clears its owner's.
  const ghLists = ttlCache<Promise<Result<'gh.repos'>>>(60_000, 50)

  const api = {
    wsChanged,
    fileIn, // kit.agent_save's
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
    // ones too, kept: another call may share them), so a failed clone removes only that folder. A github.com URL git
    // cannot clone (a host with no ssh key or known_hosts entry for GitHub) goes through gh's login next.
    async projectClone(p: Params<'project.clone'>) {
      if (!p.path) throw new Error('path is required')
      const abs = absPath(p.path)
      if (existsSync(abs)) throw new Error(`${p.path} exists already`)
      const h = settings.hostEnv()
      mkdirSync(dirname(abs), { recursive: true })
      mkdirOne(abs, p.path)
      try {
        if (ghShorthand(p.url)) await repoClone(h.env, p.url, abs)
        else {
          const r = await runFile(['git', 'clone', '-q', '--', p.url, abs], {
            env: { ...h.env, GIT_TERMINAL_PROMPT: '0' },
            timeoutMs: 10 * 60_000,
          })
          if (r.code !== 0) {
            const why = r.stderr.trim()
              ? r.stderr
              : r.code === null
                ? 'git clone: no answer within 10 min'
                : `git clone: exit ${r.code}`
            const gh = /^github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(originKey(p.url) ?? '')?.[1]
            if (!gh) throw new Error(why)
            rmSync(abs, { recursive: true, force: true })
            mkdirOne(abs, p.path)
            await repoClone(h.env, gh, abs).catch((e: Error) => {
              throw new Error(`${why.trimEnd()}\n${e.message}`)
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
    // gh's errors keep their kind, redacted like target()'s.
    ghRepos(p: Params<'gh.repos'>) {
      const h = settings.hostEnv()
      return ghLists
        .once(p.owner ?? '', false, async (): Promise<Result<'gh.repos'>> => {
          const owners = await repoOwners(h.env)
          return { owners, repos: await repoList(h.env, p.owner ?? owners[0]!) }
        })
        .catch((e: unknown) => {
          throw hidden(h.secrets, e)
        })
    },
    // In order: nothing is written till the name and GitHub's name are checked; the git identity is read in the new
    // repo (global, system and includeIf config, never a parent repo's) and its lack is a failed git step, which
    // removes the folder; a failed GitHub step keeps the project.
    async projectCreate(p: Params<'project.create'>): Promise<Result<'project.create'>> {
      const parent = realPath(p.parent)
      const dir = join(parent, p.name)
      if (existsSync(dir)) throw new Error(`${join(p.parent, p.name)} exists already`)
      const h = settings.hostEnv()
      const repo = p.github && `${p.github.owner}/${p.name}`
      if (repo) {
        const missing = await repoMissing(h.env, repo).catch((e: unknown) => {
          throw hidden(h.secrets, e)
        })
        if (!missing) throw new Error(`${repo} exists on GitHub already`)
      }
      mkdirOne(dir, join(p.parent, p.name))
      try {
        await git(dir, ['init', '-q', '-b', 'main'], h.env, 60_000)
        const who = await Promise.all(
          ['user.name', 'user.email'].map((k) => tryGit(dir, ['config', '--get', k], h.env)),
        )
        if (!who.every(Boolean))
          throw new Error('git user.name and user.email are not set on this host; set them with `git config --global`')
        await git(
          dir,
          ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'chore: init'],
          h.env,
          60_000,
        )
      } catch (e) {
        rmSync(dir, { recursive: true, force: true })
        throw hidden(h.secrets, e)
      }
      let project = await addProject(dir)
      if (!repo) return { project }
      const github = await repoCreate(h.env, repo, dir).then(
        (url) => ({ url }),
        (e: unknown) => ({ error: hidden(h.secrets, e).message }),
      )
      ghLists.clear((k) => k === '' || k === p.github!.owner)
      const row = db.project(project.id) // its origin now set
      if (row) broadcast('project', (project = settings.view(row)))
      return { project, github }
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
    projectRemove(p: Params<'project.remove'>) {
      return once(removingProjects, p.id, async () => {
        const proj = mustProject(p.id)
        const n = db.workspaces(proj.id).length
        if (n && !p.force) throw new Error(`project ${proj.name} has ${n} workspace(s); pass force to remove them`)
        // Re-read each time: liveProject refuses new workspaces, so this ends.
        for (let w; (w = db.workspaces(proj.id)[0]);) await removeWorkspace(w.id, false, true) // force: checked above
        db.removeProject(proj.id)
        settings.forget(proj.id)
        broadcast('projectRemoved', { project: proj.id })
      })
    },

    async projectBranches(p: Params<'project.branches'>): Promise<Result<'project.branches'>> {
      const proj = mustProject(p.project)
      if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      const o = settings.remote(proj.id)
      let error: string | undefined
      if (p.fetch) {
        const r = await runFile(['git', 'fetch', '-q', '--prune', o], {
          cwd: proj.path,
          env: { GIT_TERMINAL_PROMPT: '0' },
          timeoutMs: 60_000,
        })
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
    workspaceCreate: (p: Params<'workspace.create'>) => createWorkspace(p),
    workspaceList: (p: Params<'workspace.list'>) =>
      Promise.all(
        db
          .workspaces(p.project)
          .map(async (w) => scripts.withRuns(w.archivedAt ? w : syncBranch(w, await checkedOut(w.dir)))),
      ),
    workspaceRename(p: Params<'workspace.rename'>) {
      const w = mustWs(p.id)
      db.setLabel(w.id, cleanName(redact(p.label), 'label')) // redacted first: cleanName joins whitespace
      return wsChanged(w.id)
    },
    workspaceRemove: (p: Params<'workspace.remove'>) =>
      removeWorkspace(p.id, p.undoImport === true, p.force === true).then(() => ({})),
    workspaceArchive: (p: Params<'workspace.archive'>) => archiveWorkspace(p),
    workspaceRestore: restoreWorkspace,
    // A live worktree's dir deleted by hand: put back at the same dir on its branch (agents resume by cwd). false: a
    // folder workspace, its branch gone too, or the workspace removed: nothing to put back. An archived one is restored
    // on its branch.
    // ponytail: prune runs outside worktreeAdd's per-repo queue, as restoreWorkspace's does.
    workspaceRevive: async (id: WorkspaceId) => {
      const a = db.workspace(id)
      if (!a) return false
      if (a.archivedAt) {
        // its branch, or the tip archive kept of it (deleteBranchOnArchive)
        if (
          !a.branch
          || !((await hasRef(a.repoPath, `refs/heads/${a.branch}`)) || (await hasRef(a.repoPath, tipRef(a.id))))
        )
          return false
        await restoreWorkspace({ id }) // its own serial: not inside the one below
        return true
      }
      return (
        existsSync(a.dir) // the common case: no lock, no wait behind the workspace's ops
        || serial(id, async () => {
          const w = mustWs(id) // not liveWs: this serial itself counts as blocking
          if (existsSync(w.dir)) return true
          if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`) // archived meanwhile
          if (w.mode !== 'worktree' || !w.branch || !(await hasRef(w.repoPath, `refs/heads/${w.branch}`))) return false
          await tryGit(w.repoPath, ['worktree', 'prune'])
          await worktreeAdd(w.repoPath, w.dir, w.branch)
          let on: boolean | undefined
          try {
            on = settings.effective(w.projectId).pushUpstream
          } catch (e) {
            unread(w, 'push upstream not set', e) // a broken trusted file: off
          }
          await upstream(w.projectId, w.repoPath, w.dir, on) // its config went with the pruned worktree
          return true
        })
      )
    },
    workspaceSwitch: switchWorkspace,
    autoArchive,
    // script.run under the workspace's exclusion: never during an archive, switch or revert; one queued after it
    // sees the script running.
    runScript(p: Params<'script.run'>) {
      return serial(
        p.workspace,
        async () => {
          const w = mustWs(p.workspace) // folder workspaces run scripts too
          if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
          return scripts.run(p)
        },
        false,
      )
    },

    async workspaceFiles(p: Params<'workspace.files'>) {
      const w = mustWs(p.id)
      const out = await gitNames(dirOf(w), ['ls-files', '--cached', '--others', '--exclude-standard'])
      if (out !== null) {
        const files = [...new Set(out)] // a conflicted path is listed per stage
        return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
      }
      const files: string[] = []
      let truncated = false
      const walk = (rel: string) => {
        let entries
        try {
          entries = readdirSync(join(w.dir, rel), { withFileTypes: true })
        } catch {
          return // unreadable: skip
        }
        for (const e of entries) {
          if (files.length >= MAX_FILES) return void (truncated = true)
          const r = rel ? `${rel}/${e.name}` : e.name
          if (!e.isDirectory()) files.push(r) // symlinks are listed, never followed
          else if (e.name !== '.git' && e.name !== 'node_modules') walk(r)
        }
      }
      walk('')
      return { files, truncated }
    },

    async workspaceRead(p: Params<'workspace.read'>) {
      const w = mustWs(p.id),
        abs = expandHome(p.path),
        outside = isAbsolute(abs) // the human's alone: an agent may not call this (AGENT_METHODS)
      const { root, real } = outside ? { root: '/', real: hostFile(abs, p.path) } : fileIn(w, p.path)
      // One fd for check and read: the path can't be swapped for a link, and a FIFO can't block us.
      let fd: number
      try {
        fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      } catch {
        throw new Error(`no such file: ${p.path}`)
      }
      try {
        const st = fstatSync(fd)
        // O_NOFOLLOW guards only the last component: a parent swapped for a link after the
        // realpath check would escape. Re-resolve and require the same, still-contained inode.
        let again: string, st2
        try {
          again = realpathSync(resolve(root, abs))
          st2 = statSync(again)
        } catch {
          throw new Error(`no such file: ${p.path}`)
        }
        if (
          (outside ? ownAnywhere(again) : !inside(root, again) || ownFile(again))
          || st2.dev !== st.dev
          || st2.ino !== st.ino
        ) {
          throw new Error(outside ? `file changed or not readable: ${p.path}` : `path escapes the workspace: ${p.path}`)
        }
        if (!st.isFile()) throw new Error(`not a file: ${p.path}`)
        const bytes = p.as === 'bytes',
          at = { path: p.path, ...(outside && { real }) }
        if (bytes && !byteType(p.path)) throw new Error(`not a type read as bytes: ${p.path}`)
        // Past the cap: none of it, so a client shows the binary stub with its size.
        if (bytes && st.size > MAX_READ_BYTES)
          return { ...at, size: st.size, binary: true, truncated: true, text: null }
        const buf = Buffer.alloc(bytes ? st.size : Math.min(st.size, MAX_READ))
        let n = 0
        for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, n));) n += r
        const data = buf.subarray(0, n)
        const binary = data.subarray(0, 8000).includes(0)
        if (bytes) return { ...at, size: st.size, binary, truncated: false, text: null, data: data.toString('base64') }
        return {
          ...at,
          size: st.size,
          binary,
          truncated: st.size > MAX_READ,
          text: binary ? null : data.toString('utf8'),
        }
      } finally {
        closeSync(fd)
      }
    },

    async workspaceHistory(p: Params<'workspace.history'>) {
      const w = mustWs(p.id)
      const { agentSessions } = await import('../adapters/import.ts')
      const o = settings.listEnv(p.agent) // the host layers, as session.import asks with
      const found = await agentSessions(p.agent, w.dir, o).catch(() => [])
      // an archived chat's stays listed: session.import restores it
      const held = new Set(db.list().flatMap((s) => (s.archivedAt ? [] : [`${s.agent}:${s.agentSessionId}`]))),
        kinds = db.kinds(p.agent)
      return found
        .filter((x) => !held.has(`${p.agent}:${x.id}`))
        .map((x) => ({
          agent: p.agent,
          agentSessionId: x.id,
          title: redact(x.title, o.secrets),
          at: x.at,
          kind: kinds.get(x.id) ?? 'chat',
        }))
        .sort((a, b) => b.at - a.at)
    },

    workspaceStatus: (p: Params<'workspace.status'>) => wsStatus(p.id),

    // workspace.git, see protocol.ts.
    workspaceGit(p: Params<'workspace.git'>) {
      const changes = p.op === 'pull' || p.op === 'abort'
      return serial(
        p.id,
        async () => {
          const w = mustWs(p.id)
          if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
          const dir = dirOf(w)
          if (changes) {
            const why = busyWhy(w.id)
            if (why && !p.force) throw new HostError('busy', why)
          }
          const op = await gitOp(dir)
          if (p.op === 'abort') {
            if (!op) throw new Error('no merge or rebase under way')
            await git(dir, [op, '--abort'])
          } else if (p.op === 'fetch') await netGit(dir, ['fetch', '--prune', settings.remote(w.projectId)])
          else if (p.op === 'push') {
            const up = await tryGit(dir, ['rev-parse', '-q', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])
            await netGit(dir, up ? ['push'] : ['push', '-u', settings.remote(w.projectId), 'HEAD'])
          } else {
            if (op) throw new Error(`a ${op} is under way in ${w.dir}; finish or abort it first`)
            if (!(await checkedOut(dir)))
              throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
            // A host without pull.rebase refuses a diverged branch: a merge then (it keeps a pushed branch pushable);
            // a host that sets pull.rebase keeps its way
            const how = (await tryGit(dir, ['config', '--get', 'pull.rebase'])) ? [] : ['--no-rebase']
            await netGit(dir, ['pull', ...how, '--no-edit']).catch(async (e) => {
              if (!(await gitOp(dir))) throw e // a conflict stops it mid merge/rebase: the status shows it
            })
          }
          if (changes) mods().queueDiff(w.id)
          return wsStatus(w.id)
        },
        changes,
      )
    },
  }
  // The real path of a host's file, refused when it is duckdock's own.
  function hostFile(abs: string, path: string) {
    let real: string
    try {
      real = realpathSync(abs)
    } catch {
      throw new Error(`no such file: ${path}`)
    }
    if (ownAnywhere(real)) throw new Error(`duckdock's own files are not readable: ${path}`)
    return real
  }
  // A path of w's tree as a client or an agent names it: its real path, refused when it leaves the tree or is
  // duckdock's own. A reader opens it with its own checks against a swap (workspaceRead).
  function fileIn(w: Workspace, path: string) {
    if (!path || isAbsolute(path)) throw new Error('path must be relative to the workspace')
    const root = realpathSync(dirOf(w))
    let real: string
    try {
      real = realpathSync(resolve(root, path))
    } catch {
      throw new Error(`no such file: ${path}`)
    }
    // realpath resolves .. and symlinks, so this also catches links pointing outside.
    if (!inside(root, real)) throw new Error(`path escapes the workspace: ${path}`)
    if (ownFile(real)) throw new Error(`duckdock's own files are not readable: ${path}`)
    return { root, real }
  }

  return {
    mustWs,
    mustProject,
    fileIn,
    liveProject,
    liveWs,
    dirOf,
    ownFile,
    holdsHome,
    serial,
    wsRemoving,
    projectRemoving,
    addProject,
    checkedOut,
    syncBranch,
    wtDir,
    createWorkspace,
    chatsIn,
    busyWhy,
    notBusy,
    stopChats,
    wsChanged,
    opWs,
    restoreWorkspace,
    removeWorkspace,
    renameBranch,
    markImported,
    api,
  }
}
