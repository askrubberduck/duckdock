import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ticketKey } from '../params-base-schema.ts'
import {
  AGENTS,
  PERMISSIONS,
  type AgentEvent,
  type AgentKind,
  HostError,
  originKey,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  type MovedChat,
  type MoveMeta,
  type SessionId,
  canSubchat,
  secretNames,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
  usesSecret,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { newWorkspaceId } from './db.ts'
import { checkBranch, checkpoint, cleanOrigin, GIT_SHA, git, gitLimits, hasRef, netEnv, tryGit } from './git.ts'
import { runFile } from './proc.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'
import { checkSessionOpts } from './settings-layers.ts'

// session.create's model check (agent-catalog.ts checkModel).
type Check = (
  agent: AgentKind,
  project: ProjectId,
  model?: string,
  effort?: string,
  fast?: boolean,
  options?: Record<string, string>,
) => void | Promise<void>

// A workspace's move to another host (export, import) and a chat's fork.
export function createTransfer(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, blobs, must, redact, broadcast } = cx
  // A fork's model: the source's layer, else the model its last turn ran.
  const modelOf = (src: Session, copied: SessionEvent[]) =>
    src.model
    ?? copied.findLast((e): e is Extract<SessionEvent, { type: 'turn_end' }> => e.type === 'turn_end' && !!e.model)
      ?.model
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
      } else {
        // its archive at the move's end refuses them too: here nothing is copied yet
        const why = mods().busyWhy(w.id, (await mods().termsIn(w.id)).why)
        if (why) throw new HostError('busy', why)
      }
      await mods().notBusy(mods().dirOf(w), w.dir)
      const branch = await mods().checkedOut(w.dir)
      if (!branch) throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
      if (!src) await mods().stopChats(w.id, 'workspace moving', 'moving')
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
          ...(p.full ? [] : ['--not', `--remotes=${settings.remote(w.projectId)}`]),
        ])
      } finally {
        // A copy's checkpoint is the bundle's alone; a move's stays for archive's checks.
        if (src) await git(w.repoPath, ['update-ref', '-d', `refs/duckdock-checkpoints/move-${w.id}`]).catch(() => {})
      }
      // A chat's env goes as ${secret:NAME} references only: a literal value may be a pasted key, and secrets stay here.
      const envDropped = new Set<string>()
      const copied = p.copy && db.events(p.copy.session, 0, undefined, p.copy.seq + 1)
      const chats: MovedChat[] =
        p.chats === false && !src
          ? []
          : (src ? [src] : mods().chatsIn(w.id)).map((s) => {
              const { env, limit: _, ...opts } = db.sessionOpts(s.id)
              const refs = Object.entries((env ?? {}) as Record<string, string>).filter(
                ([k, v]) => usesSecret(v) || (envDropped.add(k), false),
              )
              // Stored events (and the title) were redacted with the secrets of their time: again with today's.
              return settings.redactStored(
                {
                  id: s.id,
                  ...(s.handle && { handle: s.handle }),
                  agent: s.agent,
                  permission: s.permission,
                  title: src ? forkTitle(s.title) : s.title,
                  createdAt: s.createdAt,
                  opts: { ...opts, ...(refs.length && { env: Object.fromEntries(refs) }) },
                  events: copied ?? db.events(s.id, 0),
                  ...(s.movedFrom && { movedFrom: s.movedFrom }),
                },
                mods().secretsOf(s.agent, w.projectId, db.sessionOpts(s.id)),
              )
            })
      const chatsBlob = blobs.create()
      writeFileSync(blobs.path(chatsBlob), JSON.stringify(chats))
      let secrets = chats.flatMap((c) => secretNames({ env: c.opts.env }))
      try {
        secrets = [...new Set([...secrets, ...secretNames(settings.effective(w.projectId))])].sort()
      } catch {} // a broken trusted file: the chats' names only
      return {
        bundle: await blobs.info(bundle),
        chats: await blobs.info(chatsBlob),
        meta: {
          workspace: w.id,
          name: w.name,
          ...(w.ticket && { ticket: w.ticket }),
          ...(w.label && { label: w.label }),
          branch,
          baseBranch: w.baseBranch,
          headSha: headSha.trim(),
          checkpoint: checkpointSha,
          tree: tree.trim(),
          ownsBranch: db.ownsBranch(w.id),
          origin: origin && cleanOrigin(origin),
          secretNames: secrets,
          envDropped: [...envDropped].sort(),
          lastSeqs: src // a copy archives nothing
            ? {}
            : Object.fromEntries(
                mods()
                  .chatsIn(w.id)
                  .map((s) => [s.id, s.lastSeq]),
              ),
          ...(w.movedFrom && { movedFrom: w.movedFrom }),
          ...(p.copy
            && src
            && copied && {
              fork: {
                session: src.id,
                at: p.copy.seq,
                agent: src.agent,
                ...((m) => m && { model: m })(modelOf(src, copied)),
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

  // The chats blob comes from another hostd through the client: checked like params before anything changes.
  function movedChats(text: string): MovedChat[] {
    const chats = JSON.parse(text) as MovedChat[]
    const ok =
      Array.isArray(chats)
      && chats.every(
        (c) =>
          typeof c?.id === 'string'
          && AGENTS.includes(c.agent)
          && PERMISSIONS.includes(c.permission)
          && typeof c.title === 'string'
          && Number.isSafeInteger(c.createdAt)
          && typeof c.opts === 'object'
          && Array.isArray(c.events)
          && c.events.every(
            (e, i) =>
              typeof e?.type === 'string'
              && Number.isSafeInteger(e.seq)
              && e.seq > (i ? c.events[i - 1]!.seq : 0)
              && Number.isSafeInteger(e.ts),
          ),
      )
    if (!ok) throw new Error('invalid chats in the move')
    for (const c of chats) {
      checkSessionOpts(c.opts)
      if (c.opts.factoryKey !== undefined)
        c.opts.factoryKey = parse(ticketKey, c.opts.factoryKey, 'factoryKey').toUpperCase()
    }
    return chats
  }

  // workspace.import, see protocol.ts.
  async function importWorkspace(
    p: Params<'workspace.import'>,
    check: Check = () => {},
  ): Promise<Result<'workspace.import'>> {
    const proj = mods().liveProject(p.project)
    if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
    const { meta: m } = p
    // Another repository's commits never land in this one. A copy with no origin either side: the human's pick.
    const here = settings.approvedOrigin(proj)
    if (m.origin && here && originKey(m.origin) !== originKey(here))
      throw new Error(`project ${proj.name} here is ${here}, not ${m.origin}; pick the project of that origin`)
    const sha = (x: string) => GIT_SHA.test(x)
    if (!sha(m.headSha) || !sha(m.checkpoint) || !/^[0-9a-z-]{1,64}$/.test(m.workspace))
      throw new Error('invalid move meta')
    const repo = proj.path
    const tmpRef = `refs/duckdock-move/${p.bundle?.token}`
    // One import of a branch into a project at a time: the branch checks below hold until it is done.
    return mods().serial(`import:${proj.id}:${m.branch}`, async () => {
      try {
        await checkBranch(repo, m.branch)
        for (const b of [p.bundle, p.chats])
          if ((await blobs.info(b?.token)).sha256 !== b.sha256)
            throw new Error('a blob does not match its checksum; retry the move')
        const chats = movedChats(readFileSync(blobs.path(p.chats.token), 'utf8'))
        const file = blobs.path(p.bundle.token)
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
        await git(repo, ['fetch', '-q', file, `+refs/duckdock-checkpoints/move-${m.workspace}:${tmpRef}`])
        if (
          (await tryGit(repo, ['rev-parse', tmpRef])) !== m.checkpoint
          || (await tryGit(repo, ['rev-parse', `${m.checkpoint}^`])) !== m.headSha
        ) {
          throw new Error("the bundle does not hold the move's checkpoint")
        }
        if (m.fork) return await copyIn(proj, m, chats, p.fromHost, check)

        const prev = m.movedFrom && db.workspace(m.movedFrom.workspace)
        const old =
          prev
          && prev.archivedAt
          && prev.mode === 'worktree'
          && prev.projectId === proj.id
          && !mods().wsRemoving(prev.id)
            ? prev
            : null
        let branch = m.branch
        const tip = await tryGit(repo, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`])
        const diverged =
          !!tip && tip !== m.headSha && (await tryGit(repo, ['merge-base', '--is-ancestor', tip, m.headSha])) === null
        if (diverged && !p.onDiverged)
          throw new HostError('diverged', `diverged: branch ${branch} here has commits the moved one lacks`)
        let undo = async () => {}
        if (diverged && p.onDiverged === 'rename') {
          let n = 1
          while (await hasRef(repo, `refs/heads/${m.branch}-moved-${n}`)) n++
          branch = await checkBranch(repo, `${m.branch}-moved-${n}`)
        } else if (tip) {
          const trees = await git(repo, ['worktree', 'list', '--porcelain'])
          if (trees.split('\n').includes(`branch refs/heads/${branch}`))
            throw new Error(`branch ${branch} is checked out in another worktree here`)
          const holder =
            tip !== m.headSha
            && db.workspaces(proj.id).find((x) => x.archivedAt && x.branch === branch && x.id !== old?.id)
          if (holder) throw new Error(`branch ${branch} belongs to archived workspace ${holder.name} here; not moved`)
          if (diverged) await git(repo, ['update-ref', `refs/duckdock/overwritten/${branch}-${Date.now()}`, tip])
          if (tip !== m.headSha) {
            await git(repo, ['update-ref', `refs/heads/${branch}`, m.headSha, tip])
            undo = () => git(repo, ['update-ref', `refs/heads/${branch}`, tip]).then(() => {})
          }
        }
        const created = branch !== m.branch || !tip
        if (created) {
          await git(repo, ['branch', branch, m.headSha])
          undo = () => git(repo, ['branch', '-D', branch]).then(() => {})
        }

        // The row as an archived one whose saved work is the move's checkpoint: restore does the rest.
        let w: Workspace
        const saved =
          old && (await tryGit(repo, ['rev-parse', '-q', '--verify', `refs/duckdock-checkpoints/archive-${old.id}`]))
        try {
          if (old) {
            w = old
            db.setTicket(old.id, m.ticket ?? null)
            if (old.branch !== branch) db.setBranch(old.id, branch, old.baseBranch)
          } else {
            const id = newWorkspaceId()
            const baseBranch = m.baseBranch == null ? null : await checkBranch(repo, m.baseBranch).catch(() => null) // older metas' baseSha: the default
            w = {
              id,
              projectId: proj.id,
              name: capRedacted(m.name, redact, 100, 'head', ''),
              repoPath: repo,
              dir: mods().wtDir(repo, id),
              mode: 'worktree',
              branch,
              baseBranch,
              movedFrom: { host: p.fromHost, workspace: m.workspace },
            }
            mods().liveProject(proj.id)
            w.ticket = m.ticket ?? null
            db.insertWorkspace(w, m.ownsBranch && created)
            db.setArchived(id, Date.now())
          }
          // What comes in is new text here, redacted with this host's secrets (as are its chats below) before it is cut.
          const label = typeof m.label === 'string' ? redact(m.label).replace(/\s+/g, ' ').trim().slice(0, 100) : ''
          if (label) db.setLabel(w.id, label)
          await git(repo, ['update-ref', `refs/duckdock-checkpoints/archive-${w.id}`, m.checkpoint])
          await mods().restoreWorkspace({ id: w.id })
        } catch (e) {
          if (!old && w!) {
            db.removeWorkspace(w.id)
            await git(repo, ['update-ref', '-d', `refs/duckdock-checkpoints/archive-${w.id}`]).catch(() => {})
          }
          if (old)
            await git(
              repo,
              saved
                ? ['update-ref', `refs/duckdock-checkpoints/archive-${old.id}`, saved]
                : ['update-ref', '-d', `refs/duckdock-checkpoints/archive-${old.id}`],
            ).catch(() => {})
          await undo().catch(() => {})
          throw e
        }

        // Chats: new ones under new ids; one that came from a chat still here (a revive) gets only the events it lacks.
        const ids = new Map(
          chats.map((c) => [
            c.id,
            (old && c.movedFrom && db.get(c.movedFrom.session)?.workspace.id === w.id ? c.movedFrom.session : null)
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
                movedFrom: { host: p.fromHost, session: c.id },
                handle: mods().handleIn(w.projectId, w.name, c.handle),
              },
              w.id,
              {
                ...checkSessionOpts(c.opts),
                ...(from && ids.has(from) && { handoffFrom: ids.get(from) }),
                ...(c.opts.factory === true && {
                  factory: true,
                  ...(c.opts.factoryKey !== undefined && { factoryKey: c.opts.factoryKey }),
                }),
                ...(c.opts.parent && ids.has(c.opts.parent) && { parent: ids.get(c.opts.parent) }),
                ...(c.opts.readOnly === true && { readOnly: true }), // a subchat stays read-only, its parent gone too
                // an aside stays one with its parent; without it, no card shows it: a plain subchat
                ...(c.opts.aside === true && c.opts.parent && ids.has(c.opts.parent) && { aside: true }),
              },
            )
            for (const e of c.events) db.insertEvent(id, remap(e))
          }
          mods().append(id, { type: 'moved', fromHost: p.fromHost })
          mods().syncTodos(id)
          broadcast('session', must(id))
          void mods().syncHandle(id)
        }
        if (!old) mods().markImported(w.id, { branch, tip: created ? null : tip })
        const out = db.workspace(w.id)!
        return old ? { ...out, revived: true as const } : out
      } finally {
        await git(repo, ['update-ref', '-d', tmpRef]).catch(() => {})
        for (const b of [p.bundle, p.chats]) {
          try {
            blobs.remove(b.token)
          } catch {} // an invalid token: nothing was written for it
        }
      }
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
    const agent = settings.agentOn(c.agent) ? c.agent : AGENTS.find((a) => settings.agentOn(a))
    if (!agent) throw new HostError('refused', 'every agent is turned off on this host')
    const { model, effort, fast, options, plan, env } = checkSessionOpts(c.opts)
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
      // A subchat: untitled, so its first message names it; read-only, out of plan mode (read-only covers it).
      const make = (workspace: WorkspaceId) =>
        mods().api.create(
          { workspace, agent: src.agent, permission: src.permission, ...opts, plan: !p.sub && !!opts.plan },
          check,
          p.sub
            ? { handoffFrom: src.id, parent: src.id, readOnly: true, ...(p.ask && { aside: true }) }
            : { handoffFrom: src.id, title: forkTitle(src.title), factory: opts.factory, factoryKey: opts.factoryKey },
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
      const model = modelOf(src, copied)
      seed(s.id, copied, { type: 'forked', from: src.id, at: p.seq, agent: src.agent, ...(model && { model }) })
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
    workspaceExport: exportWorkspace,
    workspaceImport: importWorkspace,
  }
  return { api }
}
