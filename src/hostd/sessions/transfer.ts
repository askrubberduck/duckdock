// A workspace's move to another host (export, import) and a chat's fork.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

import { builtIn, traitsOf } from '../../agents.ts'
import { capRedacted } from '../../lib/redact.ts'
import {
  checkBranch,
  checkpoint,
  cleanOrigin,
  GIT_SHA,
  git,
  gitLimits,
  hasRef,
  netEnv,
  refSha,
  tryGit,
  worktreeList,
  worktreeRemove,
} from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import { sessionOptsOf } from '../../node/settings-layers.ts'
import {
  AGENTS,
  type AgentEvent,
  type BlobInfo,
  HostError,
  originKey,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  type MovedChat,
  type MovedTree,
  type MoveMeta,
  type TaskMeta,
  landRepos,
  type SessionId,
  canSubchat,
  midTurn,
  secretNames,
  type AgentKind,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
  usesSecret,
} from '../../protocol.ts'
import { writerAt } from '../../protocol/handoff.ts'
import { fitChats } from '../../schema/before-0.18.ts'
import { movedChats } from '../../schema/params/workspace.ts'
import { type BoxChoice, parse } from '../../schema/settings.ts'
import { newWorkspaceId, type ProjectRow } from '../db.ts'
import { tipRef } from './checkpoints.ts'
import type { Check, Ctx, Deps } from './sessions.ts'

// A moved chat's own, on the host that it came to.
const boxOf = (c: MovedChat): { box?: BoxChoice } => (c.opts.sandbox ? { box: { sandbox: true } } : {})

const WAITS = 'waits for a time or for checks' // it would wake here while its copy goes

