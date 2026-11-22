import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  AGENTS,
  type AgentKind,
  HostError,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  type MovedChat,
  secretNames,
  type Workspace,
  type WorkspaceId,
  type ProjectId,
} from '../protocol.ts'
import { newWorkspaceId } from './db.ts'
import { checkBranch, checkpoint, cleanOrigin, diffWorking, git, hasRef, head, tryGit } from './git.ts'
import { handoffText, handoffTitle, MAX_HANDOFF_PROMPT } from './handoff.ts'
import { runFile } from './proc.ts'
import { capRedacted } from './redact.ts'
import type { Ctx, Deps } from './sessions.ts'
import { checkSessionOpts, usesSecret } from './settings.ts'

// A workspace's move to another host (export, import) and a chat's handoff and fork.
export function createTransfer(cx: Deps, mods: () => Ctx) {
  const { db, home, settings, blobs, must, redact, broadcast } = cx
  // workspace.export, see protocol.ts.
  function exportWorkspace(p: Params<'workspace.export'>) {
    return mods().serial(p.id, async (): Promise<Result<'workspace.export'>> => {
      const w = mods().opWs(p.id)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const why = mods().busyWhy(w.id)
      if (why) throw new HostError('busy', why)
      await mods().notBusy(mods().dirOf(w), w.dir)
      const branch = await mods().checkedOut(w.dir)
      if (!branch) throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
      await mods().stopChats(w.id, 'workspace moving', 'moving')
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
      await git(w.repoPath, [
        'bundle',
        'create',
        '-q',
        blobs.path(bundle),
        `refs/duckdock-checkpoints/move-${w.id}`,
        ...(p.full ? [] : ['--not', `--remotes=${settings.remote(w.projectId)}`]),
      ])
      // A chat's env goes as ${secret:NAME} references only: a literal value may be a pasted key, and secrets stay here.
      const envDropped = new Set<string>()
      const chats: MovedChat[] =
        p.chats === false
          ? []
          : mods()
              .chatsIn(w.id)
              .map((s) => {
                const { env, ...opts } = db.sessionOpts(s.id)
                const refs = Object.entries((env ?? {}) as Record<string, string>).filter(
                  ([k, v]) => usesSecret(v) || (envDropped.add(k), false),
                )
                // Stored events (and the title) were redacted with the secrets of their time: again with today's.
                return settings.redactStored(
                  {
                    id: s.id,
                    agent: s.agent,
                    permission: s.permission,
                    title: s.title,
                    createdAt: s.createdAt,
                    opts: { ...opts, ...(refs.length && { env: Object.fromEntries(refs) }) },
                    events: db.events(s.id, 0),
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
          lastSeqs: Object.fromEntries(
            mods()
              .chatsIn(w.id)
              .map((s) => [s.id, s.lastSeq]),
          ),
          ...(w.movedFrom && { movedFrom: w.movedFrom }),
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
          && (c.permission === 'ask' || c.permission === 'bypass')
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
    for (const c of chats) checkSessionOpts(c.opts)
    return chats
  }

  // workspace.import, see protocol.ts.
  async function importWorkspace(p: Params<'workspace.import'>): Promise<Result<'workspace.import'>> {
    const proj = mods().liveProject(p.project)
    if (!proj.git) throw new Error(`not a git repo root: ${proj.path}`)
    const { meta: m } = p
    const sha = (x: string) => /^[0-9a-f]{40,64}$/.test(x)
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
            env: { ...h.env, GIT_TERMINAL_PROMPT: '0' },
            timeoutMs: 60_000,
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
              },
              w.id,
              {
                ...checkSessionOpts(c.opts),
                ...(from && ids.has(from) && { handoffFrom: ids.get(from) }),
                ...(c.opts.factory === true && { factory: true }),
              },
            )
            for (const e of c.events) db.insertEvent(id, remap(e))
          }
          mods().append(id, { type: 'moved', fromHost: p.fromHost })
          mods().syncTodos(id)
          broadcast('session', must(id))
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

  const api = {
    async handoff(
      p: Params<'session.handoff'>,
      check?: (
        agent: AgentKind,
        project: ProjectId,
        model?: string,
        effort?: string,
        fast?: boolean,
        options?: Record<string, string>,
      ) => void | Promise<void>,
    ) {
      if (p.prompt && p.prompt.length > MAX_HANDOFF_PROMPT)
        throw new Error(
          `handoff instruction is too long (${p.prompt.length} characters, at most ${MAX_HANDOFF_PROMPT})`,
        )
      const { workspace: w } = mods().liveSession(p.session)
      const base = db.sessionBase(p.session) ?? (await mods().ownBase(w)) ?? (await head(w.dir))
      const [status, diff] = await Promise.all([
        git(mods().dirOf(w), ['status', '--short']).catch(() => null), // untrimmed: the leading status column matters
        base
          ? diffWorking(w.dir, base, join(home, 'tmp')).then(
              (d) => d.stat,
              () => null,
            )
          : null,
      ])
      const src = mods().liveSession(p.session) // re-read after git: a turn may have started meanwhile
      mods().notMidTurn(src)
      const events = db.events(src.id, 0)
      const model =
        src.model
        ?? events.findLast((e): e is Extract<SessionEvent, { type: 'turn_end' }> => e.type === 'turn_end' && !!e.model)
          ?.model
        ?? settings.spawn(src.agent, w.projectId, {}).model
      // Stored events were redacted with the secrets of their time; redact again with today's, both agents'.
      const secrets = {
        ...mods().secretsOf(src.agent, w.projectId, db.sessionOpts(src.id)),
        ...mods().liveSecrets(src.id),
        ...mods().secretsOf(p.agent, w.projectId, checkSessionOpts(p)),
      }
      // redacted before handoffText cuts its entries (redact.ts)
      const text = redact(
        handoffText({
          agent: src.agent,
          model,
          events: settings.redactStored(events, secrets),
          status,
          diff: redact(diff, secrets),
          prompt: p.prompt,
        }),
        secrets,
      )
      const s = await mods().api.create(
        {
          workspace: w.id,
          agent: p.agent,
          permission: p.permission,
          model: p.model,
          effort: p.effort,
          fast: p.fast,
          plan: p.plan,
        },
        check,
        { handoffFrom: src.id, title: handoffTitle(src, p.agent), factory: db.sessionOpts(src.id).factory },
      )
      mods().append(src.id, { type: 'handoff', to: s.id, agent: s.agent })
      // A failed agent start is recorded in the new chat (error event and status); the caller still gets its id.
      await mods()
        .api.send({ session: s.id, text })
        .catch(() => {})
      return must(s.id)
    },
    // session.fork, see protocol.ts. check: as create's.
    async fork(
      p: Params<'session.fork'>,
      check?: (
        agent: AgentKind,
        project: ProjectId,
        model?: string,
        effort?: string,
        fast?: boolean,
        options?: Record<string, string>,
      ) => void | Promise<void>,
    ) {
      const src = mods().liveSession(p.session) // mid-turn too: the copy takes the events up to seq, the files as they are
      mods().notDelivering(src)
      mods().eventAt(src, p.seq, src.lastSeq)
      const { handoffFrom: _, ...opts } = db.sessionOpts(src.id)
      const make = (workspace: WorkspaceId) =>
        mods().api.create(
          { workspace, agent: src.agent, permission: src.permission, ...opts, plan: !!opts.plan },
          check,
          {
            handoffFrom: src.id,
            title: src.title.endsWith(' · fork') ? src.title : `${src.title} · fork`,
            factory: opts.factory,
          },
        )
      let s: Session
      if (!p.newWorkspace) s = await make(src.workspace.id)
      else {
        const w = await mods().forkWorkspace(mods().liveWs(src.workspace.id))
        try {
          s = await make(w.id)
        } catch (e) {
          await mods().removeWorkspace(w.id, true, true) // undoImport: a rollback, nothing of the user's to checkpoint
          throw e
        }
      }
      const copied = db.events(src.id, 0, undefined, p.seq + 1)
      for (const e of copied) db.insertEvent(s.id, redact(e))
      mods().syncTodos(s.id)
      // A message unresolved at the fork point stays the source's to resolve: the copy is closed, never a second chance.
      const closed = new Set(copied.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
      for (const e of copied)
        if (e.type === 'message' && !closed.has(e.id))
          mods().append(s.id, { type: 'message_resolved', id: e.id, delivered: false })
      mods().append(s.id, { type: 'forked', from: src.id, at: p.seq })
      mods().append(src.id, { type: 'handoff', to: s.id, agent: s.agent })
      return mods().api.changed(s.id)
    },
    workspaceExport: exportWorkspace,
    workspaceImport: importWorkspace,
  }
  return { api }
}
