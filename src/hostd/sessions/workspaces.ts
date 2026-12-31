// Workspaces: git worktrees, archive, restore, switch and removal, one op at a time per workspace.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'

import { resolveTarget } from '../../forges/gh.ts'
import { flights } from '../../lib/cache.ts'
import { DUCK_NAMES, defaultNamed } from '../../lib/ducks.ts'
import { errorHead } from '../../lib/redact.ts'
import {
  checkBranch,
  checkpoint,
  cleanOrigin,
  git,
  gitBusy,
  gitDirs,
  gitOp,
  hasRef,
  refSha,
  removeCheckpoints,
  repoDir,
  snapshot,
  symRef,
  tryGit,
  worktreeAdd,
  worktreeList,
  worktreeRemove,
} from '../../node/git.ts'
import {
  cleanName,
  sameTicket,
  taskRepos,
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
} from '../../protocol.ts'
import { newWorkspaceId, type ProjectRow } from '../db.ts'
import { openTerms } from '../terms.ts'
import { dropAuto, tipRef } from './checkpoints.ts'
import { copyIgnored } from './copy-ignored.ts'
import type { Ctx, Deps } from './sessions.ts'
import { createWorkspaceGit } from './workspace-git.ts'

export function createWorkspaces(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, scripts, redact, broadcast } = cx
  const mustWs = (id: WorkspaceId) => {
    const w = db.workspace(id)
    if (!w) throw new Error(`no workspace ${id}`)
    return w
  }

  const removingWorkspaces = flights<{}>()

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

  // Refused for one worktree of a task: its chats, archive, restore, remove, switch and move are the whole task's.
  const ofTask = (w: Workspace) => {
    if (w.parent) throw new Error(`workspace ${w.name} (${basename(w.repoPath)}) is part of a task; use the task`)
    return w
  }
  const liveWs = (id: WorkspaceId) => {
    const w = mustWs(id)
    if (removingWorkspaces.has(id)) throw new Error(`workspace ${w.name} is being removed`)
    if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
    ofTask(w)
    const trees = db.treesOf(id)
    if (trees.some((x) => x.archivedAt))
      throw new Error(`the archive of task ${w.name} stopped half way; archive it again`)
    // a task's chat edits its worktrees: an op in one of them holds it too
    if ([w, ...trees].some((x) => blocking.has(x.id)))
      throw new Error(`workspace ${w.name} is being archived, restored or switched; try again`)
    return w
  }
  const dirOf = (w: Workspace) => {
    if (!existsSync(w.dir)) throw new Error(`workspace dir missing: ${w.dir}`)
    return w.dir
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
        for (const s of chatsIn(ws)) mods().append(s.id, { type: 'branch_switch', from: old, to: branch, rename: true })
        wsChanged(ws)
      },
      false,
    )
  }

  // A step its project's settings did not read for (a broken trusted file): skipped, and the workspace says why.
  const unread = (w: Workspace, skipped: string, e: unknown) =>
    broadcast('notice', { workspace: w.id, text: `✕ ${w.name}: ${skipped}: ${settings.errorText(w.projectId, e)}` })

  // dir's .git file names an admin dir of repo's worktrees, whether or not that admin dir is still there.
  async function linksInto(repo: string, dir: string) {
    let link
    try {
      link = /^gitdir: (.+)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))?.[1]
    } catch {
      return false
    }
    const common = gitDirs(repo)?.common
    return !!link && !!common && real(join(resolve(dir, link), '..')) === real(join(common, 'worktrees'))
  }
  async function dropWorktree(repo: string, dir: string, branch: string | null, ownsBranch: boolean) {
    // Cleanup failures (e.g. dir already gone) leave leftovers rather than blocking the removal.
    await worktreeRemove(repo, dir).catch(() => {})
    // A dir git could not remove (its admin dir gone, a remove cut short) goes too, unsaved files with it (the human,
    // 2026-12-17). Only one in our wt dir that links into this repo: two projects of one basename share wt names.
    if (
      existsSync(dir)
      && `${real(join(dir, '..'))}/`.startsWith(`${real(join(home, 'wt'))}/`)
      && (await linksInto(repo, dir))
    )
      await rm(dir, { recursive: true, force: true }).catch(() => {})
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
  const target = (project: ProjectId, repo: string, t: Parameters<typeof resolveTarget>[2]) => {
    const h = settings.hostEnv(),
      { f, cx } = settings.forge(project, repo, h.env)
    return resolveTarget(f, cx, t, settings.remote(project)).catch((e: Error) => {
      throw new Error(errorHead(e, (x) => redact(x, h.secrets)))
    })
  }
  const checkedOut = async (dir: string) => (await symRef(dir, 'HEAD'))?.replace(/^refs\/heads\//, '') || null
  // Refused while a merge or rebase is under way in dir (shown: the dir the error names).
  const notBusy = async (dir: string, shown: string) => {
    if (await gitBusy(dir)) throw new Error(`a merge or rebase is under way in ${shown}; finish or abort it first`)
  }
  // A workspace's branch: the one checked out in its dir as last seen by workspace.list, workspace.status or a diff
  // look (a checkout outside duckdock shows from the next one). A folder's: null outside git or detached. A worktree's
  // stays while detached or mid merge/rebase; its own branch renamed stays its own, another checked out is not (a
  // remove never deletes it), with that branch's base.
  // workspace.status, see protocol.ts.
  async function wsStatus(id: WorkspaceId): Promise<WorkspaceStatus> {
    const w = mustWs(id)
    const dir = dirOf(w)
    // Full refs: --short turns a branch that shares its name with a tag into "heads/<name>".
    const [branchRef, porcelain, origin, last, gitDir, unmerged, op] = await Promise.all([
      symRef(dir, 'HEAD'),
      tryGit(dir, ['status', '--porcelain']),
      tryGit(w.repoPath, ['remote', 'get-url', settings.remote(w.projectId)]),
      tryGit(dir, ['log', '-1', '--format=%H%x00%ct%x00%s']),
      gitDirs(dir)?.own ?? tryGit(dir, ['rev-parse', '--absolute-git-dir']),
      tryGit(dir, ['diff', '--name-only', '-z', '--diff-filter=U']),
      gitOp(dir),
    ])
    const short = (r: string | null) => r?.replace(/^refs\/heads\//, '') || null
    const branch = short(branchRef)
    syncBranch(w, branch)
    // Do not queueDiff here. The line count is the 2 min sweep and a turn's end (Workspace.diff).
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
    const fetchHead = gitDir && join(gitDir, 'FETCH_HEAD')
    const fetched = fetchHead && existsSync(fetchHead) ? statSync(fetchHead).mtimeMs : null
    return {
      branch,
      baseBranch,
      baseSha,
      ahead,
      behind,
      dirty: porcelain === null ? null : porcelain.split('\n').filter(Boolean).length,
      sessions: db
        .inWorkspace(w.id)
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
    if (w.mode === 'task') return w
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
  // More than one project (a task's): free in each. The dir is the first's.
  async function duckName(projs: ProjectRow[], held: string[], avoid?: string) {
    const all = await Promise.all(
      projs.map(async (proj) => {
        const rows = db.workspaces(proj.id),
          o = settings.remote(proj.id),
          heads = ['refs/heads', `refs/remotes/${o}`]
        const refs = await tryGit(proj.path, ['for-each-ref', '--format=%(refname)', ...heads])
        return {
          key: (name: string) => `${proj.id}/${name}`,
          prefix: settings.effective(proj.id).branchPrefix ?? '',
          used: new Set(rows.map((w) => w.name)),
          taken: new Set(rows.map((w) => w.branch)), // an archived one's too, its branch deleted
          refs: new Set(refs?.split('\n')),
          heads,
        }
      }),
    )
    const start = Math.floor(Math.random() * DUCK_NAMES.length)
    for (let n = 1; ; n++) {
      for (let i = 0; i < DUCK_NAMES.length; i++) {
        const d = DUCK_NAMES[(start + i) % DUCK_NAMES.length]!,
          name = n === 1 ? d : `${d}-${n}`
        const busy = all.some((x) => {
          const b = `${x.prefix}${name}`
          return (
            x.used.has(name)
            || picking.has(x.key(name))
            || x.heads.some((h) => x.refs.has(`${h}/${b}`))
            || x.taken.has(b)
            || b === avoid
          )
        })
        if (busy || existsSync(wtDir(projs[0]!.path, name))) continue
        for (const x of all) (picking.add(x.key(name)), held.push(x.key(name)))
        return name
      }
    }
  }

  // The worktree's own git config (git worktree config, enabled for the repo): pushUpstream sets
  // push.autoSetupRemote; a project remote other than origin is its remote.pushDefault, so a plain git push goes there.
  // Best effort, as the files copy: the worktree works without it.
  // to: another branch of the remote (a PR's), which a plain git push and pull there are of.
  async function upstream(project: ProjectId, repo: string, dir: string, on: boolean | undefined, to?: string) {
    const o = settings.remote(project)
    if (to) await tryGit(dir, ['branch', '-q', `--set-upstream-to=${o}/${to}`])
    if (!on && !to && o === DEFAULT_REMOTE) return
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
    if (to) await tryGit(dir, ['config', '--worktree', 'push.default', 'upstream'])
  }

  // fork (workspace.import's copy): the new branch goes to the checkpoint at's parent, its tree put back unstaged
  // (as restore does), with the source's base branch.
  type Fork = { at: string; baseBranch: string | null; avoid?: string } // avoid: a copy's source branch, on another host
  // A PR's head for an automation's worktree, on a branch of its own: the PR's may be checked out in the human's.
  type PrHead = { sha: string; base: string | null; branch?: string } // branch: the PR's, unless it is a fork's
  async function createWorkspace(p: Params<'workspace.create'>, fork?: Fork, pr?: PrHead) {
    const held: string[] = []
    try {
      return await (p.mode === 'task' ? makeTask(p, held) : makeWorkspace(p, held, fork, {}, pr))
    } finally {
      for (const k of held) picking.delete(k)
    }
  }
  // A project's folder workspace, made if there is none. A concurrent call may make it first: theirs then.
  async function folderWs(project: ProjectId): Promise<Workspace> {
    const find = () => db.workspaces(project).find((x) => x.mode === 'folder')
    return (
      find()
      ?? (await createWorkspace({ project, mode: 'folder' }).catch((e) => {
        const w = find()
        if (!w || mods().projectRemoving(project)) throw e
        return w
      }))
    )
  }
  // Its row goes first, then a worktree for each repository: one that fails removes the task, and a hostd killed
  // between leaves a task that the human removes.
  async function makeTask(p: Params<'workspace.create'>, held: string[]) {
    const proj = mods().liveProject(p.project),
      can = taskRepos(proj, db.projects())
    const repos = [...new Set(p.repos)].map((id) => {
      const x = can.find((y) => y.id === id)
      if (!x) throw new Error(`project ${id} is not a repository in ${proj.name}`)
      return x
    })
    if (!repos.length) throw new Error('a task takes repos')
    const duck = p.name ? undefined : await duckName([proj, ...repos], held)
    const task = await makeWorkspace({ ...p, name: p.name || duck }, held, undefined, {
      dir: wtDir(proj.path, duck ?? newWorkspaceId()),
    })
    try {
      return await serial(task.id, async () => {
        for (const x of repos) {
          const at = { parent: task.id, dir: join(task.dir, relative(proj.path, x.path)) }
          const w = await makeWorkspace(
            { project: x.id, mode: 'worktree', name: task.name },
            held,
            undefined,
            at,
          ).catch((e: Error) => {
            e.message = `${x.name}: ${e.message}`
            throw e
          })
          if (w.parent !== task.id) throw new Error(`${x.name}: branch ${w.branch} is workspace ${w.name}'s`)
        }
        taskGuides(task)
        return db.workspace(task.id)!
      })
    } catch (e) {
      await removeWorkspace(task.id, true, true) // undoImport: nothing of the human's to checkpoint
      throw e
    }
  }
  // The folder's own instructions for the task's chats. Codex reads the AGENTS.md of its start dir alone, so the
  // task's names each repository's.
  function taskGuides({ id, repoPath, dir }: Workspace) {
    if (existsSync(join(repoPath, 'CLAUDE.md'))) copyFileSync(join(repoPath, 'CLAUDE.md'), join(dir, 'CLAUDE.md'))
    const file = join(repoPath, 'AGENTS.md'),
      own = existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : ''
    const theirs = db.treesOf(id).flatMap((w) => {
      const f = join(w.dir, 'AGENTS.md')
      return existsSync(f) ? [`- ${relative(dir, f)}`] : []
    })
    const list = theirs.length
      ? ['This folder holds several repositories. Before you work in one, read its AGENTS.md:', '', ...theirs].join(
          '\n',
        )
      : ''
    if (own || list) writeFileSync(join(dir, 'AGENTS.md'), `${[own, list].filter(Boolean).join('\n\n')}\n`)
  }
  type At = { dir?: string; parent?: WorkspaceId } // a task's dir, or its worktree's
  async function makeWorkspace(p: Params<'workspace.create'>, held: string[], fork?: Fork, at: At = {}, pr?: PrHead) {
    if (p.pr !== undefined && (p.branch !== undefined || p.mode !== 'worktree'))
      throw new Error('pr takes a worktree workspace and no branch')
    const label = p.label === undefined ? undefined : cleanName(redact(p.label), 'label') // redacted first: cleanName joins whitespace
    const proj = mods().liveProject(p.project)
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
    } else if (p.mode === 'task') {
      const dir = at.dir!
      mkdirSync(dir, { recursive: true })
      w = {
        id,
        projectId: proj.id,
        name: p.name!,
        repoPath: proj.path,
        dir,
        mode: 'task',
        branch: null,
        baseBranch: null,
      }
    } else if (p.mode === 'worktree') {
      if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      const eff = settings.effective(proj.id)
      const duck = !p.name && p.pr === undefined ? await duckName([proj], held, fork?.avoid) : undefined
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
      const own = p.branch ?? `${eff.branchPrefix}${name}`
      const t = pr
        ? { branch: own, startRef: pr.sha, base: pr.base ?? undefined, prBase: undefined, occupied: undefined }
        : await target(
            proj.id,
            proj.path,
            p.pr !== undefined ? { pr: p.pr } : { branch: own, cut: !fork, base: eff.baseBranch },
          )
      const branch = t.branch
      // A worktree in our wt dir that no workspace (archived ones too) has: a hostd killed between its git worktree add
      // and its row. Taken over, else the branch stays blocked for good; its branch is not ours to delete (unknown).
      // One a create in flight is making (or taking over) has no row yet either: its dir is held in picking till then.
      const orphan =
        !!t.occupied
        && !fork
        && !at.parent
        && !picking.has(wtKey(t.occupied))
        && real(join(t.occupied, '..')) === real(join(home, 'wt'))
        && !db.workspaces().some((x) => real(x.dir) === real(t.occupied!))
      if (t.occupied && !orphan) {
        const other = wsAt(proj.id, t.occupied)
        if (other && p.ticket && !sameTicket(other.ticket, p.ticket))
          throw new HostError('stale', 'The branch belongs to a workspace with a different ticket.')
        if (other) return { ...other, existing: true as const }
        throw new Error(`branch ${branch} is checked out in ${t.occupied}`)
      }
      const dir = orphan ? t.occupied! : (at.dir ?? wtDir(proj.path, duck ?? id))
      ;(held.push(wtKey(dir)), picking.add(wtKey(dir))) // same tick as the check above
      // Only a branch made here, from HEAD or origin's base, is ours to delete.
      if (!orphan) {
        const had = await hasRef(proj.path, `refs/heads/${branch}`)
        const made = await worktreeAdd(proj.path, dir, branch, t.startRef, !t.base && !pr).catch(async (e) => {
          await dropWorktree(proj.path, dir, branch, !had) // a failed post-checkout hook leaves both
          throw e
        })
        ownsBranch = made && (!t.startRef || !!t.base || !!pr)
      }
      // The branch it is cut from: a PR's base, origin's base, else (a new branch from the project's HEAD) the
      // project's branch.
      const baseBranch = fork
        ? fork.baseBranch
        : (t.prBase
          ?? t.base
          ?? (orphan ? eff.baseBranch : undefined)
          ?? (ownsBranch || orphan ? await checkedOut(proj.path) : null))
      await upstream(proj.id, proj.path, dir, eff.pushUpstream, pr?.branch)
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
        await copyIgnored(proj.path, dir, eff.files, mods().ownFile).catch((e: Error) => void (unfiled = e.message))
      }
      w = {
        id,
        projectId: proj.id,
        name,
        repoPath: proj.path,
        dir,
        mode: 'worktree',
        branch,
        baseBranch,
        parent: at.parent,
      }
      try {
        mods().liveProject(proj.id) // project.remove may have started (or finished) while git ran
      } catch (e) {
        await dropWorktree(proj.path, dir, branch, ownsBranch)
        throw e
      }
    } else throw new Error(`unknown mode ${p.mode}`)
    mods().liveProject(proj.id)
    w.port = scripts.allocPort() // same tick as the insert, see allocPort
    w.createdAt = Date.now()
    w.ticket = p.ticket ?? null
    db.insertWorkspace(w, ownsBranch)
    if (label) (db.setLabel(id, label), (w.label = label))
    broadcast('workspace', w)
    if (unfiled) broadcast('notice', { workspace: id, text: `✕ ${w.name}: files not copied: ${unfiled}` })
    scripts.setup(w)
    mods().queueDiff(id)
    return db.workspace(id)!
  }

  const chatsIn = (ws: WorkspaceId) => db.inWorkspace(ws)
  // Why the workspace's tree can't change under it now, or null.
  // Background tasks and shell runs count too: they write to the tree after the turn.
  // terms: what runs in its terminals (termsIn), for an archive, a remove or a move, which end them.
  // A task's worktree is busy with the task's chats, a task with its worktrees' scripts.
  function busyWhy(ws: WorkspaceId, terms: string | null = null) {
    const ids = chatsIn(db.workspace(ws)?.parent ?? ws)
    const chats = ids.filter((s) => midTurn(s.status)).length
    const tasks = ids.reduce((n, s) => n + mods().bgOf(s.id), 0)
    const shells = ids.reduce((n, s) => n + mods().shellsOf(s.id), 0)
    const runs = [ws, ...db.treesOf(ws).map((x) => x.id)].reduce((n, x) => n + scripts.runningIn(x), 0)
    if (!chats && !tasks && !shells && !runs && !terms) return null
    return `workspace busy: ${[chats && `${chats} chat(s) working`, tasks && `${tasks} background task(s) running`, shells && `${shells} shell run(s) going`, runs && `${runs} script(s) running`, terms].filter(Boolean).join(', ')}`
  }
  const termsIn = (ws: WorkspaceId) => openTerms(new Set(chatsIn(ws).map((s) => s.id)), ws)
  // Whether they ended. Its client starts a terminal by itself, not through hostd: an archive or a remove ends them
  // first (they write to the tree) and again right before the worktree goes.
  async function endTerms(w: Workspace, open: Awaited<ReturnType<typeof termsIn>>) {
    const failed = await open.end()
    if (failed) broadcast('notice', { workspace: w.id, text: `✕ ${w.name}: a terminal may still run: ${failed}` })
    return !failed
  }
  const dirty = async (dir: string) => (await git(dir, ['status', '--porcelain'])).trim() !== ''
  // The next send starts each chat's agent afresh, in the tree as it is then.
  async function stopChats(ws: WorkspaceId, why: string, reason: StopReason) {
    for (const s of chatsIn(ws)) {
      mods().api.clearLimit(s.id)
      if (reason === 'archived') (mods().clearQueue(s.id, false), db.setAlarm(s.id, null))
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
  const opWs = (id: WorkspaceId, inTask = false) => {
    const w = mustWs(id)
    if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a ${w.mode} workspace; this takes a worktree`)
    return inTask ? w : ofTask(w)
  }
  // For archive and restore: a task goes with its worktrees.
  const keptWs = (id: WorkspaceId) => {
    const w = mustWs(id)
    return w.mode === 'task' ? w : opWs(id, true)
  }

  // A worktree's part of its archive: its work saved, the worktree and maybe its branch gone. Whether its terminals ended.
  async function archiveTree(w: Workspace, there: boolean, end: () => Promise<boolean>) {
    // Before teardown: the work as the user left it.
    if (there && (await dirty(w.dir))) await checkpoint(w.dir, `archive-${w.id}`, join(home, 'tmp'))
    await scripts.teardown(w)
    const ended = await end()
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
    return ended
  }
  // branch (autoArchive): only while the tree still has it checked out, as seen inside the lock.
  function archiveWorkspace(p: Params<'workspace.archive'>, branch?: string): Promise<Workspace> {
    const to = p.movedTo
    return serial(p.id, async () => {
      const w = keptWs(p.id),
        trees = db.treesOf(w.id).filter((x) => !x.archivedAt) // some archived: an archive of the task cut short goes on
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived already`)
      if (branch !== undefined && (await checkedOut(w.dir)) !== branch)
        throw new Error(`${branch} is no longer checked out`)
      const open = await termsIn(w.id),
        why = busyWhy(w.id, open.why)
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to archive anyway`)
      const there = existsSync(w.dir),
        parts = w.mode === 'task' ? trees : [w]
      for (const x of parts) if (existsSync(x.dir)) await notBusy(x.dir, x.dir)
      const one = p.expectTree !== undefined || p.expectHead !== undefined,
        want = p.expectTrees ?? (one ? { [w.id]: { tree: p.expectTree, head: p.expectHead } } : undefined)
      for (const x of want ? parts : []) {
        const now = existsSync(x.dir) ? await snapshot(x.dir, join(home, 'tmp')) : null
        if (!now || now.tree !== want?.[x.id]?.tree || now.head !== want?.[x.id]?.head)
          throw new Error(`workspace ${w.name} changed since it was exported; not archived`)
      }
      if (p.expectSeqs !== undefined && chatsIn(w.id).some((s) => !(s.lastSeq <= (p.expectSeqs![s.id] ?? -1)))) {
        throw new Error(`a chat in workspace ${w.name} went on since it was exported; not archived`)
      }
      await endTerms(w, open)
      await stopChats(w.id, 'workspace archived', 'archived')
      for (const s of chatsIn(w.id)) if (!s.parent && !s.archivedAt) mods().boardChat(s, 'gone') // out of its channels
      let ended = false
      if (w.mode === 'task') {
        await scripts.teardown(w)
        for (const x of trees) await archiveWorkspace({ id: x.id, force: true })
        ended = await endTerms(w, open)
      } else ended = await archiveTree(w, there, () => endTerms(w, open))
      db.setArchived(w.id, Date.now())
      // as a chat's archive (endTui); wsChanged sends them
      if (ended) for (const s of chatsIn(w.id)) if (s.status === 'released') db.setStatus(s.id, 'idle')
      db.setPort(w.id, null)
      if (to) db.setMovedTo(w.id, { host: to.host, workspace: to.workspace })
      return wsChanged(w.id)
    })
  }

  // Its branch, worktree, saved work and files back.
  async function restoreTree(w: Workspace) {
    if (!w.branch) throw new Error(`workspace ${w.name} has no branch`)
    // Deleted by archive (deleteBranchOnArchive): made again at its kept tip, which goes once the worktree is back. A
    // branch of that name at another commit is other work's: refused, the tip kept.
    const [tip, head] = await Promise.all([
      refSha(w.repoPath, tipRef(w.id)),
      refSha(w.repoPath, `refs/heads/${w.branch}`),
    ])
    if (tip && head && head !== tip)
      throw new Error(`branch ${w.branch} now holds other work; this workspace's is kept at ${tip.slice(0, 12)}`)
    if (!head) {
      if (!tip) throw new Error(`branch ${w.branch} no longer exists`)
      await git(w.repoPath, ['branch', w.branch, tip])
    }
    // A restore that died half way left w.dir a worktree: on the branch it is kept, else dropped and redone.
    const there = (await worktreeList(w.repoPath))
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
      await copyIgnored(w.repoPath, w.dir, files, mods().ownFile).catch((e: Error) =>
        broadcast('notice', { workspace: w.id, text: `✕ ${w.name}: files not copied: ${e.message}` }),
      )
  }
  function restoreWorkspace(p: Params<'workspace.restore'>): Promise<Workspace> {
    return serial(p.id, async () => {
      const w = keptWs(p.id)
      if (!w.archivedAt) throw new Error(`workspace ${w.name} is not archived`)
      if (w.mode === 'task') {
        for (const x of db.treesOf(w.id)) if (x.archivedAt) await restoreWorkspace({ id: x.id })
      } else await restoreTree(w)
      db.setPort(w.id, scripts.allocPort()) // same tick, see allocPort
      db.setArchived(w.id, null)
      db.setMovedTo(w.id, null)
      for (const s of chatsIn(w.id)) if (!s.archivedAt) mods().rehome(s.id) // another took its handle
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
        if (w.mode !== 'worktree' || w.parent || w.archivedAt || removingWorkspaces.has(w.id) || !existsSync(w.dir))
          continue // a task's worktree: its other repositories may still be at work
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

  // A repository in a task's folder that is not one of the task's (an agent cloned it, the human put it there): no
  // checkpoint keeps its work, so a remove refuses before it deletes anything, forced too.
  function refuseForeign(w: Workspace) {
    if (w.mode !== 'task' || !existsSync(w.dir)) return
    const own = new Set(db.treesOf(w.id).map((x) => x.dir))
    const find = (dir: string): string | undefined => {
      if (own.has(dir)) return
      const all = readdirSync(dir, { withFileTypes: true })
      if (all.some((x) => x.name === '.git')) return dir
      for (const x of all) {
        const at = x.isDirectory() && x.name !== 'node_modules' && find(join(dir, x.name)) // a link is no directory
        if (at) return at
      }
    }
    const at = find(w.dir)
    if (at) throw new Error(`task ${w.name} holds a repository that is not its own: ${at}; move it out first`)
  }

  // Branch tips before each import here (null: it made the branch), for workspace.remove's undoImport.
  // ponytail: in memory, so a hostd restart between import and rollback leaves the branch moved.
  const imported = new Map<string, { branch: string; tip: string | null }>()
  // archivedBefore (the prune): only while it is still archived since before then, as seen inside the lock.
  function removeWorkspace(id: WorkspaceId, undoImport = false, force = false, archivedBefore?: number): Promise<{}> {
    return removingWorkspaces.run(id, () =>
      serial(id, async () => {
        const w = mustWs(id)
        if (archivedBefore !== undefined && !(w.archivedAt && w.archivedAt < archivedBefore)) return
        if (!undoImport) refuseForeign(w)
        const there = w.mode === 'worktree' && !w.archivedAt && existsSync(w.dir)
        const open = await termsIn(id), // an archived one's too: an older hostd left them running
          why = w.archivedAt ? open.why : busyWhy(id, open.why)
        if (why && !force) throw new HostError('busy', `${why}; pass force to remove anyway`)
        // liveWs refuses new chats from here on; the second pass is a safety net before the row goes. One read for each
        // pass of the loop: a chat that a parent's remove took (its subchat) is skipped.
        const dropChats = async () => {
          for (let cs; (cs = chatsIn(id)).length;)
            for (const s of cs) if (db.has(s.id)) await mods().api.remove({ session: s.id })
        }
        await endTerms(w, open)
        await dropChats()
        for (const x of db.treesOf(id))
          await removeWorkspace(x.id, undoImport, true, x.archivedAt ? archivedBefore : undefined)
        // The work as the user left it, as archive saves it; kept after the workspace is gone. A move's rollback
        // skips it: the work is still on the host it came from.
        if (there && !undoImport && (await dirty(w.dir).catch(() => false)))
          await checkpoint(w.dir, `removed-${id}`, join(home, 'tmp'))
        if (!w.archivedAt) await scripts.teardown(w) // archive ran it
        if (w.mode === 'worktree') {
          // A kept tip: archive deleted its branch, so a branch of that name now is other work's, unless it stands at
          // that tip (a restore that made it again and stopped).
          const [tip, head] = await Promise.all([
            refSha(w.repoPath, tipRef(id)),
            w.branch ? refSha(w.repoPath, `refs/heads/${w.branch}`) : null,
          ])
          // No one looks before a prune: a branch that another workspace has too (made later on it) stays.
          const shared =
            archivedBefore !== undefined
            && db.workspaces().some((x) => x.id !== id && x.repoPath === w.repoPath && x.branch === w.branch)
          if (!w.archivedAt) await endTerms(w, open)
          await dropWorktree(w.repoPath, w.dir, w.branch, db.ownsBranch(id) && !shared && (!tip || head === tip))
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
        if (w.mode === 'task') await rm(w.dir, { recursive: true, force: true })
        await removeCheckpoints(w.repoPath, `revert-${id}`).catch(() => {})
        imported.delete(id)
        await dropChats()
        db.removeWorkspace(id)
        scripts.forget(id)
        broadcast('workspaceRemoved', { workspace: id })
      }).then(() => ({})),
    )
  }

  const wsRemoving = (id: WorkspaceId) => removingWorkspaces.has(id)
  const markImported = (id: WorkspaceId, x: { branch: string; tip: string | null }) => void imported.set(id, x)

  const { workspaceGit } = createWorkspaceGit(cx, mods, { serial, mustWs, dirOf, busyWhy, checkedOut, wsStatus })

  const api = {
    wsChanged,
    workspaceCreate: (p: Params<'workspace.create'>) => createWorkspace(p),
    workspaceOfPr: (p: Params<'workspace.create'>, pr: PrHead) => createWorkspace(p, undefined, pr),
    // That worktree at the PR's head as it is now, unless it holds work that the PR has not. began: where it was put
    // last, which a forced push may have left behind.
    async workspaceToPr(id: WorkspaceId, pr: PrHead, began: string | null) {
      const w = mustWs(id)
      await upstream(w.projectId, w.repoPath, w.dir, settings.effective(w.projectId).pushUpstream, pr.branch)
      const at = await refSha(w.dir, 'HEAD'),
        behind = at === began || (await tryGit(w.dir, ['merge-base', '--is-ancestor', 'HEAD', pr.sha])) !== null
      if (behind && !(await dirty(w.dir))) await git(w.dir, ['reset', '-q', '--hard', pr.sha])
    },
    workspaceList: (p: Params<'workspace.list'>) =>
      Promise.all(
        db
          .workspaces(p.project)
          .map(async (w) => scripts.withRuns(w.archivedAt ? w : syncBranch(w, await checkedOut(w.dir)))),
      ),
    workspaceSetTicket(p: Params<'workspace.setTicket'>) {
      const w = mustWs(p.id)
      if (!sameTicket(w.ticket, p.expected))
        throw new HostError('stale', 'The workspace ticket changed. Open it again.')
      db.setTicket(w.id, p.ticket)
      return wsChanged(w.id)
    },
    workspaceRename(p: Params<'workspace.rename'>) {
      const w = mustWs(p.id)
      db.setLabel(w.id, cleanName(redact(p.label), 'label')) // redacted first: cleanName joins whitespace
      return wsChanged(w.id)
    },
    workspaceRemove: (p: Params<'workspace.remove'>) =>
      removeWorkspace(ofTask(mustWs(p.id)).id, p.undoImport === true, p.force === true).then(() => ({})),
    workspaceExpire: (id: WorkspaceId, before: number) => removeWorkspace(id, false, false, before),
    workspaceArchive: (p: Params<'workspace.archive'>) => (ofTask(mustWs(p.id)), archiveWorkspace(p)),
    workspaceRestore: (p: Params<'workspace.restore'>) => (ofTask(mustWs(p.id)), restoreWorkspace(p)),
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
    workspaceTerm: liveWs, // where term.attach starts a terminal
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

    async workspaceHistory(p: Params<'workspace.history'>) {
      const w = mustWs(p.id)
      const { agentSessions } = await import('../../adapters/import.ts')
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
    workspaceGit,
  }

  return {
    mustWs,
    liveWs,
    dirOf,
    serial,
    wsRemoving,
    checkedOut,
    syncBranch,
    wtDir,
    createWorkspace,
    chatsIn,
    busyWhy,
    termsIn,
    notBusy,
    stopChats,
    wsChanged,
    opWs,
    folderWs,
    archiveWorkspace,
    restoreWorkspace,
    taskGuides,
    refuseForeign,
    removeWorkspace,
    renameBranch,
    markImported,
    api,
  }
}