export function createTransfer(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, blobs, helpers, must, redact, broadcast } = cx
  const forkTitle = (title: string) => (title.endsWith(' · fork') ? title : `${title} · fork`)
  // A fork's chat id gets the events up to its cut, then its forked event. A message unresolved at the cut stays the
  // source's to resolve: the copy is closed, never a second chance.
  function seed(id: SessionId, copied: SessionEvent[], forked: Extract<AgentEvent, { type: 'forked' }>) {
    for (const e of copied) db.insertEvent(id, redact(e))
    mods().syncTodos(id)
    const closed = new Set(copied.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    for (const e of copied)
      if (e.type === 'message' && !closed.has(e.id))
        mods().append(id, { type: 'message_resolved', id: e.id, delivered: false })
    mods().append(id, forked)
  }
  // A worktree's part of an export: its saved state, and the bundle of it. branch: as checked out.
  async function treeOut(w: Workspace, branch: string, o: { copy?: boolean; full?: boolean }) {
    const checkpointSha = await checkpoint(w.dir, `move-${w.id}`, join(home, 'tmp'))
    if (!checkpointSha) throw new Error(`cannot save the tree of ${w.dir}`)
    const [headSha, tree, origin] = await Promise.all([
      git(w.dir, ['rev-parse', `${checkpointSha}^`]),
      git(w.dir, ['rev-parse', `${checkpointSha}^{tree}`]),
      tryGit(w.repoPath, ['remote', 'get-url', settings.remote(w.projectId)]),
    ])
    // Only the checkpoint ref: a branch ref whose tip the remote has would be dropped from a thin bundle, and the
    // checkpoint is always a new commit, so the bundle is never empty. Its parent is the branch tip.
    const bundle = blobs.create()
    try {
      await git(w.repoPath, [
        'bundle',
        'create',
        '-q',
        blobs.path(bundle),
        `refs/duckdock-checkpoints/move-${w.id}`,
        ...(o.full ? [] : ['--not', `--remotes=${settings.remote(w.projectId)}`]),
      ])
    } finally {
      // A copy's checkpoint is the bundle's alone; a move's stays for archive's checks.
      if (o.copy) await git(w.repoPath, ['update-ref', '-d', `refs/duckdock-checkpoints/move-${w.id}`]).catch(() => {})
    }
    return {
      bundle,
      state: {
        branch,
        baseBranch: w.baseBranch,
        headSha: headSha.trim(),
        checkpoint: checkpointSha,
        tree: tree.trim(),
        ownsBranch: db.ownsBranch(w.id),
        origin: origin && cleanOrigin(origin),
      },
    }
  }
  // The chats of an export (list) as its blob, and what meta says of them and of the workspace. projects: whose
  // settings' secrets it names. copied: a copy's one chat up to its cut.
  async function chatsOut(w: Workspace, list: Session[], projects: ProjectId[], copied?: SessionEvent[]) {
    // A chat's env goes as ${secret:NAME} references only: a literal value may be a pasted key, and secrets stay here.
    const envDropped = new Set<string>()
    const chats: MovedChat[] = list.map((s) => {
      const { env, limit: _, box, ...opts } = db.sessionOpts(s.id) // box: a host of this machine's, but for its sandbox
      const refs = Object.entries((env ?? {}) as Record<string, string>).filter(
        ([k, v]) => usesSecret(v) || (envDropped.add(k), false),
      )
      // Stored events (and the title) were redacted with the secrets of their time: again with today's.
      return settings.redactStored(
        {
          id: s.id,
          ...(s.handle && { handle: s.handle }),
          agent: builtIn(s.agent),
          permission: s.permission,
          title: copied ? forkTitle(s.title) : s.title,
          createdAt: s.createdAt,
          opts: {
            ...opts,
            ...(box?.sandbox && { sandbox: true }),
            ...(refs.length && { env: Object.fromEntries(refs) }),
          },
          events: copied ?? db.events(s.id, 0),
          ...(s.movedFrom && { movedFrom: s.movedFrom }),
        },
        mods().secretsOf(s.agent, w.projectId, db.sessionOpts(s.id)),
      )
    })
    const chatsBlob = blobs.create()
    writeFileSync(blobs.path(chatsBlob), JSON.stringify(chats))
    const secrets = new Set(chats.flatMap((c) => secretNames({ env: c.opts.env })))
    for (const x of projects)
      try {
        for (const n of secretNames(settings.effective(x))) secrets.add(n)
      } catch {} // a broken trusted file: the chats' names only
    return {
      chats: chatsBlob,
      meta: {
        workspace: w.id,
        name: w.name,
        ...(w.ticket && { ticket: w.ticket }),
        ...(w.label && { label: w.label }),
        secretNames: [...secrets].sort(),
        envDropped: [...envDropped].sort(),
        lastSeqs: copied // a copy archives nothing
          ? {}
          : Object.fromEntries(
              mods()
                .chatsIn(w.id)
                .map((s) => [s.id, s.lastSeq]),
            ),
        ...(w.movedFrom && { movedFrom: w.movedFrom }),
      } satisfies TaskMeta,
    }
  }
  async function branchOut(w: Workspace) {
    await mods().notBusy(mods().dirOf(w), w.dir)
    const branch = await mods().checkedOut(w.dir)
    if (!branch) throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
    return branch
  }
  // The archive at the move's end refuses them too: here nothing is copied yet.
  async function idle(w: Workspace) {
    const why = mods().busyWhy(w.id, (await mods().termsIn(w.id)).why)
    if (why) throw new HostError('busy', why)
    const waits = mods()
      .chatsIn(w.id)
      .find((c) => db.alarm(c.id))
    if (waits) throw new HostError('busy', `chat ${waits.title} ${WAITS}`)
  }
  // workspace.export, see protocol.ts.
  function exportWorkspace(p: Params<'workspace.export'>) {
    return mods().serial(p.id, async (): Promise<Result<'workspace.export'>> => {
      // A copy takes the files as they are, mid-turn too, as session.fork does: no chat stops.
      const src = p.copy && mods().liveSession(p.copy.session)
      const w = src ? mods().mustWs(p.id) : mods().opWs(p.id)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      if (p.copy && src) {
        if (src.workspace.id !== w.id) throw new Error(`chat ${src.title} is not in workspace ${w.name}`)
        if (!mods().liveProject(w.projectId).git)
          throw new Error(`workspace ${w.name} is not in git; a copy to another host takes a git repository`)
        mods().holdsHome(w)
        mods().notDelivering(src)
        mods().eventAt(src, p.copy.seq, src.lastSeq)
      } else await idle(w)
      const branch = await branchOut(w)
      if (!src) await mods().stopChats(w.id, 'workspace moving', 'moving')
      const { bundle, state } = await treeOut(w, branch, { copy: !!src, full: p.full })
      const copied = p.copy && db.events(p.copy.session, 0, undefined, p.copy.seq + 1)
      const list = src ? [src] : p.chats === false ? [] : mods().chatsIn(w.id)
      const { chats, meta } = await chatsOut(w, list, [w.projectId], copied)
      return {
        bundle: await blobs.info(bundle),
        chats: await blobs.info(chats),
        meta: {
          ...meta,
          ...state,
          ...(p.copy
            && src
            && copied && {
              fork: {
                session: src.id,
                at: p.copy.seq,
                ...writerAt(db.events(src.id, 0), p.copy.seq, { agent: src.agent, model: src.model }),
                title: settings.redactStored(
                  src.title,
                  mods().secretsOf(src.agent, w.projectId, db.sessionOpts(src.id)),
                ),
              },
            }),
        },
      }
    })
  }
  // workspace.exportTask, see protocol.ts.
  function exportTask(p: Params<'workspace.exportTask'>) {
    return mods().serial(p.id, async (): Promise<Result<'workspace.exportTask'>> => {
      const w = mods().mustWs(p.id),
        trees = db.treesOf(w.id)
      if (w.mode !== 'task') throw new Error(`workspace ${w.name} is a ${w.mode} workspace; this takes a task`)
      if (w.archivedAt || trees.some((x) => x.archivedAt))
        throw new Error(`workspace ${w.name} is archived; restore it first`)
      await idle(w)
      const branches: string[] = []
      for (const x of trees) branches.push(await inRepo(x, branchOut(x)))
      await mods().stopChats(w.id, 'workspace moving', 'moving')
      const out: MovedTree[] = []
      for (const [i, x] of trees.entries()) {
        const { bundle, state } = await inRepo(x, treeOut(x, branches[i]!, { full: p.full }))
        out.push({
          workspace: x.id,
          path: relative(w.dir, x.dir),
          bundle: await blobs.info(bundle),
          ...state,
          ...(x.movedFrom && { movedFrom: x.movedFrom }),
        })
      }
      const projects = [w, ...trees].map((x) => x.projectId)
      const { chats, meta } = await chatsOut(w, p.chats === false ? [] : mods().chatsIn(w.id), projects)
      return { trees: out, chats: await blobs.info(chats), meta }
    })
  }
  // An error of one worktree of a task, its repository named.
  const inRepo = <T>(w: { repoPath: string }, p: Promise<T>) =>
    p.catch((e: Error) => {
      e.message = `${basename(w.repoPath)}: ${e.message}`
      throw e
    })

  // Another repository's commits never land in this one. A copy with no origin either side: the human's pick.
  function sameOrigin(proj: ProjectRow, m: Pick<MoveMeta, 'origin' | 'headSha' | 'checkpoint' | 'workspace'>) {
    const here = settings.approvedOrigin(proj)
    if (m.origin && here && originKey(m.origin) !== originKey(here))
      throw new Error(`project ${proj.name} here is ${here}, not ${m.origin}; pick the project of that origin`)
    const sha = (x: string) => GIT_SHA.test(x)
    if (!sha(m.headSha) || !sha(m.checkpoint) || !/^[0-9a-z-]{1,64}$/.test(m.workspace))
      throw new Error('invalid move meta')
  }
  const tmpRef = (b: BlobInfo) => `refs/duckdock-move/${b.token}`
  // The bundle's commits into proj's repository, under tmpRef.
  async function fetchBundle(proj: ProjectRow, b: BlobInfo, m: Pick<MoveMeta, 'workspace' | 'checkpoint' | 'headSha'>) {
    const repo = proj.path,
      file = blobs.path(b.token)
    // Prerequisites missing: the project's remote may have them (fetched with this host's credentials), else the client sends a full bundle.
    const verify = async () => {
      const r = await runFile(['git', 'bundle', 'verify', '-q', file], { cwd: repo })
      return r.code === 0 ? null : r.stderr.trim().split('\n')[0] || `exit ${r.code}`
    }
    let bad = await verify()
    if (bad) {
      const h = settings.hostEnv()
      await runFile(['git', 'fetch', '-q', settings.remote(proj.id)], {
        cwd: repo,
        env: netEnv(h.env),
        timeoutMs: gitLimits.callMs,
      })
      bad = await verify()
    }
    if (bad) throw new HostError('bundle', `bundle: ${bad}`)
    await git(repo, ['fetch', '-q', file, `+refs/duckdock-checkpoints/move-${m.workspace}:${tmpRef(b)}`])
    if (
      (await tryGit(repo, ['rev-parse', tmpRef(b)])) !== m.checkpoint
      || (await tryGit(repo, ['rev-parse', `${m.checkpoint}^`])) !== m.headSha
    ) {
      throw new Error("the bundle does not hold the move's checkpoint")
    }
  }
  // The archived workspace of proj that this one left from: it is revived.
  function leftFrom(m: Pick<MoveMeta, 'movedFrom'>, proj: ProjectRow, mode: 'worktree' | 'task') {
    const prev = m.movedFrom && db.workspace(m.movedFrom.workspace)
    return prev && prev.archivedAt && prev.mode === mode && prev.projectId === proj.id && !mods().wsRemoving(prev.id)
      ? prev
      : null
  }
  // A worktree lands: its branch at the moved commit, and its row (old's, else a new one as row says) archived with the
  // move's checkpoint as its saved work: restoreWorkspace does the rest. undo: all of it as before.
  async function landTree(
    proj: ProjectRow,
    m: Pick<MoveMeta, 'workspace' | 'branch' | 'baseBranch' | 'headSha' | 'checkpoint' | 'ownsBranch'>,
    old: Workspace | null,
    p: { fromHost: string; onDiverged?: 'overwrite' | 'rename' },
    row: (id: WorkspaceId) => Pick<Workspace, 'name' | 'dir' | 'parent' | 'ticket'>,
  ) {
    const repo = proj.path
    let branch = m.branch
    const tip = await tryGit(repo, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`])
    // old's branch that its archive deleted: the tip kept of it stands for the branch, and goes as the branch comes back.
    const held = old && (await refSha(repo, tipRef(old.id))),
      kept = held && old.branch === branch && (!tip || tip === held) ? held : null,
      was = tip ?? kept
    const diverged =
      !!was && was !== m.headSha && (await tryGit(repo, ['merge-base', '--is-ancestor', was, m.headSha])) === null
    if (diverged && !p.onDiverged)
      throw new HostError('diverged', `diverged: branch ${branch} here has commits the moved one lacks`)
    const overwritten = (x: string, of = m.branch) =>
      git(repo, ['update-ref', `refs/duckdock/overwritten/${of}-${Date.now()}`, x])
    let undoBranch = async () => {}
    if (diverged && p.onDiverged === 'rename') {
      let n = 1
      while (await hasRef(repo, `refs/heads/${m.branch}-moved-${n}`)) n++
      branch = await checkBranch(repo, `${m.branch}-moved-${n}`)
    } else if (tip) {
      const trees = await worktreeList(repo)
      if (trees.split('\n').includes(`branch refs/heads/${branch}`))
        throw new Error(`branch ${branch} is checked out in another worktree here`)
      const holder =
        tip !== m.headSha && db.workspaces(proj.id).find((x) => x.archivedAt && x.branch === branch && x.id !== old?.id)
      if (holder) throw new Error(`branch ${branch} belongs to archived workspace ${holder.name} here; not moved`)
      if (diverged) await overwritten(tip)
      if (tip !== m.headSha) {
        await git(repo, ['update-ref', `refs/heads/${branch}`, m.headSha, tip])
        undoBranch = () => git(repo, ['update-ref', `refs/heads/${branch}`, tip]).then(() => {})
      }
    }
    if (diverged && !tip) await overwritten(was)
    const created = branch !== m.branch || !tip
    if (created) {
      await git(repo, ['branch', branch, m.headSha])
      undoBranch = () => git(repo, ['branch', '-D', branch]).then(() => {})
    }

    const id = old?.id ?? newWorkspaceId(),
      ref = `refs/duckdock-checkpoints/archive-${id}`
    const saved = old && (await tryGit(repo, ['rev-parse', '-q', '--verify', ref]))
    const undo = async () => {
      const made = db.workspace(id)
      if (made) await worktreeRemove(repo, made.dir).catch(() => {}) // a restore cut short leaves it, and it holds the branch
      if (!old) db.removeWorkspace(id)
      await git(repo, saved ? ['update-ref', ref, saved] : ['update-ref', '-d', ref]).catch(() => {})
      await undoBranch().catch(() => {})
      if (!old) return
      if (old.branch !== branch) db.setBranch(old.id, old.branch!, old.baseBranch)
      // an archive on the way back may have kept a tip of its own
      await tryGit(repo, held ? ['update-ref', tipRef(old.id), held] : ['update-ref', '-d', tipRef(old.id)])
    }
    try {
      if (old) {
        // It comes back on another branch: the tip is the former one's, saved if the moved commits lack it.
        const former = held && old.branch !== m.branch
        if (former && (await tryGit(repo, ['merge-base', '--is-ancestor', held, m.headSha])) === null)
          await overwritten(held, old.branch!)
        if (kept || former) await git(repo, ['update-ref', '-d', tipRef(old.id)])
        if (old.branch !== branch) db.setBranch(old.id, branch, old.baseBranch)
      } else {
        const baseBranch = m.baseBranch == null ? null : await checkBranch(repo, m.baseBranch).catch(() => null) // older metas' baseSha: the default
        mods().liveProject(proj.id)
        db.insertWorkspace(
          {
            id,
            projectId: proj.id,
            repoPath: repo,
            mode: 'worktree',
            branch,
            baseBranch,
            movedFrom: { host: p.fromHost, workspace: m.workspace },
            ...row(id),
          },
          m.ownsBranch && created,
        )
        db.setArchived(id, Date.now())
        mods().markImported(id, { branch, tip: created ? null : tip })
      }
      await git(repo, ['update-ref', ref, m.checkpoint])
    } catch (e) {
      await undo()
      throw e
    }
    return { id, undo }
  }
  // What comes in is new text here, redacted with this host's secrets (as are its chats) before it is cut.
  const nameIn = (name: string) => capRedacted(name, redact, 100, 'head', '')
  function rowIn(id: WorkspaceId, m: Pick<MoveMeta, 'label' | 'ticket'>) {
    db.setTicket(id, m.ticket ?? null)
    const label = m.label === undefined ? '' : redact(m.label).replace(/\s+/g, ' ').trim().slice(0, 100)
    if (label) db.setLabel(id, label)
  }
  // Chats: new ones under new ids; one that came from a chat still in the workspace (revived) gets only the events it
  // lacks. Gives their ids here by those there.
  function landChats(ws: WorkspaceId, chats: MovedChat[], fromHost: string) {
    const w = db.workspace(ws)!
    const ids = new Map(
      chats.map((c) => [
        c.id,
        (c.movedFrom && db.get(c.movedFrom.session)?.workspace.id === w.id ? c.movedFrom.session : null)
          ?? mods().newId(),
      ]),
    )
    const remap = (e: SessionEvent): SessionEvent =>
      redact(e.type === 'handoff' && ids.has(e.to) ? { ...e, to: ids.get(e.to)! } : e)
    for (const c of chats) {
      const id = ids.get(c.id)!
      if (db.has(id)) {
        const last = must(id).lastSeq
        for (const e of c.events) if (e.seq > last) db.insertEvent(id, remap(e))
        // back as it is there: its agent and its picks may have changed. Its permission here, or a stricter one.
        const was = must(id)
        db.setAgent(id, c.agent, was.permission === 'bypass' ? c.permission : was.permission, was.title)
        const { model: _m, effort: _e, fast: _f, options: _o, plan: _p, box: _b, keepWarm, ...own } = db.sessionOpts(id)
        const { env: _env, ...picks } = sessionOptsOf(c.opts)
        db.setSessionOpts(id, {
          ...own,
          ...picks,
          ...boxOf(c),
          ...(keepWarm && traitsOf(c.agent).keepWarm && { keepWarm }),
        })
        mods().resetAgent(id)
      } else {
        const from = c.opts.handoffFrom
        db.insert(
          {
            id,
            agent: c.agent,
            agentSessionId: null,
            status: 'idle',
            permission: c.permission,
            title: redact(c.title),
            createdAt: c.createdAt,
            movedFrom: { host: fromHost, session: c.id },
            handle: mods().handleIn(w.projectId, w.name, c.handle),
          },
          w.id,
          {
            ...sessionOptsOf(c.opts),
            ...boxOf(c),
            ...(from && ids.has(from) && { handoffFrom: ids.get(from) }),
            ...(c.opts.factory === true && {
              factory: true,
              ...(c.opts.factoryKey !== undefined && { factoryKey: c.opts.factoryKey.toUpperCase() }),
            }),
            ...(c.opts.parent && ids.has(c.opts.parent) && { parent: ids.get(c.opts.parent) }),
            ...(c.opts.readOnly === true && { readOnly: true }), // a subchat stays read-only, its parent gone too
            // an aside stays one with its parent; without it, no card shows it: a plain subchat
            ...(c.opts.aside === true && c.opts.parent && ids.has(c.opts.parent) && { aside: true }),
          },
        )
        for (const e of c.events) db.insertEvent(id, remap(e))
      }
      mods().append(id, { type: 'moved', fromHost })
      mods().syncTodos(id)
      broadcast('session', must(id))
      void mods().syncHandle(id)
    }
    return ids
  }
  const imported = (ws: WorkspaceId, revived: boolean) => ({
    ...db.workspace(ws)!,
    ...(revived && { revived: true as const }),
  })
  // What an import takes in, for land: the chats, and each bundle's commits in its project's repository. One import of a
  // branch into a project at a time: landTree's checks of the branch hold until it is done. The blobs go whatever its end.
  // path: a task's worktree, its repository named in an error.
  type Incoming = {
    proj: ProjectRow
    t: Pick<MoveMeta, 'workspace' | 'branch' | 'headSha' | 'checkpoint' | 'origin'> & {
      bundle: BlobInfo
      path?: string
    }
  }
  function receive<T>(trees: Incoming[], chats: BlobInfo, land: (chats: MovedChat[]) => Promise<T>): Promise<T> {
    for (const x of trees) sameOrigin(x.proj, x.t)
    const all = [...trees.map((x) => x.t.bundle), chats]
    const run = async () => {
      try {
        for (const x of trees) await checkBranch(x.proj.path, x.t.branch)
        for (const b of all)
          if ((await blobs.info(b.token)).sha256 !== b.sha256)
            throw new Error('a blob does not match its checksum; retry the move')
        const moved = parse(movedChats, fitChats(JSON.parse(readFileSync(blobs.path(chats.token), 'utf8'))), 'chats')
        for (const { proj, t } of trees) {
          const fetched = fetchBundle(proj, t.bundle, t)
          await (t.path === undefined ? fetched : inRepo({ repoPath: proj.path }, fetched))
        }
        return await land(moved)
      } finally {
        for (const x of trees) await git(x.proj.path, ['update-ref', '-d', tmpRef(x.t.bundle)]).catch(() => {})
        for (const b of all)
          try {
            blobs.remove(b.token)
          } catch {} // an invalid token: nothing was written for it
      }
    }
    // Every branch's lock, in one order for all imports: none waits for one that waits for it.
    return [...new Set(trees.map((x) => `import:${x.proj.id}:${x.t.branch}`))]
      .sort()
      .reduce((next, k) => () => mods().serial(k, next), run)()
  }

  // workspace.import, see protocol.ts.
  async function importWorkspace(
    p: Params<'workspace.import'>,
    check: Check = () => {},
  ): Promise<Result<'workspace.import'>> {
    const proj = mods().liveProject(p.project)
    if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
    const { meta: m } = p
    return receive([{ proj, t: { ...m, bundle: p.bundle } }], p.chats, async (chats) => {
      if (m.fork) return copyIn(proj, m, chats, p.fromHost, check)
      const old = leftFrom(m, proj, 'worktree')
      const { id, undo } = await landTree(proj, m, old, p, (id) => ({
        name: nameIn(m.name),
        dir: mods().wtDir(proj.path, id),
      }))
      try {
        rowIn(id, m)
        await mods().restoreWorkspace({ id })
      } catch (e) {
        await undo()
        throw e
      }
      landChats(id, chats, p.fromHost)
      return imported(id, !!old)
    })
  }
  // workspace.importTask, see protocol.ts.
  async function importTask(p: Params<'workspace.importTask'>): Promise<Result<'workspace.importTask'>> {
    const folder = mods().liveProject(p.project),
      { meta: m } = p
    const at = landRepos(
      folder,
      db.projects().map((x) => ({ ...x, approvedOrigin: settings.approvedOrigin(x) })),
      p.trees,
    )
    const none = p.trees.filter((_, i) => !at[i])
    if (none.length)
      throw new HostError(
        'refused',
        `project ${folder.name} here has no repository for ${none.map((t) => (t.origin ? `${t.path} (${t.origin})` : t.path)).join(', ')}; add it there first`,
      )
    const trees = p.trees.map((t, i) => ({ t, proj: mods().liveProject(at[i]!.id) }))
    return receive(trees, p.chats, async (chats) => {
      // The task it left from, if its worktrees are the ones that come back.
      const prev = leftFrom(m, folder, 'task'),
        had = prev ? db.treesOf(prev.id) : []
      const olds = trees.map((x) =>
        had.find((w) => w.id === x.t.movedFrom?.workspace && w.projectId === x.proj.id && w.archivedAt),
      )
      const old = prev && had.length === olds.length && olds.every(Boolean) ? prev : null
      const id = old?.id ?? newWorkspaceId(),
        dir = old?.dir ?? mods().wtDir(folder.path, id),
        name = old?.name ?? nameIn(m.name)
      const undos: (() => Promise<void>)[] = []
      try {
        if (!old) {
          mods().liveProject(folder.id)
          db.insertWorkspace(
            {
              id,
              projectId: folder.id,
              name,
              repoPath: folder.path,
              dir,
              mode: 'task',
              branch: null,
              baseBranch: null,
              movedFrom: { host: p.fromHost, workspace: m.workspace },
            },
            false,
          )
          db.setArchived(id, Date.now())
        }
        mkdirSync(dir, { recursive: true })
        for (const [i, x] of trees.entries()) {
          const row = () => ({ name, dir: join(dir, relative(folder.path, x.proj.path)), parent: id })
          const landed = landTree(x.proj, x.t, old ? olds[i]! : null, p, row)
          undos.push((await inRepo({ repoPath: x.proj.path }, landed)).undo)
        }
        rowIn(id, m)
        const w = await mods().restoreWorkspace({ id })
        if (!old) mods().taskGuides(w)
      } catch (e) {
        if (old) {
          for (const w of db.treesOf(id)) if (!w.archivedAt) await mods().archiveWorkspace({ id: w.id, force: true })
          for (const undo of undos) await undo()
        } else await mods().removeWorkspace(id, true, true) // undoImport: its branches go back
        throw e
      }
      landChats(id, chats, p.fromHost)
      return imported(id, !!old)
    })
  }

  // Refuses a chat that session.export cannot move, before anything changes.
  function movable(id: SessionId) {
    const s = mods().liveSession(id),
      w = s.workspace
    if (w.mode !== 'folder')
      throw new Error(`chat ${s.title} is in a ${w.mode} workspace; move the workspace ${w.name} instead`)
    if (s.parent) throw new Error(`chat ${s.title} is a subchat; move its parent instead`)
    const live = [s, ...db.subchats(s.id).filter((c) => !c.archivedAt && !c.workspace.archivedAt)]
    const away = live.find((c) => c.workspace.id !== w.id) // it works in a worktree, which would stay without it
    if (away)
      throw new Error(
        `subchat ${away.title} is in workspace ${away.workspace.name}; move or archive that workspace first`,
      )
    for (const c of live) {
      mods().notDelivering(c)
      const why = midTurn(c.status)
        ? 'is working'
        : mods().bgOf(c.id)
          ? 'has background tasks'
          : mods().shellsOf(c.id)
            ? 'has a shell run going'
            : db.queued(c.id).length
              ? 'has queued messages'
              : db.alarm(c.id)
                ? WAITS
                : null
      if (why) throw new HostError('busy', `chat ${c.title} ${why}`)
    }
  }
  // session.export once its chat is archived (server/session.ts), see protocol.ts.
  async function chatExport(p: Params<'session.export'>): Promise<Result<'session.export'>> {
    const s = must(p.session)
    // archive took those live till then right after it, those archived before stay
    const list = mods()
      .chatsIn(s.workspace.id)
      .filter((c) => c.id === s.id || (c.parent === s.id && c.archivedAt! >= s.archivedAt!))
    try {
      const { chats, meta } = await chatsOut(s.workspace, list, [s.workspace.projectId])
      for (const c of list) {
        db.setChatMovedTo(c.id, p.to)
        mods().api.changed(c.id)
      }
      return { chats: await blobs.info(chats), meta }
    } catch (e) {
      mods().api.restore({ session: s.id })
      throw e
    }
  }
  // session.land, see protocol.ts.
  function chatLand(p: Params<'session.land'>): Promise<Session> {
    const proj = mods().liveProject(p.project)
    return receive([], p.chats, async (moved) => {
      const w = mods().liveWs((await mods().folderWs(proj.id)).id)
      // One restored here meanwhile went on by itself: what comes is a new chat then.
      const chats = moved.map(({ movedFrom, ...c }) => ({
        ...c,
        ...(movedFrom && db.get(movedFrom.session)?.movedTo && { movedFrom }),
      }))
      const root = chats.find((c) => !c.opts.parent)
      if (!root) throw new Error('the move carries no chat')
      const id = landChats(w.id, chats, p.fromHost).get(root.id)!
      return must(id).archivedAt ? mods().api.restore({ session: id }) : must(id)
    })
  }

  // workspace.import of a copy: a new workspace at the checkpoint (fetched to tmpRef).
  // A new chat here: this host's default permission; the source's agent where it is on here, with its settings where
  // check takes them (else the agent's defaults); else the first agent on, with its own. An env ref whose secret is not
  // here goes: envDropped.
  async function copyIn(
    proj: { id: ProjectId; path: string },
    m: MoveMeta,
    chats: MovedChat[],
    fromHost: string,
    check: Check,
  ) {
    const f = m.fork!,
      c = chats[0]!
    if (chats.length !== 1 || c.id !== f.session) throw new Error('a copy carries its one chat')
    const fits = (a: AgentKind) => settings.agentOn(a) && (!c.opts.sandbox || traitsOf(a).shellOff)
    const agent = fits(c.agent) ? c.agent : AGENTS.find(fits)
    if (!agent) throw new HostError('refused', 'every agent is turned off on this host')
    const { model, effort, fast, options, plan, env } = sessionOptsOf(c.opts)
    const envDropped: string[] = []
    const refs = Object.entries(env ?? {}).filter(([k, v]) => {
      try {
        return !!settings.secrets.resolve({ [k]: v })
      } catch {
        return !envDropped.push(k)
      }
    })
    const same = agent === c.agent
    const kept =
      same
      && (await Promise.resolve(check(agent, proj.id, model, effort, fast, options)).then(
        () => true,
        () => false,
      ))
    const baseBranch = m.baseBranch == null ? null : await checkBranch(proj.path, m.baseBranch).catch(() => null)
    const w = await mods().createWorkspace(
      { project: proj.id, mode: 'worktree' },
      { at: m.checkpoint, baseBranch, avoid: m.branch },
    )
    try {
      const s = await mods().api.create(
        {
          workspace: w.id,
          agent,
          ...boxOf(c),
          ...(kept && { model, effort, fast, options }),
          ...(same && { plan: !!plan, ...(refs.length && { env: Object.fromEntries(refs) }) }),
        },
        check,
        { title: redact(c.title) },
      )
      seed(s.id, c.events, {
        type: 'forked',
        from: f.session,
        at: f.at,
        agent: f.agent,
        ...(f.model && { model: f.model }),
        fromHost,
        title: redact(f.title),
      })
      mods().api.changed(s.id)
      return { ...db.workspace(w.id)!, ...(envDropped.length && { envDropped: envDropped.sort() }) }
    } catch (e) {
      await mods().removeWorkspace(w.id, true, true) // undoImport: a rollback, nothing of the human's to checkpoint
      throw e
    }
  }

  const api = {
    // session.fork, see protocol.ts. check: as create's.
    async fork(p: Params<'session.fork'>, check?: Check) {
      const src = mods().liveSession(p.session) // mid-turn too: the copy takes the events up to seq, the files as they are
      mods().notDelivering(src)
      mods().eventAt(src, p.seq, src.lastSeq)
      if (p.sub && p.newWorkspace) throw new Error("a subchat stays in its parent's workspace")
      if (p.sub && !canSubchat(src)) throw new Error('a factory chat or a subchat has no subchats')
      const { handoffFrom: _, limit: _limit, ...opts } = db.sessionOpts(src.id)
      if (p.sub && !opts.box?.sandbox) delete opts.box // it only reads: a sandbox alone runs its commands
      // The copy works in the helper's name too, while it is here, and may do no more to its memory than the source.
      if (opts.helper && !helpers.has(opts.helper)) delete opts.helper
      const memory = opts.helper && opts.memory && { ...opts.memory, ...(p.sub && { read: true as const }) }
      // A subchat: untitled, so its first message names it; read-only, out of plan mode (read-only covers it).
      const make = (workspace: WorkspaceId) =>
        mods().api.create(
          { workspace, agent: src.agent, permission: src.permission, ...opts, plan: !p.sub && !!opts.plan },
          check,
          p.sub
            ? { handoffFrom: src.id, parent: src.id, readOnly: true, memory, ...(p.ask && { aside: true }) }
            : {
                handoffFrom: src.id,
                title: forkTitle(src.title),
                factory: opts.factory,
                factoryKey: opts.factoryKey,
                memory,
              },
        )
      let s: Session
      if (!p.newWorkspace) s = await make(src.workspace.id)
      else {
        const w = await mods().createWorkspace({ project: src.workspace.projectId, mode: 'worktree' })
        try {
          s = await make(w.id)
        } catch (e) {
          await mods().removeWorkspace(w.id, true, true) // undoImport: a rollback, nothing of the user's to checkpoint
          throw e
        }
      }
      const copied = db.events(src.id, 0, undefined, p.seq + 1)
      seed(s.id, copied, {
        type: 'forked',
        from: src.id,
        at: p.seq,
        ...writerAt(db.events(src.id, 0), p.seq, { agent: src.agent, model: src.model }),
      })
      db.looked(s.id, db.lastEvent(s.id, 'forked')!.seq) // the look back at the source covers what was copied
      if (!p.sub) mods().append(src.id, { type: 'handoff', to: s.id, agent: s.agent }) // a subchat leaves its parent's log alone
      if (p.ask)
        try {
          await mods().api.send({ session: s.id, text: p.ask }, { receipt: true })
        } catch (e) {
          await mods().api.remove({ session: s.id }) // no empty aside stays
          throw e
        }
      return mods().api.changed(s.id)
    },
    movable,
    chatExport,
    chatLand,
    workspaceExport: exportWorkspace,
    workspaceImport: importWorkspace,
    workspaceExportTask: exportTask,
    workspaceImportTask: importTask,
  }
  return { api }
}
